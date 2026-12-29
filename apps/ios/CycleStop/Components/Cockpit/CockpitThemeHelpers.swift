import CycleStopCore
import SwiftUI

/// Shared Always-Dark Cockpit surface palette and ClimbPro 6-tier slope helpers
/// (Diana D1 + 2026-12-23 Delta Spec v2).
/// Strictly zero blur / zero `.ultraThinMaterial` inside the 3D viewport for consistent 60fps WebGL composition.
enum CockpitVisualTokens {
    /// Light translucent glass (`rgba(15, 21, 30, 0.76)`) for HUD info panels over 3D canvas.
    static let glassLight = Color(csHex: 0x0F151E, opacity: 0.76)
    /// Control dock glass (`rgba(13, 18, 26, 0.86)`) — legible wet-hand touch contrast without heavy black slab.
    static let controlDockBg = Color(csHex: 0x0D121A, opacity: 0.86)
    /// Floating target / grade capsule above DualRingGauge (`rgba(13, 18, 26, 0.88)`).
    static let targetCapsuleBg = Color(csHex: 0x0D121A, opacity: 0.88)
    /// Strong glass (`rgba(13, 18, 26, 0.92)`) for toolbar segmented capsule, drawers, and read-only bubbles.
    static let glassStrong = CycleStopCockpitColors.glassStrong
    /// Hold-to-end base tint (`rgba(38, 18, 21, 0.90)`).
    static let holdEndBaseBg = Color(csHex: 0x261215, opacity: 0.90)
    /// Hairline cockpit border (`rgba(255, 255, 255, 0.12)`).
    static let border = CycleStopCockpitColors.border
    /// Subtle hairline border for light glass cards (`rgba(255, 255, 255, 0.10)`).
    static let borderSoft = Color(csHex: 0xFFFFFF, opacity: 0.10)
    /// Subtle divider (`rgba(255, 255, 255, 0.09)`).
    static let divider = Color(csHex: 0xFFFFFF, opacity: 0.09)
    /// Subtle interactive control fill (`rgba(255, 255, 255, 0.06)`).
    static let buttonSurface = Color(csHex: 0xFFFFFF, opacity: 0.06)
    /// Subtle nested card fill (`rgba(255, 255, 255, 0.04)`).
    static let subtleFill = Color(csHex: 0xFFFFFF, opacity: 0.04)

    /// Unified D1 warm gold active accent (`#FFE39A`) and soft tint (`rgba(255, 227, 154, 0.14)`).
    static let goldActive = CycleStopCockpitColors.gold
    static let goldActiveBg = Color(csHex: 0xFFE39A, opacity: 0.14)
    static let goldActiveRowBg = Color(csHex: 0xFFE39A, opacity: 0.10)
    static let goldActiveBorder = Color(csHex: 0xFFE39A, opacity: 0.48)

    /// Completed rail item green border (`rgba(52, 211, 153, 0.28)`).
    static let completedBorder = Color(csHex: 0x34D399, opacity: 0.28)

    /// DualRingGauge soft full-circle dark translucent backdrop (Golden 0621b46 parity:
    /// 0%: 0.56 -> 56%: 0.44 -> 80%: 0.24 -> 96%: 0.08 -> 100%: 0.00).
    static let gaugeVignetteStops: [Gradient.Stop] = [
        .init(color: Color(csHex: 0x0A0E14, opacity: 0.56), location: 0.00),
        .init(color: Color(csHex: 0x0A0E14, opacity: 0.44), location: 0.56),
        .init(color: Color(csHex: 0x0A0E14, opacity: 0.24), location: 0.80),
        .init(color: Color(csHex: 0x0A0E14, opacity: 0.08), location: 0.96),
        .init(color: Color(csHex: 0x0A0E14, opacity: 0.00), location: 1.00)
    ]

    /// DualRingGauge translucent pure white outer tick text color (clean, no harsh outline stroke).
    static let gaugeTickInk = Color(csHex: 0xFFFFFF, opacity: 0.86)
    static let gaugeShadow = Color(csHex: 0x0A0E14, opacity: 0.85)
    static let gaugePointerGlow = Color(csHex: 0xDFAF51, opacity: 0.52)
    static let gaugePointerCore = Color(csHex: 0xFFF3C7)
    static let cadenceTrack = Color(csHex: 0xB9D8DB, opacity: 0.48)
    static let cadenceDotInRange = Color(csHex: 0x91FFF5)
    static let cadenceDotOutOfRange = Color(csHex: 0xF06D2F)

