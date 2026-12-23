import assert from 'node:assert/strict'
import {test} from 'node:test'
import {
  createDecoder,
  defaultMaxMessageSize,
  encodeMessage,
  maxFrameSize,
  type JsonValue
} from '../../src/wire.ts'

const roundTrip = (...message: Parameters<typeof encodeMessage>) => {
  const decode = createDecoder(defaultMaxMessageSize)
  const results = encodeMessage(...message).map(frame => decode(frame.buffer))
  assert(results.slice(0, -1).every(result => result === undefined))
  return results.at(-1)
}

test('strings and JSON arrive as sent', () => {
  for (const message of [
    '',
    'héllo 🥦',
    '\ufeffkeeps its byte order mark',
    '{"looks":"like JSON"}',
    0,
    -1.5,
    true,
    null,
    [],
    {nested: [{deep: null}]}
  ]) {
    assert.deepEqual(roundTrip(message), [message])
  }
})

test('normal JSON rules apply', () => {
  const date = new Date(0)
  const send = (value: unknown) => roundTrip(value as JsonValue)
  assert.deepEqual(send(date), ['1970-01-01T00:00:00.000Z'])
  assert.deepEqual(send({when: date, gone: undefined}), [
    {when: '1970-01-01T00:00:00.000Z'}
  ])
  assert.deepEqual(send(new Map([[1, 2]])), [{}])
})

test('all binary arrives as a Uint8Array of the same bytes', () => {
  const {buffer} = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)
  const all = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)

  for (const [message, expected] of [
    [buffer, all],
    [new Uint8Array(buffer, 2, 3), Uint8Array.of(3, 4, 5)],
    [new DataView(buffer, 6), Uint8Array.of(7, 8)],
    [new Uint32Array(buffer), all],
    [new ArrayBuffer(0), new Uint8Array()]
  ] as const) {
    assert.deepEqual(roundTrip(message), [expected])
    assert.deepEqual(roundTrip(message, {a: 'é'}), [expected, {a: 'é'}])
  }

  const [received] = roundTrip(all, {})!
  assert.equal((received as Uint8Array).buffer.byteLength, all.length)
})

test('frames have a one-byte header and never exceed the limit', () => {
  const room = maxFrameSize - 1

  for (const [size, frameCount] of [
    [0, 1],
    [room, 1],
    [room + 1, 2],
    [room * 2, 2],
    [room * 2 + 1, 3]
  ] as const) {
    const bytes = new Uint8Array(size).map((_, index) => index)
    const frames = encodeMessage(bytes)
    assert.equal(frames.length, frameCount)
    assert(frames.every(frame => frame.length <= maxFrameSize))
    assert.deepEqual(roundTrip(bytes), [bytes])
  }

  assert.deepEqual(encodeMessage('a'), [Uint8Array.of(0, 97)])
  assert.deepEqual(encodeMessage(1), [Uint8Array.of(1, 49)])
  assert.deepEqual(encodeMessage(Uint8Array.of(9)), [Uint8Array.of(2, 9)])
  assert.deepEqual(encodeMessage(Uint8Array.of(9), 1), [
    Uint8Array.of(3, 0, 0, 0, 1, 49, 9)
  ])
})

test('characters may be split between frames', () => {
  const text = '🥦'.repeat(maxFrameSize)
  assert.deepEqual(roundTrip(text), [text])
})

test('the message is copied when it is encoded', () => {
  const bytes = Uint8Array.of(1)
  const [frame] = encodeMessage(bytes)
  bytes[0] = 2
  assert.deepEqual(frame, Uint8Array.of(2, 1))
})

test('messages that cannot be sent throw a TypeError', () => {
  const circular: Record<string, unknown> = {}
  circular['self'] = circular

  for (const message of [
    undefined,
    () => {},
    Symbol('no'),
    1n,
    circular,
    {file: new Uint8Array(1)},
    {file: Buffer.from('has its own toJSON()')},
    [[new ArrayBuffer(1)]],
    {file: new Blob([])}
  ]) {
    assert.throws(() => encodeMessage(message as JsonValue), TypeError)
  }

  const nested = {file: new Uint8Array()} as unknown as JsonValue
  assert.throws(() => encodeMessage(new Uint8Array(), nested), TypeError)
  assert.throws(() => encodeMessage('text', {}), TypeError)
  assert.throws(() => encodeMessage({}, null), TypeError)
})

test('malformed frames throw', () => {
  for (const frame of [
    [],
    [4],
    [0x40],
    [0, 0xff],
    [1],
    [1, 0x7b],
    [3],
    [3, 0, 0, 0, 9, 0x7b]
  ]) {
    assert.throws(() =>
      createDecoder(defaultMaxMessageSize)(Uint8Array.from(frame).buffer)
    )
  }
})

test('messages past the size limit throw while they arrive', () => {
  const limit = maxFrameSize * 2
  const decode = createDecoder(limit)
  const [first, second, third] = encodeMessage(new Uint8Array(limit + 1))
  assert.equal(decode(first!.buffer), undefined)
  assert.equal(decode(second!.buffer), undefined)
  assert.throws(() => decode(third!.buffer), {code: 'message-too-big'})

  const fits = new Uint8Array(limit)
  const decodeFits = createDecoder(limit)
  const results = encodeMessage(fits).map(frame => decodeFits(frame.buffer))
  assert.deepEqual(results.at(-1), [fits])
})
