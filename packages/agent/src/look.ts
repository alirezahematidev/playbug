/**
 * The same Nocturne as packages/core/src/theme.css, by hand: this runs in somebody else's
 * page and ships no stylesheet. It follows the system, because a page's own theme is not
 * something it can ask about.
 */
export const LOOK = `
:host { all: initial; color-scheme: light dark;
  --surface: light-dark(#ffffff, #10121d); --raised: light-dark(#ffffff, #181b2a); --hover: light-dark(#e5e8f3, #1e2234);
  --field: light-dark(#ffffff, #0c0d17); --line: light-dark(#dcdfec, #23273a); --strong: light-dark(#aab0c8, #434a68);
  --text: light-dark(#12142a, #eceefb); --muted: light-dark(#51577a, #a2a8c6);
  --accent: light-dark(#5633e0, #ab9dff); --fill: light-dark(#5b3df0, #6b4dff); --fill-hover: light-dark(#4a2cd6, #7455ff);
  --accent-wash: light-dark(#ece8ff, #1e1a3d); --on-accent: #ffffff; --glow: light-dark(#0fa3c9, #45d9ff);
  --danger: light-dark(#c11f45, #ff7d92); --danger-wash: light-dark(#ffe6ea, #331522);
  --leaf: light-dark(#0b6e4f, #4be3a4); --leaf-wash: light-dark(#daf5ea, #0e2a22);
  --warning: light-dark(#96500a, #ffb35c); --warning-wash: light-dark(#ffeed8, #2f2113); --info: light-dark(#0b62a8, #62ccff);
  --pop: 0 18px 44px -12px light-dark(rgb(24 22 66 / .32), rgb(0 0 0 / .75)); }
* { box-sizing: border-box; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; }
button { font: inherit; font-weight: 500; cursor: pointer; border-radius: 9px; border: 1px solid var(--strong); background: var(--surface); color: var(--text); padding: 6px 12px; transition: background-color .12s ease, border-color .12s ease; }
button:hover { background: var(--hover); }
button:active { opacity: .85; }
button:focus-visible, input:focus-visible, textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button.primary { background: linear-gradient(180deg, rgb(255 255 255 / .16), rgb(255 255 255 / 0) 55%) var(--fill); border-color: transparent; color: var(--on-accent); }
button.primary:hover { background-color: var(--fill-hover); }
button.quiet { border-color: transparent; background: none; color: var(--muted); padding: 4px 8px; }
button.quiet:hover { background: var(--hover); color: var(--text); }
button:disabled { opacity: .6; cursor: default; }
p { margin: 0; }
.muted { color: var(--muted); }
.row { display: flex; flex-wrap: wrap; gap: 8px; }
`

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)
