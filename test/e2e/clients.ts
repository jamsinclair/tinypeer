import {
  chromium,
  firefox,
  test as base,
  type Browser,
  type Page
} from '@playwright/test'
import {RTCPeerConnection} from 'werift'
import type {Connection, ConnectionRequest, Peer} from '../../src/index.ts'
import {
  startFileServer,
  startPeerServer,
  type SignalingServer
} from '../servers.ts'

type Library = typeof import('../../src/index.ts')

/** What a test's functions can use and share within one client. */
export type Context = Library & {
  payloads: typeof import('../fixtures/payloads.js')
  options: import('../../src/index.ts').PeerOptions
  peer: Peer
  connection: Connection
  request: ConnectionRequest
  accepted: Promise<Connection>
  stream: MediaStream
  received: unknown[]
  closes: unknown[]
  events: unknown[]
}

export type ClientName = 'chromium' | 'firefox' | 'node'

export type Client = {
  name: ClientName
  /** Runs a function inside the client. It cannot use outside variables. */
  run: <Result, Argument = undefined>(
    task: (context: Context, argument: Argument) => Result | Promise<Result>,
    argument?: Argument
  ) => Promise<Result>
  /** Only for browsers. */
  page: Page
}

type Fixtures = {
  signaling: SignalingServer
  createClient: (name: ClientName, setup?: ClientSetup) => Promise<Client>
}

type ClientSetup = {
  /** Default: true */
  hasPeer?: boolean
  beforeLoad?: (page: Page) => Promise<unknown>
}

type WorkerFixtures = {
  fileServerUrl: string
  browsers: Record<'chromium' | 'firefox', () => Promise<Browser>>
}

const createNodeContext = async (): Promise<Context> => {
  const library = (await import(
    new URL('../../dist/index.js', import.meta.url).href
  )) as Library
  const payloads = await import('../fixtures/payloads.js')
  return {...library, payloads} as Context
}

export const test = base.extend<Fixtures, WorkerFixtures>({
  fileServerUrl: [
    async ({}, use) => {
      const server = await startFileServer()
      await use(server.url)
      await server.close()
    },
    {scope: 'worker'}
  ],

  browsers: [
    async ({}, use) => {
      const launched: Partial<Record<string, Promise<Browser>>> = {}

      await use({
        // Local addresses are hidden behind mDNS names by default, which the
        // two browsers cannot always resolve for each other.
        chromium: () =>
          (launched['chromium'] ??= chromium.launch({
            args: [
              '--use-fake-ui-for-media-stream',
              '--use-fake-device-for-media-stream',
              '--disable-features=WebRtcHideLocalIpsWithMdns'
            ]
          })),
        firefox: () =>
          (launched['firefox'] ??= firefox.launch({
            firefoxUserPrefs: {
              'media.navigator.permission.disabled': true,
              'media.navigator.streams.fake': true,
              'media.peerconnection.ice.obfuscate_host_addresses': false,
              // Otherwise Firefox waits for seconds after repeated failures.
              'network.websocket.delay-failed-reconnects': false
            }
          }))
      })

      for (const browser of Object.values(launched)) {
        await (await browser)?.close()
      }
    },
    {scope: 'worker'}
  ],

  signaling: async ({}, use) => {
    const server = await startPeerServer()
    await use(server)
    await server.close()
  },

  createClient: async ({browsers, fileServerUrl, signaling}, use) => {
    const cleanups: (() => Promise<unknown>)[] = []

    const createBrowserClient = async (
      name: 'chromium' | 'firefox',
      beforeLoad: ClientSetup['beforeLoad']
    ): Promise<Client> => {
      const browser = await browsers[name]()
      const browserContext = await browser.newContext()
      cleanups.push(() => browserContext.close())
      const page = await browserContext.newPage()
      page.on('pageerror', error => console.error(`${name}:`, error))
      await beforeLoad?.(page)
      await page.goto(`${fileServerUrl}/test/e2e/page.html`)
      const context = await page.waitForFunction(
        () => (window as unknown as {context: Context}).context
      )

      return {
        name,
        page,
        run: (task, argument) =>
          page.evaluate(
            ({context, source, argument}) =>
              // Playwright passes a single argument, but tasks take two.
              // oxlint-disable-next-line no-eval
              (0, eval)(`(${source})`)(context, argument),
            {context, source: task.toString(), argument}
          )
      }
    }

    const createNodeClient = async (): Promise<Client> => {
      const context = await createNodeContext()
      cleanups.push(async () => context.peer?.close())
      return {
        name: 'node',
        run: async (task, argument) => task(context, argument as never),
        get page(): Page {
          throw new Error('Node clients have no page')
        }
      }
    }

    await use(async (name, {hasPeer = true, beforeLoad} = {}) => {
      const client =
        name === 'node'
          ? await createNodeClient()
          : await createBrowserClient(name, beforeLoad)

      await client.run((context, server) => {
        // No ICE servers: tests must not depend on the network.
        context.options = {server, rtcConfig: {iceServers: []}}
        context.received = []
        context.closes = []
        context.events = []
      }, signaling.url)

      if (name === 'node') {
        await client.run((context, rtcPolyfill) => {
          context.options.rtcPolyfill = rtcPolyfill
        }, RTCPeerConnection)
      }

      if (hasPeer) {
        await client.run(async context => {
          context.peer = await context.createPeer(context.options)
        })
      }

      return client
    })

    await Promise.all(cleanups.map(cleanup => cleanup()))
  }
})

export {expect} from '@playwright/test'

export const getPeerId = (client: Client): Promise<string> =>
  client.run(({peer}) => peer.id)

/** Keeps everything that a connection reports, for later assertions. */
export const record = (client: Client): Promise<void> =>
  client.run(({connection, received, closes}) => {
    connection.onMessage((message, metadata) =>
      received.push(metadata === undefined ? message : [message, metadata])
    )
    connection.onClose(error => closes.push(error?.code ?? 'no error'))
  })

export const getCloses = (client: Client): Promise<unknown[]> =>
  client.run(({closes}) => closes)

const acceptNext = (receiver: Client): Promise<void> =>
  receiver.run(context => {
    context.accepted = new Promise(resolve => {
      const stopListening = context.peer.onConnect(request => {
        stopListening()
        resolve(request.accept())
      })
    })
  })

/** Connects the clients and records what each side receives. */
export const connect = async (
  caller: Client,
  receiver: Client,
  options: {reliable?: boolean} = {}
): Promise<void> => {
  await acceptNext(receiver)
  await caller.run(
    async (context, [peerId, options]) => {
      context.connection = await context.peer.connect(peerId, options)
    },
    [await getPeerId(receiver), options] as const
  )
  await receiver.run(async context => {
    context.connection = await context.accepted
  })
  await Promise.all([record(caller), record(receiver)])
}
