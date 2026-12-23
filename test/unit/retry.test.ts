import assert from 'node:assert/strict'
import {getEventListeners} from 'node:events'
import {test, type TestContext} from 'node:test'
import {createPeer, type Peer, type PeerOptions} from '../../src/index.ts'

type FakeSocket = {
  url: string
  isClosed: boolean
  onmessage: ((event: {data: string}) => void) | null
  onclose: (() => void) | null
}

/** Replaces the window, the network, the clock and the random numbers. */
const startPeer = async (t: TestContext, options: PeerOptions = {}) => {
  const page = Object.assign(new EventTarget(), {hidden: false})
  const sockets: FakeSocket[] = []
  const random = {value: 1}
  const network = {isSilent: false}
  const sent: {type: string; dst?: string}[] = []

  class WebSocket implements FakeSocket {
    url: string
    isClosed = false
    onmessage: FakeSocket['onmessage'] = null
    onclose: FakeSocket['onclose'] = null

    constructor(url: URL) {
      this.url = String(url)
      sockets.push(this)
    }

    /** Relays messages like PeerServer, which never answers heartbeats. */
    send(data: string): void {
      const message = JSON.parse(data) as (typeof sent)[number]
      sent.push(message)

      if (message.dst === 'me' && !network.isSilent) {
        this.onmessage?.({data})
      }
    }

    close(): void {
      this.isClosed = true
    }
  }

  const fakes = {
    WebSocket,
    document: page,
    addEventListener: page.addEventListener.bind(page),
    removeEventListener: page.removeEventListener.bind(page)
  }
  const originals = Object.keys(fakes).map(
    name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
  )
  Object.entries(fakes).forEach(([name, value]) =>
    Object.defineProperty(globalThis, name, {value, configurable: true})
  )
  t.after(() =>
    originals.forEach(([name, original]) => {
      Reflect.deleteProperty(globalThis, name)

      if (original) {
        Object.defineProperty(globalThis, name, original)
      }
    })
  )
  t.mock.timers.enable({apis: ['setTimeout', 'setInterval']})
  t.mock.method(Math, 'random', () => random.value)

  const answer = (): void =>
    sockets.at(-1)!.onmessage!({data: JSON.stringify({type: 'OPEN'})})
  const drop = (): void => sockets.at(-1)!.onclose!()

  const starting = createPeer({id: 'me', rtcPolyfill: class {}, ...options})
  answer()
  const peer: Peer = await starting
  t.after(() => peer.close())

  return {
    peer,
    sockets,
    random,
    network,
    sent,
    answer,
    drop,
    /** In steps, as timers set during a tick count from the end of it. */
    tick: (ms: number): void => {
      for (let leftMs = ms; leftMs > 0; leftMs -= 50) {
        t.mock.timers.tick(Math.min(leftMs, 50))
      }
    },
    show: (hidden: boolean) => {
      page.hidden = hidden
      page.dispatchEvent(new Event('visibilitychange'))
    },
    goOnline: () => page.dispatchEvent(new Event('online')),
    countListeners: () => getEventListeners(page, 'online').length,
    /** Fails the current socket and each retry that follows. */
    failAttempts: (count: number): void => {
      for (let attempt = 0; attempt < count; attempt++) {
        drop()

        if (attempt < count - 1) {
          t.mock.timers.tick(30_000)
        }
      }
    }
  }
}

/** Finds how long the next retry takes, by letting it happen. */
const measureRetryDelay = ({
  sockets,
  tick
}: Awaited<ReturnType<typeof startPeer>>): number => {
  const count = sockets.length
  let elapsedMs = 0

  while (sockets.length === count && elapsedMs < 60_000) {
    tick(50)
    elapsedMs += 50
  }

  return elapsedMs
}

test('coming online leads to a prompt retry with the same ID', async t => {
  const client = await startPeer(t)
  client.failAttempts(6)
  assert.equal(client.sockets.length, 6)
  assert.equal(client.peer.status, 'offline')

  // The scheduled retry is 16 seconds away.
  client.goOnline()
  assert.equal(client.sockets.length, 6)
  client.tick(500)
  assert.equal(client.sockets.length, 7)
  assert.equal(client.sockets[6]!.url, client.sockets[0]!.url)
  client.answer()
  assert.equal(client.peer.status, 'online')

  client.tick(60_000)
  assert.equal(client.sockets.length, 7)
})

test('coming online resets the backoff', async t => {
  const client = await startPeer(t)
  client.failAttempts(6)
  client.goOnline()
  client.tick(500)
  client.drop()
  assert.equal(measureRetryDelay(client), 500)
})

