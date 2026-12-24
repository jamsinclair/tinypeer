import {
  createLink,
  getCallTracks,
  type Connection,
  type Link
} from './connection.ts'
import {createEmitter, type Emitter, type Unsubscribe} from './emitter.ts'
import {closedError, type PeerError, type PeerErrorCode} from './error.ts'
import {
  connectToServer,
  createRandomId,
  type ServerMessage,
  type SignalPayload,
  type SignalType
} from './server.ts'
import {defaultMaxMessageSize, encodeJson, type JsonValue} from './wire.ts'

const protocol = 'tinypeer/1'
// Leaves time for the last ICE candidates, which can improve the route.
const idleDelayMs = 5_000
// Any more are refused straight away, as each one holds an RTCPeerConnection.
const maxRingingRequests = 20
// Offers sent again after a reconnect can arrive this long after the first.
const endedConnectionMemoryMs = 5 * 60_000

const defaultRtcConfig: RTCConfiguration = {
  iceServers: [
    {urls: 'stun:stun.l.google.com:19302'},
    {
      urls: [
        'turn:eu-0.turn.peerjs.com:3478',
        'turn:us-0.turn.peerjs.com:3478'
      ],
      username: 'peerjs',
      credential: 'peerjsp'
    }
  ]
}

export type PeerOptions = {
  /** Default: a random ID. */
  id?: string
  /**
   * Proves that you own the ID, so you can take it back after a refresh or a
   * dropped network. Keep it secret, as anyone with it can take over the ID.
   * Default: a random token, which is lost on refresh.
   */
  token?: string | undefined
  /** Default: https://0.peerjs.com */
  server?: string | URL
  /** Default: peerjs */
  key?: string
  /** Default: the PeerJS STUN and TURN servers. */
  rtcConfig?: RTCConfiguration
  /**
   * Whether to stay reachable once connected, even without an onConnect() or
   * onCall() handler. Default: true if you chose an `id`, otherwise false.
   */
  stayOnline?: boolean
  /** The longest wait between attempts to reach the server. Default: 30_000 */
  maxRetryDelayMs?: number
  /** The largest message to receive, in bytes. Default: 64 MiB */
  maxMessageSize?: number
  /** An RTCPeerConnection class, for Node. */
  rtcPolyfill?: unknown
}

/** Idle peers have left the server on purpose, and return when needed. */
export type PeerStatus = 'online' | 'offline' | 'idle' | 'closed'

export type ConnectOptions = {
  metadata?: JsonValue
  /** Default: true. If false, messages may be lost or arrive out of order. */
  reliable?: boolean
  /** Cancels the attempt. An open connection is not affected. */
  signal?: AbortSignal
}

export type ConnectionRequest = {
  readonly peerId: string
  readonly metadata?: JsonValue | undefined
  /** Aborts if the request ends without a connection. */
  readonly signal: AbortSignal
  accept: (stream?: MediaStream) => Promise<Connection>
  reject: () => void
}

export type Peer = {
  readonly id: string
  /** The token for `id`. Save it to take the ID back after a refresh. */
  readonly token: string
  readonly status: PeerStatus
  /** The connections open right now, as a new array each time. */
  readonly connections: readonly Connection[]
  connect: (peerId: string, options?: ConnectOptions) => Promise<Connection>
  call: (
    peerId: string,
    stream?: MediaStream,
    options?: ConnectOptions
  ) => Promise<Connection>
  onConnect: (handler: (request: ConnectionRequest) => unknown) => Unsubscribe
  onCall: (handler: (request: ConnectionRequest) => unknown) => Unsubscribe
  onStatusChange: (
    handler: (status: PeerStatus, error?: PeerError) => unknown
  ) => Unsubscribe
  close: () => void
}

