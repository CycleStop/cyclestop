import Foundation

/// Canonical Z-order layers for CycleStop shell sheets, modals, and fullscreen stages.
/// Ensures `TopPulseAndDevicesSheet` always renders above `LaunchPreparationSheet` and
/// `SquadStagingSheet` when opened from their in-sheet "管理设备 / 连接骑行台" triggers,
/// eliminating trapped background sheets and double-scrim ghost artifacts.
public enum SheetPresentationLayer: Int, Sendable, Equatable, Comparable, CaseIterable {
    case quickPicker = 10
    case accountSheet = 15
    case secondarySheet = 20
    case launchPreparation = 25
    case squadStaging = 30
    case topPulseAndDevices = 40
    case rideCockpit = 50
    case rideResult = 60

    public static func < (lhs: SheetPresentationLayer, rhs: SheetPresentationLayer) -> Bool {
        lhs.rawValue < rhs.rawValue
    }

    public var zIndex: Double {
        Double(rawValue)
    }
}

/// Measured safe-area height budget for a CycleStop bottom sheet.
/// - `contentMaxHeight`: usable content height above the Home Indicator / keyboard inset.
/// - `surfaceMaxHeight`: flush container height including bottom safe area (`contentMaxHeight + bottomInset`).
public struct SheetHeightBudget: Sendable, Equatable {
    public let contentMaxHeight: Double
    public let surfaceMaxHeight: Double
    public let safeContentHeight: Double

    public init(contentMaxHeight: Double, surfaceMaxHeight: Double, safeContentHeight: Double) {
        self.contentMaxHeight = contentMaxHeight
        self.surfaceMaxHeight = surfaceMaxHeight
        self.safeContentHeight = safeContentHeight
    }
}

/// Pure percentage-first + clamped (`fraction + coerceIn`) viewport layout math across all iPad sizes:
/// - iPad mini 8.3" landscape (`1133 × 744 pt`)
/// - iPad Air / Pro 11" landscape (`1180–1210 × 820–834 pt`)
/// - iPad Pro 12.9" / 13" landscape (`1366–1376 × 1024–1032 pt`)
/// - iPad Split View / Slide Over / Stage Manager compact windows (`360–593 pt` height)
public enum SheetViewportMath {
    public static func clamp(_ value: Double, min lower: Double, max upper: Double) -> Double {
        let effectiveUpper = Swift.max(lower, upper)
        return Swift.min(Swift.max(value, lower), effectiveUpper)
    }

    public static func resolveBottomSheetBudget(
        availableHeight: Double,
        bottomSafeInset: Double = 0,
        maxHeightFraction: Double = 0.88,
        minHeight: Double = 320,
        maxHeightCap: Double = 740,
        topBreathingMargin: Double = 24
    ) -> SheetHeightBudget {
        let safeBottom = Swift.max(0, bottomSafeInset)
        let safeContentH = Swift.max(0, availableHeight - safeBottom)
        let safeCeiling = Swift.max(0, safeContentH - topBreathingMargin)
        let effectiveMin = Swift.min(minHeight, safeCeiling)
        let effectiveCap = Swift.max(maxHeightCap, effectiveMin)
        let clampedFraction = clamp(maxHeightFraction, min: 0.40, max: 0.96)
        let pctHeight = safeContentH * clampedFraction
        let contentMaxH = Swift.min(clamp(pctHeight, min: effectiveMin, max: effectiveCap), safeCeiling)
        return SheetHeightBudget(
            contentMaxHeight: contentMaxH,
            surfaceMaxHeight: contentMaxH + safeBottom,
            safeContentHeight: safeContentH
        )
    }

    public static func resolveCenteredModalMaxHeight(
        availableHeight: Double,
        maxHeightFraction: Double = 0.84,
        minHeight: Double = 340,
        maxHeightCap: Double = 720,
        verticalMargin: Double = 24
    ) -> Double {
        let safeH = Swift.max(0, availableHeight)
        let safeCeiling = Swift.max(0, safeH - verticalMargin)
        let effectiveMin = Swift.min(minHeight, safeCeiling)
        let effectiveCap = Swift.max(maxHeightCap, effectiveMin)
        let clampedFraction = clamp(maxHeightFraction, min: 0.40, max: 0.94)
        return Swift.min(clamp(safeH * clampedFraction, min: effectiveMin, max: effectiveCap), safeCeiling)
    }

    public static func resolveTopSheetMaxHeight(
        availableHeight: Double,
        maxHeightFraction: Double = 0.80,
        minHeight: Double = 300,
        maxHeightCap: Double = 660,
        bottomBreathingMargin: Double = 24
    ) -> Double {
        let safeH = Swift.max(0, availableHeight)
        let safeCeiling = Swift.max(0, safeH - bottomBreathingMargin)
        let effectiveMin = Swift.min(minHeight, safeCeiling)
        let effectiveCap = Swift.max(maxHeightCap, effectiveMin)
        let clampedFraction = clamp(maxHeightFraction, min: 0.40, max: 0.94)
        return Swift.min(clamp(safeH * clampedFraction, min: effectiveMin, max: effectiveCap), safeCeiling)
    }

    public static func shouldDismissOnDragRelease(
        offset: Double,
        sheetHeight: Double,
        velocityPerSec: Double,
        velocityThresholdPerSec: Double = 900,
        dismissFraction: Double = 0.24
    ) -> Bool {
        if sheetHeight <= 0 {
            return offset > 120 || velocityPerSec > velocityThresholdPerSec
        }
        return offset > sheetHeight * dismissFraction || velocityPerSec > velocityThresholdPerSec
    }

