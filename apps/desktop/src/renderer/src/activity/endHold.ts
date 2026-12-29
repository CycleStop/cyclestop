export const END_HOLD_MS = 2000
type HoldSource = number | ' ' | 'Enter'
type HoldBounds = { left: number; right: number; top: number; bottom: number }

export function createEndHold(onChange: (holding: boolean) => void, onEnd: () => void) {
  let active: HoldSource | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  function cancel(source?: HoldSource) {
    if (source !== undefined && active !== source) return
    active = undefined
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
    onChange(false)
  }
  return {
    start(source: HoldSource) {
      if (active !== undefined) return
      active = source
      onChange(true)
      timer = setTimeout(() => {
        active = undefined
        timer = undefined
        onChange(false)
        onEnd()
      }, END_HOLD_MS)
    },
    move(pointerId: number, x: number, y: number, bounds: HoldBounds) {
      if (pointerId === active && (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom)) {
        cancel(pointerId)
      }
    },
    cancel
  }
}
