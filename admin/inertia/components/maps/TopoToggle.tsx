/** Fraymus Ultimate: switch the topographic layer (hillshade and contour lines) on and off. */
type TopoToggleProps = { on: boolean; onChange: (on: boolean) => void; onMouseEnter?: () => void }

export default function TopoToggle({ on, onChange, onMouseEnter }: TopoToggleProps) {
  return (
    <div className="absolute bottom-[56px] left-[10px] z-[2]" onMouseEnter={onMouseEnter}>
      <button
        type="button"
        onClick={() => onChange(!on)}
        title="Hillshade and contour lines from the downloaded terrain"
        className="rounded border-0 px-2 py-1 text-[11px] font-semibold leading-none shadow-[0_0_0_2px_rgba(0,0,0,0.1)]"
        style={{
          background: on ? '#424420' : 'white',
          color: on ? 'white' : '#666',
          cursor: 'pointer',
        }}
      >
        Topo {on ? 'on' : 'off'}
      </button>
    </div>
  )
}
