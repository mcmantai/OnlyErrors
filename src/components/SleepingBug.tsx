/** The logo's bug, with nothing to do. */
export function SleepingBug() {
  return (
    <svg className="asleep" viewBox="-5 2 120 100" width="132" height="110" aria-hidden="true">
      <path className="ground" d="M8 95H92" />
      <g>
        <path className="legs" d="M29 60Q14 60 9 72M29 72Q16 74 13 86M33 84Q26 88 24 92M71 60Q86 60 91 72M71 72Q84 74 87 86M67 84Q74 88 76 92" />
        <path className="head" d="M31 43a19 19 0 0 1 38 0Z" />
        <path className="eyes" d="M38 36q3.500 3.500 7 0M55 36q3.500 3.500 7 0" />
        <path className="body" d="M27 50h46v17a23 25 0 0 1-46 0Z" />
      </g>
      <text x="76" y="26" fontSize="13">z</text>
      <text x="88" y="16" fontSize="17">z</text>
    </svg>
  );
}