export const createPeer = async ({
  id: requestedId,
  token = createRandomId(),
  server: url = 'https://0.peerjs.com',
  key = 'peerjs',
  rtcConfig,
  stayOnline = requestedId !== undefined,
  maxRetryDelayMs = 30_000,
  maxMessageSize = defaultMaxMessageSize,
  rtcPolyfill = globalThis.RTCPeerConnection
}: PeerOptions = {}): Promise<Peer> => {
  if (!rtcPolyfill) {
    throw new TypeError('WebRTC is missing. Pass rtcPolyfill')
  }

  const id = requestedId ?? createRandomId()
  const PeerConnection = rtcPolyfill as typeof RTCPeerConnection
  const connectRequests = createEmitter<[request: ConnectionRequest]>()
  const callRequests = createEmitter<[request: ConnectionRequest]>()
  const statusChanges = createEmitter<
    [status: PeerStatus, error?: PeerError | undefined]
  >({
    holdsEvents: false
  })
  const links = new Map<string, Link>()
  /** When each recent connection ended, so that repeated offers are ignored. */
  const endedConnections = new Map<string, number>()
  let status: PeerStatus = 'online'
  let offlineCode: PeerErrorCode | undefined
  let idleTimer: ReturnType<typeof setTimeout> | undefined

  const canGoIdle = (): boolean =>
    !stayOnline &&
    status === 'online' &&
    !connectRequests.hasHandlers() &&
    !callRequests.hasHandlers() &&
    links.size > 0 &&
    [...links.values()].every(link => link.connection)

  /** Call after any change to what canGoIdle() depends on. */
  const updateIdleTimer = (): void => {
    clearTimeout(idleTimer)

    if (canGoIdle()) {
      idleTimer = setTimeout(() => {
        server.pause()
        setStatus('idle')
      }, idleDelayMs)
    }
  }

  const listen =
    (requests: Emitter<[request: ConnectionRequest]>): Peer['onConnect'] =>
    handler => {
      const unsubscribe = requests.on(handler)
      server.resume()
      updateIdleTimer()

      return () => {
        unsubscribe()
        updateIdleTimer()
      }
    }

  const setStatus = (newStatus: PeerStatus, error?: PeerError): void => {
    if (newStatus !== status || error?.code !== offlineCode) {
      status = newStatus
      offlineCode = error?.code
      updateIdleTimer()
      statusChanges.emit(status, error)
    }
  }

  const rememberEnded = (connectionId: string): void => {
    const now = Date.now()
    endedConnections.forEach((endedAt, id) => {
      if (now - endedAt > endedConnectionMemoryMs) {
        endedConnections.delete(id)
      }
    })
    endedConnections.set(connectionId, now)
  }

  const sendSignal = (
    type: SignalType,
    peerId: string,
    connectionId: string,
    fields: Record<string, unknown>
  ): void =>
    // The cloud server drops clients that leave out `type` or `connectionId`.
    server.send(type, peerId, {...fields, type: 'data', connectionId})

  const addLink = (
    peerId: string,
    connectionId: string,
    metadata: JsonValue | undefined,
    reliable: boolean
  ): Link => {
    const link = createLink({
      peerId,
      metadata,
      reliable,
      maxMessageSize,
      peerConnection: new PeerConnection({...defaultRtcConfig, ...rtcConfig}),
      sendSignal: (type, fields) => {
        // If the offer never left, there is nothing to cancel.
        if (!fields['close'] || !server.discard(connectionId)) {
          sendSignal(type, peerId, connectionId, fields)
        }
      },
      onEnd: () => {
        links.delete(connectionId)
        rememberEnded(connectionId)
        updateIdleTimer()
      }
    })
    links.set(connectionId, link)
    updateIdleTimer()
    link.opened.then(updateIdleTimer, () => {})
    return link
  }

  const startConnection = async (
    peerId: string,
    {metadata, reliable = true, signal}: ConnectOptions = {},
    callTracks?: ReturnType<typeof getCallTracks>
  ): Promise<Connection> => {
    if (!peerId || peerId === id) {
      throw new TypeError('Expected the ID of another peer')
    }

    if (metadata !== undefined) {
      encodeJson(metadata)
    }

    signal?.throwIfAborted()

    if (status === 'closed') {
      throw closedError()
    }

    server.resume()
    const connectionId = createRandomId()
    const link = addLink(peerId, connectionId, metadata, reliable)
    const abort = (): void => link.abandon(signal?.reason)
    signal?.addEventListener('abort', abort)

    link.offer(
      {
        label: connectionId,
        reliable,
        serialization: protocol,
        metadata,
        call: Boolean(callTracks)
      },
      callTracks
    )

    try {
      return await link.opened
    } finally {
      signal?.removeEventListener('abort', abort)
    }
  }

  const receiveOffer = async (
    peerId: string,
    {connectionId, sdp, metadata, reliable, call}: SignalPayload
  ): Promise<void> => {
    const ringing = [...links.values()].filter(link => link.isRinging)

    if (ringing.length >= maxRingingRequests) {
      rememberEnded(connectionId)
      sendSignal('CANDIDATE', peerId, connectionId, {
        candidate: {candidate: ''},
        close: 'rejected'
      })
      return
    }

    const link = addLink(
      peerId,
      connectionId,
      metadata as JsonValue | undefined,
      reliable !== false
    )
    const ended = new AbortController()
    let withdraw = (): void => {}

    link.opened.catch(() => {
      withdraw()
      ended.abort()
    })
    await link.receiveOffer(sdp)

    if (!links.has(connectionId)) {
      return
    }

    const requests = call ? callRequests : connectRequests
    withdraw = requests.emit({
      peerId,
      metadata: metadata as JsonValue | undefined,
      signal: ended.signal,

      accept: async stream => {
        if (stream && !call) {
          throw new TypeError('Only calls can be accepted with a stream')
        }

        await link.answer(getCallTracks(stream))
        return link.opened
      },

      reject: () => link.abandon(closedError())
    })
  }

  const receiveMessage = ({type, src, payload}: ServerMessage): void => {
    if (!src) {
      return
    }

    // LEAVE comes from the server when the other peer's socket is broken.
    if (type === 'EXPIRE' || type === 'LEAVE') {
      links.forEach(link => {
        if (link.peerId === src) {
          link.receive('EXPIRE', {})
        }
      })
      return
    }

    const {connectionId, serialization} = payload ?? {}

    if (typeof connectionId !== 'string') {
      return
    }

    const link = links.get(connectionId)

    if (type !== 'OFFER') {
      if (link?.peerId === src) {
        link.receive(type, payload!)
      }
    } else if (
      !link &&
      !endedConnections.has(connectionId) &&
      serialization === protocol
    ) {
      // Other offers, such as those from peerjs clients, are not for us.
      void receiveOffer(src, payload as SignalPayload)
    }
  }

  const server = await connectToServer({
    url,
    key,
    id,
    token,
    maxRetryDelayMs,
    onMessage: receiveMessage,
    onStatusChange: setStatus
  })

  // Otherwise the other side of a closed tab can take a long time to notice.
  const closeLinksNow = (): void => links.forEach(link => link.closeNow())
  // Node has no global addEventListener().
  globalThis.addEventListener?.('pagehide', closeLinksNow)

  return {
    id,
    token,

    get status() {
      return status
    },

    get connections() {
      return [...links.values()].flatMap(link => link.connection ?? [])
    },

    connect: (peerId, options) => startConnection(peerId, options),

    call: async (peerId, stream, options) =>
      startConnection(peerId, options, getCallTracks(stream)),

    onConnect: listen(connectRequests),
    onCall: listen(callRequests),
    onStatusChange: statusChanges.on,

    close: () => {
      globalThis.removeEventListener?.('pagehide', closeLinksNow)
      links.forEach(link => link.close())
      server.close()
      setStatus('closed')
    }
  }
}
