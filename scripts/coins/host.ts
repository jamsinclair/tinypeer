import {RTCPeerConnection} from 'werift'
import {
  createPeer,
  type Connection,
  type ConnectionRequest,
  type Peer,
  type PeerOptions
} from '../../src/index.ts'
import {createCoinGame} from './game.ts'

// The same as in site/coins.js.
const hostId = 'tinypeer-site-coins-e6bb342a7985580e'
const updatesPerSecond = 20
// Keeps updates under 1 KB, so that each fits in one packet.
const maxPlayers = 30
// After a pause, such as the computer sleeping, carry on from where we were.
const maxTickSeconds = 0.25

type Player = {id: number; conn: Connection; isSending: boolean}

/** Rejects if the signalling server can't be reached at first. */
export const startCoinHost = async (
  options: PeerOptions = {}
): Promise<Peer> => {
  const peer = await createPeer({
    id: hostId,
    rtcPolyfill: RTCPeerConnection,
    maxMessageSize: 1024,
    ...options
  })
  const game = createCoinGame()
  const players = new Set<Player>()
  let joiningCount = 0

  const addPlayer = async (request: ConnectionRequest): Promise<void> => {
    joiningCount++
    const conn = await request.accept().finally(() => joiningCount--)
    const player = {id: game.join(), conn, isSending: false}
    players.add(player)
    conn.onMessage(message => game.steer(player.id, message))
    conn.onClose(() => {
      players.delete(player)
      game.leave(player.id)
    })
  }

  /** Skips players who are still receiving an earlier update. */
  const sendState = async (player: Player): Promise<void> => {
    if (player.isSending) {
      return
    }

    player.isSending = true

    try {
      await player.conn.send(game.getState(player.id))
    } catch {
      // They just left, which onClose() handles.
    } finally {
      player.isSending = false
    }
  }

  peer.onConnect(request => {
    if (players.size + joiningCount >= maxPlayers) {
      request.reject()
      return
    }

    addPlayer(request).catch(() => {
      // They gave up, or couldn't be reached.
    })
  })
  // Unanswered calls would use up the requests that can wait at once.
  peer.onCall(request => request.reject())

  let lastTickAt = performance.now()
  const ticking = setInterval(() => {
    const now = performance.now()
    game.tick(Math.min((now - lastTickAt) / 1000, maxTickSeconds))
    lastTickAt = now

    for (const player of players) {
      if (game.isAway(player.id)) {
        player.conn.close()
      } else {
        void sendState(player)
      }
    }
  }, 1000 / updatesPerSecond)

  peer.onStatusChange(status => {
    if (status === 'closed') {
      clearInterval(ticking)
    }
  })

  return peer
}
