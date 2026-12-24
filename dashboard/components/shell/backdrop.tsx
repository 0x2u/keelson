/**
 * The desktop behind every page: two ribbons of light on graphite, drawn here and coloured by the theme's tokens. Fixed, still
 * and under everything. Gradients only: a blur this large would be costly to paint.
 */
export function Backdrop() {
  return (
    <svg aria-hidden className="pointer-events-none in-data-[backdrop=off]:hidden fixed inset-0 -z-10 size-full" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice" data-testid="backdrop">
      <defs>
        <linearGradient id="bd-a" x1="1180" y1="120" x2="1560" y2="820" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--ribbon)" stopOpacity="var(--ribbon-fill)" />
          <stop offset="0.55" stopColor="var(--ribbon)" stopOpacity="0.03" />
          <stop offset="1" stopColor="var(--ribbon)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="bd-b" x1="420" y1="560" x2="760" y2="1080" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--ribbon)" stopOpacity="var(--ribbon-fill)" />
          <stop offset="0.6" stopColor="var(--ribbon)" stopOpacity="0.02" />
          <stop offset="1" stopColor="var(--ribbon)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="bd-edge" x1="0" y1="0" x2="1600" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0.05" stopColor="var(--ribbon)" stopOpacity="0" />
          <stop offset="0.5" stopColor="var(--ribbon)" stopOpacity="0.12" />
          <stop offset="0.86" stopColor="var(--ribbon)" stopOpacity="var(--ribbon-edge)" />
          <stop offset="1" stopColor="var(--ribbon)" stopOpacity="0.1" />
        </linearGradient>
        <linearGradient id="bd-edge-b" x1="0" y1="0" x2="1600" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--ribbon)" stopOpacity="0" />
          <stop offset="0.3" stopColor="var(--ribbon)" stopOpacity="var(--ribbon-edge)" />
          <stop offset="0.75" stopColor="var(--ribbon)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d="M1040 1000C1090 640 1180 210 1600 60V1000Z" fill="url(#bd-a)" />
      <path d="M1040 1000C1090 640 1180 210 1600 60" fill="none" stroke="url(#bd-edge)" strokeWidth="1.5" />
      <path d="M-20 980C330 900 520 560 1120 520C900 640 760 780 700 1010H-20Z" fill="url(#bd-b)" />
      <path d="M-20 980C330 900 520 560 1120 520" fill="none" stroke="url(#bd-edge-b)" strokeWidth="1.25" />
    </svg>
  );
}
