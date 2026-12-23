import assert from 'node:assert/strict'
import {describe, test, type TestContext} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {RTCPeerConnection} from 'werift'
import {createPeer, type Peer, type PeerOptions} from '../../src/index.ts'
import {startPeerServer} from '../servers.ts'

const pastIdleDelayMs = 6_000

const setUp = async (t: TestContext) => {
  const {url: server, close} = await startPeerServer()
  t.after(close)

  const startPeer = async (options: PeerOptions = {}) => {
    const peer = await createPeer({
      server,
      rtcPolyfill: RTCPeerConnection,
      rtcConfig: {iceServers: []},
      ...options
    })
    t.after(() => peer.close())
    const statuses: string[] = []
    peer.onStatusChange(status => statuses.push(status))
    return {peer, statuses}
  }

  const {peer: host, statuses: hostStatuses} = await startPeer()
  host.onConnect(request => request.accept())
  return {startPeer, host, hostStatuses}
}

const isReachable = (from: Peer, to: Peer): Promise<boolean> =>
  from.connect(to.id, {signal: AbortSignal.timeout(8_000)}).then(
    () => true,
    (error: {code?: unknown}) => {
      assert.equal(error.code, 'peer-unavailable')
      return false
    }
  )

void describe('idle peers', {concurrency: true}, () => {
  test('a guest leaves the server, but its host does not', async t => {
    const {startPeer, host, hostStatuses} = await setUp(t)
    const {peer: guest, statuses} = await startPeer()
    const connection = await guest.connect(host.id)
    assert.equal(guest.status, 'online')
    await delay(pastIdleDelayMs)
    assert.deepEqual(statuses, ['idle'])
    assert.deepEqual(hostStatuses, [])
    assert.equal(await isReachable(host, guest), false)

    const received = new Promise(resolve => {
      host.connections[0]!.onMessage(resolve)
    })
    await connection.send('still connected')
    assert.equal(await received, 'still connected')
  })

  test('connecting brings a guest back with the same ID', async t => {
    const {startPeer, host} = await setUp(t)
    const {peer: guest, statuses} = await startPeer()
    const {id} = guest
    const first = await guest.connect(host.id)
    await delay(pastIdleDelayMs)
    first.close()
    const second = await guest.connect(host.id)
    assert.equal(second.peerId, host.id)
    assert.equal(guest.id, id)
    assert.deepEqual(statuses, ['idle', 'online'])
    await delay(pastIdleDelayMs)
    assert.deepEqual(statuses, ['idle', 'online', 'idle'])
  })

  test('adding a handler brings a guest back to stay', async t => {
    const {startPeer, host} = await setUp(t)
    const {peer: guest, statuses} = await startPeer()
    await guest.connect(host.id)
    await delay(pastIdleDelayMs)
    guest.onConnect(request => request.accept())
    await delay(pastIdleDelayMs)
    assert.deepEqual(statuses, ['idle', 'online'])
    assert.equal(await isReachable(host, guest), true)
  })

  test('peers with a chosen ID or stayOnline remain', async t => {
    const {startPeer, host} = await setUp(t)
    const clients = await Promise.all([
      startPeer({id: 'chosen'}),
      startPeer({stayOnline: true}),
      startPeer({id: 'may-leave', stayOnline: false})
    ])
    await Promise.all(clients.map(({peer}) => peer.connect(host.id)))
    await delay(pastIdleDelayMs)
    assert.deepEqual(
      clients.map(({peer}) => peer.status),
      ['online', 'online', 'idle']
    )
  })

  test('a peer without a connection, or still making one, remains', async t => {
    const {startPeer, host} = await setUp(t)
    const {peer: unanswering} = await startPeer()
    const {peer: alone, statuses} = await startPeer()
    const {peer: busy, statuses: busyStatuses} = await startPeer()
    await busy.connect(host.id)
    const pending = new AbortController()
    const connecting = busy.connect(unanswering.id, {signal: pending.signal})
    connecting.catch(() => {})
    await delay(pastIdleDelayMs)
    assert.deepEqual([...statuses, ...busyStatuses], [])
    assert.equal(alone.status, 'online')
    pending.abort()
    await delay(pastIdleDelayMs)
    assert.deepEqual(busyStatuses, ['idle'])
  })

  test('closing an idle peer is final', async t => {
    const {startPeer, host} = await setUp(t)
    const {peer: guest, statuses} = await startPeer()
    await guest.connect(host.id)
    await delay(pastIdleDelayMs)
    guest.close()
    guest.onConnect(() => {})
    await assert.rejects(guest.connect(host.id), {code: 'closed'})
    await delay(500)
    assert.deepEqual(statuses, ['idle', 'closed'])
  })
})
