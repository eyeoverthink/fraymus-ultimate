// Fraymus Ultimate: Fraymus Suite registry (Fraymus Core apps + the fraymus-supply compose stack).
// The five Supply tools are run by fraymus-supply/docker-compose.yml (compose-managed, NOT by the admin's
// Docker installer), so they live in this typed registry instead of the services table: registering them as
// seeded services would give the same containers two owners. Links are built from the browser's current
// hostname + port at render time, so the same build works on fraymus-home, localhost, or any future host.

export type FraymusSuiteCategory = 'core' | 'dev' | 'ops' | 'files' | 'design' | 'spine' | 'media' | 'train'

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
  /** true when the port is an API / database, not a page to open in a browser */
  apiOnly?: boolean
}

export const FRAYMUS_SUPPLY_NETWORK = 'fraymus-supply'

export const FRAYMUS_SUITE_CATEGORY_LABELS: Record<FraymusSuiteCategory, string> = {
  core: 'Fraymus Core',
  dev: 'Development',
  ops: 'Monitoring',
  files: 'Files',
  design: 'Design',
  spine: 'Core Agency Spine',
  media: 'Creative Media',
  train: 'Training & Remote',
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

// Phase 1 Core Agency Spine: fraymus-spine/docker-compose.yml on its own fraymus-spine network.
export const FRAYMUS_SPINE_NETWORK = 'fraymus-spine'

export const FRAYMUS_SPINE_APPS: FraymusSuiteApp[] = [
  {
    id: 'litellm',
    name: 'LiteLLM Synapse Bus',
    description: 'OpenAI-compatible router: local Ollama -> Gemini -> offline, with spend guards and model attribution',
    category: 'spine',
    port: 4000,
    container: 'fraymus-litellm',
    poweredBy: 'LiteLLM',
    sourceRepo: 'https://github.com/BerriAI/litellm',
    loginHint: 'Bearer LITELLM_MASTER_KEY from fraymus-spine/.env',
    apiOnly: true,
  },
  {
    id: 'pgvector',
    name: 'PostgreSQL + pgvector',
    description: 'Provenance ledger, Ouroboros run history and local RAG embeddings',
    category: 'spine',
    port: 5433,
    container: 'fraymus-pgvector',
    poweredBy: 'PostgreSQL 16 + pgvector',
    sourceRepo: 'https://github.com/pgvector/pgvector',
    loginHint: 'POSTGRES_USER / POSTGRES_PASSWORD from fraymus-spine/.env (localhost only)',
    apiOnly: true,
  },
  {
    id: 'crawl4ai',
    name: 'Crawl4AI',
    description: 'Full-page markdown scraper for private Deep Research (pairs with SearXNG)',
    category: 'spine',
    port: 11235,
    container: 'fraymus-crawl4ai',
    poweredBy: 'Crawl4AI',
    sourceRepo: 'https://github.com/unclecode/crawl4ai',
    loginHint: 'Bearer CRAWL4AI_API_TOKEN from fraymus-spine/.env (localhost only)',
    apiOnly: true,
  },
  {
    id: 'browserless',
    name: 'Browserless Chromium',
    description: 'Remote Playwright/CDP browser for real Browser Use',
    category: 'spine',
    port: 3002,
    container: 'fraymus-browserless',
    poweredBy: 'Browserless',
    sourceRepo: 'https://github.com/browserless/browserless',
    loginHint: '?token=BROWSERLESS_TOKEN from fraymus-spine/.env',
    apiOnly: true,
  },
  {
    id: 'memory',
    name: 'Hindsight Memory',
    description: 'Agent memory (retain / recall / reflect) over REST + MCP, on pgvector and LiteLLM (Hindsight by Vectorize AI, MIT)',
    category: 'spine',
    port: 8890,
    container: 'fraymus-memory',
    poweredBy: 'Hindsight 1.3.2 (Vectorize AI, MIT)',
    sourceRepo: 'https://github.com/vectorize-io/hindsight',
    loginHint: 'Bearer HINDSIGHT_API_KEY (REST) / HINDSIGHT_API_MCP_AUTH_TOKEN (MCP) from fraymus-spine/.env; UI on 8891 (localhost only)',
    apiOnly: true,
  },
]

export const FRAYMUS_SPINE_CONTAINERS: string[] = FRAYMUS_SPINE_APPS.map((a) => a.container!).filter(Boolean)


// Phase 2 Creative Media (fraymus-media/) and Phase 3 Training & Remote (fraymus-train/) compose stacks.
export const FRAYMUS_MEDIA_NETWORK = 'fraymus-media'
export const FRAYMUS_TRAIN_NETWORK = 'fraymus-train'

export const FRAYMUS_MEDIA_APPS: FraymusSuiteApp[] = [
  { id: 'comfyui', name: 'ComfyUI', description: 'Local image/video diffusion (FLUX, Qwen-Image, Wan, LTX) on the GPU', category: 'media', port: 8188, container: 'fraymus-comfyui', poweredBy: 'ComfyUI', sourceRepo: 'https://github.com/comfyanonymous/ComfyUI', loginHint: 'Local only (bound to 127.0.0.1)', apiOnly: true },
  { id: 'speaches', name: 'Speaches', description: 'Local STT (faster-whisper) and TTS (Kokoro), OpenAI-compatible audio API', category: 'media', port: 8010, container: 'fraymus-speaches', poweredBy: 'Speaches', sourceRepo: 'https://github.com/speaches-ai/speaches', loginHint: 'Bearer SPEACHES_API_KEY from fraymus-media/.env (localhost only)', apiOnly: true },
  { id: 'media-worker', name: 'Blender + FFmpeg worker', description: 'Headless bpy exports (.glb/.obj) and ffmpeg muxing (.mp4/.wav); no network', category: 'media', container: 'fraymus-media-worker', poweredBy: 'Blender + FFmpeg', sourceRepo: 'https://www.blender.org', loginHint: 'docker exec only', apiOnly: true },
]

export const FRAYMUS_TRAIN_APPS: FraymusSuiteApp[] = [
  { id: 'unsloth', name: 'Unsloth', description: 'CUDA LoRA / QLoRA / GRPO / DPO training and GGUF/FP8 export', category: 'train', port: 8000, container: 'fraymus-unsloth', poweredBy: 'Unsloth', sourceRepo: 'https://github.com/unslothai/unsloth', loginHint: 'Studio user unsloth / UNSLOTH_STUDIO_PASSWORD; Jupyter on 8888 (fraymus-train/.env, localhost only)', apiOnly: true },
  { id: 'cloudflared', name: 'Cloudflare Tunnel', description: 'Opt-in remote HTTPS (only with CLOUDFLARE_TUNNEL_TOKEN)', category: 'train', container: 'fraymus-cloudflared', poweredBy: 'cloudflared', sourceRepo: 'https://github.com/cloudflare/cloudflared', loginHint: 'Not started without a tunnel token', apiOnly: true },
]

export const FRAYMUS_MEDIA_CONTAINERS: string[] = FRAYMUS_MEDIA_APPS.map((a) => a.container!).filter(Boolean)
export const FRAYMUS_TRAIN_CONTAINERS: string[] = FRAYMUS_TRAIN_APPS.map((a) => a.container!).filter(Boolean)

export const FRAYMUS_SUITE_APPS: FraymusSuiteApp[] = [...FRAYMUS_CORE_APPS, ...FRAYMUS_SUPPLY_APPS, ...FRAYMUS_SPINE_APPS, ...FRAYMUS_MEDIA_APPS, ...FRAYMUS_TRAIN_APPS]

export type ContainerHealth = 'healthy' | 'unhealthy' | 'starting' | 'none'
/** Docker health from a container Status string, e.g. "Up 5 minutes (healthy)". */
export function containerHealth(status: string | null | undefined): ContainerHealth {
  const s = String(status ?? '')
  if (/\(healthy\)/.test(s)) return 'healthy'
  if (/\(unhealthy\)/.test(s)) return 'unhealthy'
  if (/health: starting/.test(s)) return 'starting'
  return 'none'
}

export const FRAYMUS_SUPPLY_CONTAINERS: string[] = FRAYMUS_SUPPLY_APPS.map((a) => a.container!).filter(Boolean)

/** Link for an app: in-app route, or http://<current host>:<port>. */
export function fraymusSuiteHref(app: FraymusSuiteApp, hostname: string, protocol = 'http:'): string {
  if (app.route) return app.route
  const host = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname
  const scheme = protocol === 'https:' ? 'https:' : 'http:'
  return `${scheme}//${host}:${app.port}`
}
