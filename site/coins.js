// Chase the coin with everyone else on this page, built with TinyPeer. A Node
// peer runs the game (see scripts/coins/) and sends each of us its state.

// Both the same as in scripts/coins/host.ts, unless scripts/coins/preview.ts
// sets others.
const hostId = globalThis.coinHostId ?? 'tinypeer-site-coins-e6bb342a7985580e'
const server = globalThis.coinServer ?? 'https://tinyflag.fly.dev'
const connectTimeoutMs = 15_000
const retryDelayMs = 30_000
// WebRTC can take much longer to notice that the host is gone.
const maxSilenceMs = 5_000
const hiddenKey = 'coins-hidden'

const fontFamily = 'ui-monospace, Menlo, Consolas, monospace'
const spinFrameMs = 150
// Smooths movement, as there are fewer updates than frames.
const glideMs = 80

const cursorArt = [
  String.raw`|\      `,
  String.raw`|#\     `,
  String.raw`|##\    `,
  String.raw`|###\   `,
  String.raw`|####\  `,
  String.raw`|##.--' `,
  String.raw`|/ \\   `
]

const coinFrames = [
  [
    String.raw`  .---.  `,
    String.raw` /#####\ `,
    String.raw`|## $ ##|`,
    String.raw`|## $ ##|`,
    String.raw` \#####/ `,
    String.raw`  '---'  `
  ],
  [
    String.raw`   .--.  `,
    String.raw`  /###\\ `,
    String.raw` |# $ #||`,
    String.raw` |# $ #||`,
    String.raw`  \###// `,
    String.raw`   '--'  `
  ],
  [
    String.raw`    ..   `,
    String.raw`   |#||  `,
    String.raw`   |#||  `,
    String.raw`   |#||  `,
    String.raw`   |#||  `,
    String.raw`    ''   `
  ],
  [
    String.raw`  .--.   `,
    String.raw` //###\  `,
    String.raw`||# $ #| `,
    String.raw`||# $ #| `,
    String.raw` \\###/  `,
    String.raw`  '--'   `
  ]
]

const canPlay =
  matchMedia('(hover: hover) and (pointer: fine)').matches &&
  !matchMedia('(prefers-reduced-motion: reduce)').matches

// As precise as the host's positions, so that we can tell when we've arrived.
const roundFraction = value => Math.round(value * 10_000) / 10_000

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

// Browsers can block storage, in which case the choice lasts until a refresh.
const loadIsHidden = () => {
  try {
    return localStorage.getItem(hiddenKey) !== null
  } catch {
    return false
  }
}

const saveIsHidden = isHidden => {
  try {
    if (isHidden) {
      localStorage.setItem(hiddenKey, '')
    } else {
      localStorage.removeItem(hiddenKey)
    }
  } catch {}
}

/** The host may run another version of the game than this page expects. */
const isGameState = state =>
  Array.isArray(state?.coin) &&
  Array.isArray(state.players) &&
  state.players.every(player => Array.isArray(player)) &&
  state.players.some(([id]) => id === state.you)

const createScreen = () => {
  const canvas = document.createElement('canvas')
  canvas.className = 'coins'
  canvas.ariaHidden = 'true'
  const context = canvas.getContext('2d')
  let state
  let shownSpots = new Map()
  let lastFrameAt = performance.now()

  const resize = () => {
    canvas.width = innerWidth * devicePixelRatio
    canvas.height = innerHeight * devicePixelRatio
    context.scale(devicePixelRatio, devicePixelRatio)
  }

  const drawLines = (lines, x, y, lineHeight) =>
    lines.forEach((line, index) =>
      context.fillText(line, x, y + (index + 1) * lineHeight)
    )

  const drawCoin = ([x, y], now) => {
    const lines = coinFrames[Math.floor(now / spinFrameMs) % coinFrames.length]
    context.fillStyle = 'goldenrod'
    context.font = `bold 9px ${fontFamily}`
    drawLines(
      lines,
      x * innerWidth - context.measureText(lines[0]).width / 2,
      y * innerHeight - (lines.length * 9) / 2,
      9
    )
  }

  const drawPlayer = (id, spot, hue, score) => {
    const x = spot.x * innerWidth
    const y = spot.y * innerHeight
    // Unlike hsl(), every hue is as easy to see on light and dark pages.
    context.fillStyle = `oklch(0.65 0.19 ${hue})`
    context.font = `bold 5px ${fontFamily}`
    drawLines(cursorArt, x, y - 3, 4)
    context.font = `bold 10px ${fontFamily}`
    context.fillText(id === state.you ? `you: ${score}` : score, x + 12, y + 34)
  }

  const draw = now => {
    frame = requestAnimationFrame(draw)
    const glide = 1 - Math.exp((lastFrameAt - now) / glideMs)
    lastFrameAt = now

    if (!state) {
      return
    }

    context.clearRect(0, 0, innerWidth, innerHeight)
    drawCoin(state.coin, now)

    // Starting over each time forgets the players who left.
    const spots = new Map()
    for (const [id, x, y, hue, score] of state.players) {
      const from = shownSpots.get(id) ?? {x, y}
      const spot = {
        x: from.x + (x - from.x) * glide,
        y: from.y + (y - from.y) * glide
      }
      spots.set(id, spot)
      drawPlayer(id, spot, hue, score)
    }
    shownSpots = spots
  }

  resize()
  addEventListener('resize', resize)
  document.body.append(canvas)
  let frame = requestAnimationFrame(draw)

  return {
    show: newState => (state = newState),
    remove: () => {
      cancelAnimationFrame(frame)
      removeEventListener('resize', resize)
      canvas.remove()
    }
  }
}

