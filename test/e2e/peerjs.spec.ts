import type {Peer as PeerJs} from 'peerjs'
import {connect, expect, getPeerId, test, type Client} from './clients.ts'

type PeerJsWindow = {
  peerjs: {Peer: typeof PeerJs}
  other: PeerJs
  otherEvents: string[]
}

const startPeerJs = async (client: Client, port: number): Promise<string> => {
  await client.page.addScriptTag({url: '/node_modules/peerjs/dist/peerjs.js'})
  return client.page.evaluate(port => {
    const page = window as unknown as PeerJsWindow
    page.otherEvents = []
    page.other = new page.peerjs.Peer({
      host: '127.0.0.1',
      port,
      config: {iceServers: []}
    })
    page.other.on('connection', () => page.otherEvents.push('connection'))
    page.other.on('call', () => page.otherEvents.push('call'))
    return new Promise<string>(resolve => {
      page.other.on('open', resolve)
    })
  }, port)
}

for (const name of ['chromium', 'firefox'] as const) {
  test.describe(name, () => {
    test('ignores offers from peerjs clients', async ({
      createClient,
      signaling
    }) => {
      const receiver = await createClient(name, {
        beforeLoad: page =>
          page.addInitScript(() => {
            const page = window as unknown as {created: number}
            page.created = 0
            window.RTCPeerConnection = class extends RTCPeerConnection {
              constructor(config?: RTCConfiguration) {
                super(config)
                page.created++
              }
            }
          })
      })
      const caller = await createClient(name, {hasPeer: false})
      await startPeerJs(caller, signaling.port)
      await receiver.run(({peer, events}) => {
        peer.onConnect(() => events.push('connect'))
        peer.onCall(() => events.push('call'))
      })

      const isOpen = await caller.page.evaluate(
        async peerId => {
          const {other} = window as unknown as PeerJsWindow
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: true
          })
          const connections = [
            ...['binary', 'binary-utf8', 'json', 'raw'].map(serialization =>
              other.connect(peerId, {serialization})
            ),
            other.call(peerId, stream)
          ]
          await new Promise(resolve => {
            setTimeout(resolve, 2_000)
          })
          return connections.map(({open}) => open)
        },
        await getPeerId(receiver)
      )

      expect(isOpen).toEqual([false, false, false, false, false])
      expect(await receiver.run(({events}) => events)).toEqual([])
      expect(
        await receiver.page.evaluate(
          () => (window as unknown as {created: number}).created
        )
      ).toBe(0)

      // The receiver still works.
      await connect(await createClient(name), receiver)
    })

    test('is not answered by peerjs clients', async ({
      createClient,
      signaling
    }) => {
      const caller = await createClient(name)
      const receiver = await createClient(name, {hasPeer: false})
      const peerId = await startPeerJs(receiver, signaling.port)

      for (const method of ['connect', 'call'] as const) {
        expect(
          await caller.run(
            async ({peer}, [method, peerId]) => {
              const signal = AbortSignal.timeout(2_000)
              const attempt =
                method === 'connect'
                  ? peer.connect(peerId, {signal})
                  : peer.call(peerId, undefined, {signal})
              return attempt.catch(error => error.name)
            },
            [method, peerId] as const
          )
        ).toBe('TimeoutError')
      }

      expect(
        await receiver.page.evaluate(
          () => (window as unknown as PeerJsWindow).otherEvents
        )
      ).toEqual([])
      expect(
        await receiver.page.evaluate(
          () => (window as unknown as PeerJsWindow).other.open
        )
      ).toBe(true)
    })
  })
}
