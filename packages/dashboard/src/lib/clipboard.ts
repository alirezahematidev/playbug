/**
 * Copies, or throws with a reason. A shared Playbug is on plain http at an address on the
 * network, and there a browser has no `navigator.clipboard` at all: only the old way works.
 */
export async function copyText(value: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(value)
  const holder = document.createElement('textarea')
  holder.value = value
  holder.readOnly = true
  holder.style.cssText = 'position:fixed;top:0;opacity:0'
  const before = document.activeElement
  // Inside an open dialog or menu, whose focus trap would take the selection back.
  const inside = before?.closest('[role="dialog"], [role="menu"]') ?? document.body
  inside.append(holder)
  try {
    holder.select()
    if (!document.execCommand('copy')) throw new Error('The browser refused the copy.')
  } finally {
    holder.remove()
    if (before instanceof HTMLElement) before.focus()
  }
}
