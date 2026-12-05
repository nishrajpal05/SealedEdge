export type SealState = 'sealed' | 'landing' | 'failed' | 'hold' | 'pending';

/** Wax-seal glyph. `landing` plays the stamp animation once (disabled under prefers-reduced-motion). */
export function Seal({ state, size = 22 }: { state: SealState; size?: number }) {
  const label = { sealed: 'Verified', landing: 'Newly sealed', failed: 'Failed verification', hold: 'Sealed, no trade', pending: 'Awaiting execution' }[state];
  return (
    <svg className={`seal seal--${state}`} width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={label}>
      <title>{label}</title>
      <circle className="seal-ring" cx="12" cy="12" r="10" pathLength={100} />
      <circle className="seal-core" cx="12" cy="12" r="6.5" />
      {state === 'sealed' || state === 'landing' ? <path className="seal-mark" d="M8.6 12.3l2.4 2.4 4.5-4.9" /> : null}
      {state === 'failed' ? <path className="seal-mark" d="M9 9l6 6M15 9l-6 6" /> : null}
    </svg>
  );
}
