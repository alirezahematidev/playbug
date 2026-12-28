/** Where a leaf starts, which way it points, how long it is and how far back it hangs. */
const leaves = [
  [600, 130, 60, 210, 0.95],
  [560, 158, 205, 190, 0.55],
  [470, 280, 80, 230, 0.8],
  [380, 283, 235, 170, 0.7],
  [300, 247, 110, 190, 0.95],
  [222, 192, 185, 150, 0.6],
  [230, 196, 250, 160, 0.85],
  [430, 460, 30, 190, 0.6],
  [500, 503, 110, 200, 0.95],
  [580, 580, 45, 170, 0.75],
  [290, 495, 175, 220, 0.85],
  [235, 590, 40, 230, 0.7],
  [205, 660, 195, 190, 0.5],
] as const

/** A branch in front of the moon, in the theme's own colours so it is right in both. */
export function Branch({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 720 800" preserveAspectRatio="xMidYMid slice" aria-hidden className={className}>
      <circle cx="520" cy="190" r="150" className="fill-mark" opacity="0.9" />
      <g fill="none" strokeLinecap="round" className="stroke-line-strong">
        <path strokeWidth="13" d="M740 40C560 150 380 330 250 560C215 625 190 700 180 820" />
        <path strokeWidth="7" d="M455 295C380 285 300 250 220 190M330 430C420 450 510 500 580 580" />
      </g>
      {leaves.map(([x, y, turn, long, near]) => (
        <g key={`${x} ${y} ${turn}`} transform={`translate(${x} ${y}) rotate(${turn})`} opacity={near}>
          <path
            className="fill-leaf"
            d={`M0 0C${long * 0.28} ${long * -0.3} ${long * 0.72} ${long * -0.26} ${long} 0C${long * 0.72} ${long * 0.2} ${long * 0.28} ${long * 0.22} 0 0Z`}
          />
          <path
            fill="none"
            strokeWidth="2"
            className="stroke-canvas"
            strokeOpacity="0.45"
            d={`M0 0C${long * 0.3} ${long * -0.04} ${long * 0.7} ${long * -0.04} ${long * 0.96} 0`}
          />
        </g>
      ))}
    </svg>
  )
}
