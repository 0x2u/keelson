import { cpSync, existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vitepress'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Folders that are not pages but that the pages and the reference link to: the logo and social card, the JSON Schemas
// and the complete example files. They are copied as they are into the built site and served as they are by the dev server.
const staticDirs = ['brand', 'json-schema', 'examples']

const contentTypes: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.yaml': 'text/plain; charset=utf-8',
  '.yml': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
}

// DOCS_BASE: where the site is served. The default is the repository's GitHub Pages path; use "/" for a custom domain.
function docsBase(): string {
  let base = process.env.DOCS_BASE?.trim() || '/keelson/'
  if (!base.startsWith('/')) base = `/${base}`
  if (!base.endsWith('/')) base = `${base}/`
  return base
}

const base = docsBase()

function staticFiles(): Plugin {
  return {
    name: 'keelson-docs-static',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = decodeURIComponent((req.url ?? '').split('?')[0])
        if (!path.startsWith(base)) return next()
        const rel = path.slice(base.length)
        if (!staticDirs.some((d) => rel.startsWith(`${d}/`)) || rel.includes('..')) return next()
        const file = join(root, rel)
        if (!existsSync(file) || !statSync(file).isFile()) return next()
        res.setHeader('Content-Type', contentTypes[extname(file)] ?? 'application/octet-stream')
        res.end(readFileSync(file))
      })
    },
  }
}

const sidebar = [
  {
    text: 'Getting started',
    items: [
      { text: 'Getting started', link: '/getting-started' },
      { text: 'Concepts', link: '/concepts' },
    ],
  },
  {
    text: 'Guides',
    items: [
      { text: 'The dashboard', link: '/dashboard' },
      { text: 'Hosting the dashboard', link: '/hosting' },
      { text: 'Accounts and single sign-on', link: '/accounts' },
      { text: 'Templates', link: '/templates' },
      { text: 'Builds', link: '/reference/builds' },
      { text: 'Databases and backups', link: '/reference/databases' },
      { text: 'Previews', link: '/reference/previews' },
      { text: 'Notifications', link: '/reference/notifications' },
      { text: 'GitHub Action', link: '/github-action' },
      { text: 'MCP server', link: '/mcp' },
      { text: 'Building on another server', link: '/build-on' },
    ],
  },
  {
    text: 'Reference',
    items: [
      { text: 'Configuration', link: '/reference/configuration' },
      { text: 'Deployments', link: '/reference/deployments' },
      { text: 'Environment and secrets', link: '/reference/environment' },
      { text: 'Connections', link: '/reference/connections' },
      { text: 'Reverse proxy', link: '/reference/proxy' },
      { text: 'Scheduled jobs', link: '/reference/jobs' },
      { text: 'Delivery performance', link: '/reference/delivery' },
      { text: 'Metrics', link: '/reference/metrics' },
      { text: 'The agent', link: '/reference/agent' },
      { text: 'Agents that connect out', link: '/reference/relay' },
      { text: 'Installing and connecting servers', link: '/reference/servers' },
      { text: 'API', link: '/reference/api' },
      { text: 'Security model', link: '/reference/security' },
      { text: 'JSON Schemas and examples', link: '/reference/schemas' },
    ],
  },
  {
    text: 'Project',
    items: [
      { text: 'Architecture', link: '/architecture' },
      { text: 'UI guidelines', link: '/design' },
      { text: 'Versions and compatibility', link: '/stability' },
      { text: 'Known limits', link: '/limitations' },
      { text: 'Roadmap', link: '/roadmap' },
      { text: 'Development', link: '/development' },
    ],
  },
]

export default defineConfig({
  title: 'Keelson',
  description: 'Deploy and run containers on your own servers from one dashboard.',
  lang: 'en',
  base,
  cleanUrls: true,
  lastUpdated: true,
  // README.md is the folder index on GitHub; the site's home page is index.md.
  srcExclude: ['README.md', 'brand/**', 'examples/**', 'node_modules/**'],
  // The pages are plain Markdown: a bare <name> in prose is text, not an HTML or Vue element.
  // reference/proxy.md links to the fail2ban folder itself, which has no page; the folder's files are listed in reference/schemas.md.
  ignoreDeadLinks: [/examples\/fail2ban-caddy\/index$/],
  markdown: { html: false },
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}brand/keelson-icon.svg` }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:title', content: 'Keelson' }],
    ['meta', { property: 'og:description', content: 'Deploy and run containers on your own servers from one dashboard.' }],
    ['meta', { property: 'og:image', content: 'https://0x2u.github.io/keelson/brand/social-preview.png' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],
  themeConfig: {
    logo: { light: '/brand/keelson-logo-light.svg', dark: '/brand/keelson-logo-dark.svg', alt: 'Keelson' },
    siteTitle: false,
    nav: [
      { text: 'Getting started', link: '/getting-started', activeMatch: '^/(getting-started|concepts)' },
      {
        text: 'Guides',
        activeMatch: '^/(dashboard|hosting|accounts|github-action|mcp|build-on|templates)',
        items: [
          { text: 'Concepts', link: '/concepts' },
          { text: 'The dashboard', link: '/dashboard' },
          { text: 'Hosting the dashboard', link: '/hosting' },
          { text: 'Accounts and single sign-on', link: '/accounts' },
          { text: 'Templates', link: '/templates' },
          { text: 'Builds', link: '/reference/builds' },
          { text: 'Databases and backups', link: '/reference/databases' },
          { text: 'Previews', link: '/reference/previews' },
          { text: 'Notifications', link: '/reference/notifications' },
          { text: 'GitHub Action', link: '/github-action' },
          { text: 'MCP server', link: '/mcp' },
          { text: 'Building on another server', link: '/build-on' },
        ],
      },
      {
        text: 'Reference',
        link: '/reference/configuration',
        activeMatch: '^/reference/(?!builds|databases|previews|notifications)',
      },
      {
        text: 'Project',
        activeMatch: '^/(architecture|design|limitations|roadmap|development)',
        items: [
          { text: 'Architecture', link: '/architecture' },
          { text: 'UI guidelines', link: '/design' },
          { text: 'Versions and compatibility', link: '/stability' },
          { text: 'Known limits', link: '/limitations' },
          { text: 'Roadmap', link: '/roadmap' },
          { text: 'Development', link: '/development' },
        ],
      },
    ],
    sidebar,
    socialLinks: [{ icon: 'github', link: 'https://github.com/0x2u/keelson' }],
    editLink: {
      pattern: 'https://github.com/0x2u/keelson/edit/main/docs/:path',
      text: 'Edit this page on GitHub',
    },
    search: { provider: 'local' },
    outline: { level: [2, 3] },
    lastUpdated: { text: 'Last updated' },
    footer: {
      message: 'Released under the MIT license. Keelson is pre-1.0 and has one maintainer.',
    },
  },
  vite: { plugins: [staticFiles()] },
  buildEnd(siteConfig) {
    for (const dir of staticDirs) cpSync(join(root, dir), join(siteConfig.outDir, dir), { recursive: true })
  },
})
