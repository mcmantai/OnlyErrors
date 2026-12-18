const PATHS = {
  search: "M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10Zm3.6-1.4L14 14",
  bookmark: "M4 2.5h8v11l-4-3-4 3v-11Z",
  settings: "M2 4.5h6m4 0h2M2 11.5h2m4 0h6M10 6.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 13.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
  logs: "M2.5 4h11M2.5 8h11M2.5 12h6",
  clock: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12Zm0-9.5V8l2.2 1.6",
  close: "m4 4 8 8m0-8-8 8",
  copy: "M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3",
  check: "m3 8.5 3.2 3.2L13 5",
  chevron: "m5 6.5 3 3 3-3",
  download: "M8 2.5v7.500m-3-3 3 3 3-3M3 13.500h10",
  plus: "M8 3v10M3 8h10",
  user: "M8 8a2.75 2.75 0 1 0 0-5.5A2.75 2.75 0 0 0 8 8Zm-5 5.5c.5-2.2 2.5-3.5 5-3.5s4.5 1.3 5 3.5",
  globe: "M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM2 8h12M8 2c2 1.8 2.7 3.800 2.700 6S10 12.200 8 14C6 12.200 5.300 10.200 5.300 8S6 3.800 8 2",
  command: "M6 6h4v4H6zM6 6V4.250A1.750 1.750 0 1 0 4.250 6H6Zm4 0h1.750A1.750 1.750 0 1 0 10 4.250V6Zm0 4v1.750A1.750 1.750 0 1 0 11.750 10H10Zm-4 0H4.250A1.750 1.750 0 1 0 6 11.750V10Z",
} as const;

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
