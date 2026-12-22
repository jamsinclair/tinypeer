import {readFile} from 'node:fs/promises'
import {createServer, type Server} from 'node:http'
import type {AddressInfo} from 'node:net'
import {extname} from 'node:path'
import {PeerServer} from 'peer'

const contentTypes: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript'
}

export type TestServer = {url: string; close: () => Promise<void>}

const toTestServer = (server: Server): TestServer => ({
  url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  close: () =>
    new Promise(resolve => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
})

/** Serves this repository, so that pages can load the built library. */
export const startFileServer = async (): Promise<TestServer> => {
  const root = new URL('../', import.meta.url)
  const server = createServer(async (request, response) => {
    const {pathname} = new URL(request.url!, 'http://localhost')

    try {
      const body = await readFile(new URL(`.${pathname}`, root))
      response.setHeader(
        'content-type',
        contentTypes[extname(pathname)] ?? 'text/plain'
      )
      response.end(body)
    } catch {
      response.writeHead(404).end()
    }
  })

  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  return toTestServer(server)
}

export type SignalingServer = TestServer & {port: number}

/** An unmodified PeerServer. Closing it also drops its open WebSockets. */
export const startPeerServer = async (
  options: Parameters<typeof PeerServer>[0] = {}
): Promise<SignalingServer> => {
  const sockets = new Set<{destroy: () => void}>()
  const server = await new Promise<Server>(resolve => {
    PeerServer({port: 0, host: '127.0.0.1', ...options}, started =>
      resolve(started as Server)
    )
  })
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })

  const {url, close} = toTestServer(server)
  return {
    url,
    port: Number(new URL(url).port),
    close: () => {
      sockets.forEach(socket => socket.destroy())
      return close()
    }
  }
}
