/**
 * Fraymus Ultimate: the topographic layer (roadmap #47). Lists each downloaded map region with the size of its
 * terrain (elevation tiles) and downloads it on request. Once downloaded, the map shows hillshade and contour lines
 * there, and needs no connection for them.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import api from '~/lib/api'
import StyledButton from '~/components/StyledButton'
import StyledSectionHeader from '~/components/StyledSectionHeader'
import Alert from '~/components/Alert'
import { formatBytes } from '~/lib/util'

export default function TopoTerrainCard() {
  const queryClient = useQueryClient()
  const [message, setMessage] = useState<string | null>(null)
  const { data } = useQuery({
    queryKey: ['terrain-status'],
    queryFn: () => api.getTerrainStatus(),
    refetchInterval: (q) => (q.state.data?.running ? 2000 : false),
  })
  const running = data?.running ?? null
  const regions = data?.regions ?? []

  async function start(region: string) {
    setMessage(null)
    const res = await api.startTerrainDownload(region)
    if (res && !res.started) setMessage(res.message)
    queryClient.invalidateQueries({ queryKey: ['terrain-status'] })
  }

  async function cancel() {
    await api.cancelTerrainDownload()
    queryClient.invalidateQueries({ queryKey: ['terrain-status'] })
  }

  return (
    <div className="mt-12">
      <StyledSectionHeader title="Topographic Layer" className="!mb-2" />
      <p className="text-sm text-text-secondary mb-4">
        Hillshade and contour lines for your downloaded map regions, from open elevation data
        (Terrain Tiles: USGS, NASA SRTM and others). Downloaded once per region; after that the map
        needs no connection for them. Turn the layer on and off on the map with the Topo switch.
      </p>
      {data?.lastError && (
        <Alert
          type="warning"
          variant="bordered"
          title={`Terrain for ${data.lastError.region}`}
          message={data.lastError.message}
        />
      )}
      {message && (
        <Alert type="info" variant="bordered" title="Topographic layer" message={message} />
      )}
      {regions.length === 0 ? (
        <p className="text-text-muted">
          Download a map region first; its terrain can then be added here.
        </p>
      ) : (
        <ul className="divide-y divide-border-subtle">
          {regions.map((r) => {
            const active = running?.region === r.region
            return (
              <li key={r.region} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <span className="font-semibold w-40 capitalize">
                  {r.region.replace(/[_-]/g, ' ')}
                </span>
                <span className="text-text-secondary">
                  {r.complete
                    ? `Downloaded: ${r.tiles.toLocaleString()} tiles, ${formatBytes(r.bytes)}, detail to zoom ${r.zoom}`
                    : active
                      ? `Downloading ${running!.done.toLocaleString()} of ${running!.total.toLocaleString()} tiles` +
                        (running!.failed ? ` (${running!.failed} failed)` : '')
                      : `${r.tiles.toLocaleString()} tiles, about ${formatBytes(r.estimateBytes)}, detail to zoom ${r.zoom}` +
                        (r.done ? ` (${r.done.toLocaleString()} already here)` : '')}
                </span>
                <span className="ml-auto">
                  {active ? (
                    <StyledButton variant="secondary" onClick={cancel}>
                      Stop
                    </StyledButton>
                  ) : (
                    !r.complete && (
                      <StyledButton
                        variant="primary"
                        icon="IconCloudDownload"
                        disabled={!!running}
                        onClick={() => start(r.region)}
                      >
                        {r.done ? 'Resume' : 'Download terrain'}
                      </StyledButton>
                    )
                  )}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
