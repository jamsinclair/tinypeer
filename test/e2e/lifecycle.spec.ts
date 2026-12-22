import {startPeerServer} from '../servers.ts'
import {
  connect,
  expect,
  getCloses,
  getPeerId,
  test,
  type Client
} from './clients.ts'

const recordStatus = (client: Client): Promise<void> =>
  client.run(({peer, events}) => {
    peer.onStatusChange((status, error) =>
      events.push(error ? [status, error.code] : [status])
    )
  })

const getEvents = (client: Client) => client.run(({events}) => events)

const createPeerCode = (client: Client, options: object) =>
  client.run(
    (context, options) =>
      context.createPeer({...context.options, ...options}).then(
        () => 'created',
        error => error.code
      ),
    options
  )

for (const name of ['chromium', 'firefox'] as const) {
  test.describe(name, () => {
    // PeerJS e2e/peer: "should emit an error, when the ID is already taken"
    test('rejects every attempt to take an ID in use', async ({
      createClient
    }) => {
      const client = await createClient(name)
      const id = await getPeerId(client)
      const codes = await Promise.all(
        Array.from({length: 10}, () => createPeerCode(client, {id}))
      )
      expect(codes).toEqual(Array.from({length: 10}, () => 'unavailable-id'))
      expect(await client.run(({peer}) => peer.status)).toBe('online')
    })

    // PeerJS e2e/peer: "should emit an error, when the server is unavailable"
    test('reports an unavailable server', async ({createClient}) => {
      const client = await createClient(name, {hasPeer: false})
      const server = 'http://127.0.0.1:1'
      expect(await createPeerCode(client, {server})).toBe('server-unavailable')
      expect(await createPeerCode(client, {server, id: 'someone'})).toBe(
        'server-unavailable'
      )
    })

    test('reports a server that refuses us', async ({createClient}) => {
      const client = await createClient(name, {hasPeer: false})
      expect(await createPeerCode(client, {key: 'wrong'})).toBe('server-error')
    })

    test('reports a peer that is not online', async ({createClient}) => {
      const client = await createClient(name)
      expect(
        await client.run(({peer}) =>
          peer.connect('nobody').catch(error => error.code)
        )
      ).toBe('peer-unavailable')
    })

    // PeerJS e2e/peer: "should emit an error, when it got disconnected from the
    // server", and the reconnect cases of __test__/peer.spec.ts
    test('survives losing the server and comes back with the same ID', async ({
      createClient,
      signaling
    }) => {
      const caller = await createClient(name)
      const receiver = await createClient(name)
      await connect(caller, receiver)
      await recordStatus(caller)
      const callerId = await getPeerId(caller)
      const receiverId = await getPeerId(receiver)

      await signaling.close()
      await expect
        .poll(() => getEvents(caller))
        .toEqual([['offline', 'server-unavailable']])
      await caller.run(({connection}) => connection.send('still here'))
      await expect
        .poll(() => receiver.run(({received}) => received))
        .toEqual(['still here'])

      // Started while offline, so it has to wait for the server.
      await receiver.run(({peer, received}) => {
        peer.onConnect(async request => {
          received.push(request.peerId)
          await request.accept()
        })
      })
      const connecting = caller.run(async ({peer}, peerId) => {
        await peer.connect(peerId)
        return 'connected'
      }, receiverId)
      await expect
        .poll(() => receiver.run(({peer}) => peer.status))
        .toBe('offline')

      const restarted = await startPeerServer({port: signaling.port})

      try {
        expect(await connecting).toBe('connected')
        expect(await getEvents(caller)).toEqual([
          ['offline', 'server-unavailable'],
          ['online']
        ])
        expect(await getPeerId(caller)).toBe(callerId)
        expect(await receiver.run(({received}) => received)).toEqual([
          'still here',
          callerId
        ])
        expect(await getCloses(caller)).toEqual([])

        // PeerJS: disconnected and destroyed after destroy().
        await caller.run(({peer}) => peer.close())
        expect((await getEvents(caller)).at(-1)).toEqual(['closed'])
        expect(
          await caller.run(
            ({peer}, peerId) => peer.connect(peerId).catch(error => error.code),
            receiverId
          )
        ).toBe('closed')
      } finally {
        await restarted.close()
      }
    })

    test('returns promptly when the browser comes online', async ({
      createClient,
      signaling
    }) => {
      let attempts = 0
      let closed = 0
      const client = await createClient(name, {
        beforeLoad: async page => {
          await page.clock.install()
          page.on('websocket', socket => {
            attempts++
            socket.on('close', () => closed++)
          })
        }
      })
      const id = await getPeerId(client)
      await recordStatus(client)
      await signaling.close()
      await expect
        .poll(() => getEvents(client))
        .toEqual([['offline', 'server-unavailable']])

      // Afterwards, the next retry is at least 8 seconds away.
      while (attempts < 7) {
        const previous = attempts
        await client.page.clock.fastForward(30_000)
        await expect.poll(() => attempts).toBeGreaterThan(previous)
        // Coming online is ignored during an attempt, so let it fail first.
        await expect.poll(() => closed).toBe(attempts)
        await client.page.waitForTimeout(200)
      }

      const restarted = await startPeerServer({port: signaling.port})

      try {
        await client.page.evaluate(() =>
          window.dispatchEvent(new Event('online'))
        )
        await expect
          .poll(() => getEvents(client), {timeout: 4_000})
          .toEqual([['offline', 'server-unavailable'], ['online']])
        expect(await getPeerId(client)).toBe(id)
        expect(attempts).toBe(8)
      } finally {
        await restarted.close()
      }
    })

    test('notices a server that goes silent, but keeps one that answers', async ({
      createClient
    }) => {
      const client = await createClient(name, {
        beforeLoad: page => page.clock.install()
      })
      await recordStatus(client)

      for (let round = 0; round < 4; round++) {
        await client.page.clock.fastForward(25_000)
        // Lets the server's answer arrive.
        await client.page.waitForTimeout(100)
      }

      expect(await getEvents(client)).toEqual([])

      await client.page.evaluate(() => {
        const {send} = WebSocket.prototype
        const sockets = new Set<WebSocket>()
        WebSocket.prototype.send = function (data: string) {
          sockets.add(this)
          const [silenced] = sockets

          if (this !== silenced) {
            send.call(this, data)
          }
        }
      })
      await client.page.clock.fastForward(25_000)
      expect(await getEvents(client)).toEqual([])
      await client.page.clock.fastForward(5_000)
      await expect
        .poll(() => getEvents(client))
        .toEqual([['offline', 'server-unavailable'], ['online']])
    })

    test('gives up on an unanswered request after a minute', async ({
      createClient
    }) => {
      const caller = await createClient(name, {
        beforeLoad: page => page.clock.install()
      })
      const receiver = await createClient(name)
      await receiver.run(({peer, events}) => {
        peer.onConnect(request => {
          events.push('requested')
          request.signal.addEventListener('abort', () => events.push('aborted'))
        })
      })
      const code = caller.run(
        ({peer}, peerId) => peer.connect(peerId).catch(error => error.code),
        await getPeerId(receiver)
      )
      await expect.poll(() => getEvents(receiver)).toEqual(['requested'])
      await caller.page.clock.fastForward(59_000)
      expect(await getEvents(receiver)).toEqual(['requested'])
      await caller.page.clock.fastForward(1_000)
      expect(await code).toBe('timeout')
      await expect
        .poll(() => getEvents(receiver))
        .toEqual(['requested', 'aborted'])
    })

    test('refuses an offer it cannot use', async ({
      createClient,
      signaling
    }) => {
      const client = await createClient(name)
      await client.run(({peer, events}) => {
        peer.onConnect(() => events.push('requested'))
        peer.onCall(() => events.push('requested'))
      })
      const answer = await client.run(
        ({peer}, url) =>
          new Promise<unknown>(resolve => {
            const socket = new WebSocket(
              `${url.replace('http', 'ws')}/peerjs?key=peerjs&token=t&id=raw`
            )
            socket.onmessage = ({data}) => {
              const {type, payload} = JSON.parse(data as string)

              if (type !== 'OPEN') {
                resolve(payload)
                return
              }

              socket.send(
                JSON.stringify({
                  type: 'OFFER',
                  dst: peer.id,
                  payload: {
                    connectionId: 'broken',
                    serialization: 'tinypeer/1',
                    sdp: {type: 'offer', sdp: 'nonsense'}
                  }
                })
              )
            }
          }),
        signaling.url
      )
      expect(answer).toMatchObject({connectionId: 'broken', close: 'rejected'})
      expect(await getEvents(client)).toEqual([])
    })

    test('waits for the buffer to drain when sending', async ({
      createClient
    }) => {
      const caller = await createClient(name)
      const receiver = await createClient(name)
      await connect(caller, receiver)
      const highest = await caller.run(async ({connection}) => {
        let highest = 0
        const {send} = RTCDataChannel.prototype
        RTCDataChannel.prototype.send = function (data: never) {
          send.call(this, data)
          highest = Math.max(highest, this.bufferedAmount)
        }
        await connection.send(new Uint8Array(20_000_000))
        return highest
      })
      expect(highest).toBeGreaterThan(64 * 1024)
      expect(highest).toBeLessThan(2 * 1024 * 1024)
      await expect
        .poll(() =>
          receiver.run(({received}) => (received[0] as Uint8Array)?.length)
        )
        .toBe(20_000_000)
    })

    test('closes a connection that sends malformed messages', async ({
      createClient
    }) => {
      const caller = await createClient(name)
      const receiver = await createClient(name)
      await connect(caller, receiver)
      await receiver.run(({connection}) => {
        // Sends something that no tinypeer client would.
        const {send} = RTCDataChannel.prototype
        RTCDataChannel.prototype.send = function () {
          send.call(this, new Uint8Array([0x7f]))
        }
        return connection.send('replaced')
      })
      await expect.poll(() => getCloses(caller)).toEqual(['connection-failed'])
    })
  })
}

