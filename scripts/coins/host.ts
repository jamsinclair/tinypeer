import {RTCPeerConnection} from 'werift'
import {
  createPeer,
  type Connection,
  type ConnectionRequest,
  type Peer,
  type PeerOptions
} from '../../src/index.ts'
import {createCoinGame, type CoinGame} from './game.ts'

// Both the same as in site/coins.js.
const hostId = 'tinypeer-site-coins-e6bb342a7985580e'
const defaultServer = 'https://tinyflag.fly.dev'
const updatesPerSecond = 20
// Keeps the page uncluttered, and each update small enough for one packet.
const maxPlayersPerGame = 15
const maxGames = 4
// After a pause, such as the computer sleeping, carry on from where we were.
const maxTickSeconds = 0.25

type Player = {id: number; conn: Connection; isSending: boolean}

type Room = {game: CoinGame; players: Set<Player>; joiningCount: number}

const createRoom = (): Room => ({
  game: createCoinGame(),
  players: new Set(),
  joiningCount: 0
})

const countPlaces = ({players, joiningCount}: Room): number =>
  players.size + joiningCount

/** Picks the fullest, so that new players have the most company. */
const findRoom = (rooms: Room[]): Room | undefined =>
  rooms
    .filter(room => countPlaces(room) < maxPlayersPerGame)
    .sort((a, b) => countPlaces(b) - countPlaces(a))[0]

/** Rejects if the signalling server can't be reached at first. */
export const startCoinHost = async (
  options: PeerOptions = {}
): Promise<Peer> => {
  const peer = await createPeer({
    id: hostId,
    server: defaultServer,
    rtcPolyfill: RTCPeerConnection,
    maxMessageSize: 1024,
    ...options
  })
  const rooms = Array.from({length: maxGames}, createRoom)

  const addPlayer = async (
    room: Room,
    request: ConnectionRequest
  ): Promise<void> => {
    const {game, players} = room
    room.joiningCount++
    const conn = await request.accept().finally(() => room.joiningCount--)
    const player = {id: game.join(), conn, isSending: false}
    players.add(player)
    conn.onMessage(message => game.steer(player.id, message))
    conn.onClose(() => {
      players.delete(player)
      game.leave(player.id)
    })
  }

  /** Skips players who are still receiving an earlier update. */
  const sendState = async (game: CoinGame, player: Player): Promise<void> => {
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
    const room = findRoom(rooms)

    if (!room) {
      request.reject()
      return
    }

    addPlayer(room, request).catch(() => {
      // They gave up, or couldn't be reached.
    })
  })
  // Unanswered calls would use up the requests that can wait at once.
  peer.onCall(request => request.reject())

  let lastTickAt = performance.now()
  const ticking = setInterval(() => {
    const now = performance.now()
    const seconds = Math.min((now - lastTickAt) / 1000, maxTickSeconds)
    lastTickAt = now

    for (const {game, players} of rooms) {
      game.tick(seconds)

      for (const player of players) {
        if (game.isAway(player.id)) {
          player.conn.close()
        } else {
          void sendState(game, player)
        }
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
