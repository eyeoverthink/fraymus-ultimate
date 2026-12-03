/**
 * Fraymus Ultimate: the topographic layer on the map (roadmap #47). The server puts hillshade into the style for every
 * region whose terrain is downloaded (`terrain-<region>` raster-dem sources). Contour lines are traced here in the
 * browser from those same elevation tiles by maplibre-contour, in a web worker, so nothing more is downloaded and the
 * units follow the map's scale switch. Each region gets its own contour source limited to its bounds: the whole-world
 * z0 tile is part of every download, and without bounds coarse contours would be drawn across the whole globe.
 */
import mlcontour from 'maplibre-contour'
import type maplibregl from 'maplibre-gl'

type Unit = 'imperial' | 'metric' | 'nautical'
type Map = maplibregl.Map

let dem: InstanceType<typeof mlcontour.DemSource> | null = null
let demUrl = ''

// zoom: [minor, major] interval, in the unit shown
const METRES: Record<number, [number, number]> = {
  9: [200, 1000],
  10: [100, 500],
  11: [50, 250],
  12: [20, 100],
  14: [10, 50],
}
const FEET: Record<number, [number, number]> = {
  9: [500, 2500],
  10: [250, 1000],
  11: [100, 500],
  12: [50, 250],
  14: [20, 100],
}

/** Ids of the regions that have terrain in the current style. */
export function terrainRegions(map: Map): string[] {
  const sources = map.getStyle()?.sources ?? {}
  return Object.keys(sources)
    .filter((k) => k.startsWith('terrain-'))
    .map((k) => k.slice('terrain-'.length))
}

function demFor(maplib: typeof maplibregl, url: string, maxzoom: number) {
  if (dem && demUrl === url) return dem
  dem = new mlcontour.DemSource({
    url,
    encoding: 'terrarium',
    maxzoom,
    worker: true,
    cacheSize: 100,
  })
  dem.setupMaplibre(maplib)
  demUrl = url
  return dem
}

/** Show or hide hillshade and contours; rebuilds the contour sources when the unit changes. Idempotent. */
export function applyTopo(
  map: Map,
  maplib: typeof maplibregl,
  opts: { visible: boolean; unit: Unit }
) {
  const regions = terrainRegions(map)
  if (!regions.length) return
  const style = map.getStyle()
  // drop earlier contour layers and sources (unit may have changed)
  for (const layer of style.layers) {
    if (layer.id.startsWith('contour-')) map.removeLayer(layer.id)
  }
  for (const id of Object.keys(style.sources)) {
    if (id.startsWith('contours-')) map.removeSource(id)
  }
  for (const r of regions) {
    if (map.getLayer(`hillshade-${r}`)) {
      map.setLayoutProperty(`hillshade-${r}`, 'visibility', opts.visible ? 'visible' : 'none')
    }
  }
  if (!opts.visible) return

  const first = style.sources[`terrain-${regions[0]}`] as { tiles?: string[]; maxzoom?: number }
  const url = first?.tiles?.[0]
  if (!url) return
  const maxzoom = Math.max(
    ...regions.map((r) => (style.sources[`terrain-${r}`] as { maxzoom?: number }).maxzoom ?? 12)
  )
  const source = demFor(maplib, url, maxzoom)
  const feet = opts.unit === 'imperial'
  const tiles = source.contourProtocolUrl({
    multiplier: feet ? 3.28084 : 1,
    thresholds: feet ? FEET : METRES,
    contourLayer: 'contours',
    elevationKey: 'ele',
    levelKey: 'level',
  })
  const ids = map.getStyle().layers.map((l) => l.id)
  for (const r of regions) {
    const terrain = style.sources[`terrain-${r}`] as { bounds?: [number, number, number, number] }
    map.addSource(`contours-${r}`, {
      type: 'vector',
      tiles: [tiles],
      maxzoom: 15,
      minzoom: 9,
      ...(terrain.bounds ? { bounds: terrain.bounds } : {}),
    })
    // directly above this region's hillshade, so roads and labels stay on top
    const at = ids.indexOf(`hillshade-${r}`)
    const before = at >= 0 ? ids[at + 1] : undefined
    map.addLayer(
      {
        'id': `contour-lines-${r}`,
        'type': 'line',
        'source': `contours-${r}`,
        'source-layer': 'contours',
        'paint': {
          'line-color': '#8a6d3b',
          'line-opacity': ['match', ['get', 'level'], 1, 0.7, 0.4],
          'line-width': ['match', ['get', 'level'], 1, 1.1, 0.5],
        },
      },
      before
    )
    map.addLayer(
      {
        'id': `contour-labels-${r}`,
        'type': 'symbol',
        'source': `contours-${r}`,
        'source-layer': 'contours',
        'filter': ['>', ['get', 'level'], 0],
        'layout': {
          'symbol-placement': 'line',
          'text-size': 10,
          'text-field': ['concat', ['number-format', ['get', 'ele'], {}], feet ? ' ft' : ' m'],
          'text-font': ['Noto Sans Regular'],
        },
        'paint': { 'text-color': '#6b5530', 'text-halo-color': '#ffffff', 'text-halo-width': 1 },
      },
      before
    )
  }
}
