# Changelog

## 2.0.0

A full rewrite. See [Upgrading from 0.3.0](README.md#upgrading-from-030) for
what to change.

### Changed

- **BREAKING**: Can't connect to peers running 0.3.0 or earlier. Update both
  ends together.
- **BREAKING**: Incoming connections and calls must be accepted before they
  open, using `peer.onConnect()` and `peer.onCall()`.
- **BREAKING**: `on(event, handler)` is replaced by methods such as
  `conn.onMessage()` and `conn.onClose()`.
- **BREAKING**: `peer.call()` returns a promise for an ordinary connection, so
  calls can carry messages too.
- **BREAKING**: The `host`, `port`, `path` and `secure` options are replaced by
  a single `server` URL.
- **BREAKING**: `peer.destroy()` is now `peer.close()`, and `conn.peer` is now
  `conn.peerId`.
- Random IDs are made by TinyPeer instead of requested from the server, which
  makes starting faster. A wrong server address is now always reported as
  `server-unavailable`.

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
- Node support for messages, using the `rtcPolyfill` option.

### Removed

- **BREAKING**: `createDataPeer()`. Use `createPeer()` instead.
- **BREAKING**: `peer.disconnect()`. Use `peer.close()`, which also closes your
  connections.
- **BREAKING**: Custom codecs. Encode to a `Uint8Array` and send that instead.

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
