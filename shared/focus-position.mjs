// Save a fraction along one edge, so resizing or expanding cannot strand
// the timer offscreen. Coordinates are CSS pixels in the viewport.
export const defaultDock = { edge: 'right', offset: 1 }
export const sides = ['left', 'right', 'top', 'bottom']
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

export function validDock(dock) {
  return sides.includes(dock?.edge) && Number.isFinite(dock.offset) && dock.offset >= 0 && dock.offset <= 1
}

export function focusBounds(viewWidth, viewHeight, width, height) {
  const x = Math.max(0, viewWidth - width),
    y = Math.max(0, viewHeight - height)
  const left = Math.min(12, x / 2),
    top = Math.min(12, y / 2)
  return { left, top, right: x - left, bottom: y - top }
}

export function clampPoint(x, y, b) {
  return { left: clamp(x, b.left, b.right), top: clamp(y, b.top, b.bottom) }
}

export function dockPoint({ edge, offset }, b) {
  return edge === 'left' || edge === 'right'
    ? { left: b[edge], top: b.top + offset * (b.bottom - b.top) }
    : { left: b.left + offset * (b.right - b.left), top: b[edge] }
}

export function nearestDock({ left, top }, b, edge) {
  const gap = { left: left - b.left, right: b.right - left, top: top - b.top, bottom: b.bottom - top }
  edge ??= sides.reduce((a, c) => (gap[c] < gap[a] ? c : a))
  const vertical = edge === 'left' || edge === 'right'
  const length = vertical ? b.bottom - b.top : b.right - b.left
  const ratio = length > 0 ? (vertical ? gap.top : gap.left) / length : 0.5
  return { edge, offset: clamp(ratio, 0, 1) }
}