const pageLoaded = async () => {
  if (document.readyState !== 'complete') {
    await new Promise(resolve =>
      addEventListener('load', resolve, {once: true})
    )
  }
}

/**
 * Resolves once we leave or the host closes the connection. Rejects if we can't
 * join, or the host stops sending states that we understand.
 */
const play = async (mouse, leaveSignal, onJoin) => {
  const {createPeer} = await import('./tinypeer.js')
  const peer = await createPeer({server})
  let screen
  let silenceTimer

  try {
    const host = await peer.connect(hostId, {
      // A late position is useless, so don't wait for lost ones.
      reliable: false,
      signal: AbortSignal.any([
        leaveSignal,
        AbortSignal.timeout(connectTimeoutMs)
      ])
    })

    await new Promise((resolve, reject) => {
      const expectState = () => {
        clearTimeout(silenceTimer)
        silenceTimer = setTimeout(
          () => reject(new Error('The host went silent')),
          maxSilenceMs
        )
      }

      expectState()
      host.onClose(error => (error ? reject(error) : resolve()))
      leaveSignal.addEventListener('abort', resolve)

      host.onMessage(state => {
        if (!isGameState(state)) {
          return
        }

        expectState()

        if (!screen) {
          screen = createScreen()
          onJoin()
        }

        screen.show(state)
        const [, x, y] = state.players.find(([id]) => id === state.you)

        // Repeats until we get there, as any of these may be lost.
        if (x !== mouse.x || y !== mouse.y) {
          host.send([mouse.x, mouse.y]).catch(() => {})
        }
      })
    })
  } finally {
    clearTimeout(silenceTimer)
    screen?.remove()
    peer.close()
  }
}

const start = async () => {
  // Keeps the game from competing with the page for the network and CPU.
  await pageLoaded()

  const mouse = {x: 0, y: 0}
  let onMove
  let isPlaying = false
  let isHidden = loadIsHidden()
  // Only for those who asked for the game, as others needn't know it's missing.
  let notice
  let leaving = new AbortController()

  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'coins-toggle'

  const updateToggle = () => {
    toggle.textContent =
      notice ?? (isHidden ? 'Show coin game' : 'Hide coin game')
    toggle.disabled = Boolean(notice)
    // Without a game, there is nothing to hide.
    toggle.hidden = !isPlaying && !isHidden && !notice
  }

  toggle.addEventListener('click', () => {
    isHidden = !isHidden
    saveIsHidden(isHidden)

    if (isHidden) {
      leaving.abort()
    } else {
      leaving = new AbortController()
      notice = 'Joining coin game…'
      onMove?.()
    }

    updateToggle()
  })
  updateToggle()
  document.body.append(toggle)

  addEventListener('pointermove', ({clientX, clientY}) => {
    mouse.x = roundFraction(clientX / innerWidth)
    mouse.y = roundFraction(clientY / innerHeight)
    onMove?.()
  })

  // Joining only when the mouse moves leaves the places to those who are here.
  while (true) {
    await new Promise(resolve => (onMove = resolve))

    if (isHidden) {
      continue
    }

    const {signal} = leaving

    try {
      await play(mouse, signal, () => {
        isPlaying = true
        notice = undefined
        updateToggle()
      })
    } catch (error) {
      console.debug('The coin game is unavailable', error)
    }

    isPlaying = false
    notice &&= 'Coin game unavailable'
    updateToggle()

    if (!signal.aborted) {
      await delay(retryDelayMs)
    }
  }
}

if (canPlay) {
  void start()
}
