import {
  connect,
  expect,
  getCloses,
  getPeerId,
  test,
  type Client,
  type ClientName
} from './clients.ts'

const pairs: [caller: ClientName, receiver: ClientName][] = [
  ['chromium', 'chromium'],
  ['firefox', 'firefox'],
  ['chromium', 'firefox'],
  ['firefox', 'chromium'],
  ['node', 'node'],
  ['node', 'chromium'],
  ['node', 'firefox'],
  ['chromium', 'node'],
  ['firefox', 'node']
]

for (const [callerName, receiverName] of pairs) {
  test.describe(`${callerName} to ${receiverName}`, () => {
    let caller: Client
    let receiver: Client

    test.beforeEach(async ({createClient}) => {
      ;[caller, receiver] = await Promise.all([
        createClient(callerName),
        createClient(receiverName)
      ])
    })

    test('exchanges messages and connection metadata', async () => {
      const receiverId = await getPeerId(receiver)
      await receiver.run(({peer, received}) => {
        peer.onConnect(async request => {
          const connection = await request.accept()
          received.push(request.peerId, request.metadata, connection.metadata)
          connection.onMessage(async message => {
            received.push(message)
            await connection.send(new Uint8Array([1, 2]), {
              echo: message as string
            })
          })
        })
      })

      const reply = await caller.run(async ({peer}, peerId) => {
        const connection = await peer.connect(peerId, {
          metadata: {name: 'Alice'}
        })
        await connection.send('hello')
        return new Promise<unknown[]>(resolve => {
          connection.onMessage((message, metadata) =>
            resolve([
              connection.peerId === peerId,
              connection.metadata,
              connection.stream,
              message instanceof Uint8Array && [...message],
              metadata
            ])
          )
        })
      }, receiverId)

      expect(reply).toEqual([
        true,
        {name: 'Alice'},
        undefined,
        [1, 2],
        {echo: 'hello'}
      ])
      expect(await receiver.run(({received}) => received)).toEqual([
        await getPeerId(caller),
        {name: 'Alice'},
        {name: 'Alice'},
        'hello'
      ])
    })

    // The cases of PeerJS's e2e/datachannel, with its fixtures.
    test('delivers every kind of payload in order', async () => {
      await connect(caller, receiver)
      await caller.run(async ({connection, payloads}) => {
        const everything = [
          ...payloads.numbers,
          ...payloads.strings,
          payloads.longString,
          ...payloads.commits,
          [],
          payloads.commits,
          true,
          null,
          ...payloads.dates.map(date => date as never),
          ...payloads.commits.map(commit => new Blob([JSON.stringify(commit)])),
          ...payloads.commits.map(
            commit =>
              new File([JSON.stringify(commit)], 'commit.txt', {
                type: 'dummy/data'
              })
          ),
          ...payloads.arrayBuffers,
          ...payloads.uint8Arrays,
          ...payloads.int32Arrays,
          payloads.typedArrayView
        ]

        // Not awaited: order must hold however fast an app sends.
        for (const payload of everything) {
          void connection.send(payload)
        }

        connection.close()
      })
      await expect.poll(() => getCloses(receiver)).toEqual(['no error'])

      const mismatches = await receiver.run(({payloads, received}) => {
        const toBytes = (view: ArrayBufferView | ArrayBuffer): Uint8Array =>
          view instanceof ArrayBuffer
            ? new Uint8Array(view)
            : new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
        const commitBytes = payloads.commits.map(commit =>
          new TextEncoder().encode(JSON.stringify(commit))
        )
        const expected: unknown[] = [
          ...payloads.numbers,
          ...payloads.strings,
          payloads.longString,
          ...payloads.commits,
          [],
          payloads.commits,
          true,
          null,
          ...payloads.dates.map(date => date.toJSON()),
          ...commitBytes,
          ...commitBytes,
          ...payloads.arrayBuffers.map(toBytes),
          ...payloads.uint8Arrays,
          ...payloads.int32Arrays.map(toBytes),
          payloads.typedArrayView
        ]
        const describe = (value: unknown): string =>
          value instanceof Uint8Array
            ? `bytes ${value.join()}`
            : JSON.stringify(value)

        return expected.length === received.length
          ? expected.flatMap((value, index) =>
              describe(value) === describe(received[index])
                ? []
                : [[describe(value), describe(received[index])]]
            )
          : [[expected.length, received.length]]
      })
      expect(mismatches).toEqual([])
    })

    test('splits and reassembles large messages', async () => {
      await connect(caller, receiver)
      const size = 5_000_003

      const send = (client: Client): Promise<number> =>
        client.run(async ({connection}, size) => {
          const bytes = new Uint8Array(size).map((_, index) => index % 251)
          await connection.send(bytes, {size})
          await connection.send('after')
          return bytes.length
        }, size)

      await Promise.all([send(caller), send(receiver)])

      for (const client of [caller, receiver]) {
        await expect
          .poll(() => client.run(({received}) => received.length))
          .toBe(2)
        expect(
          await client.run(({received}) => {
            const [[bytes, metadata], after] = received as [
              [Uint8Array, unknown],
              unknown
            ]
            return [
              bytes.length,
              bytes.every((byte, index) => byte === index % 251),
              metadata,
              after
            ]
          })
        ).toEqual([size, true, {size}, 'after'])
      }
    })

    test('delivers sent messages before closing both sides', async () => {
      await connect(caller, receiver)
      const code = await caller.run(async ({connection}) => {
        for (let index = 0; index < 50; index++) {
          void connection.send(new Uint8Array(60_000).fill(index))
        }

        connection.close()
        return connection.send('late').catch(error => error.code)
      })
      expect(code).toBe('closed')

      for (const client of [caller, receiver]) {
        await expect.poll(() => getCloses(client)).toEqual(['no error'])
      }

      expect(
        await receiver.run(({received}) =>
          received.map(bytes => (bytes as Uint8Array)[0])
        )
      ).toEqual(Array.from({length: 50}, (_, index) => index))

      for (const client of [caller, receiver]) {
        expect(
          await client.run(
            ({connection}) => connection.peerConnection.connectionState
          )
        ).toBe('closed')
      }
    })

    test('closes from the receiving side and from both at once', async () => {
      await connect(caller, receiver)
      await receiver.run(({connection}) => connection.close())
      await expect.poll(() => getCloses(caller)).toEqual(['no error'])
      await expect.poll(() => getCloses(receiver)).toEqual(['no error'])

      await connect(caller, receiver)
      await Promise.all(
        [caller, receiver].map(client =>
          client.run(({connection}) => connection.close())
        )
      )

      for (const client of [caller, receiver]) {
        await expect
          .poll(() => getCloses(client))
          .toEqual(['no error', 'no error'])
      }
    })

    test('lists open connections, with metadata that can be changed', async () => {
      const count = (client: Client): Promise<number> =>
        client.run(({peer}) => peer.connections.length)

      expect(await count(receiver)).toBe(0)
      await connect(caller, receiver)
      await connect(caller, receiver)

      for (const client of [caller, receiver]) {
        expect(
          await client.run(({peer, connection}) => [
            peer.connections.length,
            peer.connections[1] === connection
          ])
        ).toEqual([2, true])
      }

      const [stored, left] = await receiver.run(({peer, connection}) => {
        connection.metadata = {score: 1}
        const stored = peer.connections[1]?.metadata

        for (const connection of peer.connections) {
          connection.close()
        }

        return [stored, peer.connections.length]
      })
      expect(stored).toEqual({score: 1})
      expect(left).toBe(0)
      expect(await caller.run(({connection}) => connection.metadata)).toBe(
        undefined
      )
      await expect.poll(() => count(caller)).toBe(0)
      expect(await receiver.run(({peer}) => peer.status)).toBe('online')
    })

    test('closing a peer closes its connections', async () => {
      await connect(caller, receiver)
      const status = await receiver.run(({peer}) => {
        peer.close()
        return peer.status
      })
      expect(status).toBe('closed')
      await expect.poll(() => getCloses(caller)).toEqual(['no error'])
      await expect.poll(() => getCloses(receiver)).toEqual(['no error'])
    })

    test('reports a declined request', async () => {
      await receiver.run(({peer}) => {
        peer.onConnect(request => request.reject())
      })
      const code = await caller.run(
        ({peer}, peerId) => peer.connect(peerId).catch(error => error.code),
        await getPeerId(receiver)
      )
      expect(code).toBe('rejected')
    })

    test('tells the receiver when the caller gives up', async () => {
      await receiver.run(context => {
        context.peer.onConnect(request => {
          context.request = request
          request.signal.addEventListener('abort', () =>
            context.events.push('aborted')
          )
        })
      })
      const reason = await caller.run(
        async ({peer}, peerId) => {
          const controller = new AbortController()
          setTimeout(() => controller.abort('changed my mind'), 500)
          return peer
            .connect(peerId, {signal: controller.signal})
            .catch(error => error)
        },
        await getPeerId(receiver)
      )
      expect(reason).toBe('changed my mind')
      await expect
        .poll(() => receiver.run(({events}) => events))
        .toEqual(['aborted'])
      expect(
        await receiver.run(({request}) =>
          request.accept().catch(error => error.code)
        )
      ).toBe('closed')
    })

    test('limits unreliable messages to one frame', async () => {
      await connect(caller, receiver, {reliable: false})

      for (const client of [caller, receiver]) {
        expect(
          await client.run(async ({connection}) => {
            await connection.send(new Uint8Array(64 * 1024 - 1))
            await connection.send('small')
            return connection
              .send(new Uint8Array(64 * 1024))
              .catch(error => error.code)
          })
        ).toBe('message-too-big')
      }

      for (const client of [caller, receiver]) {
        await expect
          .poll(() => client.run(({received}) => received.at(-1)))
          .toBe('small')
      }
    })
  })
}
