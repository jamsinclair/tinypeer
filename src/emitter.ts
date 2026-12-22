export type Unsubscribe = () => void

export type Emitter<Args extends unknown[]> = {
  on: (handler: (...args: Args) => unknown) => Unsubscribe
  hasHandlers: () => boolean
  /** Returns a function that withdraws the event if it is still held. */
  emit: (...args: Args) => () => void
}

/** By default, events emitted while there is no handler wait for the next one. */
export const createEmitter = <Args extends unknown[]>({
  holdsEvents = true
}: {holdsEvents?: boolean} = {}): Emitter<Args> => {
  const handlers = new Set<(...args: Args) => Promise<void>>()
  let held: Args[] = []

  const deliver = (): void => {
    if (!handlers.size) {
      return
    }

    const events = held
    held = []

    for (const args of events) {
      for (const handler of handlers) {
        void handler(...args)
      }
    }
  }

  return {
    on: handler => {
      // Async so that a throwing handler surfaces as an unhandled rejection
      // instead of breaking the code that emitted the event.
      const run = async (...args: Args): Promise<void> => {
        await handler(...args)
      }

      handlers.add(run)
      // Deferred so the caller has its unsubscribe function before any event.
      queueMicrotask(deliver)

      return () => {
        handlers.delete(run)
      }
    },

    hasHandlers: () => handlers.size > 0,

    emit: (...args) => {
      if (holdsEvents || handlers.size) {
        held.push(args)
        deliver()
      }

      return () => {
        held = held.filter(event => event !== args)
      }
    }
  }
}
