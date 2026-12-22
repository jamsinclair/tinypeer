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

### Added

- Automatic reconnection to the server, with `peer.status` and
  `peer.onStatusChange()`.
- Reliable connections can send messages of any size.
- `PeerError`, with a `code` for each kind of failure.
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
