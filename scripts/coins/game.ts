type Spot = {x: number; y: number}

type Player = {
  id: number
  hue: number
  position: Spot
  target: Spot
  score: number
  stillSeconds: number
}

/** Positions are fractions of the screen, as everyone's is a different size. */
export type GameState = {
  you: number
  coin: [x: number, y: number]
  players: [id: number, x: number, y: number, hue: number, score: number][]
}

export type CoinGame = ReturnType<typeof createCoinGame>

const width = 1600
const height = 900
const maxSpeed = 650
// Cursors cover this share of the remaining distance per second, so that they
// slow down as they arrive.
const easing = 4
const reach = 40
const coinSeconds = 10
const awaySeconds = 60
// An angle that keeps the colors of consecutive players far apart.
const hueStep = 137

const randomSpot = (): Spot => ({
  x: width * (0.05 + Math.random() * 0.9),
  y: height * (0.1 + Math.random() * 0.8)
})

const distanceBetween = (a: Spot, b: Spot): number =>
  Math.hypot(a.x - b.x, a.y - b.y)

const toFraction = (value: number, size: number): number =>
  Math.round((value / size) * 10_000) / 10_000

const toFractions = ({x, y}: Spot): [x: number, y: number] => [
  toFraction(x, width),
  toFraction(y, height)
]

const isFraction = (value: unknown): value is number =>
  typeof value === 'number' && value >= 0 && value <= 1

const moveTowardsTarget = (player: Player, seconds: number): void => {
  const {position, target} = player
  const distance = distanceBetween(position, target)

  if (distance < 1) {
    player.position = {...target}
    return
  }

  const share = Math.min(easing * seconds, (maxSpeed * seconds) / distance, 1)
  position.x += (target.x - position.x) * share
  position.y += (target.y - position.y) * share
}

export const createCoinGame = () => {
  const players = new Map<number, Player>()
  let coin = randomSpot()
  let coinAge = 0
  let lastId = 0

  const resetCoin = (): void => {
    coin = randomSpot()
    coinAge = 0
  }

  return {
    join: (): number => {
      const id = ++lastId
      const position = randomSpot()
      players.set(id, {
        id,
        hue: (id * hueStep) % 360,
        position,
        target: {...position},
        score: 0,
        stillSeconds: 0
      })
      return id
    },

    leave: (id: number): void => {
      players.delete(id)
    },

    /** Takes what a player sent, so it could be anything. */
    steer: (id: number, message: unknown): void => {
      const player = players.get(id)
      const [x, y] = Array.isArray(message) ? (message as unknown[]) : []

      if (!player || !isFraction(x) || !isFraction(y)) {
        return
      }

      const target = {x: x * width, y: y * height}

      if (distanceBetween(target, player.target) > 0) {
        player.target = target
        player.stillSeconds = 0
      }
    },

    tick: (seconds: number): void => {
      coinAge += seconds

      if (coinAge >= coinSeconds) {
        resetCoin()
      }

      for (const player of players.values()) {
        player.stillSeconds += seconds
        moveTowardsTarget(player, seconds)

        if (distanceBetween(player.position, coin) < reach) {
          player.score++
          resetCoin()
        }
      }
    },

    isAway: (id: number): boolean =>
      (players.get(id)?.stillSeconds ?? 0) >= awaySeconds,

    getState: (you: number): GameState => ({
      you,
      coin: toFractions(coin),
      players: [...players.values()].map(({id, position, hue, score}) => [
        id,
        ...toFractions(position),
        hue,
        score
      ])
    })
  }
}