    /// Resolves the exact height of an adaptive sheet scroll viewport:
    /// - When natural content height is measured and shorter than `maxHeight`, hugs content tightly (zero vertical void).
    /// - When content exceeds `maxHeight`, clamps strictly to `maxHeight` so vertical scrolling takes over.
    /// - Before initial measurement (`nil`), falls back to bounded `maxHeight`.
    public static func resolveAdaptiveScrollHeight(
        measuredContentHeight: Double?,
        maxHeight: Double
    ) -> Double {
        let safeMax = Swift.max(1, maxHeight.isFinite ? maxHeight : 1)
        guard let measured = measuredContentHeight, measured.isFinite, measured > 1 else {
            return safeMax
        }
        return Swift.min(measured, safeMax)
    }

    /// Returns whether vertical scroll indicators should be shown (only when natural content overflows `maxHeight`).
    public static func shouldShowVerticalScrollIndicators(
        measuredContentHeight: Double?,
        maxHeight: Double,
        tolerance: Double = 0.5
    ) -> Bool {
        let safeMax = Swift.max(1, maxHeight.isFinite ? maxHeight : 1)
        guard let measured = measuredContentHeight, measured.isFinite else {
            return false
        }
        return measured > safeMax + tolerance
    }

    /// Subtracts container chrome (grabber bar / top breathing gap) from a sheet surface height budget
    /// so the combined surface never exceeds safe viewport bounds in Split View or compact heights.
    public static func resolveScrollableContentMaxHeight(
        surfaceBudgetHeight: Double,
        chromeReserve: Double,
        minContentHeight: Double = 120
    ) -> Double {
        let safeBudget = Swift.max(1, surfaceBudgetHeight.isFinite ? surfaceBudgetHeight : 1)
        let safeReserve = Swift.max(0, chromeReserve.isFinite ? chromeReserve : 0)
        let floorHeight = Swift.min(minContentHeight, safeBudget)
        return Swift.max(floorHeight, safeBudget - safeReserve)
    }

    /// Computes deterministic column count matching a flexible adaptive grid.
    public static func resolveGridColumnCount(
        containerWidth: Double,
        horizontalPadding: Double = 40,
        minItemWidth: Double = 220,
        spacing: Double = 12
    ) -> Int {
        let safeW = Swift.max(0, (containerWidth.isFinite ? containerWidth : 0) - Swift.max(0, horizontalPadding))
        let pitch = Swift.max(1, minItemWidth + Swift.max(0, spacing))
        return Swift.max(1, Int(((safeW + Swift.max(0, spacing)) / pitch).rounded(.down)))
    }

    /// Percentage-first + row-snapped 38% peek grid viewport height for 「赛段探索」:
    /// - When `itemCount` is omitted (legacy callers), snaps to `N ∈ [2, 4]` full rows + `38%` peek of row `N+1`.
    /// - When `itemCount` is provided, computes exact natural grid height for `ceil(itemCount / columns)` rows
    ///   with unified `topPadding` + `bottomPadding`, returns `min(naturalGridHeight, maxFit)` when all rows
    ///   fit (eliminating phantom blank rows on 13" Pro), and reserves the 38% peek ONLY when another row exists.
    public static func resolveSegmentExploreGridHeight(
        safeContentHeight: Double,
        contentMaxHeight: Double? = nil,
        itemCount: Int? = nil,
        columns: Int = 3,
        cardHeight: Double = 116,
        verticalGap: Double = 12,
        topPadding: Double = 14,
        bottomPadding: Double? = nil,
        nextRowPeekFraction: Double = 0.38,
        targetFraction: Double = 0.60,
        minTarget: Double = 260,
        maxTarget: Double = 540,
        minFullRows: Int = 2,
        maxFullRows: Int = 4,
        chromeReserve: Double = 76
    ) -> Double {
        let safeH = Swift.max(0, safeContentHeight)
        let maxContentH = Swift.max(0, contentMaxHeight ?? safeContentHeight)
        let targetGridH = clamp(safeH * targetFraction, min: minTarget, max: maxTarget)
        let peekH = cardHeight * nextRowPeekFraction
        let rowPitch = Swift.max(1, cardHeight + verticalGap)
        let rawRows = Int(((targetGridH - topPadding - peekH) / rowPitch).rounded())
        let fullRows = Swift.min(Swift.max(rawRows, minFullRows), maxFullRows)
        let snapped = topPadding + Double(fullRows) * rowPitch + peekH
        let floorFit = Swift.min(180, maxContentH)
        let maxFit = Swift.max(maxContentH - chromeReserve, floorFit)
        let budgetHeight = Swift.min(snapped, maxFit)

        guard let itemCount else {
            return budgetHeight
        }
        let safeCols = Swift.max(1, columns)
        let effectiveBottomPad = Swift.max(0, bottomPadding ?? topPadding)
        if itemCount <= 0 {
            return Swift.min(140, maxFit)
        }
        let totalRows = (itemCount + safeCols - 1) / safeCols
        let naturalHeight = topPadding
            + effectiveBottomPad
            + Double(totalRows) * cardHeight
            + Double(Swift.max(0, totalRows - 1)) * verticalGap

        // If all actual rows fit within the row-snapped budget (or maxFit when fullRows >= totalRows),
        // hug the exact natural grid height with zero phantom empty row.
        if totalRows <= fullRows || naturalHeight <= budgetHeight {
            return Swift.min(naturalHeight, maxFit)
        }
        return budgetHeight
    }
}