for (const [leaverName, otherName] of [
  ['chromium', 'firefox'],
  ['firefox', 'chromium'],
  ['chromium', 'chromium'],
  ['firefox', 'firefox'],
  ['chromium', 'node']
] as const) {
  for (const way of ['navigates away', 'closes the tab']) {
    test(`${otherName} notices when ${leaverName} ${way}`, async ({
      createClient
    }) => {
      const leaver = await createClient(leaverName)
      const other = await createClient(otherName)
      await connect(leaver, other)
      await (way === 'navigates away'
        ? leaver.page.goto('about:blank')
        : leaver.page.close())
      await expect
        .poll(() => getCloses(other), {timeout: 5_000})
        .toEqual(['no error'])
    })
  }
}

// Browsers take up to 30 seconds to notice a lost connection, so the next two
// tests each run in one browser only: the faster one.
test('reports a connection lost to a crash', async ({createClient}) => {
  test.setTimeout(90_000)
  const crasher = await createClient('chromium')
  const other = await createClient('chromium')
  await connect(crasher, other)
  // The navigation never finishes, as the page is gone.
  void crasher.page.goto('chrome://crash').catch(() => {})
  await expect
    .poll(() => getCloses(other), {timeout: 75_000})
    .toEqual(['connection-failed'])
})

test('reports when no route to the peer exists', async ({createClient}) => {
  test.setTimeout(60_000)
  const caller = await createClient('firefox', {hasPeer: false})
  const receiver = await createClient('firefox')
  await caller.run(async context => {
    context.peer = await context.createPeer({
      ...context.options,
      // Relays only, but without any: there is nothing to connect with.
      rtcConfig: {iceServers: [], iceTransportPolicy: 'relay'}
    })
  })
  await receiver.run(({peer, events}) => {
    peer.onConnect(request =>
      request.accept().catch(error => events.push(error.code))
    )
  })
  // Hides the receiver's addresses, which the caller could reach directly.
  await receiver.page.evaluate(() => {
    const {send} = WebSocket.prototype
    WebSocket.prototype.send = function (data: string) {
      if (!data.includes('candidate:')) {
        send.call(this, data)
      }
    }
  })
  expect(
    await caller.run(
      ({peer}, peerId) => peer.connect(peerId).catch(error => error.code),
      await getPeerId(receiver)
    )
  ).toBe('connection-failed')
  await expect.poll(() => getEvents(receiver)).toEqual(['connection-failed'])
})
