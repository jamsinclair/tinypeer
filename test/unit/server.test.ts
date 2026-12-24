import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createServer} from 'node:http'
import {
  connect,
  createServer as createTcpServer,
  type AddressInfo,
  type Socket
} from 'node:net'
import {test, type TestContext} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {RTCPeerConnection} from 'werift'
import {
  createPeer,
  type Peer,
  type PeerOptions,
  type PeerStatus
} from '../../src/index.ts'
import {startPeerServer} from '../servers.ts'

const webSocketGuid = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

const startPeer = async (
  t: TestContext,
  options: PeerOptions
): Promise<Peer> => {
  const peer = await createPeer({
    rtcPolyfill: RTCPeerConnection,
    rtcConfig: {iceServers: []},
    ...options
  })
  t.after(() => peer.close())
  return peer
}

const startServer = async (
  t: TestContext,
  options?: Parameters<typeof startPeerServer>[0]
) => {
  const server = await startPeerServer(options)
  t.after(server.close)
  return server
}

const waitForStatus = (peer: Peer, wanted: PeerStatus): Promise<void> =>
  new Promise(resolve => {
    const stop = peer.onStatusChange(status => {
      if (status === wanted) {
        stop()
        resolve()
      }
    })
  })

const answerRequests = (peer: Peer): void => {
  peer.onConnect(request => request.accept())
}

test('options reach the server', async t => {
  const {url} = await startServer(t, {path: '/some/path', key: 'a b/c'})
  const peer = await startPeer(t, {
    server: `${url}/some/path`,
    key: 'a b/c',
    id: 'chosen id'
  })
  assert.equal(peer.id, 'chosen id')
  assert.equal(peer.status, 'online')

  const other = await startPeer(t, {
    server: new URL(`${url}/some/path/`),
    key: 'a b/c'
  })
  answerRequests(peer)
  const connection = await other.connect('chosen id')
  assert.equal(connection.peerId, 'chosen id')
})

test('closing a peer releases its ID', async t => {
  const {url: server} = await startServer(t)
  const first = await startPeer(t, {server, id: 'reused'})
  first.close()
  first.close()
  assert.equal(first.status, 'closed')
  await delay(100)
  await startPeer(t, {server, id: 'reused'})
})

test('a full server is reported with its reason', async t => {
  const {url: server} = await startServer(t, {concurrent_limit: 0})
  await assert.rejects(startPeer(t, {server}), {
    name: 'PeerError',
    code: 'server-error',
    message: 'Server has reached its concurrent user limit'
  })
})

/** Accepts one WebSocket and sends it a single text frame. */
const startOneMessageServer = async (t: TestContext, message: string) => {
  const server = createServer().on('upgrade', (request, socket) => {
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}${webSocketGuid}`)
      .digest('base64')
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    )
    // A text frame. Its length fits in one byte.
    socket.write(Buffer.from([0x81, message.length]))
    socket.write(message)
    t.after(() => socket.destroy())
  })
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => server.close())
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

test('a server can say that it is full with a code', async t => {
  const server = await startOneMessageServer(
    t,
    JSON.stringify({
      type: 'ERROR',
      payload: {code: 'server-full', msg: 'Come back later'}
    })
  )
  await assert.rejects(startPeer(t, {server}), {
    code: 'server-full',
    message: 'Come back later'
  })
})

test('a malformed message from the server is an error', async t => {
  const server = await startOneMessageServer(t, 'not JSON')
  await assert.rejects(startPeer(t, {server}), {
    code: 'server-error',
    message: 'The server sent a malformed message'
  })
})

test('a wrong address is reported', async t => {
  const web = createServer((_, response) => response.writeHead(404).end())
  await new Promise<void>(resolve => {
    web.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => web.close())
  const server = `http://127.0.0.1:${(web.address() as AddressInfo).port}`
  await assert.rejects(startPeer(t, {server}), {code: 'server-unavailable'})
  await assert.rejects(startPeer(t, {server: 'nonsense'}), TypeError)
})

