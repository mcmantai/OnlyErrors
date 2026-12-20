const GAP = 22;

/** A field of quiet dots with one error in it. */
export function DotGrid() {
  return (
    <svg className="dots" width={GAP * 40} height={GAP * 26} aria-hidden="true">
      <defs>
        <pattern id="dots" width={GAP} height={GAP} patternUnits="userSpaceOnUse"><circle cx={GAP / 2} cy={GAP / 2} r="1.8" fill="var(--blue)" /></pattern>
        <radialGradient id="dots-fade" cx="1" cy="1" r="1"><stop offset="0" stopColor="#fff" stopOpacity=".24" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></radialGradient>
        <mask id="dots-mask"><rect width="100%" height="100%" fill="url(#dots-fade)" /></mask>
      </defs>
      <rect width="100%" height="100%" fill="url(#dots)" mask="url(#dots-mask)" />
      <circle cx={GAP * 34.5} cy={GAP * 20.5} r="7" fill="var(--raised)" />
      <circle cx={GAP * 34.5} cy={GAP * 20.5} r="4" fill="var(--red)" opacity=".8" />
    </svg>
  );
}
