/**
 * Fraymus Ultimate: standalone mount of the Autonomous UI Agent Squad for non-Inertia pages (the /mirror panel).
 * Only the drawer's own scoped CSS is loaded here, so the Mirror's styles stay untouched.
 */
import { createRoot } from 'react-dom/client'
import UiAgentSquad from '~/components/ui_squad/UiAgentSquad'

function mount() {
  if (document.getElementById('fraymus-ui-squad')) return
  const host = document.createElement('div')
  host.id = 'fraymus-ui-squad'
  document.body.appendChild(host)
  createRoot(host).render(<UiAgentSquad />)
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount)
else mount()
