// Hosts the homepage's coin game. Keep it running with a process manager.
import {setTimeout as delay} from 'node:timers/promises'
import type {Peer} from '../../src/index.ts'
import {startCoinHost} from './host.ts'

const retryDelayMs = 10_000
const server = process.env['SERVER']

const startWithRetries = async (): Promise<Peer> => {
  while (true) {
    try {
      return await startCoinHost(server ? {server} : {})
    } catch (error) {
      console.error(error)
      await delay(retryDelayMs)
    }
  }
}

const peer = await startWithRetries()
console.log(`Hosting the coin game as ${peer.id}`)
// From here on, TinyPeer reconnects by itself.
peer.onStatusChange((status, error) => console.log(status, error?.code ?? ''))

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    peer.close()
    // Leaves a moment to tell players that we're gone.
    setTimeout(() => process.exit(), 500)
  })
}
