export type InRideSettingsDrawerPlacement =
  | 'right_above_gauge'
  | 'left_of_gauge'
  | 'narrow_right_above_gauge'
  | 'narrow_overlay_top_right'

export type InRideSettingsDrawerLayoutInput = {
  viewportWidth: number
  viewportHeight: number
  topToolbarBottom: number
  topToolbarHeight: number
  middleBandHeight: number
  gaugeWidth: number
  gaugeTotalHeight: number
  sideInset: number
  isSegmentMode: boolean
  isMinimalMode?: boolean
  bottomDockHeight?: number
  defaultDrawerWidth?: number
}

export type InRideSettingsDrawerLayout = {
  placement: InRideSettingsDrawerPlacement
  width: number
  top: number
  trailing: number
  maxHeight: number
  availableAboveGauge: number
  hidesGauge: false
  overlaysGauge: boolean
  hidesSquadCard: true
}

export const COURSE_TIER1_MIN_ABOVE_GAUGE = 380
export const WIDE_SIDE_BY_SIDE_MIN_WIDTH = 960
export const COMPACT_SIDE_BY_SIDE_MAX_WIDTH = 1023
export const COMPACT_DRAWER_WIDTH = 276
export const GAUGE_TO_DRAWER_GAP = 12
export const VERTICAL_GAP = 8

/**
 * Diana v1.1.1 §1.5.2 three-platform unified coexistence layout for
 * InRideSettingsDrawer and DualRingPowerCadenceGauge.
 */
export function resolveInRideSettingsDrawerLayout(
  input: InRideSettingsDrawerLayoutInput
): InRideSettingsDrawerLayout {
  const vw = Math.max(320, input.viewportWidth)
  const vh = Math.max(320, input.viewportHeight)
  const defaultWidth = input.defaultDrawerWidth ?? 292
  const width =
    vw >= WIDE_SIDE_BY_SIDE_MIN_WIDTH && vw <= COMPACT_SIDE_BY_SIDE_MAX_WIDTH
      ? COMPACT_DRAWER_WIDTH
      : defaultWidth

  const top = input.topToolbarBottom + VERTICAL_GAP
  const availableAboveGauge = Math.max(
    0,
    input.middleBandHeight - input.topToolbarHeight - VERTICAL_GAP - input.gaugeTotalHeight - VERTICAL_GAP
  )

  const sideTrailing = input.sideInset + input.gaugeWidth + GAUGE_TO_DRAWER_GAP
  // P1-08: When side-by-side at >= 1024px (e.g. 1080x700), tighten drawer width so drawerLeft >= viewportWidth / 2
  // (keeping >= 248px usable width for sticky header + controls, while 960..1023 keeps Diana's 276px compact width).
  const sideBySideWidth =
    vw > COMPACT_SIDE_BY_SIDE_MAX_WIDTH
      ? Math.min(width, Math.max(248, Math.floor(vw / 2 - sideTrailing)))
      : width

  if (input.isSegmentMode || input.isMinimalMode) {
    const bottomReserved = (input.bottomDockHeight ?? 156) + VERTICAL_GAP
    // P1-08: Never impose a minHeight floor that exceeds available space above bottom docks (zero overlap + >=8px gap).
    const maxHeight = Math.max(0, vh - top - bottomReserved)
    if (vw >= WIDE_SIDE_BY_SIDE_MIN_WIDTH) {
      return {
        placement: 'left_of_gauge',
        width: sideBySideWidth,
        top,
        trailing: sideTrailing,
        maxHeight,
        availableAboveGauge,
        hidesGauge: false,
        overlaysGauge: false,
        hidesSquadCard: true
      }
    }
    return {
      placement: 'narrow_overlay_top_right',
      width: Math.min(width, Math.max(240, vw - input.sideInset * 2)),
      top,
      trailing: input.sideInset,
      maxHeight,
      availableAboveGauge,
      hidesGauge: false,
      overlaysGauge: true,
      hidesSquadCard: true
    }
  }

  // Course standard mode (DualRingGauge at bottom-right)
  if (availableAboveGauge >= COURSE_TIER1_MIN_ABOVE_GAUGE) {
    return {
      placement: 'right_above_gauge',
      width,
      top,
      trailing: input.sideInset,
      maxHeight: availableAboveGauge,
      availableAboveGauge,
      hidesGauge: false,
      overlaysGauge: false,
      hidesSquadCard: true
    }
  }

  const leftSpaceAvailable = vw - input.sideInset * 2 - input.gaugeWidth - GAUGE_TO_DRAWER_GAP
  const sideMaxHeight = Math.max(0, input.middleBandHeight - input.topToolbarHeight - VERTICAL_GAP * 2)
  if (vw >= WIDE_SIDE_BY_SIDE_MIN_WIDTH || (availableAboveGauge < 180 && leftSpaceAvailable >= 240)) {
    const fittedWidth = vw >= WIDE_SIDE_BY_SIDE_MIN_WIDTH
      ? sideBySideWidth
      : Math.min(COMPACT_DRAWER_WIDTH, Math.floor(leftSpaceAvailable))
    return {
      placement: 'left_of_gauge',
      width: fittedWidth,
      top,
      trailing: sideTrailing,
      maxHeight: sideMaxHeight,
      availableAboveGauge,
      hidesGauge: false,
      overlaysGauge: false,
      hidesSquadCard: true
    }
  }

  // P1-08: Never impose a minHeight that exceeds availableAboveGauge; intersection with DualRingGauge must be 0.
  return {
    placement: 'narrow_right_above_gauge',
    width: Math.min(width, Math.max(240, vw - input.sideInset * 2)),
    top,
    trailing: input.sideInset,
    maxHeight: Math.max(0, availableAboveGauge),
    availableAboveGauge,
    hidesGauge: false,
    overlaysGauge: false,
    hidesSquadCard: true
  }
}

