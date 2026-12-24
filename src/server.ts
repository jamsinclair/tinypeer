import {PeerError} from './error.ts'

const reachTimeoutMs = 15_000
const replyTimeoutMs = 5_000
// PeerServer drops clients after 90 seconds without one, and proxies often drop
// quiet connections after 60.
const heartbeatIntervalMs = 25_000
const firstRetryDelayMs = 500
const maxWakeRetryDelayMs = 500

export type SignalType = 'OFFER' | 'ANSWER' | 'CANDIDATE'

export type SignalPayload = {
  connectionId: string
  [field: string]: unknown
}

export type ServerMessage = {
  type: string
  src?: string
  payload?: (Partial<SignalPayload> & {code?: string; msg?: string}) | null
}

export type Server = {
  /** Messages sent while offline go out once the server is back. */
  send: (type: SignalType, dst: string, payload: SignalPayload) => void
  /** Drops unsent messages. Returns true if the offer was one of them. */
  discard: (connectionId: string) => boolean
  /** Leaves the server until resumed. Messages sent meanwhile are dropped. */
  pause: () => void
  resume: () => void
  close: () => void
}

type ServerOptions = {
  url: string | URL
  key: string
  id: string
  token: string
  maxRetryDelayMs: number
  onMessage: (message: ServerMessage) => void
  onStatusChange: (status: 'online' | 'offline', error?: PeerError) => void
}

type OutgoingMessage = {
  type: SignalType
  dst: string
  payload: SignalPayload
}

/** crypto.randomUUID() is missing on plain http pages, such as a LAN address. */
export const createRandomId = (): string =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), part =>
    part.toString(36)
  ).join('')

const unavailable = (): PeerError =>
  new PeerError('server-unavailable', 'The server cannot be reached')

const toFatalError = ({
  type,
  payload
}: ServerMessage): PeerError | undefined => {
  if (type === 'ID-TAKEN') {
    return new PeerError('unavailable-id', 'Another peer has this ID')
  }

  if (type === 'ERROR' || type === 'INVALID-KEY') {
    return new PeerError(
      payload?.code === 'server-full' ? 'server-full' : 'server-error',
      payload?.msg ?? 'The server refused us'
    )
  }

  return undefined
}

/** Runs when the network returns or the page is shown again. */
const onWake = (handler: () => void): (() => void) => {
  const events = ['online', 'visibilitychange']
  const wake = ({type}: Event): void => {
    if (type === 'online' || !document.hidden) {
      handler()
    }
  }

  // Node has no global addEventListener().
  events.forEach(name => globalThis.addEventListener?.(name, wake))
  return () =>
    events.forEach(name => globalThis.removeEventListener?.(name, wake))
}

