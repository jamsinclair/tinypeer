import {
  expect,
  getCloses,
  getPeerId,
  record,
  test,
  type Client,
  type ClientName
} from './clients.ts'

const pairs: [caller: ClientName, receiver: ClientName][] = [
  ['chromium', 'chromium'],
  ['firefox', 'firefox'],
  ['chromium', 'firefox'],
  ['firefox', 'chromium']
]

type Kinds = {audio: boolean; video: boolean}

const both: Kinds = {audio: true, video: true}

/** The devices are fake, but the media and its encoding are real. */
const openCamera = (client: Client, kinds: Kinds | undefined): Promise<void> =>
  client.run(async (context, kinds) => {
    if (kinds) {
      context.stream = await navigator.mediaDevices.getUserMedia(kinds)
    }
  }, kinds)

const call = async (
  caller: Client,
  receiver: Client,
  callerKinds: Kinds | undefined,
  receiverKinds: Kinds | undefined
): Promise<void> => {
  await Promise.all([
    openCamera(caller, callerKinds),
    openCamera(receiver, receiverKinds)
  ])
  await receiver.run(context => {
    context.peer.onConnect(() => context.events.push('wrong handler'))
    context.accepted = new Promise(resolve => {
      context.peer.onCall(request => resolve(request.accept(context.stream)))
    })
  })
  await caller.run(
    async (context, peerId) => {
      context.connection = await context.peer.call(peerId, context.stream, {
        metadata: {topic: 'lunch'}
      })
    },
    await getPeerId(receiver)
  )
  await receiver.run(async context => {
    context.connection = await context.accepted
  })
  await Promise.all([record(caller), record(receiver)])
}

const getStreamKinds = (client: Client): Promise<string[] | undefined> =>
  client.run(({connection}) =>
    connection.stream
      ?.getTracks()
      .map(({kind}) => kind)
      .toSorted()
  )

/** The kinds of media that this client has received and decoded. */
const getPlayingKinds = (client: Client): Promise<string[]> =>
  client.run(async ({connection}) => {
    const report = await connection.peerConnection.getStats()
    return [...report.values()]
      .filter(
        stats =>
          stats.type === 'inbound-rtp' &&
          (stats.kind === 'video'
            ? stats.framesDecoded > 0
            : stats.packetsReceived > 0)
      )
      .map(({kind}) => kind as string)
      .toSorted()
  })

for (const [callerName, receiverName] of pairs) {
  test.describe(`${callerName} calls ${receiverName}`, () => {
    let caller: Client
    let receiver: Client

    test.beforeEach(async ({createClient}) => {
      ;[caller, receiver] = await Promise.all([
        createClient(callerName),
        createClient(receiverName)
      ])
    })

    for (const closerName of ['caller', 'receiver']) {
      test(`carries media and messages until the ${closerName} closes`, async () => {
        await call(caller, receiver, both, both)

        for (const client of [caller, receiver]) {
          expect(await getStreamKinds(client)).toEqual(['audio', 'video'])
          await expect
            .poll(() => getPlayingKinds(client))
            .toEqual(['audio', 'video'])
          expect(
            await client.run(({connection}) => connection.metadata)
          ).toEqual({topic: 'lunch'})
          await client.run(({connection}) => connection.send('hi'))
        }

        for (const client of [caller, receiver]) {
          await expect
            .poll(() => client.run(({received}) => received))
            .toEqual(['hi'])
        }

        const closer = closerName === 'caller' ? caller : receiver
        await closer.run(async ({connection}) => {
          void connection.send(new Uint8Array(500_000))
          connection.close()
        })

        for (const client of [caller, receiver]) {
          await expect.poll(() => getCloses(client)).toEqual(['no error'])
          // The camera belongs to the app, so closing must not stop it.
          expect(
            await client.run(({stream}) =>
              stream.getTracks().map(({readyState}) => readyState)
            )
          ).toEqual(['live', 'live'])
        }

        const other = closer === caller ? receiver : caller
        expect(await other.run(({received}) => received.length)).toBe(2)
        expect(await receiver.run(({events}) => events)).toEqual([])
      })
    }

    test('carries media from the caller only', async () => {
      await call(caller, receiver, both, undefined)
      expect(await getStreamKinds(caller)).toBeUndefined()
      expect(await getStreamKinds(receiver)).toEqual(['audio', 'video'])
      await expect
        .poll(() => getPlayingKinds(receiver))
        .toEqual(['audio', 'video'])
    })

    test('carries media from the receiver only', async () => {
      await call(caller, receiver, undefined, both)
      expect(await getStreamKinds(caller)).toEqual(['audio', 'video'])
      expect(await getStreamKinds(receiver)).toBeUndefined()
      await expect
        .poll(() => getPlayingKinds(caller))
        .toEqual(['audio', 'video'])
    })

    test('answers an audio call with video', async () => {
      await call(caller, receiver, {audio: true, video: false}, both)
      expect(await getStreamKinds(caller)).toEqual(['audio', 'video'])
      expect(await getStreamKinds(receiver)).toEqual(['audio'])
      await expect
        .poll(() => getPlayingKinds(caller))
        .toEqual(['audio', 'video'])
      await expect.poll(() => getPlayingKinds(receiver)).toEqual(['audio'])
    })

    test('reports a declined call', async () => {
      await openCamera(caller, both)
      await receiver.run(({peer}) => {
        peer.onCall(request => request.reject())
      })
      expect(
        await caller.run(
          ({peer, stream}, peerId) =>
            peer.call(peerId, stream).catch(error => error.code),
          await getPeerId(receiver)
        )
      ).toBe('rejected')
    })
  })
}

for (const name of ['chromium', 'firefox'] as const) {
  test(`${name} refuses streams it cannot send`, async ({createClient}) => {
    const caller = await createClient(name)
    const receiver = await createClient(name)
    await openCamera(caller, both)
    await receiver.run(({peer, events}) => {
      peer.onConnect(async request => {
        await request
          .accept(new MediaStream())
          .catch(error => events.push(error.name))
        await request.accept()
        events.push('accepted without a stream')
      })
    })

    const errorName = await caller.run(
      async ({peer, stream}, peerId) => {
        await peer.connect(peerId)
        stream.addTrack(stream.getVideoTracks()[0]!.clone())
        return peer.call(peerId, stream).catch(error => error.name)
      },
      await getPeerId(receiver)
    )

    expect(errorName).toBe('TypeError')
    await expect
      .poll(() => receiver.run(({events}) => events))
      .toEqual(['TypeError', 'accepted without a stream'])
  })

  test(`${name} can call Node for messages`, async ({createClient}) => {
    const caller = await createClient(name)
    const receiver = await createClient('node')
    await call(caller, receiver, both, undefined)
    expect(await getStreamKinds(caller)).toBeUndefined()
    expect(await getStreamKinds(receiver)).toBeUndefined()
    await caller.run(({connection}) => connection.send('hi'))
    await expect
      .poll(() => receiver.run(({received}) => received))
      .toEqual(['hi'])
  })
}
