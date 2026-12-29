# Changelog

## 1.1.1

### Changed

- The default `rtcConfig` no longer includes PeerJS's TURN servers, as they are
  offline. Peers that can't connect directly need
  [your own TURN server](README.md#using-a-turn-server).

## 1.1.0

### Added

- The `token` option, and `peer.token`. Save the token and pass it back in to
  take your ID back after a refresh, instead of waiting for the server to
  release it. Keep it secret, as anyone who has it can take over the ID.

### Fixed

- After a dropped network, a peer can take its ID back straight away, instead of
  waiting up to 90 seconds or timing out, when the server still holds the old
  connection.

## 1.0.0

A full rewrite. See [Upgrading from 0.2.0](README.md#upgrading-from-020) for
what to change.

### Changed

- **BREAKING**: Can't connect to peers running 0.2.0 or earlier. Update both
  ends together.
- **BREAKING**: Incoming connections and calls must be accepted before they
  open, using `peer.onConnect()` and `peer.onCall()`.
- **BREAKING**: `on(event, handler)` is replaced by methods such as
  `conn.onMessage()` and `conn.onClose()`. Adding a second handler no longer
  replaces the first.
- **BREAKING**: `peer.call()` returns a promise for an ordinary connection, so
  calls can carry messages too. The other side's stream is `conn.stream`, or
  `null` if they aren't sending one.
- **BREAKING**: The `host`, `port`, `path` and `secure` options are replaced by
  a single `server` URL.
- **BREAKING**: `peer.destroy()` is now `peer.close()`, and `conn.peer` is now
  `conn.peerId`.
- **BREAKING**: The `connectionTimeout` option is replaced by `signal`. Attempts
  wait up to 60 seconds for an answer by default, instead of 30 seconds overall.
- **BREAKING**: Only binary messages can have metadata.
- **BREAKING**: With `reliable: false`, messages can arrive out of order and
  must fit in 64 KiB.
- **BREAKING**: Calls take at most one audio and one video track.
- **BREAKING**: The `MediaConnection` and `CallOptions` types are replaced by
  `Connection` and `ConnectOptions`.
- Open connections carry on when the connection to the server is lost, instead
  of closing.
- The default `rtcConfig` uses PeerJS's STUN and TURN servers, so peers that
  can't connect directly can be relayed.

### Added

- Automatic reconnection to the server, with `peer.status` and
  `peer.onStatusChange()`. A server that goes silent is noticed within about 30
  seconds, or 5 when the network returns, the page is shown again or you connect
  to someone. Requests lost that way are sent again.
- Peers that only connect to others leave the server once connected, with the
  status `'idle'`, and return when needed. Use `stayOnline` to change this.
- The `maxRetryDelayMs` option, which limits the wait between those retries.
- Reliable connections can send messages of any size, up to the receiver's
  `maxMessageSize` (64 MiB by default).
- `PeerError`, with a `code` for each kind of failure. Servers can send the code
  `server-full` when they have no room.
- Connection attempts can be cancelled with an `AbortSignal`.
- `peer.connections`, a list of your open connections.
- `conn.peerConnection`, the underlying `RTCPeerConnection`.
- `Blob` and `File` messages, which arrive as a `Uint8Array`.
- Calls without a stream, to only receive.
- Node support for messages, using the `rtcPolyfill` option.

### Removed

- **BREAKING**: `createDataPeer()`. Use `createPeer()` instead.
- **BREAKING**: `peer.disconnect()`. Use `peer.close()`, which also closes your
  connections.
- **BREAKING**: Custom codecs. Encode to a `Uint8Array` and send that instead.
- **BREAKING**: The `token` and `pingInterval` options.

## 0.2.0

### Changed

- **BREAKING**: `peer.call()` now returns synchronously instead of returning a
  Promise. The returned `MediaConnection` object can be used immediately, and
  connection errors are handled through the connection's event handlers.

### Fixed

- Connections now properly reject when receiving expire messages from the
  server. Both `peer.connect()` and the `MediaConnection.stream()` will reject
  their promises if an expire message is received, providing better error
  handling for expired connection attempts.
