/**
 * The desktop behind every page: two ribbons of light on graphite, out of focus, coloured by the theme's tokens. Fixed, still
 * and under everything. The blur is painted once, on a layer of its own that never changes, so what lies over it can be
 * translucent without blurring anything again. It is drawn past the edges of the window: a blur fades where its picture ends.
 */
export function Backdrop() {
  return (
    <div aria-hidden className="pointer-events-none in-data-[backdrop=off]:hidden fixed inset-0 -z-10 overflow-hidden" data-testid="backdrop">
      <svg className="absolute -inset-32 h-[calc(100%+16rem)] w-[calc(100%+16rem)] blur-[44px] will-change-transform" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="bd-a" x1="1180" y1="120" x2="1560" y2="820" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="var(--ribbon)" stopOpacity="var(--ribbon-fill)" />
            <stop offset="0.6" stopColor="var(--ribbon)" stopOpacity="0.05" />
            <stop offset="1" stopColor="var(--ribbon)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="bd-b" x1="420" y1="560" x2="760" y2="1080" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="var(--ribbon)" stopOpacity="var(--ribbon-fill)" />
            <stop offset="0.7" stopColor="var(--ribbon)" stopOpacity="0.04" />
            <stop offset="1" stopColor="var(--ribbon)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d="M1040 1100C1090 640 1180 210 1700 20V1100Z" fill="url(#bd-a)" />
        <path d="M-60 1000C330 900 520 560 1120 520C900 640 760 780 700 1100H-60Z" fill="url(#bd-b)" />
        <path d="M1040 1100C1090 640 1180 210 1700 20M-60 1000C330 900 520 560 1120 520" fill="none" stroke="var(--ribbon)" strokeOpacity="var(--ribbon-edge)" strokeWidth="34" />
      </svg>
    </div>
  );
}
