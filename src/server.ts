import {PeerError} from './error.ts'

const reachTimeoutMs = 15_000
const heartbeatIntervalMs = 5_000
const firstRetryDelayMs = 500
const maxRetryDelayMs = 30_000

export type SignalType = 'OFFER' | 'ANSWER' | 'CANDIDATE'

export type SignalPayload = {
  connectionId: string
  [field: string]: unknown
}

export type ServerMessage = {
  type: string
  src?: string
  payload?: (Partial<SignalPayload> & {msg?: string}) | null
}

export type Server = {
  id: string
  /** Messages sent while offline go out once the server is back. */
  send: (type: SignalType, dst: string, payload: SignalPayload) => void
  /** Drops unsent messages. Returns true if the offer was one of them. */
  discard: (connectionId: string) => boolean
  close: () => void
}

type ServerOptions = {
  url: string | URL
  key: string
  id: string | undefined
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

const requestId = async (url: URL): Promise<string> => {
  let response: Response
  let body: string

  try {
    response = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(reachTimeoutMs)
    })
    body = await response.text()
  } catch {
    throw unavailable()
  }

  if (!response.ok) {
    throw new PeerError(
      'server-error',
      `The server answered ${response.status}`
    )
  }

  return body
}

const toFatalError = ({
  type,
  payload
}: ServerMessage): PeerError | undefined => {
  if (type === 'ID-TAKEN') {
    return new PeerError('unavailable-id', 'Another peer has this ID')
  }

  if (type === 'ERROR' || type === 'INVALID-KEY') {
    return new PeerError(
      'server-error',
      payload?.msg ?? 'The server refused us'
    )
  }

  return undefined
}

/** Resolves once online, then stays connected until closed. */
export const connectToServer = async ({
  url,
  key,
  id: requestedId,
  onMessage,
  onStatusChange
}: ServerOptions): Promise<Server> => {
  const base = new URL(url)
  base.pathname = base.pathname.replace(/\/*$/, '/')

  const id =
    requestedId ??
    (await requestId(new URL(`${encodeURIComponent(key)}/id`, base)))

  const socketUrl = new URL('peerjs', base)
  socketUrl.protocol = base.protocol.replace('http', 'ws')
  // The token proves that a reconnecting client owns its ID.
  socketUrl.search = String(
    new URLSearchParams({key, id, token: createRandomId()})
  )

  const firstOnline = Promise.withResolvers<void>()
  let hasBeenOnline = false
  let failedAttempts = 0
  let unsent: OutgoingMessage[] = []
  let stop = (): void => {}
  /** Only set while online. */
  let transmit: ((message: object) => void) | undefined

  const flush = (): void => {
    if (transmit) {
      unsent.splice(0).forEach(transmit)
    }
  }

  const open = (): void => {
    const socket = new WebSocket(socketUrl)

    const write = (message: object): void =>
      socket.send(JSON.stringify(message))

    const detach = (): void => {
      clearTimeout(deadline)
      clearInterval(heartbeat)
      socket.onopen = socket.onmessage = socket.onclose = null
      socket.close()
      transmit = undefined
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
      const retry = setTimeout(open, delay * (0.5 + Math.random() / 2))
      stop = () => clearTimeout(retry)
      onStatusChange('offline', error)
    }

    const deadline = setTimeout(() => drop(unavailable()), reachTimeoutMs)
    const heartbeat = setInterval(
      () => transmit?.({type: 'HEARTBEAT'}),
      heartbeatIntervalMs
    )
    stop = detach

    socket.onopen = () => {
      // PeerServer sends no OPEN when a client returns before its old socket has
      // gone, so message ourselves: any reply shows that we are back.
      if (hasBeenOnline) {
        write({
          type: 'CANDIDATE',
          dst: id,
          payload: {
            candidate: {candidate: ''},
            type: 'data',
            connectionId: id
          }
        })
      }
    }

    socket.onmessage = ({data}) => {
      const message = JSON.parse(data as string) as ServerMessage
      const error = toFatalError(message)

      if (error) {
        drop(error)
        return
      }

      if (!transmit) {
        clearTimeout(deadline)
        transmit = write
        hasBeenOnline = true
        failedAttempts = 0
        flush()
        firstOnline.resolve()
        onStatusChange('online')
      }

      onMessage(message)
    }

    socket.onclose = () => drop(unavailable())
  }

  open()
  await firstOnline.promise

  return {
    id,

    send: (type, dst, payload) => {
      unsent.push({type, dst, payload})
      flush()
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

    close: () => stop()
  }
}
