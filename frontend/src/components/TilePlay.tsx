import { Tooltip } from './Tooltip'

/** The round play button on a cover tile (an album's, a mix's): shown over the cover. */
export function TilePlay({ label, onPlay }: { label: string; onPlay: () => void }) {
  return (
    <Tooltip content="Play">
      <button
        type="button"
        aria-label={label}
        onClick={onPlay}
        className="flex size-10 items-center justify-center rounded-full bg-accent text-on-accent shadow-lg hover:bg-accent-strong"
      >
        <svg viewBox="0 0 12 12" className="ml-0.5 size-3.5" aria-hidden>
          <path d="M3 1.5v9l7.5-4.5z" fill="currentColor" />
        </svg>
      </button>
    </Tooltip>
  )
}
