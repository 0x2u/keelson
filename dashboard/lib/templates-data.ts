// The templates of the New project door "Start from a template": a small curated set of well-known apps that run from ONE
// public image, with SQLite or embedded storage only (no companion database), and need no secret to start. Each one was
// started on a real engine by the agent, deployed from the file this data renders, and answered on its health path: `tested`
// is that date. How to add one is in docs/templates.md. Pure data: the file is written by templates-core.ts.

export interface Template {
  /** The template's key, the default name of the project and of its one service. Lowercase letters, digits, - and _. */
  id: string;
  /** The app's name as people know it. */
  name: string;
  /** One line: what it is. */
  summary: string;
  /** The image with an exact version, never a moving tag: `repository:tag`. */
  image: string;
  /** The port the app listens on in the container. */
  port: number;
  /** The path the agent requests to know the app is up; it answers 2xx once the app has started. */
  health: string;
  /** Where the app keeps what must survive an update, in the container. Absent: the app keeps nothing. It becomes one named volume. */
  data?: string;
  /** Plain variables the app needs, written as they are. Never a secret. */
  env?: Readonly<Record<string, string>>;
  /** Variables that carry the domain, written only when a domain is given: `{host}` is replaced by it. */
  hostEnv?: Readonly<Record<string, string>>;
  /** Why the app is not usable without a domain, so that no project is created without one. Absent: it runs anyway, and is reached by its domain when it has one. */
  requiresDomain?: string;
  /** One sentence for after the project is created: open it, what to do first. */
  after: string;
  /** The app's own site. */
  website: string;
  /** The day the template was deployed for real and answered on its health path (YYYY-MM-DD). */
  tested: string;
}

export const TEMPLATES: readonly Template[] = [
  {
    id: "uptime-kuma",
    name: "Uptime Kuma",
    summary: "A self-hosted monitor of websites and services, with alerts and public status pages.",
    image: "louislam/uptime-kuma:2.5.13",
    port: 3001,
    health: "/api/entry-page",
    data: "/app/data",
    env: { UPTIME_KUMA_DB_TYPE: "sqlite" },
    after: "Open it and create the first admin account on the setup page, then add your first monitor; give it a domain to publish a status page.",
    website: "https://uptime.kuma.pet",
    tested: "2026-12-06",
  },
  {
    id: "vaultwarden",
    name: "Vaultwarden",
    summary: "A light Bitwarden-compatible password manager server for you, your family or your team.",
    image: "vaultwarden/server:1.37.5-alpine",
    port: 80,
    health: "/alive",
    data: "/data",
    hostEnv: { DOMAIN: "https://{host}" },
    requiresDomain: "its web vault only works over HTTPS.",
    after: "Open it over HTTPS, create your account on the first screen, then turn signups off in the settings once everyone has theirs.",
    website: "https://github.com/dani-garcia/vaultwarden",
    tested: "2026-12-06",
  },
  {
    id: "memos",
    name: "Memos",
    summary: "A private note-taking space for quick thoughts, written in Markdown, kept in one SQLite file.",
    image: "neosmemo/memos:26.11.3",
    port: 5230,
    health: "/healthz",
    data: "/var/opt/memos",
    after: "Open it and sign up: the first account becomes the host of the instance.",
    website: "https://usememos.com",
    tested: "2026-12-06",
  },
  {
    id: "actual",
    name: "Actual Budget",
    summary: "A fast, private personal finance app: budgets, accounts and reports, kept in your own files.",
    image: "actualbudget/actual-server:26.12.0-alpine",
    port: 5006,
    health: "/health",
    data: "/data",
    after: "Open it and choose the server password on the first screen, then create a budget file or import one.",
    website: "https://actualbudget.org",
    tested: "2026-12-06",
  },
  {
    id: "nginx",
    name: "nginx",
    summary: "The nginx web server with its welcome page: the smallest proof that a domain and a certificate work.",
    image: "nginx:1.30.8-alpine",
    port: 80,
    health: "/",
    after: "Open the domain: the nginx welcome page is the answer. Edit the project file to put your own image in place of it.",
    website: "https://nginx.org",
    tested: "2026-12-06",
  },
  {
    id: "whoami",
    name: "whoami",
    summary: "A tiny service that prints the request it received: headers, address, host. Handy to test routing.",
    image: "traefik/whoami:v1.12.0",
    port: 80,
    health: "/health",
    after: "Open the domain: the page lists the request as the container saw it, which shows what the proxy forwards.",
    website: "https://github.com/traefik/whoami",
    tested: "2026-12-06",
  },
];
