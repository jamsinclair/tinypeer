# How to migrate from PeerJS to TinyPeer

TinyPeer does the same job as PeerJS with promises instead of events. You can
keep your PeerJS server, but **both ends must switch together**: a TinyPeer
client and a `peerjs` client can't connect to each other.

Still deciding? See
[how TinyPeer compares with PeerJS](https://tinypeer.netlify.app/peerjs-alternative/index.md).

## Before you start

Check that your app doesn't rely on any of these, which TinyPeer doesn't have:

- Connections to `peerjs` clients you can't update.
- Binary data nested inside objects. Send it as its own message, with metadata.
- Types that JSON can't hold. A `Date` arrives as a string and a `Map` as `{}`.
- `peer.listAllPeers()`.
- `peer.disconnect()`, which leaves the server but keeps connections open.
- The `label`, `token`, `pingInterval`, `referrerPolicy`, `sdpTransform`,
  `debug` and `logFunction` options.

## 1. Swap the package

```sh
npm uninstall peerjs
npm install tinypeer
```

TinyPeer is ESM-only and includes its own TypeScript types.

## 2. Update connections and messages

`connect()` returns a promise that resolves once the connection is open. The
receiving side now accepts each connection. With PeerJS:

```js
import {Peer} from 'peerjs'

const peer = new Peer()

peer.on('open', () => {
  const conn = peer.connect('friend-id')
  conn.on('open', () => conn.send('hi'))
  conn.on('data', data => console.log(data))
})

peer.on('connection', conn => {
  conn.on('data', data => console.log(data))
})

peer.on('error', error => console.error(error.type))
```

With TinyPeer:

```js
import {createPeer} from 'tinypeer'

const peer = await createPeer()

peer.onConnect(async request => {
  const conn = await request.accept()
  conn.onMessage(message => console.log(message))
})

try {
  const conn = await peer.connect('friend-id')
  conn.onMessage(message => console.log(message))
  await conn.send('hi')
} catch (error) {
  console.error(error.code)
}
```

| PeerJS                                              | TinyPeer                                                  |
| --------------------------------------------------- | --------------------------------------------------------- |
| `conn.on('open', ...)`                              | `conn = await peer.connect(id)`                           |
| `peer.on('connection', ...)`                        | `peer.onConnect(...)`, then `await request.accept()`      |
| `conn.on('data', ...)`                              | `conn.onMessage(...)`                                     |
| `conn.on('close', ...)` and `conn.on('error', ...)` | `conn.onClose(error => ...)`                              |
| `conn.send(data)`                                   | `await conn.send(message)`                                |
| `conn.peer`                                         | `conn.peerId`                                             |
| `conn.metadata`, `conn.close()`                     | The same                                                  |
| `reliable`, off by default                          | `reliable`, on by default. When off, messages can be lost |
| `serialization` option                              | Not needed: there is one format                           |

## 3. Update video and audio calls

A call is an ordinary connection, so it can carry messages too. The other side's
stream is ready when the promise resolves. With PeerJS:

```js
const call = peer.call('friend-id', camera)
call.on('stream', stream => (video.srcObject = stream))

peer.on('call', call => {
  call.answer(camera)
  call.on('stream', stream => (video.srcObject = stream))
})
```

With TinyPeer:

```js
const conn = await peer.call('friend-id', camera)
video.srcObject = conn.stream

peer.onCall(async request => {
  const conn = await request.accept(camera)
  video.srcObject = conn.stream
})
```

To decline a call, use `request.reject()` where PeerJS has `call.close()`. Each
side can send up to one audio and one video track.

## 4. Update the server settings

Skip this if you use the free public PeerJS server: it's the default here too.
Otherwise, `host`, `port`, `path` and `secure` become one URL:

```js
// PeerJS
new Peer('my-id', {
  host: 'example.com',
  port: 443,
  path: '/chat',
  secure: true
})

// TinyPeer
await createPeer({id: 'my-id', server: 'https://example.com/chat'})
```

| PeerJS                         | TinyPeer                                         |
| ------------------------------ | ------------------------------------------------ |
| `config`                       | `rtcConfig`                                      |
| `key`                          | `key`                                            |
| `peer.on('disconnected', ...)` | `peer.onStatusChange(...)`                       |
| `peer.reconnect()`             | Not needed: it reconnects for you                |
| `peer.connections`, an object  | `peer.connections`, an array of open connections |
| `peer.destroy()`               | `peer.close()`                                   |

## 5. Update error handling

Failures reject the promise you're waiting on, instead of arriving at
`peer.on('error')`. Read `error.code` instead of `error.type`.

| PeerJS                                                  | TinyPeer                                                       |
| ------------------------------------------------------- | -------------------------------------------------------------- |
| `unavailable-id`, `peer-unavailable`, `message-too-big` | The same                                                       |
| `server-error`                                          | `server-error`, or `server-unavailable` if it can't be reached |
| `invalid-key`                                           | `server-error`                                                 |
| `network`, `socket-error`, `socket-closed`              | `server-unavailable`                                           |
| `webrtc`, `negotiation-failed`                          | `connection-failed`                                            |
| `disconnected`, `not-open-yet`                          | `closed`                                                       |
| `browser-incompatible`                                  | A `TypeError` from `createPeer()`                              |
| None                                                    | `rejected`, `timeout`                                          |

## 6. Release both ends together

Old tabs still running PeerJS can't reach new ones, so ask people to refresh
after you deploy. If you have separate apps, such as a website and a kiosk,
update them at the same time.

The [API reference](https://github.com/jamsinclair/tinypeer#api) covers
everything else. If something is missing from this guide, please
[open an issue](https://github.com/jamsinclair/tinypeer/issues).

MIT licensed. Made by [Jamie Sinclair](https://github.com/jamsinclair). Not
affiliated with PeerJS.
