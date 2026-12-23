// Serves examples/ and dist/, with a PeerServer for signaling on the same port.
import {readFile} from 'node:fs/promises'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {extname, join, sep} from 'node:path'
import {PeerServer} from 'peer'

const port = Number(process.env['PORT'] ?? 8000)
const root = join(import.meta.dirname, '..')
const folders = ['examples', 'dist'].map(folder => join(root, folder) + sep)

const contentTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8'
}

const serveFile = async (
  pathname: string
): Promise<{type: string; body: Buffer}> => {
  const path = join(
    root,
    decodeURIComponent(pathname),
    pathname.endsWith('/') ? 'index.html' : ''
  )

  // join() resolves any "..", including ones that were percent-encoded.
  if (!folders.some(folder => path.startsWith(folder))) {
    throw new Error('Outside the served folders')
  }

  return {
    type: contentTypes[extname(path)] ?? 'application/octet-stream',
    body: await readFile(path)
  }
}

// PeerServer brings its own HTTP server, and anything it doesn't handle reaches
// the middleware below.
const app = PeerServer({port, host: 'localhost', path: '/peerjs'}, () =>
  console.log(`Examples: http://localhost:${port}/`)
)

app.use((request: IncomingMessage, response: ServerResponse) => {
  const {pathname, search} = new URL(`http://localhost${request.url}`)

  if (pathname === '/' || pathname === '/examples') {
    response.writeHead(302, {location: `/examples/${search}`}).end()
    return
  }

  void serveFile(pathname).then(
    ({type, body}) => response.writeHead(200, {'content-type': type}).end(body),
    () => response.writeHead(404).end('Not found')
  )
})
