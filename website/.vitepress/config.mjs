import { defineConfig } from 'vitepress'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const docs = fileURLToPath(new URL('../../docs/', import.meta.url))
const repository = 'https://github.com/AraneaDev/argos'
const base = '/'
const logo = 'data:image/svg+xml,' + encodeURIComponent(readFileSync(resolve(docs, 'media/mark.svg'), 'utf8'))
const excluded = ['superpowers', 'audits']

// The GitHub index doubles as the sidebar. A missing entry should fail the build.
const sidebar = []
const listed = new Set(['README.md', 'index.md'])
for (const line of readFileSync(resolve(docs, 'README.md'), 'utf8').split('\n')) {
  const section = /^## (.+)/.exec(line)
  if (section) sidebar.push({ text: section[1], items: [] })
  const item = /^- \[([^\]]+)\]\((?:\.\/)?([^#)]+)\.md\)/.exec(line)
  if (!item || item[2].startsWith('../')) continue
  listed.add(item[2] + '.md')
  sidebar.at(-1).items.push({ text: item[1], link: '/' + item[2] })
}
for (const file of readdirSync(docs, { recursive: true })) {
  if (file.endsWith('.md') && !excluded.includes(file.split('/')[0]) && !listed.has(file)) {
    throw new Error('Add ' + file + ' to docs/README.md')
  }
}

// Keep relative links usable in GitHub and resolve files outside docs on GitHub.
function repositoryLinks(md) {
  md.core.ruler.push('repository-links', state => {
    const source = state.env.realPath ?? state.env.path
    for (const block of state.tokens) {
      for (const token of block.children ?? []) {
        if (token.type !== 'link_open') continue
        const href = token.attrGet('href')
        if (!href || /^(?:[a-z]+:|[/#?])/i.test(href)) continue
        const [, path, suffix] = /^([^?#]+)(.*)$/.exec(href)
        const target = resolve(dirname(source), decodeURIComponent(path))
        const local = relative(docs, target)
        if (local === 'README.md') token.attrSet('href', '/all-pages' + suffix)
        if (!local.startsWith('../')) continue
        const file = relative(resolve(docs, '..'), target)
        if (file.startsWith('../')) throw new Error('Outside repository: ' + href)
        const kind = statSync(target).isDirectory() ? 'tree' : 'blob'
        token.attrSet('href', repository + '/' + kind + '/main/' + file + suffix)
      }
    }
  })
}

const card = 'https://argos.aranea.dev/og-image.png'
const cardAlt = "Argos — See every query your agent runs."

export default defineConfig({
  title: 'Argos',
  description: "Inspect the SQL behind an answer.",
  base,
  srcDir: '../docs',
  vite: {
    // Bundle Vue's walker from the site lockfile even when the CLI installs a different major.
    ssr: { noExternal: ['estree-walker'] },
    // Pages under docs/ import Vue and VitePress from the separate site package.
    plugins: [{
      name: 'argos-docs-imports', enforce: 'pre',
      resolveId(id, importer, options) {
        if (importer?.startsWith(docs) && /^(vue|vitepress)(\/|$)/.test(id)) {
          return this.resolve(id, fileURLToPath(import.meta.url), {...options, skipSelf: true})
        }
      },
    }],
  },
  srcExclude: excluded.map(dir => dir + '/**'),
  rewrites: { 'README.md': 'all-pages.md' },
  appearance: 'dark',
  head: [
    ['meta', { name: 'theme-color', content: '#08090b' }],
    ['meta', { property: 'og:image', content: card }],
    ['meta', { property: 'og:image:alt', content: cardAlt }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:image', content: card }],
    ['meta', { name: 'twitter:image:alt', content: cardAlt }],
    ['link', { rel: 'icon', href: logo, type: 'image/svg+xml' }],
  ],
  markdown: { config: repositoryLinks },
  themeConfig: {
    footer: {
      message: 'Built by <a href="https://tim-schipper.nl/en">Tim Schipper</a> and released as open source under <a href="https://aranea.dev">aranea.dev</a>.',
      copyright: '<a href="https://aranea.dev/tools/argos">Argos on aranea.dev</a> · Released under the MIT license.',
    },
    logo: { src: logo, alt: '' },
    search: { provider: 'local' },
    nav: [
      { text: 'All pages', link: '/all-pages' },
      { text: 'Argos on Aranea', link: 'https://aranea.dev/tools/argos' },
    ],
    sidebar: sidebar.filter(section => section.items.length),
    socialLinks: [{ icon: 'github', link: repository }],
    outline: { level: [2, 3] },
  },
})
