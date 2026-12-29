# TinyPeer: a small, modern PeerJS alternative

TinyPeer is a WebRTC library for peer-to-peer messages, audio and video. Like
PeerJS, it connects two browsers using a simple ID. It's about a fifth of the
size, uses promises, and reconnects to the server for you.

It works with PeerJS servers, but not with PeerJS clients.

## TinyPeer vs PeerJS

|                          | TinyPeer 1.0.0                | PeerJS 1.5.5                                          |
| ------------------------ | ----------------------------- | ----------------------------------------------------- |
| Size, minified + gzipped | 4.7 KB                        | 22.7 KB                                               |
| Dependencies             | None                          | 4                                                     |
| API                      | Promises                      | Events                                                |
| Lost server connection   | Reconnects by itself          | You call `peer.reconnect()`                           |
| Incoming connections     | You accept or reject each one | Data connections open by themselves. You answer calls |
| Messages during a call   | Yes, on the same connection   | Needs a second connection                             |
| Cancel an attempt        | `AbortSignal`                 | `conn.close()`                                        |
| Data formats             | JSON, or binary with metadata | BinaryPack, JSON, raw, or MessagePack                 |
| Older browsers           | No, needs a recent one        | Yes, smooths over differences                         |
| License                  | MIT                           | MIT                                                   |

Both sizes use gzip level 9: TinyPeer from
[its size script](https://github.com/jamsinclair/tinypeer/blob/main/scripts/size.ts),
and PeerJS from its published `peerjs.min.js`.

## The same app in both

Connect to a friend and say hello. With PeerJS:

```js
import {Peer} from 'peerjs'

const peer = new Peer()

peer.on('open', () => {
  const conn = peer.connect('friend-id')
  conn.on('data', data => console.log(data))
  conn.on('open', () => conn.send('Hello!'))
})
```

With TinyPeer:

```js
import {createPeer} from 'tinypeer'

const peer = await createPeer()
const conn = await peer.connect('friend-id')

conn.onMessage(message => console.log(message))
await conn.send('Hello!')
```

## When to choose TinyPeer

- You're starting a new app, or can update every client at once.
- Download size matters to you.
- You want `async` and `await`, with errors where they happen.
- Your users are on phones or patchy networks, and you don't want to write the
  code that gets them back to the server.

## When to choose PeerJS

- You need to talk to existing PeerJS clients that you can't update.
- You support older browsers.
- You send objects with binary data nested inside them.
- You use `peer.listAllPeers()` to discover who's online.
- You want the library with the longer track record and larger community.
  TinyPeer is much newer.

## Questions

### Can I keep my PeerJS server?

Yes. TinyPeer works with PeerServer, including the free public one, which it
uses by default. You can also host
[tinyflag](https://tinypeer.netlify.app/index.md#tinyflag), a smaller signalling
server made for TinyPeer.

### Will it connect where PeerJS couldn't?

Not by itself. Both use WebRTC, and neither has a working TURN server by
default, as the public ones PeerJS points to are offline. On strict networks,
either one needs a TURN server that you add yourself.

### Is it hard to switch?

Most of the API has a direct equivalent. The
[guide to migrating from PeerJS](https://tinypeer.netlify.app/migrate-from-peerjs/index.md)
goes through it step by step.

MIT licensed. Made by [Jamie Sinclair](https://github.com/jamsinclair). Not
affiliated with PeerJS.
