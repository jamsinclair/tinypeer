import assert from 'node:assert/strict'
import {test, type TestContext} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {RTCPeerConnection} from 'werift'
import {createPeer, type Peer} from '../../src/index.ts'
import {startPeerServer} from '../servers.ts'

type SignalingMessage = {
  type: string
  src?: string
  dst?: string
  payload?: Record<string, unknown>
}

/** Speaks to the server directly, so that it can break the rules. */
const startRawClient = async (t: TestContext, url: string, id: string) => {
  const socket = new WebSocket(
    `${url.replace('http', 'ws')}/peerjs?key=peerjs&token=t&id=${id}`
  )
  const received: SignalingMessage[] = []
  socket.onmessage = ({data}) => {
    received.push(JSON.parse(data as string) as SignalingMessage)
  }
  t.after(() => socket.close())
  await new Promise(resolve => {
    socket.onopen = resolve
  })
  return {
    received,
    send: (message: SignalingMessage) => socket.send(JSON.stringify(message))
  }
}

const setUp = async (t: TestContext, names: string[]) => {
  const server = await startPeerServer()
  t.after(server.close)
  const peers: Peer[] = []

  for (const id of names) {
    const peer = await createPeer({
      id,
      server: server.url,
      rtcPolyfill: RTCPeerConnection,
      rtcConfig: {iceServers: []}
    })
    t.after(() => peer.close())
    peers.push(peer)
  }

  return {
    peers: peers as [Peer, Peer],
    mallory: await startRawClient(t, server.url, 'mallory')
  }
}

test('malformed signaling is harmless', async t => {
  const {
    peers: [alice, bob],
    mallory
  } = await setUp(t, ['alice', 'bob'])
  const requests: string[] = []
  alice.onConnect(request => {
    requests.push(request.peerId)
    return request.accept()
  })

  const ours = {serialization: 'tinypeer/1', type: 'data'}

  for (const payload of [
    undefined,
    {},
    ours,
    {...ours, connectionId: 7},
    {...ours, connectionId: 'no-sdp'},
    {...ours, connectionId: 'empty-sdp', sdp: {}},
    {...ours, connectionId: 'wrong-type', sdp: {type: 'answer', sdp: 'v=0'}},
    {connectionId: 'peerjs', type: 'data', serialization: 'binary', sdp: {}},
    {connectionId: 'peerjs-call', type: 'media', sdp: {}}
  ]) {
    for (const type of ['OFFER', 'ANSWER', 'CANDIDATE', 'LEAVE', 'EXPIRE']) {
      mallory.send({type, dst: 'alice', ...(payload && {payload})})
    }
  }

  await delay(300)
  assert.deepEqual(requests, [])
  assert.equal(alice.status, 'online')

  // Only the broken tinypeer offers are answered, with a refusal.
  assert.deepEqual(
    new Set(
      mallory.received
        .filter(({type}) => type !== 'OPEN')
        .map(
          ({type, payload}) => `${type} ${String(payload?.['connectionId'])}`
        )
    ),
    new Set(['CANDIDATE no-sdp', 'CANDIDATE empty-sdp', 'CANDIDATE wrong-type'])
  )

  await bob.connect('alice')
  assert.deepEqual(requests, ['bob'])
})

test('another peer cannot interfere with a request', async t => {
  const {
    peers: [alice, bob],
    mallory
  } = await setUp(t, ['alice', 'bob'])
  // Lets the test see the connection ID, which Mallory could not.
  let connectionId = ''
  const {send} = WebSocket.prototype
  t.mock.method(
    WebSocket.prototype,
    'send',
    function (this: WebSocket, data: string) {
      const {type, payload} = JSON.parse(data) as SignalingMessage

      if (type === 'OFFER' && payload?.['call'] === false) {
        connectionId = String(payload['connectionId'])
      }

      send.call(this, data)
    }
  )

  const connecting = alice.connect('bob')
  const request = await new Promise<
    Parameters<Parameters<Peer['onConnect']>[0]>[0]
  >(resolve => {
    bob.onConnect(resolve)
  })
  assert.notEqual(connectionId, '')

  for (const dst of ['alice', 'bob']) {
    for (const close of ['rejected', 'cancelled']) {
      mallory.send({
        type: 'CANDIDATE',
        dst,
        payload: {connectionId, close, type: 'data'}
      })
    }

    mallory.send({
      type: 'ANSWER',
      dst,
      payload: {connectionId, type: 'data', sdp: {type: 'answer', sdp: ''}}
    })
    mallory.send({type: 'EXPIRE', dst})
  }

  await delay(200)
  assert.equal(request.signal.aborted, false)
  const accepted = await request.accept()
  await assert.rejects(request.accept(), {code: 'closed'})
  const connection = await connecting
  await connection.send('safe')
  assert.equal(
    await new Promise(resolve => {
      accepted.onMessage(resolve)
    }),
    'safe'
  )
})

test('an expiry fails only unanswered requests to that peer', async t => {
  const {
    peers: [alice, bob],
    mallory
  } = await setUp(t, ['alice', 'bob'])
  bob.onConnect(request => request.accept())
  const connection = await alice.connect('bob')
  const closes: unknown[] = []
  connection.onClose(error => closes.push(error))

  const toMallory = alice.connect('mallory')
  toMallory.catch(() => {})
  const toNobody = alice.connect('nobody')
  await assert.rejects(toNobody, {code: 'peer-unavailable'})
  mallory.send({type: 'EXPIRE', dst: 'alice'})
  await assert.rejects(toMallory, {code: 'peer-unavailable'})
  assert.deepEqual(closes, [])
})

test('arguments are checked', async t => {
  const {
    peers: [alice]
  } = await setUp(t, ['alice'])
  await assert.rejects(alice.connect(''), TypeError)
  await assert.rejects(alice.connect('alice'), TypeError)
  await assert.rejects(
    alice.connect('bob', {metadata: new Uint8Array() as never}),
    TypeError
  )
  await assert.rejects(
    alice.connect('bob', {signal: AbortSignal.abort('early')}),
    reason => reason === 'early'
  )
})
