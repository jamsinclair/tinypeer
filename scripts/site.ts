import {cp, glob, readFile, rm, writeFile} from 'node:fs/promises'
import {parseHTML} from 'linkedom'
import {build} from 'tsdown'

const siteUrl = 'https://tinypeer.netlify.app'
// Copied from examples/. They have no Markdown versions, as they're apps.
const examplesFolder = 'site/examples'

const isElement = (node: Node): node is Element =>
  node.nodeType === node.ELEMENT_NODE

const inline = (node: Node): string => {
  if (!isElement(node)) {
    return (node.textContent ?? '').replace(/\s+/g, ' ')
  }
  const text = [...node.childNodes].map(inline).join('')
  switch (node.tagName) {
    case 'CODE':
      return `\`${text}\``
    case 'STRONG':
      return `**${text}**`
    case 'A':
      return `[${text.trim()}](${linkTarget(node.getAttribute('href') ?? '')})`
    default:
      return text
  }
}

const linkTarget = (href: string) =>
  href.startsWith('/examples/')
    ? siteUrl + href
    : href.startsWith('/')
      ? siteUrl + href.replace(/\/(?=#|$)/, '/index.md')
      : href

const codeBlock = (element: Element) => {
  const code = (element.textContent ?? '').replace(/^\n|\n$/g, '')
  const isCode = element.querySelector('code') !== null
  const language = /^(npm|docker) /.test(code) ? 'sh' : 'js'
  return `\`\`\`${isCode ? language : 'text'}\n${code}\n\`\`\``
}

const table = (element: Element) => {
  const [head = [], ...body] = [...element.querySelectorAll('tr')].map(row =>
    [...row.children].map(cell => inline(cell).trim().replaceAll('|', '\\|'))
  )
  return [head, head.map(() => '---'), ...body]
    .map(cells => `| ${cells.join(' | ')} |`)
    .join('\n')
}

const block = (element: Element): string => {
  switch (element.tagName) {
    case 'HEADER':
    case 'MAIN':
    case 'FOOTER':
      return [...element.children].map(block).filter(Boolean).join('\n\n')
    case 'H1':
    case 'H2':
    case 'H3':
      return `${'#'.repeat(Number(element.tagName[1]))} ${inline(element).trim()}`
    case 'P':
      return inline(element).trim()
    case 'PRE':
      return codeBlock(element)
    case 'UL':
      return [...element.children]
        .map(item => `- ${inline(item).trim()}`)
        .join('\n')
    case 'TABLE':
      return table(element)
    case 'NAV':
    case 'SCRIPT':
      return ''
    default:
      throw new Error(`No Markdown for <${element.tagName.toLowerCase()}>`)
  }
}

const pageToMarkdown = (document: Document) =>
  [...document.body.children].map(block).filter(Boolean).join('\n\n')

const sitemap = (urls: string[]) =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map(url => `  <url><loc>${url}</loc></url>`),
    '</urlset>',
    ''
  ].join('\n')

await rm(examplesFolder, {recursive: true, force: true})
await cp('examples', examplesFolder, {recursive: true})

const urls: string[] = []

for await (const file of glob('site/**/index.html')) {
  const {document} = parseHTML(await readFile(file, 'utf8'))
  if (!file.startsWith(examplesFolder)) {
    await writeFile(
      file.replace(/html$/, 'md'),
      `${pageToMarkdown(document)}\n`
    )
  }

  const canonical = document.querySelector<HTMLLinkElement>(
    'link[rel="canonical"]'
  )
  if (!canonical) {
    throw new Error(`No canonical link in ${file}`)
  }
  urls.push(canonical.href)
}

urls.sort()
await writeFile('site/sitemap.xml', sitemap(urls))

await build({
  config: false,
  entry: {tinypeer: 'src/index.ts'},
  outDir: 'site',
  // Otherwise this empties the site.
  clean: false,
  dts: false,
  minify: true,
  platform: 'neutral',
  target: 'es2024',
  logLevel: 'silent'
})
