import {PeerError} from './error.ts'

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | {[key: string]: JsonValue}

type Binary = ArrayBuffer | ArrayBufferView

export type Message = JsonValue | Binary | Blob
export type ReceivedMessage = JsonValue | Uint8Array<ArrayBuffer>

type Frame = Uint8Array<ArrayBuffer>

const textKind = 0
const jsonKind = 1
const binaryKind = 2
const binaryWithMetadataKind = 3
const moreFlag = 0x80

export const maxFrameSize: number = 64 * 1024
export const defaultMaxMessageSize: number = 64 * 1024 * 1024
const metadataLengthSize = 4

const encoder = new TextEncoder()
// By default a leading byte order mark would be dropped from strings.
const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true})

const isBinary = (value: unknown): value is Binary =>
  value instanceof ArrayBuffer || ArrayBuffer.isView(value)

/** Throws a TypeError if the value cannot be sent as JSON. */
export const encodeJson = (value: unknown): Uint8Array => {
  const json = JSON.stringify(
    value,
    // `this` holds the original value, before any toJSON() method ran.
    function (this: Record<string, unknown>, key, converted: unknown) {
      const original = this[key]

      if (isBinary(original) || original instanceof Blob) {
        throw new TypeError(
          'Binary cannot be nested in JSON, only sent as a message'
        )
      }

      return converted
    }
  ) as string | undefined

  if (json === undefined) {
    throw new TypeError(`Cannot send ${typeof value} as a message`)
  }

  return encoder.encode(json)
}

const concat = (parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const joined = new Uint8Array(
    parts.reduce((size, part) => size + part.length, 0)
  )
  let offset = 0

  for (const part of parts) {
    joined.set(part, offset)
    offset += part.length
  }

  return joined
}

const encodeBody = (
  message: JsonValue | Binary,
  metadata?: JsonValue
): [kind: number, body: Uint8Array] => {
  if (!isBinary(message)) {
    if (metadata !== undefined) {
      throw new TypeError('Only binary messages can have metadata')
    }

    return typeof message === 'string'
      ? [textKind, encoder.encode(message)]
      : [jsonKind, encodeJson(message)]
  }

  const bytes = ArrayBuffer.isView(message)
    ? new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
    : new Uint8Array(message)

  if (metadata === undefined) {
    return [binaryKind, bytes]
  }

  const json = encodeJson(metadata)
  const length = new Uint8Array(metadataLengthSize)
  new DataView(length.buffer).setUint32(0, json.length)
  return [binaryWithMetadataKind, concat([length, json, bytes])]
}

/** Copies the message, so the caller may change it straight afterwards. */
export const encodeMessage = (
  message: JsonValue | Binary,
  metadata?: JsonValue
): Frame[] => {
  const [kind, body] = encodeBody(message, metadata)
  const maxBodySize = maxFrameSize - 1
  const frames: Frame[] = []
  let offset = 0

  do {
    const end = offset + maxBodySize
    const header = kind | (end < body.length ? moreFlag : 0)
    frames.push(concat([Uint8Array.of(header), body.subarray(offset, end)]))
    offset = end
  } while (offset < body.length)

  return frames
}

const decodeBody = (
  kind: number,
  body: Frame
): [message: ReceivedMessage, metadata?: JsonValue] => {
  if (kind === textKind) {
    return [decoder.decode(body)]
  }

  if (kind === jsonKind) {
    return [JSON.parse(decoder.decode(body)) as JsonValue]
  }

  if (kind === binaryKind) {
    return [body]
  }

  const metadataEnd =
    metadataLengthSize + new DataView(body.buffer).getUint32(0)

  return [
    // Copied so that the message is the whole of its underlying buffer.
    body.slice(metadataEnd),
    JSON.parse(
      decoder.decode(body.subarray(metadataLengthSize, metadataEnd))
    ) as JsonValue
  ]
}

type Decoder = (
  frame: ArrayBuffer
) => [message: ReceivedMessage, metadata?: JsonValue] | undefined

/**
 * Returns the message once its last frame arrives. Throws if malformed, or a
 * PeerError if the message grows past maxMessageSize bytes.
 */
export const createDecoder = (maxMessageSize: number): Decoder => {
  let parts: Uint8Array[] = []
  let size = 0

  return frame => {
    const [header] = new Uint8Array(frame)

    if (header === undefined || header & ~(moreFlag | binaryWithMetadataKind)) {
      throw new Error('Invalid frame header')
    }

    const part = new Uint8Array(frame, 1)
    size += part.length

    if (size > maxMessageSize) {
      parts = []
      throw new PeerError(
        'message-too-big',
        'Received a message over maxMessageSize'
      )
    }

    parts.push(part)

    if (header & moreFlag) {
      return undefined
    }

    const body = concat(parts)
    parts = []
    size = 0
    return decodeBody(header, body)
  }
}
