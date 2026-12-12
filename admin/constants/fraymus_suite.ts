// Fraymus Ultimate: Fraymus Suite registry (Fraymus Core apps + the fraymus-supply compose stack).
// The five Supply tools are run by fraymus-supply/docker-compose.yml (compose-managed, NOT by the admin's
// Docker installer), so they live in this typed registry instead of the services table: registering them as
// seeded services would give the same containers two owners. Links are built from the browser's current
// hostname + port at render time, so the same build works on fraymus-home, localhost, or any future host.

export type FraymusSuiteCategory = 'core' | 'dev' | 'ops' | 'files' | 'design'

export interface FraymusSuiteApp {
  id: string
  name: string
  description: string
  category: FraymusSuiteCategory
  /** In-app route (Fraymus Core apps) */
  route?: string
  /** Host port (fraymus-supply apps), opened on window.location.hostname */
  port?: number
  /** docker container_name in fraymus-supply/docker-compose.yml */
  container?: string
  poweredBy?: string
  sourceRepo?: string
  /** First-login hint shown on the card (never a secret value) */
  loginHint?: string
}

export const FRAYMUS_SUPPLY_NETWORK = 'fraymus-supply'

export const FRAYMUS_SUITE_CATEGORY_LABELS: Record<FraymusSuiteCategory, string> = {
  core: 'Fraymus Core',
  dev: 'Development',
  ops: 'Monitoring',
  files: 'Files',
  design: 'Design',
}

export const FRAYMUS_CORE_APPS: FraymusSuiteApp[] = [
  {
    id: 'mirror',
    name: 'FRAYMUS Mirror',
    description: 'Model hub, SVA-gated skills, receipts and an OpenAI-compatible endpoint',
    category: 'core',
    route: '/mirror',
  },
  {
    id: 'maestro',
    name: 'Maestro',
    description: 'The agent: chat with skills, sandboxed tools and receipted runs',
    category: 'core',
    route: '/chat',
  },
]

export const FRAYMUS_SUPPLY_APPS: FraymusSuiteApp[] = [
  {
    id: 'gitea',
    name: 'Gitea',
    description: 'Self-hosted Git server to mirror local code repositories',
    category: 'dev',
    port: 3000,
    container: 'fraymus-gitea',
    poweredBy: 'Gitea',
    sourceRepo: 'https://github.com/go-gitea/gitea',
    loginHint: 'Create the admin account on first visit (SSH on port 2222)',
  },
  {
    id: 'code-server',
    name: 'Code-Server',
    description: 'VS Code in the browser for editing Fraymus UI and Dockerfiles',
    category: 'dev',
    port: 8443,
    container: 'fraymus-code-server',
    poweredBy: 'code-server (LinuxServer.io)',
    sourceRepo: 'https://github.com/coder/code-server',
    loginHint: 'Password is CODE_SERVER_PASSWORD from fraymus-supply/.env',
  },
  {
    id: 'uptime-kuma',
    name: 'Uptime Kuma',
    description: 'Status dashboard for monitoring containers and remote services',
    category: 'ops',
    port: 3001,
    container: 'fraymus-uptime-kuma',
    poweredBy: 'Uptime Kuma',
    sourceRepo: 'https://github.com/louislam/uptime-kuma',
    loginHint: 'Create the admin account on first visit',
  },
  {
    id: 'filebrowser',
    name: 'FileBrowser',
    description: 'Web file manager for ZIM files, models and receipts',
    category: 'files',
    port: 8086,
    container: 'fraymus-filebrowser',
    poweredBy: 'File Browser',
    sourceRepo: 'https://github.com/filebrowser/filebrowser',
    loginHint: 'User admin; first-run password is in: docker logs fraymus-filebrowser',
  },
  {
    id: 'excalidraw',
    name: 'Excalidraw',
    description: 'Offline-first whiteboard for system architecture and diagrams',
    category: 'design',
    port: 8087,
    container: 'fraymus-excalidraw',
    poweredBy: 'Excalidraw',
    sourceRepo: 'https://github.com/excalidraw/excalidraw',
    loginHint: 'No login (fully local)',
  },
]

export const FRAYMUS_SUITE_APPS: FraymusSuiteApp[] = [...FRAYMUS_CORE_APPS, ...FRAYMUS_SUPPLY_APPS]

export const FRAYMUS_SUPPLY_CONTAINERS: string[] = FRAYMUS_SUPPLY_APPS.map((a) => a.container!).filter(Boolean)

/** Link for an app: in-app route, or http://<current host>:<port>. */
export function fraymusSuiteHref(app: FraymusSuiteApp, hostname: string, protocol = 'http:'): string {
  if (app.route) return app.route
  const host = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname
  const scheme = protocol === 'https:' ? 'https:' : 'http:'
  return `${scheme}//${host}:${app.port}`
}
