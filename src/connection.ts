import {createEmitter, type Unsubscribe} from './emitter.ts'
import {closedError, PeerError} from './error.ts'
import type {SignalType} from './server.ts'
import {
  createDecoder,
  encodeMessage,
  type JsonValue,
  type Message,
  type ReceivedMessage
} from './wire.ts'

const answerTimeoutMs = 60_000
const openTimeoutMs = 30_000
const maxBufferedAmount = 1024 * 1024
const mediaKinds = ['audio', 'video'] as const

export type Connection = {
  readonly peerId: string
  /** What the caller passed. Yours to change: the other side is not told. */
  metadata?: JsonValue | undefined
  /** The other side's stream, for calls. Null if they aren't sending one. */
  readonly stream: MediaStream | null
  /** For getStats() and replaceTrack(). */
  readonly peerConnection: RTCPeerConnection
  send: (message: Message, metadata?: JsonValue) => Promise<void>
  onMessage: <T = ReceivedMessage>(
    handler: (message: T, metadata?: JsonValue) => unknown
  ) => Unsubscribe
  onClose: (handler: (error?: PeerError) => unknown) => Unsubscribe
  close: () => void
}

type LinkOptions = {
  peerId: string
  metadata: JsonValue | undefined
  reliable: boolean
  maxMessageSize: number
  peerConnection: RTCPeerConnection
  sendSignal: (type: SignalType, payload: Record<string, unknown>) => void
  onEnd: () => void
}

/** One entry for each of mediaKinds. */
type CallTracks = (MediaStreamTrack | undefined)[]

/** A connection from first signal to last, as seen by the peer that owns it. */
export type Link = {
  peerId: string
  /** Only set while open. */
  readonly connection: Connection | undefined
  /** Received but not yet accepted or rejected. */
  readonly isRinging: boolean
  /** Settles when the connection opens or can no longer do so. */
  opened: Promise<Connection>
  offer: (details: Record<string, unknown>, callTracks?: CallTracks) => void
  receiveOffer: (description: unknown) => Promise<void>
  /** Rejects if it is too late to answer. */
  answer: (tracks: CallTracks) => Promise<void>
  /** Handles a message about this connection from the server. */
  receive: (type: string, payload: Record<string, unknown>) => void
  /** Gives up on opening. An open connection is not affected. */
  abandon: (reason: unknown) => void
  close: () => void
  /** Closes without waiting for messages to be delivered. */
  closeNow: () => void
}

const connectionFailed = (message: string): PeerError =>
  new PeerError('connection-failed', message)

export const getCallTracks = (stream: MediaStream | undefined): CallTracks =>
  mediaKinds.map(kind => {
    const tracks = (stream?.getTracks() ?? []).filter(
      track => track.kind === kind
    )

    if (tracks.length > 1) {
      throw new TypeError(`More than one ${kind} track`)
    }

    return tracks[0]
  })

const getRemoteStream = (
  peerConnection: RTCPeerConnection
): MediaStream | null => {
  const tracks = peerConnection
    .getTransceivers()
    .filter(({currentDirection}) => currentDirection?.includes('recv'))
    .map(({receiver}) => receiver.track)

  // Node has no MediaStream, so calls to it carry only messages.
  return tracks.length && globalThis.MediaStream
    ? new MediaStream(tracks)
    : null
}

