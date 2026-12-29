# TinyPeer 🍐 Tiny WebRTC libraries for peer-to-peer apps

Connect browsers directly to each other for data, video calls and multiplayer
games. Three small, open source tools, inspired by PeerJS.

```text
    .========================================.
    v                                        v
+--------+          +--------+          +--------+
|  peer  |<========>|  peer  |<========>|  peer  |
+--------+          +--------+          +--------+
    :                   :                    :
    :              +----------+              :
    :..............| tinyflag |..............:
                   +----------+

<==> WebRTC: data flows directly between peers
.... signalling: only helps peers find each other
```

## tinypeer 🍐

**A modern PeerJS alternative in under 5 KB.** A WebRTC library for P2P
messages, audio and video. Promise-based, written in TypeScript, with zero
dependencies. It works with existing PeerJS servers, including the free public
one.

```sh
npm install tinypeer
```

```js
import {createPeer} from 'tinypeer'

const peer = await createPeer()
const conn = await peer.connect('friend-id')

conn.onMessage(console.log)
await conn.send({text: 'Hello!'})
```

Try the [live examples](https://tinypeer.netlify.app/examples/): a
[video call](https://tinypeer.netlify.app/examples/video-call/) and a
[text chat](https://tinypeer.netlify.app/examples/chat/), each with all its code
in one HTML file.

### How much smaller than PeerJS?

| Library        | Minified + gzipped |
| -------------- | ------------------ |
| tinypeer 1.0.0 | 4.7 KB             |
| peerjs 1.5.5   | 22.7 KB            |

Both use gzip level 9. TinyPeer is measured by
[its size script](https://github.com/jamsinclair/tinypeer/blob/main/scripts/size.ts),
and PeerJS from its published `peerjs.min.js`. See
[how TinyPeer compares with PeerJS](https://tinypeer.netlify.app/peerjs-alternative/index.md).

[TinyPeer on GitHub](https://github.com/jamsinclair/tinypeer)

## tinyroom 🏠

**Multiplayer rooms without a game server.** One player's tab hosts the room and
everyone else joins over WebRTC. State syncs itself, and players keep their
place through a refresh. Under 9 KB, TinyPeer included.

```sh
npm install tinyroom
```

```js
import {createRoom} from 'tinyroom'
import {game} from './game.js' // Your rules

const room = await createRoom(game)

room.onChange(state => draw(state))
room.send('move', 1)
```

[TinyRoom on GitHub](https://github.com/jamsinclair/tinyroom)

## tinyflag 🏁

**A tiny WebRTC signalling server.** Host your own alternative to PeerJS Server
(PeerServer) for TinyPeer apps. Written in Rust, it handles 10,000 connections
on a server with 128 MB of memory.

```sh
docker run -p 127.0.0.1:8469:8469 \
  --ulimit nofile=11200:11200 \
  ghcr.io/jamsinclair/tinyflag:0.1
```

[tinyflag on GitHub](https://github.com/jamsinclair/tinyflag)

## Questions

### Is TinyPeer compatible with PeerJS?

With PeerJS servers, yes. With PeerJS clients, no: both ends of a connection
need TinyPeer. There is a
[guide to migrating from PeerJS](https://tinypeer.netlify.app/migrate-from-peerjs/index.md).

### Does peer-to-peer WebRTC need a server?

Only a little. A signalling server helps peers find each other, then data flows
directly between them. TinyPeer uses PeerJS's public server by default, so you
can start without running any. Some strict networks also need a TURN server to
relay the data, which you add yourself.

### Which one do I need?

Use tinyroom for multiplayer games and shared state, and tinypeer for chat, file
sharing, video calls or your own protocol. Add tinyflag when you want to run
your own signalling server.

MIT licensed. Made by [Jamie Sinclair](https://github.com/jamsinclair). Not
affiliated with PeerJS.