export type MeasuredDrawerGeometry = {
  viewportWidth: number
  viewportHeight: number
  topToolbarBottom: number
  topToolbarHeight: number
  middleBandHeight: number
  gaugeWidth: number
  gaugeTotalHeight: number
  sideInset: number
  bottomDockHeight: number
}

export const ACTIVITY_DRAWER_OBSERVED_SELECTORS = [
  '.activity-page',
  '.dual-ring-gauge',
  '.product-assistant-anchor',
  '.activity-floating-bar',
  '.activity-toolbar-trailing',
  '.activity-header.segment-capsule--unified',
  '.activity-overview.segment-track-dock',
  '.activity-overview',
  '.control-dock'
].join(', ')

type DomRectLike = {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

type DomElementLike = {
  hidden?: boolean
  getBoundingClientRect(): DomRectLike
}

type DomDocumentLike = {
  querySelector(selector: string): DomElementLike | null
  querySelectorAll(selector: string): ArrayLike<DomElementLike>
}

/**
 * Measures real production Activity DOM rects (including outer `.product-assistant-anchor`,
 * `.activity-header.segment-capsule--unified`, `.dual-ring-gauge`, and intersecting bottom docks)
 * so the in-ride settings drawer maintains >= 8px clearance from top chrome, segment header,
 * bottom docks, and 0 px² overlap with DualRingGauge.
 */
export function measureActivityDrawerGeometryFromDom(
  doc: DomDocumentLike,
  win: { innerWidth?: number; innerHeight?: number },
  isSegment: boolean
): MeasuredDrawerGeometry {
  const rootEl = doc.querySelector('.activity-page')
  const rootRect = rootEl?.getBoundingClientRect()
  const vw = Math.round(rootRect?.width || win.innerWidth || 1440)
  const vh = Math.round(rootRect?.height || win.innerHeight || 900)
  const rootTop = rootRect?.top ?? 0
  const rootRight = rootRect?.right ?? vw
  const defaultEdge = Math.min(22, Math.max(10, vw * 0.014))

  // Measure full visible outer toolbar frame (`.product-assistant-anchor`) first, falling back to
  // floating bar / inner trailing controls, using the lowest bottom edge so drawer.top - anchor.bottom >= 8px.
  const toolbarEls = Array.from(
    doc.querySelectorAll(
      '.product-assistant-anchor, .activity-floating-bar, .activity-toolbar-trailing, .ride-settings-toggle'
    )
  )
  let measuredToolbarBottom = 0
  let measuredToolbarHeight = 0
  for (const el of toolbarEls) {
    if (el.hidden) continue
    const r = el.getBoundingClientRect()
    if (r.height > 0 && r.width > 0) {
      measuredToolbarBottom = Math.max(measuredToolbarBottom, Math.ceil(r.bottom - rootTop))
      measuredToolbarHeight = Math.max(measuredToolbarHeight, Math.ceil(r.height))
    }
  }
  const baseTopToolbarBottom = measuredToolbarBottom > 0 ? measuredToolbarBottom : Math.round(defaultEdge + 40)
  const baseTopToolbarHeight = Math.min(
    baseTopToolbarBottom,
    measuredToolbarHeight > 0 ? measuredToolbarHeight : 40
  )

  const gaugeEl = doc.querySelector('.dual-ring-gauge')
  const gaugeRect = gaugeEl?.getBoundingClientRect()
  const defaultGaugeW = Math.min(256, Math.max(236, Math.min(vw * 0.21, vh * 0.27)))
  const gaugeWidth = gaugeRect && gaugeRect.width > 0 ? Math.ceil(gaugeRect.width) : Math.ceil(defaultGaugeW)
  const gaugeTotalHeight =
    gaugeRect && gaugeRect.height > 0 ? Math.ceil(gaugeRect.height) : Math.ceil(defaultGaugeW + 34)
  const sideInset =
    gaugeRect && gaugeRect.width > 0
      ? Math.max(8, Math.round(rootRight - gaugeRect.right))
      : Math.round(defaultEdge)

  // Compute provisional horizontal drawer bounds to detect intersecting top segment header and bottom docks.
  const provisional = resolveInRideSettingsDrawerLayout({
    viewportWidth: vw,
    viewportHeight: vh,
    topToolbarBottom: baseTopToolbarBottom,
    topToolbarHeight: baseTopToolbarHeight,
    middleBandHeight: Math.max(220, vh - (isSegment ? 184 : 170)),
    gaugeWidth,
    gaugeTotalHeight,
    sideInset,
    isSegmentMode: isSegment,
    isMinimalMode: false,
    bottomDockHeight: isSegment ? 184 : 170,
    defaultDrawerWidth: 292
  })
  const drawerLeftAbs = rootRight - provisional.trailing - provisional.width
  const drawerRightAbs = rootRight - provisional.trailing

  // In segment mode, when the left-shifted drawer horizontally intersects the top segment data card
  // (`.activity-header.segment-capsule--unified`), anchor drawer top below the card's bottom (+ 8px gap).
  let topToolbarBottom = baseTopToolbarBottom
  if (isSegment) {
    const headerEls = Array.from(
      doc.querySelectorAll('.activity-header.segment-capsule--unified, .activity-header')
    )
    for (const el of headerEls) {
      if (el.hidden) continue
      const r = el.getBoundingClientRect()
      if (r.height > 0 && r.width > 0 && r.right > drawerLeftAbs && r.left < drawerRightAbs) {
        topToolbarBottom = Math.max(topToolbarBottom, Math.ceil(r.bottom - rootTop))
      }
    }
  }
  const topToolbarHeight = Math.min(topToolbarBottom, baseTopToolbarHeight)

  // Measure ALL real bottom docks that horizontally intersect the drawer band, clamping against the highest top edge.
  const dockBandLeftAbs = Math.min(drawerLeftAbs, rootRight - sideInset - gaugeWidth - GAUGE_TO_DRAWER_GAP - 292)
  const dockEls = Array.from(
    doc.querySelectorAll(
      '.activity-overview.segment-track-dock, .activity-overview, .segment-elevation-dock, .control-dock'
    )
  )
  let highestDockTopFromRoot = vh
  let foundDock = false
  for (const el of dockEls) {
    if (el.hidden) continue
    const r = el.getBoundingClientRect()
    if (r.height <= 0 || r.width <= 0) continue
    if (r.right <= dockBandLeftAbs || r.left >= rootRight) continue
    const topFromRoot = Math.floor(r.top - rootTop)
    if (topFromRoot > topToolbarBottom) {
      highestDockTopFromRoot = Math.min(highestDockTopFromRoot, topFromRoot)
      foundDock = true
    }
  }
  const bottomDockHeight = foundDock
    ? Math.max(72, Math.ceil(vh - highestDockTopFromRoot))
    : (isSegment ? 184 : 170)

  const topInset = Math.max(0, topToolbarBottom - topToolbarHeight)
  const dockMiddleBand = Math.max(0, vh - topInset - bottomDockHeight)
  const gaugeMiddleBand =
    !isSegment && gaugeRect && gaugeRect.height > 0
      ? Math.max(0, Math.floor((gaugeRect.bottom - rootTop) - topInset))
      : dockMiddleBand
  const middleBandHeight = foundDock ? Math.min(gaugeMiddleBand, dockMiddleBand) : gaugeMiddleBand

  return {
    viewportWidth: vw,
    viewportHeight: vh,
    topToolbarBottom,
    topToolbarHeight,
    middleBandHeight,
    gaugeWidth,
    gaugeTotalHeight,
    sideInset,
    bottomDockHeight
  }
}
