/**
 * One sentence on the page itself, for the case nobody would otherwise notice: a replay
 * link that did not open leaves an ordinary page running against the live API, which
 * reads as "the bug is gone".
 */
export function showNotice(text: string): void {
  const show = () => {
    const host = document.createElement('div')
    host.id = 'playbug-notice'
    const root = host.attachShadow({ mode: 'open' })
    const bar = document.createElement('div')
    bar.setAttribute('role', 'alert')
    bar.style.cssText =
      'all:initial;position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2147483647;display:flex;gap:12px;align-items:center;max-width:min(560px,calc(100vw - 24px));padding:10px 14px;border-radius:10px;background:#181b2a;color:#eceefb;font:13px/1.45 system-ui,sans-serif;box-shadow:0 8px 30px rgb(0 0 0/.3)'
    const words = document.createElement('span')
    words.textContent = `Playbug: ${text}`
    const close = document.createElement('button')
    close.textContent = 'Dismiss'
    close.style.cssText =
      'all:unset;cursor:pointer;font-weight:600;text-decoration:underline;outline-offset:3px;flex:none'
    close.onclick = () => host.remove()
    bar.append(words, close)
    root.append(bar)
    document.body.append(host)
  }
  if (document.body) show()
  else addEventListener('DOMContentLoaded', show, { once: true })
}
