# TinyPeer 🍐

[![npm version](https://img.shields.io/npm/v/tinypeer.svg)](https://www.npmjs.com/package/tinypeer)
[![license](https://img.shields.io/npm/l/tinypeer.svg)](#license)
[![bundlephobia minzipped size](https://badgen.net/bundlephobia/minzip/tinypeer)](https://bundlephobia.com/package/tinypeer)

A minimalistic, peer-to-peer WebRTC library for the browser. Works with PeerJS
servers.

A younger sibling to [PeerJS](https://github.com/peers/peerjs) focused on
simplicity, modern features, and a tiny bundle size.

Also see:

- [tinyroom 🏠](https://github.com/jamsinclair/tinyroom) - A tiny multiplayer
  room library built on TinyPeer. Perfect for real-time games and collaborative
  apps.
- [tinyflag 🏁](https://github.com/jamsinclair/tinyflag) - A tiny signalling
  server for tinypeer that is lightweight and easy to deploy

## Why TinyPeer?

- **Simple** - Functional design, minimal API surface
- **Modern** - TypeScript, ESM-only, Promise-based
- **Full-featured** - Messages of any size, plus audio and video calls
- **Resilient** - Reconnects to the server for you
- **Tiny** - Under 5 KB minified + gzipped
- **Zero dependencies**

Build multiplayer games, collaborative tools, video chat apps, and real-time
experiences without running your own backend.

> [!NOTE]
> TinyPeer shares PeerJS's servers, but not its protocol. Both ends of a
> connection need to run TinyPeer.

## Installation

```sh
npm install tinypeer
```

## Quick Start

### Host accepting connections

```js
import {createPeer} from 'tinypeer'

const peer = await createPeer({id: 'host-peer-id'})

peer.onConnect(async request => {
  const conn = await request.accept()
  console.log(`${conn.peerId} connected`)

  conn.onMessage(message => {
    console.log('Received:', message)
  })

  await conn.send({text: 'Welcome!'})
})

console.log(`Listening with ID: ${peer.id}`)
```

### Client connecting to the host

```js
import {createPeer} from 'tinypeer'

const peer = await createPeer()

const conn = await peer.connect('host-peer-id', {
  metadata: {username: 'Alice'}
})

conn.onMessage(message => {
  console.log('Received:', message)
})

await conn.send({text: 'Hello!'})
```

## Examples

### Video call

```js
import {createPeer} from 'tinypeer'

// Alice calls Bob
const alice = await createPeer({id: 'alice'})
const camera = await navigator.mediaDevices.getUserMedia({
  video: true,
  audio: true
})

const conn = await alice.call('bob', camera)
remoteVideoEl.srcObject = conn.stream

// Turn the camera off when the call ends
conn.onClose(() => camera.getTracks().forEach(track => track.stop()))
```

```js
import {createPeer} from 'tinypeer'

// Bob answers, on another device
const bob = await createPeer({id: 'bob'})

bob.onCall(async request => {
  if (!confirm(`Answer ${request.peerId}?`)) {
    request.reject()
    return
  }

  const camera = await navigator.mediaDevices.getUserMedia({
    video: true,
    audio: true
  })
  const stopCamera = () => camera.getTracks().forEach(track => track.stop())

  try {
    const conn = await request.accept(camera)
    remoteVideoEl.srcObject = conn.stream
    conn.onClose(stopCamera)
  } catch (error) {
    // Alice may have given up while we were getting ready
    stopCamera()
    console.error(error)
  }
})
```

A call is an ordinary connection, so you can send messages during it too.

#### Calling without a camera

You don't need a camera or microphone to receive a call, or to make one. Leave
the stream out to only watch and listen:

```js
const conn = await peer.call('bob')
remoteVideoEl.srcObject = conn.stream
```

`request.accept()` works the same way. The two sides don't have to match either:
call with only a microphone, and you still get Bob's video if he sends it.

```js
const microphone = await navigator.mediaDevices.getUserMedia({audio: true})
const conn = await peer.call('bob', microphone)
```

#### Sharing your screen or switching camera

Swap the video track during the call. Nothing reconnects, your microphone stays
on, and the new picture appears in the same video element on the other side.

```js
const screen = await navigator.mediaDevices.getDisplayMedia()
const [screenTrack] = screen.getVideoTracks()
const [cameraTrack] = camera.getVideoTracks()

const sender = conn.peerConnection
  .getSenders()
  .find(sender => sender.track?.kind === 'video')
await sender.replaceTrack(screenTrack)

// Go back to the camera when you press the browser's "Stop sharing" button
screenTrack.addEventListener('ended', () => sender.replaceTrack(cameraTrack))
```

This only works if you were already sending video. If not, make a second call.

#### Adding video later, or a second stream

Make another call to the same peer. Use this to add video to a chat or an audio
call, or to show your screen alongside your camera.

```js
const screenCall = await peer.call(conn.peerId, screen, {
  metadata: {type: 'screen'}
})
```

They answer it in `onCall()` like any other call, and can tell what it is from
`request.metadata`. Each call is a separate entry in `peer.connections`, so
broadcast messages to only one of them.

#### Muting

```js
camera.getAudioTracks().forEach(track => (track.enabled = false))
```

The same works for video, which turns black. The other side isn't told, so send
a message if you want to show a muted icon.

### Broadcasting to multiple peers

```js
import {createPeer} from 'tinypeer'

const host = await createPeer({id: 'room-host'})

host.onConnect(async request => {
  const conn = await request.accept()

  // Pass each message on to everyone else
  conn.onMessage(message => {
    for (const other of host.connections) {
      if (other !== conn) {
        other.send({from: conn.peerId, message}).catch(console.error)
      }
    }
  })
})
```

To send everyone home but stay online, close each connection. To leave
completely, use `host.close()`.

```js
for (const conn of peer.connections) {
  conn.close()
}
```

### Live examples

Try the [video call](https://tinypeer.netlify.app/examples/video-call/) and
[chat](https://tinypeer.netlify.app/examples/chat/) online, or run them from the
[`examples/`](examples/) directory:

```sh
pnpm install
pnpm examples
```

Then open <http://localhost:8000/examples/>.

## API

Every `on...` method returns a function that removes the handler. If something
arrives before you've added a handler, it waits for you. The exception is
`onStatusChange`, which only reports changes from then on.

### `createPeer(options?): Promise<Peer>`

Creates a new peer. Resolves when it's connected to the signaling server.

```js
const peer = await createPeer({
  id: 'my-peer', // Random if not provided
  token: savedToken, // Keeps the ID after a refresh. See below
  server: 'https://0.peerjs.com', // PeerJS server, including any path
  key: 'peerjs', // The server's API key
  rtcConfig: {iceServers: [{urls: 'stun:stun.example.com'}]}, // Custom RTCConfiguration
  maxRetryDelayMs: 30_000, // Longest wait between attempts to reach the server again
  maxMessageSize: 64 * 1024 * 1024, // Largest message to receive, in bytes
  stayOnline: true // Never go idle. Default: true if you set an id, otherwise false
})
```

All of these are optional. By default you get the public PeerJS cloud server and
Google's public STUN server. There's also `rtcPolyfill`, for [Node](#node).

#### Using a TURN server

Some strict networks block direct connections, so peers on them need a TURN
server to relay their (encrypted) traffic. There isn't one by default. To add
one, use a hosted service or run your own, such as
[coturn](https://github.com/coturn/coturn), and pass it in `rtcConfig`:

```js
const peer = await createPeer({
  rtcConfig: {
    iceServers: [
      {urls: 'stun:stun.l.google.com:19302'},
      {urls: 'turn:turn.example.com:3478', username, credential}
    ]
  }
})
```

Anyone using your page can read these credentials, so have your backend create
short-lived ones.

#### Keeping your ID

To take your ID back after a refresh, save `peer.token` and pass it back in as
`token`. Without it, the server may refuse your ID for up to 90 seconds after
your network drops. The token is a secret: anyone who has it can take over your
ID. Only one live peer should use a token at a time, or they will compete for
the ID.

```js
const peer = await createPeer({id: 'lobby'})
localStorage.setItem('lobby-token', peer.token)

// After a refresh
const again = await createPeer({
  id: 'lobby',
  token: localStorage.getItem('lobby-token') ?? undefined
})
```

Anyone who knows your ID can send you a request, so use hard-to-guess IDs and
check who's asking before you accept. At most 20 requests can wait for an answer
at once. Any more are declined straight away.

### `Peer`

**Properties:**

- `id` - Your peer ID
- `token` - The secret that proves you own `id`.
  [Save it](#createpeeroptions-promisepeer) to keep the ID after a refresh
- `status` - `'online'`, `'offline'`, [`'idle'`](#going-idle) or `'closed'`
- `connections` - A read-only array of your open connections, including calls

**Methods:**

- `connect(peerId, options?)` - Connect to another peer
- `call(peerId, stream?, options?)` - Call another peer with audio or video
- `onConnect(handler)` - Handle incoming connections
- `onCall(handler)` - Handle incoming calls
- `onStatusChange(handler)` - Know when you go offline or come back
- `close()` - Close every connection and release your ID

#### `peer.connect(peerId, options?): Promise<Connection>`

Connects to another peer. Resolves when they've accepted and the connection is
ready to use.

```js
const conn = await peer.connect('other-peer', {
  metadata: {username: 'Alice'}, // Any JSON value, shown to the other side
  reliable: true, // If false, messages may be lost or arrive out of order
  signal: AbortSignal.timeout(10_000) // Cancels the attempt
})
```

All of the options are optional, and `reliable` is on by default. Aborting
rejects with the signal's own reason, just like `fetch`. Once the connection is
open, the signal has no effect.

#### `peer.call(peerId, stream?, options?): Promise<Connection>`

Works like `connect()`, but with a stream. Leave the stream out if you only want
to receive.

```js
const camera = await navigator.mediaDevices.getUserMedia({video: true})
const conn = await peer.call('other-peer', camera, {
  metadata: {username: 'Alice'}
})
videoEl.srcObject = conn.stream
```

#### `peer.onConnect(handler)` and `peer.onCall(handler)`

Run when another peer wants to connect to you or call you. Nothing is open until
you accept the [request](#connectionrequest).

```js
peer.onConnect(async request => {
  console.log('Metadata:', request.metadata)
  const conn = await request.accept()
  await conn.send('Welcome!')
})
```

#### `peer.onStatusChange(handler)`

Runs when your connection to the server changes. If it drops, TinyPeer keeps
retrying with the same ID, so there's nothing for you to do. Open connections
carry on as normal.

```js
peer.onStatusChange((status, error) => {
  console.log(status, error?.code) // For example: offline server-unavailable
})
```

#### Going idle

Once connected, peers talk directly and only need the server to be found by
others. So a peer that only connects out, such as a player joining a game,
leaves the server after about 5 seconds and its status becomes `'idle'`. Its
connections carry on as normal.

A peer goes idle when it:

- has at least one open connection, and none still being made
- has no `onConnect()` or `onCall()` handler
- didn't choose its own `id`, as someone else could take it meanwhile

Calling `connect()` or `call()`, or adding one of those handlers, brings it back
with the same ID. Until then, others who try to reach it get `peer-unavailable`.
Use `stayOnline: true` to turn this off, or `stayOnline: false` to allow it with
your own `id`.

### `ConnectionRequest`

**Properties:**

- `peerId` - Who's asking
- `metadata` - The metadata they sent, if any
- `signal` - An `AbortSignal` that aborts if the request ends without a
  connection

**Methods:**

- `accept(stream?)` - Accept, and get a `Promise<Connection>`. Only calls can
  take a stream
- `reject()` - Decline. The other side's attempt rejects with the code
  `rejected`

The `signal` is handy for taking down your "incoming call" screen if the caller
gives up:

```js
peer.onCall(request => {
  incomingCallEl.showModal()
  request.signal.addEventListener('abort', () => incomingCallEl.close())
})
```

### `Connection`

**Properties:**

- `peerId` - Who's on the other side
- `metadata` - The metadata passed to `connect()` or `call()`, if any. You can
  [store your own](#connmetadata) here too
- `stream` - The other side's `MediaStream`, or `null` if they aren't sending
  one
- `peerConnection` - The underlying `RTCPeerConnection`

**Methods:**

- `send(message, metadata?)` - Send a message
- `onMessage(handler)` - Handle incoming messages
- `onClose(handler)` - Handle the connection closing
- `close()` - Close the connection

#### `conn.metadata`

Starts out as whatever the caller passed, on both sides. You can replace it with
any JSON value to keep track of who's who:

```js
conn.metadata = {name: 'Alice', score: 0}

// Later on
for (const {peerId, metadata} of peer.connections) {
  console.log(peerId, metadata)
}
```

Your changes stay with you and aren't sent to the other side. The original value
comes from the caller, so check it before you trust it.

#### `conn.send(message, metadata?): Promise<void>`

Sends a string, any JSON value, or binary data (`ArrayBuffer`, typed arrays,
`Blob` or `File`). Resolves once the message has been handed to WebRTC, which
doesn't confirm that it arrived.

```js
// Send JSON
await conn.send({type: 'move', x: 10, y: 20})

// Send binary with metadata
await conn.send(file, {name: file.name, type: file.type})
```

**Note:** Binary data can't be nested in JSON. Use the metadata parameter
instead:

```js
// ❌ Won't work
await conn.send({image: new Uint8Array([1, 2, 3])})

// ✅ Works
await conn.send(new Uint8Array([1, 2, 3]), {type: 'image'})
```

#### `conn.onMessage(handler)`

Runs when a message arrives. Binary data always arrives as a `Uint8Array`.

```js
conn.onMessage((message, metadata) => {
  if (message instanceof Uint8Array) {
    console.log('Binary:', message.byteLength, 'bytes', metadata)
  } else if (typeof message === 'string') {
    console.log('String:', message)
  } else {
    console.log('JSON:', message)
  }
})
```

In TypeScript, you can say what you're expecting:

```ts
type Chat = {name: string; text: string}

conn.onMessage<Chat>(message => console.log(message.text))
```

This doesn't validate anything, so check messages from peers you don't trust.

#### `conn.onClose(handler)`

Runs when the connection closes. You only get an `error` if the connection was
lost.

```js
conn.onClose(error => {
  console.log(error ? `Lost: ${error.message}` : 'Closed')
})
```

Lost connections aren't restarted, but you're free to connect again.

#### `conn.close()`

Closes the connection for both sides, after delivering any messages you've
already sent. Media stops right away.

### Errors

When something goes wrong you get a `PeerError` with a `code`. Incorrect
arguments give you a `TypeError` instead.

```js
import {createPeer, PeerError} from 'tinypeer'

const peer = await createPeer()

try {
  await peer.connect('nobody')
} catch (error) {
  if (error instanceof PeerError) {
    console.log(error.code) // 'peer-unavailable'
  }
}
```

| Code                 | Meaning                                              |
| -------------------- | ---------------------------------------------------- |
| `unavailable-id`     | Another peer has this ID.                            |
| `server-unavailable` | The server can't be reached.                         |
| `server-error`       | The server refused us, for example for a bad key.    |
| `server-full`        | It is full. PeerServer sends `server-error`.         |
| `peer-unavailable`   | No peer with that ID is online.                      |
| `rejected`           | The other side declined.                             |
| `timeout`            | No answer within 60 seconds.                         |
| `connection-failed`  | A direct connection couldn't be made, or was lost.   |
| `message-too-big`    | Too big for an unreliable connection, or to receive. |
| `closed`             | The peer, request or connection is already closed.   |

## Good to know

### Messages

- Large messages are split up and put back together for you. They're held in
  memory at both ends, with no progress events. A message bigger than
  `maxMessageSize` (64 MiB by default) closes the connection, with
  `message-too-big` at the receiving end.
- With `reliable: false`, a message has to fit in one 64 KiB frame, including a
  small header. Otherwise `send()` rejects with `message-too-big`. To send more,
  use a reliable connection, or split the data yourself and handle pieces that
  go missing or arrive out of order.
- Keep unreliable messages under about 1 KB if you can. Bigger ones travel as
  several packets, and losing any one of them loses the whole message.
- Normal JSON rules apply: a `Date` arrives as a string and a `Map` as `{}`. A
  bare `undefined` or function throws a `TypeError`.
- Only binary messages can have metadata. With JSON, put it in the message.
- Lone surrogates in strings are replaced with `U+FFFD`, as `TextEncoder` does.

### Calls

- TinyPeer never stops your tracks. Turn the camera off yourself when you're
  done.
- Each side can send up to one audio and one video track.
- You can't add a stream to an open connection. You can
  [swap a track](#sharing-your-screen-or-switching-camera) or
  [make another call](#adding-video-later-or-a-second-stream) instead.

### Connections

- A request has 60 seconds to be answered, then 30 seconds to open.
- If the server goes silent, TinyPeer notices within about 30 seconds, or 5 when
  the network returns, the page is shown again or you connect to someone.
- If you're offline, new attempts wait for the server within those same 60
  seconds. Retries are at most 30 seconds apart, or `maxRetryDelayMs` if you set
  it. When the network returns or the page is shown again, TinyPeer retries
  almost immediately.
- Leaving the page closes your connections immediately.
- To listen for events on `conn.peerConnection`, use `addEventListener()`.
  TinyPeer uses its `on...` properties.

## Advanced

### Running your own server

Run [tinyflag](https://github.com/jamsinclair/tinyflag), a tiny signalling
server made for TinyPeer:

```sh
docker run -p 127.0.0.1:8469:8469 --ulimit nofile=11200:11200 ghcr.io/jamsinclair/tinyflag:0.1
```

Then point TinyPeer at it:

```js
const peer = await createPeer({server: 'http://localhost:8469'})
```

Pages served over HTTPS need an HTTPS server, so put a proxy such as Caddy or
Cloudflare in front. See
[HTTPS and proxies](https://github.com/jamsinclair/tinyflag#https-and-proxies)
in the tinyflag README, which also covers settings and scaling.

TinyPeer also works with the
[PeerServer](https://github.com/peers/peerjs-server), which is the `peer`
package on npm:

```sh
npx peer --port 9000
```

Then point TinyPeer at it:

```js
const peer = await createPeer({server: 'http://localhost:9000'})
```

### Node

TinyPeer runs in Node 22 or later if you bring your own `RTCPeerConnection`, for
example from [werift](https://github.com/shinyoshiaki/werift-webrtc) 0.29.0 or
later. Older versions of werift can send messages but not receive them. Only
messages work in Node, not streams.

```js
import {createPeer} from 'tinypeer'
import {RTCPeerConnection} from 'werift'

const peer = await createPeer({rtcPolyfill: RTCPeerConnection})
```

## Upgrading from 0.2.0

1.0.0 is a full rewrite, so there are a few things to change from 0.2.0, but
most of it is renaming. In return, you get automatic reconnection, messages of
any size, and calls that can carry messages too.

The biggest change is that you now accept a connection before it opens:

```js
// Before
peer.on('connection', conn => {
  conn.on('data', data => console.log(data))
})

// After
peer.onConnect(async request => {
  const conn = await request.accept()
  conn.onMessage(message => console.log(message))
})
```

The rest should feel familiar:

| 0.2.0                                            | 1.0.0                                                                       |
| ------------------------------------------------ | --------------------------------------------------------------------------- |
| `host`, `port`, `path`, `secure`                 | One [`server`](#running-your-own-server) URL. Leave off the final `/peerjs` |
| `token`                                          | [`token`](#createpeeroptions-promisepeer), to keep your ID after a refresh  |
| `pingInterval`                                   | Gone. TinyPeer handles this itself                                          |
| `codec`                                          | Gone. Encode to a `Uint8Array` yourself and send that                       |
| `createDataPeer()`                               | `createPeer()`                                                              |
| `connectionTimeout`                              | `signal: AbortSignal.timeout(ms)`                                           |
| `conn.peer`, `call.peer`                         | `conn.peerId`, `request.peerId`                                             |
| `conn.on('data', ...)`                           | `conn.onMessage(...)`                                                       |
| `conn.on('close', ...)`, `conn.on('error', ...)` | `conn.onClose(error => ...)`                                                |
| `conn.send(json, metadata)`                      | Only binary can have metadata. Put it in the message instead                |
| `call = peer.call(id, stream)`                   | `conn = await peer.call(id, stream)`                                        |
| `await call.stream`, `call.on('stream', ...)`    | `conn.stream`                                                               |
| `peer.on('call', call => ...)`                   | `peer.onCall(request => ...)`                                               |
| `call.answer(stream)`, `call.reject()`           | `conn = await request.accept(stream)`, `request.reject()`                   |
| `call.close()` before an answer                  | Abort the `signal` you passed to `peer.call()`                              |
| `peer.destroy()`                                 | `peer.close()`                                                              |
| `peer.disconnect()`                              | `peer.close()`. Both close your connections                                 |
| `MediaConnection`, `CallOptions` types           | `Connection`, `ConnectOptions`                                              |

A few things behave differently too:

- Handlers add up. Adding a second one no longer replaces the first, and each
  `on...` method returns a function that removes its handler.
- Open connections carry on if the server goes away, instead of closing.
- With `reliable: false`, messages can now arrive out of order, and each has to
  fit in 64 KiB.
- Calls take at most one audio and one video track.
- Attempts wait up to 60 seconds for an answer, instead of 30 seconds overall.
- A peer that only connects to others may [go idle](#going-idle).

One thing to plan for: 0.2.0 and 1.0.0 can't talk to each other, so update both
ends together. If you get stuck, please
[open an issue](https://github.com/jamsinclair/tinypeer/issues). Happy to help!

## Migrating from PeerJS

**Both ends must switch together.** A TinyPeer client and a `peerjs` client
cannot connect to each other, even on the same server.

The main difference is that TinyPeer uses promises where PeerJS uses events, and
the receiving side accepts each connection. With PeerJS:

```js
import {Peer} from 'peerjs'

const peer = new Peer()

peer.on('open', () => {
  const conn = peer.connect('the-other-peers-id')
  conn.on('open', () => conn.send('hi'))
  conn.on('data', data => console.log(data))
  conn.on('error', error => console.error(error.type))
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
  const conn = await peer.connect('the-other-peers-id')
  conn.onMessage(message => console.log(message))
  await conn.send('hi')
} catch (error) {
  console.error(error.code)
}
```

### Peer

| PeerJS                                             | TinyPeer                                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `new Peer(id, options)` and `peer.on('open', ...)` | `await createPeer({id})`                                                                         |
| `host`, `port`, `path`, `secure` options           | One `server` URL                                                                                 |
| `config` option                                    | `rtcConfig`                                                                                      |
| `key` option                                       | `key`                                                                                            |
| `peer.id`                                          | `peer.id`                                                                                        |
| `peer.on('disconnected', ...)`                     | `peer.onStatusChange(...)`                                                                       |
| `peer.disconnect()`                                | No equivalent. Use `request.reject()` to turn people away, or `peer.close()` to leave completely |
| `peer.reconnect()`                                 | Not needed: reconnection is automatic                                                            |
| `peer.connections`                                 | `peer.connections`, an array of open connections                                                 |
| `peer.destroy()`                                   | `peer.close()`                                                                                   |
| `peer.on('error', ...)`                            | Rejected promises, `peer.onStatusChange(...)` and `conn.onClose(...)`                            |

### Messages

| PeerJS                                               | TinyPeer                                                               |
| ---------------------------------------------------- | ---------------------------------------------------------------------- |
| `conn = peer.connect(id)` and `conn.on('open', ...)` | `conn = await peer.connect(id)`                                        |
| `peer.on('connection', conn => ...)`                 | `peer.onConnect(request => ...)`, then `conn = await request.accept()` |
| `conn.peer`                                          | `conn.peerId`                                                          |
| `conn.metadata`                                      | `conn.metadata`                                                        |
| `conn.send(data)`                                    | `await conn.send(message)`                                             |
| `conn.on('data', ...)`                               | `conn.onMessage(...)`                                                  |
| `conn.close()`                                       | `conn.close()`                                                         |
| `conn.on('close', ...)`, `conn.on('error', ...)`     | `conn.onClose(error => ...)`                                           |
| `reliable` option, off by default                    | `reliable`, on by default. When off, messages can be lost              |
| `serialization` option                               | Not needed: there is [one format](#messages)                           |

### Calls

A call is an ordinary connection, so everything in the table above works on it
too.

| PeerJS                           | TinyPeer                                     |
| -------------------------------- | -------------------------------------------- |
| `conn = peer.call(id, stream)`   | `conn = await peer.call(id, stream)`         |
| `peer.on('call', conn => ...)`   | `peer.onCall(request => ...)`                |
| `conn.answer(stream)`            | `conn = await request.accept(stream)`        |
| `conn.close()` without answering | `request.reject()`                           |
| `conn.on('stream', ...)`         | `conn.stream`, set once the promise resolves |

### Error codes

Read `error.code` instead of `error.type`. Codes keep their PeerJS names, except
where one TinyPeer code covers several.

| PeerJS                                     | TinyPeer                                                       |
| ------------------------------------------ | -------------------------------------------------------------- |
| `unavailable-id`                           | `unavailable-id`                                               |
| `peer-unavailable`                         | `peer-unavailable`                                             |
| `message-too-big`                          | `message-too-big`                                              |
| `server-error`                             | `server-error`, or `server-unavailable` if it can't be reached |
| `invalid-key`                              | `server-error`                                                 |
| `network`, `socket-error`, `socket-closed` | `server-unavailable`                                           |
| `webrtc`, `negotiation-failed`             | `connection-failed`                                            |
| `disconnected`, `not-open-yet`             | `closed`                                                       |
| `browser-incompatible`                     | A `TypeError` from `createPeer()`                              |
| None                                       | `rejected`, `timeout`                                          |

### Not supported

- Talking to `peerjs` clients.
- Bundled serializers such as BinaryPack and MessagePack are not supported.
  Nested binary is not supported, and types such as `Date` are not preserved.
  You can still import these libraries and use them manually and handle
  serialization yourself.
- `peer.disconnect()`, which leaves the server but keeps connections open.
- `peer.listAllPeers()`.
- The `label`, `pingInterval`, `referrerPolicy`, `sdpTransform`, `debug` and
  `logFunction` options.
- The `iceStateChanged` event. Listen on `conn.peerConnection`.

## Browser Support

Aims to support all modern browsers with WebRTC support.

Part of PeerJS's bundle size comes from supporting old browsers and smoothing
over their WebRTC differences. TinyPeer uses modern APIs and assumes a recent
browser.

If you run into a notable browser quirk or bug, please
[open an issue](https://github.com/jamsinclair/tinypeer/issues).

## Development

```sh
pnpm install
pnpm exec playwright install chromium firefox
pnpm verify
```

`pnpm verify` runs the format check, type check, lint, build, tests and size
check.

## License

MIT

## Acknowledgements

Inspired by:

- [PeerJS](https://peerjs.com/)
- [Trystero](https://github.com/dmotz/trystero)
