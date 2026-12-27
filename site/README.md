# TinyPeer website

The static site for <https://tinypeer.netlify.app>. Netlify runs
`pnpm site:generate` on each deploy, then serves this folder. The settings are
in `netlify.toml`.

## Preview

From the root of the repository:

```sh
pnpm site:preview
```

Then open <http://localhost:8000>. Opening the files directly won't load the
styles.

## The coin game

Visitors to the homepage chase a coin together. `coins.js` draws it, and a Node
peer in `scripts/coins/` runs the game and sends everyone its state. It's off
for touch screens and for people who prefer reduced motion. It loads after the
page does, and a button in the corner hides it until it's shown again. The host
runs up to 4 separate games of 15 players each, set by `maxGames` and
`maxPlayersPerGame` in `host.ts`. Visitors join the fullest game with room, and
once every game is full, others simply see no game.

Keep the host running somewhere with outgoing UDP, using a process manager. It
needs Node 22.18 or later:

```sh
pnpm install
pnpm site:coins
```

Both sides use our own [tinyflag](https://github.com/jamsinclair/tinyflag)
server at <https://tinyflag.fly.dev>. To change it, set `SERVER` for the host
and `server` in `coins.js` to the same URL. `pnpm site:preview` runs its own
server and host instead, with a new random host ID each time.

While the host is down, the homepage simply has no game, and tries again when
the mouse moves, at most every 30 seconds. Only visitors who press "Show coin
game" are told that it's unavailable. The page also leaves a game if the host
sends nothing it understands for 5 seconds.

## Edit a page

1. Edit the page's `index.html`. Don't edit `index.md`, as it's generated.
2. Run `pnpm site:generate` to update the Markdown versions and `sitemap.xml`.
   It also builds `tinypeer.js`, the library used by the coin game, which Git
   ignores.
3. Commit the page and the generated Markdown and sitemap.

The script stops with an error if a page uses an HTML element it doesn't know.
Add it to `scripts/site.ts`.

## The examples

`pnpm site:generate` copies `examples/` to `site/examples/`, which Git ignores,
so edit the originals. They use the site's `style.css` and `tinypeer.js`, and
connect through our tinyflag server, even in the preview. To change it, set
`server` in each example. The preview serves the originals, so edits show on
refresh.

## Add a page

1. Copy an existing page, such as `peerjs-alternative/`, to a new folder.
2. Change the title, description, breadcrumb and every URL in the `<head>`.
3. Link to it from the homepage.
4. Add its `index.md` to `_headers` and `llms.txt`.
5. Run `pnpm site:generate`.

## Keep in step

- **Changes to the library** reach the coin game on the next deploy. Deploy the
  host at the same time if the protocol changed.
- **Library sizes and versions** are on the homepage and `peerjs-alternative/`.
  Run `pnpm size` for TinyPeer's.
- **API changes** may affect the code on any page, and `migrate-from-peerjs/`
  repeats much of the main README's migration section.
- **The site's address** is in every page, `_headers`, `llms.txt`, `robots.txt`,
  `scripts/site.ts` and the `homepage` in `package.json`.
- **`og.png`** is the 1200x630 image shown when a page is shared. It was made by
  hand, so replace it if the tagline changes.
- **`favicon.ico`**, **`favicon-96.png`** and **`apple-touch-icon.png`** are
  Apple's pear emoji. They were made by hand, and every page links to them.