/** Resolves once online, then stays connected until closed. */
export const connectToServer = async ({
  url,
  key,
  id,
  token,
  maxRetryDelayMs,
  onMessage,
  onStatusChange
}: ServerOptions): Promise<Server> => {
  const base = new URL(url)
  base.pathname = base.pathname.replace(/\/*$/, '/')

  // The token proves that a reconnecting client owns its ID.
  const query = new URLSearchParams({key, id, token})
  const socketUrl = new URL(`peerjs?${query}`, base)
  socketUrl.protocol = base.protocol.replace('http', 'ws')

  const firstOnline = Promise.withResolvers<void>()
  let hasBeenOnline = false
  let isPaused = false
  let failedAttempts = 0
  let unsent: OutgoingMessage[] = []
  /** Sent, but not yet known to have reached the server. */
  const unconfirmed: OutgoingMessage[] = []
  /** How many of those the probe in flight will confirm. */
  let probedCount = 0
  let probeId = ''
  let isWaiting = false
  let stop = (): void => {}
  /** Makes sure that the server is still there. */
  let check = (): void => {}
  /** Only set while online. */
  let transmit: ((message: object) => void) | undefined

  const flush = (): void => {
    if (transmit && unsent.length) {
      const messages = unsent.splice(0)
      messages.forEach(transmit)
      unconfirmed.push(...messages)
      check()
    }
  }

  const open = (): void => {
    // Clears what is left of the wait for this attempt.
    stop()
    const socket = new WebSocket(socketUrl)

    const write = (message: object): void =>
      socket.send(JSON.stringify(message))

    // PeerServer never answers heartbeats. It sends no OPEN when our ID is
    // still registered to the same token, as after a dropped network, so we
    // probe on every open. It relays messages to ourselves, in order, so the
    // reply shows that we are connected and that everything sent before it
    // arrived. Whichever of OPEN or the reply comes first brings us online.
    const probe = (): void => {
      probeId = createRandomId()
      probedCount = unconfirmed.length
      write({
        type: 'CANDIDATE',
        dst: id,
        payload: {
          candidate: {candidate: ''},
          type: 'data',
          connectionId: probeId
        }
      })
    }

    const detach = (): void => {
      clearTimeout(deadline)
      clearInterval(heartbeat)
      stopListening()
      socket.onopen = socket.onmessage = socket.onclose = null
      socket.close()
      transmit = undefined
      probeId = ''
      // Those that did arrive are ignored the second time.
      unsent.unshift(...unconfirmed.splice(0))
    }

    const drop = (error: PeerError): void => {
      detach()

      if (!hasBeenOnline) {
        firstOnline.reject(error)
        return
      }

      const delay = Math.min(
        firstRetryDelayMs * 2 ** failedAttempts++,
        maxRetryDelayMs
      )
      // Random, so that clients don't all return at once after an outage.
      let retry = setTimeout(open, delay * (0.5 + Math.random() / 2))

      const retrySoon = (): void => {
        stop()
        failedAttempts = 0
        retry = setTimeout(open, Math.random() * maxWakeRetryDelayMs)
      }

      const stopListening = onWake(retrySoon)
      stop = () => {
        clearTimeout(retry)
        stopListening()
      }
      onStatusChange('offline', error)
    }

    const expectReply = (timeoutMs: number): ReturnType<typeof setTimeout> => {
      isWaiting = true
      return setTimeout(() => drop(unavailable()), timeoutMs)
    }

    let deadline = expectReply(reachTimeoutMs)
    check = () => {
      if (!isWaiting) {
        deadline = expectReply(replyTimeoutMs)
        probe()
      }
    }
    const heartbeat = setInterval(() => {
      transmit?.({type: 'HEARTBEAT'})
      check()
    }, heartbeatIntervalMs)
    const stopListening = onWake(check)
    stop = detach

    socket.onopen = probe

    socket.onmessage = ({data}) => {
      let message: ServerMessage

      try {
        message = JSON.parse(data as string) as ServerMessage
      } catch {
        drop(
          new PeerError('server-error', 'The server sent a malformed message')
        )
        return
      }

      const error = toFatalError(message)

      if (error) {
        drop(error)
        return
      }

      const isProbeReply =
        probeId !== '' && message.payload?.connectionId === probeId

      if (isProbeReply) {
        unconfirmed.splice(0, probedCount)
      }

      // While a probe is out, only its reply ends the wait.
      if (!transmit || isProbeReply) {
        clearTimeout(deadline)
        isWaiting = false
        probeId = ''
      }

      if (!transmit) {
        transmit = write
        hasBeenOnline = true
        failedAttempts = 0
        flush()
        firstOnline.resolve()
        onStatusChange('online')
      } else if (unconfirmed.length) {
        check()
      }

      if (!isProbeReply) {
        onMessage(message)
      }
    }

    socket.onclose = () => drop(unavailable())
  }

  open()
  await firstOnline.promise

  return {
    send: (type, dst, payload) => {
      if (!isPaused) {
        unsent.push({type, dst, payload})
        flush()
      }
    },

    discard: connectionId => {
      const isDiscarded = ({payload}: OutgoingMessage): boolean =>
        payload.connectionId === connectionId
      const hadOffer = unsent.some(
        message => message.type === 'OFFER' && isDiscarded(message)
      )
      unsent = unsent.filter(message => !isDiscarded(message))
      return hadOffer
    },

    pause: () => {
      isPaused = true
      stop()
    },

    resume: () => {
      if (isPaused) {
        isPaused = false
        open()
      }
    },

    close: () => {
      isPaused = false
      stop()
    }
  }
}