    /// Planar map & ClimbPro accents (centralized off raw inline hex literals).
    static let mapRiddenTrail = Color(csHex: 0xCBD5E1, opacity: 0.56)
    static let mapAheadTrail = Color(csHex: 0x38BDF8)
    static let mapPostFinishTrail = Color(csHex: 0x60A5FA)
    static let mapRiderYellow = Color(csHex: 0xFDE047)
    static let mapOutlineDark = Color(csHex: 0x0E1A23)
    static let mapRidgeLight = Color(csHex: 0xF8FAFC)
    static let freeRideAccent = Color(csHex: 0x76C9C4)

    /// Top Safety Alert Strip tokens (Redline 5 — zero blur).
    static let safetyAlertBg = Color(.sRGB, red: 82.0 / 255.0, green: 38.0 / 255.0, blue: 25.0 / 255.0, opacity: 0.94)
    static let safetyAlertBorder = Color(csHex: 0xE03A2D, opacity: 0.65)
    static let safetyAlertInk = Color(csHex: 0xFFE5C1)

    /// Unified 6-tier ClimbPro grade color (`<0%`, `0-3%`, `3-6%`, `6-9%`, `9-12%`, `>=12%`).
    static func climbProColor(forGradePercent grade: Double) -> Color {
        Color(csHex: ClimbProGradeScale.colorHex(forGradePercent: grade))
    }

    static func signedGradeText(_ grade: Double) -> String {
        String(format: "%@%.1f%%", grade >= 0 ? "+" : "", grade)
    }

    static func formatSegmentClock(_ seconds: Double, decimal: Bool = false) -> String {
        let clamped = max(0, seconds)
        let ticks = Int((clamped * 10.0).rounded(.down))
        let whole = ticks / 10
        let mins = whole / 60
        let secs = whole % 60
        if decimal {
            return String(format: "%02d:%02d.%d", mins, secs, ticks % 10)
        }
        return String(format: "%02d:%02d", mins, secs)
    }

    /// Computes multi-stop FTP zone gradient colors across a ramp `[startRatio, endRatio]` matching Desktop `workoutZones.ts`.
    static func rampGradientStops(
        startRatio: Double,
        endRatio: Double,
        opacity: Double = 1.0
    ) -> [Gradient.Stop] {
        let safeStart = max(0, startRatio)
        let safeEnd = max(0, endRatio)
        if abs(safeEnd - safeStart) < 0.005 {
            let c = CycleStopZones.zoneColor(forFtpRatio: safeStart).opacity(opacity)
            return [.init(color: c, location: 0), .init(color: c, location: 1)]
        }

        let boundaries: [Double] = [0.55, 0.75, 0.90, 1.05, 1.20, 1.50]
        let ascending = safeEnd > safeStart
        let lo = min(safeStart, safeEnd)
        let hi = max(safeStart, safeEnd)
        let span = max(0.001, hi - lo)

        var points: [Double] = [safeStart]
        let inner = boundaries.filter { $0 > lo + 0.005 && $0 < hi - 0.005 }
        points.append(contentsOf: ascending ? inner : inner.reversed())
        points.append(safeEnd)

        var stops: [Gradient.Stop] = []
        for idx in 0..<(points.count - 1) {
            let a = points[idx]
            let b = points[idx + 1]
            let mid = (a + b) / 2.0
            let locA = min(max(abs(a - safeStart) / span, 0), 1)
            let locB = min(max(abs(b - safeStart) / span, 0), 1)
            let c = CycleStopZones.zoneColor(forFtpRatio: mid).opacity(opacity)
            stops.append(.init(color: c, location: locA))
            stops.append(.init(color: c, location: locB))
        }
        return stops.isEmpty
            ? [.init(color: CycleStopZones.zoneColor(forFtpRatio: safeStart).opacity(opacity), location: 0)]
            : stops
    }

    static func stepZoneTag(step: CatalogWorkoutStep, intensityScale: Double) -> String {
        if step.modePreset == "free_ride" && step.targetPowerFraction <= 0 {
            return "FREE"
        }
        let sRatio = max(0, (step.rampStartFraction ?? step.targetPowerFraction) * intensityScale)
        let eRatio = max(0, (step.rampEndFraction ?? step.targetPowerFraction) * intensityScale)
        let zStart = CycleStopZones.zone(forFtpRatio: sRatio).id
        let zEnd = CycleStopZones.zone(forFtpRatio: eRatio).id
        if step.rampStartFraction != nil, step.rampEndFraction != nil, zStart != zEnd {
            return "Z\(zStart)→Z\(zEnd)"
        }
        return "Z\(zStart)"
    }
}

extension View {
    func cockpitGlassCard(
        strong: Bool = false,
        radius: CGFloat = CycleStopRadii.lg,
        borderColor: Color? = nil
    ) -> some View {
        csCockpitSurface(strong ? .drawer : .lightGlass, radius: radius, borderColor: borderColor)
    }
}
