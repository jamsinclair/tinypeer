// Values from the PeerJS end-to-end fixtures (e2e/data.js), so that both
// libraries are held to the same cases.
import {commit_data as commits} from './commit-data.js'

export {commits}

export const numbers = [
  0,
  1,
  -1,
  Math.PI,
  -Math.PI,
  0x7f,
  0x0f,
  0x7fff,
  0x0fff,
  0x7fffffff,
  0x0fffffff,
  // oxlint-disable-next-line no-loss-of-precision
  0x0fffffffffffffff
]

export const strings = [
  '',
  'hello',
  'café',
  '中文',
  'broccoli🥦līp𨋢grin😃ok',
  '\u{10ffff}'
]

export const longString = 'ThisIsÁTèstString'.repeat(100_000)

const byteLists = [
  [],
  [0],
  [0, 1, 2, 3, 4, 6, 7],
  [0, 1, 2, 3, 4, 6, 78, 9, 10, 11, 12, 13, 14, 15],
  [
    0, 1, 2, 3, 4, 6, 78, 9, 10, 11, 12, 13, 14, 15, 17, 18, 19, 20, 21, 22, 23,
    24, 25, 26, 27, 28, 30, 31
  ]
]

export const uint8Arrays = byteLists.map(bytes => new Uint8Array(bytes))

export const int32Arrays = byteLists
  .slice(1)
  .map(bytes => new Int32Array(bytes.map(byte => -byte)))

export const arrayBuffers = uint8Arrays.map(bytes => bytes.slice().buffer)

export const typedArrayView = new Uint8Array(uint8Arrays[4].buffer, 4)

export const dates = [
  new Date(Date.UTC(2024, 1, 1, 1, 1, 1, 1)),
  new Date(Date.UTC(1, 1, 1, 1, 1, 1, 1))
]