export const createLink = ({
  peerId,
  metadata,
  reliable,
  maxMessageSize,
  peerConnection,
  sendSignal,
  onEnd
}: LinkOptions): Link => {
  const channel = peerConnection.createDataChannel('', {
    negotiated: true,
    id: 0,
    ordered: reliable,
    ...(!reliable && {maxRetransmits: 0})
  })
  channel.binaryType = 'arraybuffer'
  channel.bufferedAmountLowThreshold = maxBufferedAmount / 4

  const messages =
    createEmitter<[message: ReceivedMessage, metadata?: JsonValue]>()
  const closes = createEmitter<[error?: PeerError | undefined]>()
  const opened = Promise.withResolvers<Connection>()
  const decode = createDecoder(maxMessageSize)

  // Callers go from calling to opening once answered, and receivers from ringing
  // to opening once they accept.
  let state: 'calling' | 'ringing' | 'opening' | 'open' | 'closing' | 'closed' =
    'ringing'
  let remoteDescribed = Promise.resolve()
  let sending = Promise.resolve()
  let resumeSending = (): void => {}
  // Some implementations find candidates before the description they belong to
  // is ready, so they wait here until it has been sent.
  let earlyCandidates: RTCIceCandidate[] | undefined = []

  const isPending = (): boolean =>
    state === 'calling' || state === 'ringing' || state === 'opening'

  const end = (error?: unknown): void => {
    if (state === 'closed') {
      return
    }

    const wasPending = isPending()
    state = 'closed'
    clearTimeout(timer)
    peerConnection.close()
    resumeSending()
    onEnd()

    if (wasPending) {
      opened.reject(error)
    } else {
      closes.emit(error as PeerError | undefined)
    }
  }

  const endByPeer = (): void =>
    end(isPending() ? connectionFailed(`${peerId} closed`) : undefined)

  const abandon = (reason: unknown): void => {
    if (!isPending()) {
      return
    }

    sendSignal('CANDIDATE', {
      candidate: {candidate: ''},
      close: state === 'ringing' ? 'rejected' : 'cancelled'
    })
    end(reason)
  }

  const fail = (reason: string | PeerError): void => {
    const error =
      reason instanceof PeerError ? reason : connectionFailed(reason)
    abandon(error)
    end(error)
  }

  let timer = setTimeout(
    () => abandon(new PeerError('timeout', `${peerId} did not answer`)),
    answerTimeoutMs
  )

  const startOpening = (): void => {
    state = 'opening'
    clearTimeout(timer)
    timer = setTimeout(
      () => fail(`Could not connect to ${peerId}`),
      openTimeoutMs
    )
  }

  const sendCandidate = (candidate: RTCIceCandidate): void =>
    sendSignal('CANDIDATE', {candidate})

  const sendDescription = async (
    type: 'OFFER' | 'ANSWER',
    details?: Record<string, unknown>
  ): Promise<void> => {
    await peerConnection.setLocalDescription()

    if (state === 'closed') {
      return
    }

    sendSignal(type, {...details, sdp: peerConnection.localDescription})
    earlyCandidates?.forEach(sendCandidate)
    earlyCandidates = undefined
  }

  const applyDescription = (description: unknown): Promise<void> => {
    remoteDescribed = peerConnection.setRemoteDescription(
      description as RTCSessionDescriptionInit
    )
    return remoteDescribed
  }

  const failNegotiation = (error: unknown): void =>
    fail(`Could not connect to ${peerId}: ${String(error)}`)

  const close = (): void => {
    if (state !== 'open') {
      abandon(closedError())
      return
    }

    state = 'closing'
    peerConnection.getTransceivers().forEach(transceiver => transceiver.stop())
    // The channel delivers what it has buffered before it closes.
    void sending.then(() => channel.close())
  }

  const connection: {-readonly [Key in keyof Connection]: Connection[Key]} = {
    peerId,
    metadata,
    stream: null,
    peerConnection,

    send: async (message, details) => {
      if (state !== 'open') {
        throw closedError()
      }

      // Encoded before waiting, as the caller may reuse its buffer.
      const encoded =
        message instanceof Blob ? undefined : encodeMessage(message, details)

      const sent = sending.then(async () => {
        const frames =
          encoded ??
          encodeMessage(await (message as Blob).arrayBuffer(), details)

        if (!reliable && frames.length > 1) {
          throw new PeerError(
            'message-too-big',
            'Unreliable messages must fit in 64 KiB. Use a reliable connection'
          )
        }

        for (const frame of frames) {
          if (channel.bufferedAmount > maxBufferedAmount) {
            await new Promise<void>(resolve => {
              resumeSending = resolve
            })
          }

          if (channel.readyState !== 'open') {
            throw closedError()
          }

          channel.send(frame)
        }
      })

      sending = sent.catch(() => {})
      return sent
    },

    onMessage: messages.on as Connection['onMessage'],
    onClose: closes.on,
    close
  }

  peerConnection.onicecandidate = ({candidate}) => {
    // An empty candidate only marks the end, and we use those to close.
    if (!candidate?.candidate) {
      return
    }

    if (earlyCandidates) {
      earlyCandidates.push(candidate)
    } else {
      sendCandidate(candidate)
    }
  }

  peerConnection.onconnectionstatechange = () => {
    if (peerConnection.connectionState === 'failed') {
      if (state === 'closing') {
        end()
      } else {
        fail(`Lost the connection to ${peerId}`)
      }
    }
  }

  channel.onopen = () => {
    if (state !== 'opening') {
      return
    }

    state = 'open'
    clearTimeout(timer)
    connection.stream = getRemoteStream(peerConnection)
    opened.resolve(connection)
  }

  channel.onmessage = ({data}) => {
    if (state !== 'open') {
      return
    }

    try {
      const message = decode(data as ArrayBuffer)

      if (message) {
        messages.emit(...message)
      }
    } catch (error) {
      fail(
        error instanceof PeerError
          ? error
          : `${peerId} sent a malformed message`
      )
    }
  }

  channel.onbufferedamountlow = () => resumeSending()

  channel.onclose = endByPeer

  // Whoever started the connection handles the failure, if anyone is waiting.
  opened.promise.catch(() => {})

  return {
    peerId,

    get connection() {
      return state === 'open' ? connection : undefined
    },

    get isRinging() {
      return state === 'ringing'
    },

    opened: opened.promise,

    offer: (details, callTracks) => {
      state = 'calling'

      callTracks?.forEach((track, index) =>
        peerConnection.addTransceiver(track ?? mediaKinds[index]!, {
          direction: track ? 'sendrecv' : 'recvonly'
        })
      )

      sendDescription('OFFER', details).catch(failNegotiation)
    },

    receiveOffer: description =>
      applyDescription(description).catch(failNegotiation),

    answer: async tracks => {
      if (state !== 'ringing') {
        throw closedError()
      }

      startOpening()

      try {
        for (const transceiver of peerConnection.getTransceivers()) {
          const {sender, receiver} = transceiver
          const track = tracks.find(
            track => track?.kind === receiver.track.kind
          )

          if (track) {
            transceiver.direction = 'sendrecv'
            await sender.replaceTrack(track)
          }
        }

        await sendDescription('ANSWER')
      } catch (error) {
        failNegotiation(error)
      }
    },

    receive: (type, payload) => {
      if (type === 'EXPIRE') {
        if (state === 'calling') {
          end(new PeerError('peer-unavailable', `${peerId} is not online`))
        } else if (state === 'ringing') {
          end(closedError())
        }
      } else if (payload['close']) {
        if (state === 'ringing') {
          end(closedError())
        } else if (payload['close'] === 'rejected') {
          end(new PeerError('rejected', `${peerId} declined`))
        } else {
          endByPeer()
        }
      } else if (type === 'CANDIDATE') {
        remoteDescribed
          .then(() =>
            peerConnection.addIceCandidate(
              payload['candidate'] as RTCIceCandidateInit
            )
          )
          // One unusable candidate is no reason to give up on the others.
          .catch(() => {})
      } else if (state === 'calling') {
        startOpening()
        applyDescription(payload['sdp']).catch(failNegotiation)
      }
    },

    abandon,
    close,

    closeNow: () => {
      close()
      end()
    }
  }
}
