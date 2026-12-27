// Serves site/ with the coin game, and a PeerServer for it on the same port.
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {extname} from 'node:path'
import {PeerServer} from 'peer'
import {startCoinHost} from './host.ts'

const port = Number(process.env['PORT'] ?? 8000)
const url = `http://localhost:${port}`
const signalingUrl = `${url}/peerjs`
// Never the real host's ID, so that a preview can't be mistaken for it.
const hostId = `tinypeer-site-coins-local-${randomUUID()}`
const siteRoot = new URL('../../site/', import.meta.url)
const repositoryRoot = new URL('../../', import.meta.url)

const contentTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png'
}

const readSiteFile = async (file: string): Promise<Buffer | string> => {
  // The originals rather than their copies in site/, so edits show on refresh.
  const root = file.startsWith('/examples/') ? repositoryRoot : siteRoot
  const body = await readFile(new URL(`.${file}`, root))
  return file.endsWith('.html')
    ? body.toString().replace(
        '<head>',
        `<head><script>
            globalThis.coinServer = '${signalingUrl}'
            globalThis.coinHostId = '${hostId}'
          </script>`
      )
    : body
}

// It brings its own HTTP server, and anything it doesn't handle reaches the
// middleware below.
const app = PeerServer({port, host: 'localhost', path: '/peerjs'}, () => {
  startCoinHost({id: hostId, server: signalingUrl}).then(
    () => console.log(`Site: ${url}/\nExamples: ${url}/examples/`),
    console.error
  )
})

app.use((request: IncomingMessage, response: ServerResponse) => {
  // Parsing the URL resolves any "..", so nothing outside the site is served.
  const {pathname} = new URL(request.url ?? '/', url)
  const file = pathname.endsWith('/') ? `${pathname}index.html` : pathname

  readSiteFile(file).then(
    body =>
      response
        .writeHead(200, {
          'content-type':
            contentTypes[extname(file)] ?? 'text/plain; charset=utf-8'
        })
        .end(body),
    () => response.writeHead(404).end('Not found')
  )
})
