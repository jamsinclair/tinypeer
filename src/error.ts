export type PeerErrorCode =
  | 'unavailable-id'
  | 'server-unavailable'
  | 'server-error'
  | 'server-full'
  | 'peer-unavailable'
  | 'rejected'
  | 'timeout'
  | 'connection-failed'
  | 'message-too-big'
  | 'closed'

export class PeerError extends Error {
  override name = 'PeerError'
  readonly code: PeerErrorCode

  constructor(code: PeerErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

export const closedError = (): PeerError =>
  new PeerError('closed', 'Already closed')