test('a server that never answers is unavailable', async t => {
  const silent = createTcpServer(() => {})
  await new Promise<void>(resolve => {
    silent.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => silent.close())
  t.mock.timers.enable({apis: ['setTimeout']})
  const {port} = silent.address() as AddressInfo
  const starting = startPeer(t, {server: `http://127.0.0.1:${port}`, id: 'a'})
  const rejected = assert.rejects(starting, {code: 'server-unavailable'})
  t.mock.timers.tick(15_000)
  await rejected
})

test('WebRTC must be available', async () => {
  await assert.rejects(createPeer(), TypeError)
})

test('starting can be retried once the server is up', async t => {
  const signaling = await startPeerServer()
  await signaling.close()
  const options = {server: signaling.url, id: '1'}
  await assert.rejects(startPeer(t, options), {code: 'server-unavailable'})
  await startServer(t, {port: signaling.port})
  const peer = await startPeer(t, options)
  assert.equal(peer.id, '1')
  peer.close()
  assert.equal(peer.status, 'closed')
})

/** Can cut clients off without the server noticing, as a lost network does. */
const startProxy = async (t: TestContext, port: number) => {
  const clients = new Set<Socket>()
  const servers = new Set<Socket>()
  const proxy = createTcpServer({allowHalfOpen: true}, client => {
    const server = connect({port, host: '127.0.0.1', allowHalfOpen: true})
    clients.add(client)
    servers.add(server)
    client.on('error', () => {})
    server.on('error', () => {})
    client.on('data', data => server.write(data))
    server.on('data', data => client.destroyed || client.write(data))
  })
  await new Promise<void>(resolve => {
    proxy.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => {
    proxy.close()
    ;[...clients, ...servers].forEach(socket => socket.destroy())
  })

  return {
    url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    /** Loses everything sent from now on, without closing anything. */
    silenceClients: () =>
      clients.forEach(client => client.removeAllListeners('data').resume()),
    cutClients: () => clients.forEach(client => client.destroy()),
    cutServers: () => servers.forEach(server => server.destroy())
  }
}

test('comes back while the server still holds the old socket', async t => {
  const signaling = await startServer(t)
  const proxy = await startProxy(t, signaling.port)
  const peer = await startPeer(t, {server: proxy.url})
  const other = await startPeer(t, {server: signaling.url})
  answerRequests(peer)

  // PeerServer stays silent here instead of sending OPEN.
  const offline = waitForStatus(peer, 'offline')
  proxy.cutClients()
  await offline
  await waitForStatus(peer, 'online')
  await other.connect(peer.id)
})

test('keeps retrying, and reports when its ID was taken meanwhile', async t => {
  const signaling = await startServer(t)
  const peer = await startPeer(t, {server: signaling.url, id: 'wanted'})
  const events: string[] = []
  peer.onStatusChange((status, error) =>
    events.push(`${status} ${error?.code}`)
  )

  const offline = waitForStatus(peer, 'offline')
  await signaling.close()
  await offline
  const restarted = await startPeerServer({port: signaling.port})
  t.after(restarted.close)
  const thief = await startPeer(t, {server: restarted.url, id: 'wanted'})
  await waitForStatus(peer, 'offline')
  thief.close()
  await waitForStatus(peer, 'online')
  assert.deepEqual(events, [
    'offline server-unavailable',
    'offline unavailable-id',
    'online undefined'
  ])
})

test('requests cancelled while offline are never sent', async t => {
  const signaling = await startServer(t)
  const caller = await startPeer(t, {server: signaling.url})
  const receiver = await startPeer(t, {server: signaling.url})
  const requests: unknown[] = []
  receiver.onConnect(request => {
    requests.push(request.metadata)
    return request.accept()
  })

  const offline = waitForStatus(caller, 'offline')
  const receiverOffline = waitForStatus(receiver, 'offline')
  await signaling.close()
  await Promise.all([offline, receiverOffline])
  await assert.rejects(
    caller.connect(receiver.id, {
      metadata: 'cancelled',
      signal: AbortSignal.timeout(200)
    }),
    {name: 'TimeoutError'}
  )
  const connecting = caller.connect(receiver.id, {metadata: 'kept'})
  const bothOnline = Promise.all([
    waitForStatus(caller, 'online'),
    waitForStatus(receiver, 'online')
  ])
  const restarted = await startPeerServer({port: signaling.port})
  t.after(restarted.close)
  await bothOnline
  await connecting
  assert.deepEqual(requests, ['kept'])
})

test('a request sent into a dead socket is sent again', async t => {
  const signaling = await startServer(t)
  const proxy = await startProxy(t, signaling.port)
  const caller = await startPeer(t, {server: proxy.url})
  const receiver = await startPeer(t, {server: signaling.url})
  const requests: unknown[] = []
  receiver.onConnect(request => {
    requests.push(request.metadata)
    return request.accept()
  })
  proxy.silenceClients()
  await caller.connect(receiver.id, {
    metadata: 'once',
    signal: AbortSignal.timeout(10_000)
  })
  assert.deepEqual(requests, ['once'])
})

test('an answer sent into a dead socket is sent again', async t => {
  const signaling = await startServer(t)
  const proxy = await startProxy(t, signaling.port)
  const caller = await startPeer(t, {server: signaling.url})
  const receiver = await startPeer(t, {server: proxy.url})
  let accepting: Promise<unknown> | undefined
  receiver.onConnect(request => {
    proxy.silenceClients()
    accepting = request.accept()
  })
  await caller.connect(receiver.id, {signal: AbortSignal.timeout(15_000)})
  await accepting
})

/** Leaves the ID registered to a socket that the server still thinks is open. */
const leaveIdHeldByOldSocket = async (
  t: TestContext,
  options: {id: string; token?: string}
) => {
  const signaling = await startServer(t)
  const proxy = await startProxy(t, signaling.port)
  const first = await startPeer(t, {server: proxy.url, ...options})
  const offline = waitForStatus(first, 'offline')
  proxy.cutClients()
  await offline
  first.close()
  return signaling
}

test(
  'takes back its ID with the same token while the server holds the old socket',
  {timeout: 10_000},
  async t => {
    const signaling = await leaveIdHeldByOldSocket(t, {
      id: 'taken-back',
      token: 'secret-token'
    })
    const second = await startPeer(t, {
      server: signaling.url,
      id: 'taken-back',
      token: 'secret-token'
    })
    answerRequests(second)
    const other = await startPeer(t, {server: signaling.url})
    await other.connect(second.id)
  }
)

test('another token is refused while the server holds the old socket', async t => {
  const signaling = await leaveIdHeldByOldSocket(t, {
    id: 'still-held',
    token: 'secret-token'
  })
  await assert.rejects(
    startPeer(t, {server: signaling.url, id: 'still-held', token: 'other'}),
    {code: 'unavailable-id'}
  )
})

test('peer.token is the token passed, or a random one', async t => {
  const {url: server} = await startServer(t)
  const given = await startPeer(t, {server, token: 'chosen-token'})
  assert.equal(given.token, 'chosen-token')
  const first = await startPeer(t, {server})
  const second = await startPeer(t, {server})
  assert.ok(first.token.length > 0)
  assert.notEqual(first.token, second.token)
})
