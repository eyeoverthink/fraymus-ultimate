// Fraymus Ultimate: Fraymus Suite cards (Fraymus Core apps + the fraymus-supply stack) with live status.
// Used as the top row on the Command Center and as the "Fraymus Supply" section in Supply Depot.
import { Link } from '@inertiajs/react'
import { useQuery } from '@tanstack/react-query'
import {
  IconBrandGit,
  IconBrowser,
  IconBrain,
  IconBrush,
  IconCode,
  IconDatabase,
  IconExternalLink,
  IconFolders,
  IconHeartRateMonitor,
  IconRobot,
  IconRoute,
  IconSpider,
  IconSparkles,
} from '@tabler/icons-react'
import {
  FRAYMUS_CORE_APPS,
  FRAYMUS_SPINE_APPS,
  FRAYMUS_SPINE_NETWORK,
  FRAYMUS_SUITE_CATEGORY_LABELS,
  FRAYMUS_SUPPLY_APPS,
  FRAYMUS_SUPPLY_NETWORK,
  FraymusSuiteApp,
  fraymusSuiteHref,
} from '../../constants/fraymus_suite'

type AppStatus = { id: string; running: boolean; present: boolean; state: string; status: string | null; health?: string }
type SuiteStatus = { docker: boolean; apps: AppStatus[]; spine?: { apps: AppStatus[]; healthy?: number; total?: number } }

const ICONS: Record<string, React.ComponentType<{ size?: number; className?: string }>> = {
  'mirror': IconSparkles,
  'maestro': IconRobot,
  'gitea': IconBrandGit,
  'code-server': IconCode,
  'uptime-kuma': IconHeartRateMonitor,
  'filebrowser': IconFolders,
  'excalidraw': IconBrush,
  'litellm': IconRoute,
  'pgvector': IconDatabase,
  'crawl4ai': IconSpider,
  'browserless': IconBrowser,
  'memory': IconBrain,
}

export function useFraymusSuiteStatus() {
  return useQuery<SuiteStatus>({
    queryKey: ['fraymus-suite-status'],
    queryFn: async () => {
      const res = await fetch('/api/fraymus-suite/status', { headers: { Accept: 'application/json' } })
      if (!res.ok) return { docker: false, apps: [] }
      return (await res.json()) as SuiteStatus
    },
    refetchInterval: 30000,
  })
}

function StatusPill({ app, status }: { app: FraymusSuiteApp; status?: SuiteStatus }) {
  if (app.route) return <span className="fraymus-pill fraymus-pill--ok">Built in</span>
  const s = [...(status?.apps ?? []), ...(status?.spine?.apps ?? [])].find((a) => a.id === app.id)
  if (!status) return <span className="fraymus-pill">Checking</span>
  if (s?.running && s.health === 'unhealthy') return <span className="fraymus-pill fraymus-pill--warn">Unhealthy</span>
  if (s?.running && s.health === 'starting') return <span className="fraymus-pill fraymus-pill--warn">Starting</span>
  if (s?.running) return <span className="fraymus-pill fraymus-pill--ok">Running</span>
  if (s?.present) return <span className="fraymus-pill fraymus-pill--warn">{s.state}</span>
  return <span className="fraymus-pill">Not started</span>
}

function SuiteCard({ app, status, detailed }: { app: FraymusSuiteApp; status?: SuiteStatus; detailed?: boolean }) {
  const Icon = ICONS[app.id] ?? IconSparkles
  const href =
    typeof window !== 'undefined'
      ? fraymusSuiteHref(app, window.location.hostname, window.location.protocol)
      : app.route ?? '#'
  const body = (
    <div className="fraymus-card h-full" data-fraymus-app={app.id}>
      <div className="flex items-start justify-between gap-2">
        <span className="fraymus-card__icon"><Icon size={26} /></span>
        <StatusPill app={app} status={status} />
      </div>
      <h3 className="mt-3 text-lg font-bold flex items-center gap-1">
        {app.name}
        {!app.route && !app.apiOnly && <IconExternalLink size={14} className="opacity-60" />}
      </h3>
      <p className="text-sm fraymus-muted mt-1">{app.description}</p>
      <p className="text-xs fraymus-muted mt-2">
        {FRAYMUS_SUITE_CATEGORY_LABELS[app.category]}
        {app.port ? ` · port ${app.port}` : ''}
      </p>
      {detailed && app.loginHint && <p className="text-xs fraymus-muted mt-1">{app.loginHint}</p>}
    </div>
  )
  if (app.apiOnly) return <div className="block h-full">{body}</div>
  return app.route ? (
    <Link href={href} className="block h-full">{body}</Link>
  ) : (
    <a href={href} target="_blank" rel="noopener noreferrer" className="block h-full">{body}</a>
  )
}

/** Command Center top row: Fraymus Core apps + the five Supply tools. */
export function FraymusSuiteRow() {
  const { data } = useFraymusSuiteStatus()
  const apps = [...FRAYMUS_CORE_APPS, ...FRAYMUS_SUPPLY_APPS]
  return (
    <section className="fraymus-suite px-4 pt-4" aria-labelledby="fraymus-suite-title" data-testid="fraymus-suite">
      <div className="fraymus-suite__header">
        <h2 id="fraymus-suite-title" className="text-xl font-bold">Fraymus Suite</h2>
        <p className="text-sm fraymus-muted">Fraymus Core apps and the fraymus-supply toolkit on this host</p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-3 mt-3">
        {apps.map((app) => (
          <SuiteCard key={app.id} app={app} status={data} />
        ))}
      </div>
    </section>
  )
}

/** Supply Depot section: the compose-managed fraymus-supply stack. */
export function FraymusSupplySection() {
  const { data } = useFraymusSuiteStatus()
  return (
    <section className="fraymus-suite mb-8" data-testid="fraymus-supply">
      <div className="fraymus-suite__header">
        <h2 className="text-xl font-bold">Fraymus Supply</h2>
        <p className="text-sm fraymus-muted">
          Gitea, Code-Server, Uptime Kuma, FileBrowser and Excalidraw. Run by fraymus-supply/docker-compose.yml on the
          dedicated <code>{FRAYMUS_SUPPLY_NETWORK}</code> network (never the agent sandbox network). Start them with
          <code> ./prep.sh &amp;&amp; docker compose up -d</code> in fraymus-supply/.
          {data && !data.docker && ' Docker is not reachable from Fraymus Core, so status is unknown.'}
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3 mt-3">
        {FRAYMUS_SUPPLY_APPS.map((app) => (
          <SuiteCard key={app.id} app={app} status={data} detailed />
        ))}
      </div>
    </section>
  )
}

/** Supply Depot section: the Phase 1 fraymus-spine stack (API services; status only, no links). */
export function FraymusSpineSection() {
  const { data } = useFraymusSuiteStatus()
  return (
    <section className="fraymus-suite mb-8" data-testid="fraymus-spine">
      <div className="fraymus-suite__header">
        <h2 className="text-xl font-bold">Fraymus Spine</h2>
        <p className="text-sm fraymus-muted">
          Core Agency Spine: LiteLLM Synapse Bus, PostgreSQL + pgvector, Crawl4AI, Browserless and Hindsight memory. Run by
          fraymus-spine/docker-compose.yml on the dedicated <code>{FRAYMUS_SPINE_NETWORK}</code> network.
          {data?.spine?.total ? ` ${data.spine.healthy ?? 0}/${data.spine.total} healthy.` : ''}
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 mt-3">
        {FRAYMUS_SPINE_APPS.map((app) => (
          <SuiteCard key={app.id} app={app} status={data} detailed />
        ))}
      </div>
    </section>
  )
}
