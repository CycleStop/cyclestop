/**
 * Public-first gate brand artwork hook (Folded Peak spec §6).
 *
 * Public `upstream/` builds always return `null` and render the generic diagonal slash motif.
 * Official builds may override this module via `overlay/graphics/entries.json` to supply
 * locally verified horizontal lockup art ONLY for `front.left`, `front.right`, and `back.center`.
 * Pillar waists, boots, SPLIT gates, and WORKOUT gates have zero brand hooks.
 */
export type GateArtKind = 'start' | 'finish'
export type GateArtSlot = 'front.left' | 'front.right' | 'back.center'
export type GateArtSize = Readonly<{ width: number; height: number }>
export type GateArtSource = CanvasImageSource

export function getGateArt(
  _kind: GateArtKind,
  _slot: GateArtSlot,
  _size: GateArtSize
): GateArtSource | null {
  return null
}
