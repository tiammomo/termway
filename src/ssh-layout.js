// Slot identities are stable across resizing, refocusing and tab reordering.
// Only the focused slot is replaced when opening a background tab.
export function one(id) {
  return { direction: 'single', slots: id ? [id] : [], active: id || '' }
}

export function select(view, id) {
  if (!id || !view.slots.length) return one(id)
  const slots = view.slots.includes(id)
    ? view.slots
    : view.slots.map(old => old === view.active ? id : old)
  return { ...view, slots, active: id }
}

export function split(view, direction, other) {
  if (direction === 'single') return one(view.active)
  if (view.slots.length === 2) return { ...view, direction }
  if (!view.active || view.active === other) return view
  return { direction, slots: [view.active, other || ''], active: view.active }
}

export function remove(view, id, remaining) {
  if (!view.slots.includes(id)) return view
  const other = view.slots.find(current => current !== id)
  const next = remaining.find(current => current !== other)
  if (!next || !other) return one(other || next)
  return {
    ...view,
    slots: view.slots.map(current => current === id ? next : current),
    active: view.active === id ? next : view.active,
  }
}

export function bounds(width, height, direction) {
  const horizontal = direction === 'columns'
  const span = horizontal ? width : height
  const min = Math.min(50, Math.max(20, Math.ceil((horizontal ? 300 : 188) * 100 / Math.max(1, span - 6))))
  return { min, max: 100 - min }
}

export function clamp(value, { min, max }) {
  return Math.min(max, Math.max(min, Math.round(value)))
}
