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

const guides = [
  { text: 'Getting started', link: '/getting-started' },
  { text: 'Everyday tasks', link: '/everyday' },
  { text: 'Concepts', link: '/concepts' },
  { text: 'The dashboard', link: '/dashboard' },
]

const setup = [
  { text: 'Hosting the dashboard', link: '/hosting' },
  { text: 'Servers', link: '/reference/servers' },
  { text: 'Accounts and single sign-on', link: '/accounts' },
  { text: 'Notifications', link: '/reference/notifications' },
  { text: 'Databases and backups', link: '/reference/databases' },
  { text: 'Domains and proxy', link: '/reference/proxy' },
]

const deploy = [
  { text: 'Templates', link: '/templates' },
  { text: 'Builds', link: '/reference/builds' },
  { text: 'Building on another server', link: '/build-on' },
  { text: 'Previews', link: '/reference/previews' },
  { text: 'GitHub Action', link: '/github-action' },
  { text: 'MCP server', link: '/mcp' },
]

const reference = [
  { text: 'Configuration files', link: '/reference/configuration' },
  { text: 'Deployments', link: '/reference/deployments' },
  { text: 'Variables and secrets', link: '/reference/environment' },
  { text: 'Connections', link: '/reference/connections' },
  { text: 'Scheduled jobs', link: '/reference/jobs' },
  { text: 'Metrics', link: '/reference/metrics' },
  { text: 'Delivery performance', link: '/reference/delivery' },
  { text: 'Dashboard settings', link: '/reference/dashboard' },
  { text: 'The agent', link: '/reference/agent' },
  { text: 'Agents that connect out', link: '/reference/relay' },
  { text: 'API', link: '/reference/api' },
  { text: 'Schemas and examples', link: '/reference/schemas' },
  { text: 'Security model', link: '/reference/security' },
]

const project = [
  { text: 'Known limits', link: '/limitations' },
  { text: 'Versions and compatibility', link: '/stability' },
  { text: 'Roadmap', link: '/roadmap' },
  { text: 'Architecture', link: '/architecture' },
  { text: 'Development', link: '/development' },
  { text: 'UI guidelines', link: '/design' },
]

const sidebar = [
  { text: 'Start here', items: guides },
  { text: 'Set up', items: setup },
  { text: 'Deploy', items: deploy },
  { text: 'Reference', collapsed: false, items: reference },
  { text: 'Project', collapsed: true, items: project },
]

export default defineConfig({
  title: 'Keelson',
  description: 'Deploy and run your apps on your own servers, from one console.',
  lang: 'en',
  base,
  cleanUrls: true,
  // The screenshots are dark; a reader can still switch to light.
  appearance: 'dark',
  lastUpdated: true,
  // README.md is the folder index on GitHub; the site's home page is index.md.
  srcExclude: ['README.md', 'brand/**', 'examples/**', 'node_modules/**'],
  // The pages are plain Markdown: a bare <name> in prose is text, not an HTML or Vue element.
  // reference/proxy.md links to the fail2ban folder itself, which has no page; the folder's files are listed in reference/schemas.md.
  ignoreDeadLinks: [/examples\/fail2ban-caddy\/index$/],
  // The anchors are those of GitHub, so that one link works in both places.
  markdown: { html: false, anchor: { slugify: (title: string) => title.trim().toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, '').replaceAll(' ', '-') } },
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}brand/keelson-icon.svg` }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:title', content: 'Keelson' }],
    ['meta', { property: 'og:description', content: 'Deploy and run your apps on your own servers, from one console.' }],
    ['meta', { property: 'og:image', content: 'https://0x2u.github.io/keelson/brand/social-preview.png' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
  ],
  themeConfig: {
    logo: { light: '/brand/keelson-logo-light.svg', dark: '/brand/keelson-logo-dark.svg', alt: 'Keelson' },
    siteTitle: false,
    nav: [
      { text: 'Start', link: '/getting-started', activeMatch: '^/(getting-started|everyday|concepts|dashboard)' },
      { text: 'Set up', items: setup, activeMatch: '^/(hosting|accounts|reference/(servers|notifications|databases|proxy)(?![a-z]))' },
      { text: 'Deploy', items: deploy, activeMatch: '^/(templates|build-on|github-action|mcp|reference/(builds|previews))' },
      { text: 'Reference', link: '/reference/configuration', activeMatch: '^/reference/(?!servers|notifications|databases|proxy|builds|previews)' },
      { text: 'Project', items: project, activeMatch: '^/(architecture|design|limitations|stability|roadmap|development)' },
    ],
    sidebar,
    socialLinks: [{ icon: 'github', link: 'https://github.com/0x2u/keelson' }],
    editLink: {
      pattern: 'https://github.com/0x2u/keelson/edit/main/docs/:path',
      text: 'Edit this page on GitHub',
    },
    search: { provider: 'local' },
    outline: { level: [2, 3], label: 'On this page' },
    lastUpdated: { text: 'Last updated' },
    footer: {
      message: 'Released under the MIT license.',
    },
  },
  vite: { plugins: [staticFiles()] },
  buildEnd(siteConfig) {
    for (const dir of staticDirs) cpSync(join(root, dir), join(siteConfig.outDir, dir), { recursive: true })
  },
})
