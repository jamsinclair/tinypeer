import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createEmitter} from '../../src/emitter.ts'

const settle = () => new Promise(resolve => setTimeout(resolve))

test('events wait for a handler and arrive in order', async () => {
  const {on, emit} = createEmitter<[number]>()
  const received: number[] = []
  emit(1)
  emit(2)
  const withdraw = emit(3)
  withdraw()

  const off = on(value => received.push(value))
  assert.equal(received.length, 0, 'the caller has its unsubscribe first')
  await settle()
  emit(4)
  assert.deepEqual(received, [1, 2, 4])

  off()
  emit(5)
  assert.deepEqual(received, [1, 2, 4])
  on(value => received.push(value))
  await settle()
  assert.deepEqual(received, [1, 2, 4, 5])
})

test('events reach every handler, but are not held if told not to', async () => {
  const {on, emit} = createEmitter<[string]>({holdsEvents: false})
  const received: string[] = []
  emit('missed')
  on(value => received.push(`first ${value}`))
  on(value => received.push(`second ${value}`))
  await settle()
  emit('seen')
  assert.deepEqual(received, ['first seen', 'second seen'])
})

test('a throwing handler affects nothing else', async t => {
  const errors: unknown[] = []
  const listeners = process.listeners('unhandledRejection')
  process.removeAllListeners('unhandledRejection')
  process.on('unhandledRejection', error => errors.push(error))
  t.after(() => {
    process.removeAllListeners('unhandledRejection')
    listeners.forEach(listener => process.on('unhandledRejection', listener))
  })

  const {on, emit} = createEmitter<[]>()
  let count = 0
  on(() => {
    throw new Error('from the app')
  })
  on(() => count++)
  emit()
  await settle()
  assert.equal(count, 1)
  assert.equal(String(errors[0]), 'Error: from the app')
})