test('clients do not all return at the same instant', async t => {
  const client = await startPeer(t)
  client.failAttempts(6)
  client.random.value = 0.5
  client.goOnline()
  client.tick(249)
  assert.equal(client.sockets.length, 6)
  client.tick(1)
  assert.equal(client.sockets.length, 7)
})

test('several online events open only one socket', async t => {
  const client = await startPeer(t)
  client.failAttempts(6)
  client.goOnline()
  client.tick(300)
  // Must not postpone the retry either.
  client.goOnline()
  client.goOnline()
  client.tick(200)
  assert.equal(client.sockets.length, 7)

  // The attempt is now under way, so it is left alone.
  client.goOnline()
  client.tick(1_000)
  assert.equal(client.sockets.length, 7)
  assert.equal(client.sockets[6]!.isClosed, false)
})

test('coming online leaves a working socket alone', async t => {
  const client = await startPeer(t)
  client.goOnline()
  client.tick(60_000)
  assert.equal(client.sockets.length, 1)
  assert.equal(client.sockets[0]!.isClosed, false)
  assert.equal(client.peer.status, 'online')
})

test('closing cancels retries and leaves no listeners behind', async t => {
  const waiting = await startPeer(t)
  waiting.failAttempts(6)
  assert.equal(waiting.countListeners(), 1)
  waiting.peer.close()
  assert.equal(waiting.countListeners(), 0)
  waiting.goOnline()
  waiting.tick(60_000)
  assert.equal(waiting.sockets.length, 6)
})

test('closing cancels a retry that coming online has started', async t => {
  const client = await startPeer(t)
  client.failAttempts(6)
  client.goOnline()
  client.peer.close()
  assert.equal(client.countListeners(), 0)
  client.tick(60_000)
  assert.equal(client.sockets.length, 6)
})

test('retries are at most 30 seconds apart by default', async t => {
  const client = await startPeer(t)
  client.failAttempts(10)
  assert.equal(measureRetryDelay(client), 30_000)
})

test('maxRetryDelayMs caps the delay before the random factor', async t => {
  const client = await startPeer(t, {maxRetryDelayMs: 2_000})
  client.drop()
  assert.equal(measureRetryDelay(client), 500)
  client.drop()
  assert.equal(measureRetryDelay(client), 1_000)
  client.failAttempts(8)
  assert.equal(measureRetryDelay(client), 2_000)
  client.random.value = 0
  client.drop()
  assert.equal(measureRetryDelay(client), 1_000)
})

test('a server that goes silent is noticed within 30 seconds', async t => {
  const client = await startPeer(t)
  client.tick(50_000)
  client.network.isSilent = true
  client.tick(29_999)
  assert.equal(client.peer.status, 'online')
  client.tick(1)
  assert.equal(client.peer.status, 'offline')
  assert.equal(client.sockets[0]!.isClosed, true)

  client.network.isSilent = false
  client.tick(500)
  assert.equal(client.sockets.length, 2)
  client.answer()
  assert.equal(client.peer.status, 'online')
})

test('a server that answers is kept, and still gets heartbeats', async t => {
  const client = await startPeer(t)
  client.tick(600_000)
  assert.equal(client.sockets.length, 1)
  assert.equal(client.peer.status, 'online')
  // PeerServer drops clients that send none for 90 seconds.
  assert.equal(client.sent.filter(({type}) => type === 'HEARTBEAT').length, 24)
})

test('any message shows that the server is still there', async t => {
  const client = await startPeer(t)
  client.network.isSilent = true

  for (let elapsedMs = 0; elapsedMs < 60_000; elapsedMs += 4_000) {
    client.tick(4_000)
    client.answer()
  }

  assert.equal(client.peer.status, 'online')
})

test('closing cancels the wait for an answer', async t => {
  const client = await startPeer(t)
  client.network.isSilent = true
  client.tick(26_000)
  client.peer.close()
  client.tick(60_000)
  assert.equal(client.peer.status, 'closed')
  assert.equal(client.sockets.length, 1)
})

for (const [name, wake] of [
  ['coming online', client => client.goOnline()],
  ['showing the page', client => client.show(false)]
] as [string, (client: Awaited<ReturnType<typeof startPeer>>) => void][]) {
  test(`${name} finds a dead socket within 5 seconds`, async t => {
    const client = await startPeer(t)
    client.network.isSilent = true
    wake(client)
    client.tick(4_999)
    assert.equal(client.peer.status, 'online')
    client.tick(1)
    assert.equal(client.peer.status, 'offline')
  })

  test(`${name} leads to a prompt retry`, async t => {
    const client = await startPeer(t)
    client.failAttempts(6)
    wake(client)
    client.tick(500)
    assert.equal(client.sockets.length, 7)
  })
}

test('hiding the page does nothing', async t => {
  const client = await startPeer(t)
  client.show(true)
  assert.deepEqual(client.sent, [])
})
