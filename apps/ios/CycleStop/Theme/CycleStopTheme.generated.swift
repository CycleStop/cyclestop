// ==========================================================================
// CycleStop Design v2 — iOS / iPadOS SwiftUI Generated Theme Tokens (SSOT)
// Source : tokens/design-v2-tokens.json (v2.0.0)
// Target : apps/ios/CycleStop/Theme/CycleStopTheme.generated.swift
// Unlocks iOS Readiness R1 — DO NOT EDIT MANUALLY (`node tools/generate-tokens.mjs`)
// ==========================================================================

import CycleStopCore
import SwiftUI

extension Color {
    /// Deterministic RGB 24-bit hex initializer matching CycleStop SSOT tokens.
    public init(csHex: UInt32, opacity: Double = 1.0) {
        let red = Double((csHex >> 16) & 0xFF) / 255.0
        let green = Double((csHex >> 8) & 0xFF) / 255.0
        let blue = Double(csHex & 0xFF) / 255.0
        self.init(.sRGB, red: red, green: green, blue: blue, opacity: opacity)
    }

    public init(packRgba: PackRgbaColor) {
        self.init(.sRGB, red: packRgba.r, green: packRgba.g, blue: packRgba.b, opacity: packRgba.a)
    }
}

/// Adaptive cold-start / LaunchScreen background colors (mirrors `LaunchBackground` Color Set).
public enum LaunchBackground {
    public static let colorSetName = "LaunchBackground"
    public static let lightHex = "#F6F5F0"
    public static let darkHex = "#0F1218"
    public static let light = Color(csHex: 0xF6F5F0)
    public static let dark = Color(csHex: 0x0F1218)

    public static func color(for isDark: Bool) -> Color {
        isDark ? dark : light
    }
}

/// CycleStop Design v2 — Kinetic Editorial (Route A · Theme T1)
/// 48 semantic color slots aligned 1:1 with Web, Desktop, and Android.
public struct CycleStopPalette: Sendable, Equatable {
    public let isDark: Bool
    // Surfaces
    public let bg: Color
    public let topbar: Color
    public let card: Color
    public let cardGlass: Color
    public let cardDashed: Color
    public let subtle: Color
    public let subtleHover: Color
    public let stage: Color
    public let inputBg: Color
    // Lines & Borders
    public let border: Color
    public let borderStrong: Color
    public let borderDashed: Color
    public let divider: Color
    // Ink Hierarchy
    public let ink: Color
    public let ink2: Color
    public let ink3: Color
    public let ink4: Color
    // Deep Charcoal Focus Anchor
    public let anchor: Color
    public let anchorSurface: Color
    public let anchorInk: Color
    public let anchorMuted: Color
    public let anchorLine: Color
    public let anchorGhost: Color
    public let anchorGhostHover: Color
    public let anchorGhostBorder: Color
    // Crimson Red Sun Accent
    public let red: Color
    public let redHover: Color
    public let redInk: Color
    public let redSoft: Color
    public let redBorder: Color
    // Semantic Status Colors
    public let ok: Color
    public let okDot: Color
    public let okSoft: Color
    public let okBright: Color
    public let warn: Color
    public let warnDot: Color
    public let warnSoft: Color
    public let warnBright: Color
    public let info: Color
    public let infoSoft: Color
    public let infoBorder: Color
    public let off: Color
    public let offSoft: Color
    // Editorial Stamps, Tags & Overlays
    public let glassTag: Color
    public let stampBg: Color
    public let stampInk: Color
    public let overlay: Color
    public let overlaySoft: Color

    public var heroScrimStops: [Gradient.Stop] {
        if isDark {
            return [
            .init(color: Color(csHex: 0x0F1218, opacity: 0.94), location: 0.0),
            .init(color: Color(csHex: 0x0F1218, opacity: 0.78), location: 0.4),
            .init(color: Color(csHex: 0x0F1218, opacity: 0.22), location: 0.68),
            .init(color: Color(csHex: 0x0F1218, opacity: 0.05), location: 1.0)
            ]
        }
        return [
            .init(color: Color(csHex: 0xF6F5F0, opacity: 0.94), location: 0.0),
            .init(color: Color(csHex: 0xF6F5F0, opacity: 0.72), location: 0.38),
            .init(color: Color(csHex: 0xF6F5F0, opacity: 0.08), location: 0.64),
            .init(color: Color.clear, location: 1.0)
        ]
    }

    public var heroScrimGradient: LinearGradient {
        LinearGradient(stops: heroScrimStops, startPoint: .leading, endPoint: .trailing)
    }

    public static let light = CycleStopPalette(
        isDark: false,
        bg: Color(csHex: 0xF6F5F0),
        topbar: Color(csHex: 0xFBFBF8),
        card: Color(csHex: 0xFFFFFF),
        cardGlass: Color(csHex: 0xFFFFFF, opacity: 0.92),
        cardDashed: Color(csHex: 0xFBFAF6, opacity: 0.9),
        subtle: Color(csHex: 0xEFECE4),
        subtleHover: Color(csHex: 0xE6E2D8),
        stage: Color(csHex: 0xEBE8DF),
        inputBg: Color(csHex: 0xFFFFFF),
        border: Color(csHex: 0xE5E2D9),
        borderStrong: Color(csHex: 0xD5D0C3),
        borderDashed: Color(csHex: 0xCBC6B8),
        divider: Color(csHex: 0xECE9E0),
        ink: Color(csHex: 0x12151B),
        ink2: Color(csHex: 0x5A6270),
        ink3: Color(csHex: 0x7A8290),
        ink4: Color(csHex: 0x9AA2AF),
        anchor: Color(csHex: 0x14181F),
        anchorSurface: Color(csHex: 0x1E2430),
        anchorInk: Color(csHex: 0xF6F5F0),
        anchorMuted: Color(csHex: 0xA9B2C2),
        anchorLine: Color(csHex: 0xFFFFFF, opacity: 0.12),
        anchorGhost: Color(csHex: 0xFFFFFF, opacity: 0.1),
        anchorGhostHover: Color(csHex: 0xFFFFFF, opacity: 0.18),
        anchorGhostBorder: Color(csHex: 0xFFFFFF, opacity: 0.18),
        red: Color(csHex: 0xE03A2D),
        redHover: Color(csHex: 0xC93024),
        redInk: Color(csHex: 0xFFFFFF),
        redSoft: Color(csHex: 0xE03A2D, opacity: 0.11),
        redBorder: Color(csHex: 0xE03A2D, opacity: 0.32),
        ok: Color(csHex: 0x15803D),
        okDot: Color(csHex: 0x16A34A),
        okSoft: Color(csHex: 0x16A34A, opacity: 0.12),
        okBright: Color(csHex: 0x6EE7B7),
        warn: Color(csHex: 0xC26B06),
        warnDot: Color(csHex: 0xD97706),
        warnSoft: Color(csHex: 0xD97706, opacity: 0.14),
        warnBright: Color(csHex: 0xFCD34D),
        info: Color(csHex: 0x1D6FA8),
        infoSoft: Color(csHex: 0x2B90D9, opacity: 0.1),
        infoBorder: Color(csHex: 0x2B90D9),
        off: Color(csHex: 0x949CA8),
        offSoft: Color(csHex: 0xF0EDE5),
        glassTag: Color(csHex: 0x14181F, opacity: 0.8),
        stampBg: Color(csHex: 0xFFFFFF, opacity: 0.92),
        stampInk: Color(csHex: 0x12151B),
        overlay: Color(csHex: 0x0F1218, opacity: 0.56),
        overlaySoft: Color(csHex: 0x0F1218, opacity: 0.24)
    )

    public static let dark = CycleStopPalette(
        isDark: true,
        bg: Color(csHex: 0x0F1218),
        topbar: Color(csHex: 0x131720),
        card: Color(csHex: 0x171C25),
        cardGlass: Color(csHex: 0x171C25, opacity: 0.88),
        cardDashed: Color(csHex: 0x171C25, opacity: 0.82),
        subtle: Color(csHex: 0x1E2430),
        subtleHover: Color(csHex: 0x262E3D),
        stage: Color(csHex: 0x12161E),
        inputBg: Color(csHex: 0x12161F),
        border: Color(csHex: 0x262D3B),
        borderStrong: Color(csHex: 0x353E50),
        borderDashed: Color(csHex: 0x3A4458),
        divider: Color(csHex: 0x222835),
        ink: Color(csHex: 0xF3F2ED),
        ink2: Color(csHex: 0xA3ACBC),
        ink3: Color(csHex: 0x7E889B),
        ink4: Color(csHex: 0x5C6577),
        anchor: Color(csHex: 0x1E2532),
        anchorSurface: Color(csHex: 0x252E3E),
        anchorInk: Color(csHex: 0xF3F2ED),
        anchorMuted: Color(csHex: 0xA3ACBC),
        anchorLine: Color(csHex: 0xFFFFFF, opacity: 0.1),
        anchorGhost: Color(csHex: 0xFFFFFF, opacity: 0.08),
        anchorGhostHover: Color(csHex: 0xFFFFFF, opacity: 0.15),
        anchorGhostBorder: Color(csHex: 0xFFFFFF, opacity: 0.16),
        red: Color(csHex: 0xE84538),
        redHover: Color(csHex: 0xF25548),
        redInk: Color(csHex: 0xFFFFFF),
        redSoft: Color(csHex: 0xE84538, opacity: 0.16),
        redBorder: Color(csHex: 0xE84538, opacity: 0.42),
        ok: Color(csHex: 0x4ADE80),
        okDot: Color(csHex: 0x22C55E),
        okSoft: Color(csHex: 0x22C55E, opacity: 0.16),
        okBright: Color(csHex: 0x6EE7B7),
        warn: Color(csHex: 0xFBBF24),
        warnDot: Color(csHex: 0xF59E0B),
        warnSoft: Color(csHex: 0xF59E0B, opacity: 0.16),
        warnBright: Color(csHex: 0xFCD34D),
        info: Color(csHex: 0x60A5FA),
        infoSoft: Color(csHex: 0x3B82F6, opacity: 0.16),
        infoBorder: Color(csHex: 0x3B82F6),
        off: Color(csHex: 0x7E889B),
        offSoft: Color(csHex: 0x232A38),
        glassTag: Color(csHex: 0x0F1218, opacity: 0.84),
        stampBg: Color(csHex: 0x171C25, opacity: 0.92),
        stampInk: Color(csHex: 0xF3F2ED),
        overlay: Color(csHex: 0x000000, opacity: 0.72),
        overlaySoft: Color(csHex: 0x000000, opacity: 0.44)
    )

    public static func resolve(isDark: Bool) -> CycleStopPalette {
        isDark ? .dark : .light
    }

    public static func resolve(colorScheme: ColorScheme) -> CycleStopPalette {
        colorScheme == .dark ? .dark : .light
    }

    /// Resolves workbench palette by layering a validated open `SkinPackEntry` on top of the
    /// host baseline while preserving protected safety/emergency/alert/legal tokens.
    public static func resolve(isDark: Bool, skinPack: ValidatedOpenPack?) -> CycleStopPalette {
        guard let skin = skinPack?.skinEntry else {
            return resolve(isDark: isDark)
        }
        return applying(skin: skin, isDark: isDark)
    }

    public static func applying(skin: SkinPackEntry, isDark: Bool) -> CycleStopPalette {
        let base = resolve(isDark: isDark)
        let tokens = skin.tokens(forDarkMode: isDark)
        func rgba(_ key: String) -> PackRgbaColor? {
            tokens[key].flatMap(PackRgbaColor.parse)
        }
        func color(_ key: String, fallback: Color) -> Color {
            rgba(key).map(Color.init(packRgba:)) ?? fallback
        }

        let bgRgba = rgba("window.background")
        let surfaceRgba = rgba("surface.primary")
        let textPrimaryRgba = rgba("text.primary")
        let accentRgba = rgba("accent.primary")
        let borderRgba = rgba("border.subtle")

        let bgColor = bgRgba.map(Color.init(packRgba:)) ?? base.bg
        let cardColor = surfaceRgba.map(Color.init(packRgba:)) ?? base.card
        let cardGlassColor = surfaceRgba.map {
            Color(packRgba: PackRgbaColor(r: $0.r, g: $0.g, b: $0.b, a: isDark ? 0.90 : 0.94))
        } ?? base.cardGlass
        let subtleColor = color("surface.secondary", fallback: bgRgba.map {
            let delta = isDark ? 0.05 : -0.04
            return Color(packRgba: PackRgbaColor(r: $0.r + delta, g: $0.g + delta, b: $0.b + delta, a: 1.0))
        } ?? base.subtle)
        let subtleHoverColor = color("surface.subtle", fallback: bgRgba.map {
            let delta = isDark ? 0.09 : -0.08
            return Color(packRgba: PackRgbaColor(r: $0.r + delta, g: $0.g + delta, b: $0.b + delta, a: 1.0))
        } ?? base.subtleHover)
        let borderColor = borderRgba.map(Color.init(packRgba:)) ?? base.border
        let inkColor = textPrimaryRgba.map(Color.init(packRgba:)) ?? base.ink
        let ink2Color = color("text.secondary", fallback: base.ink2)
        let ink3Color = color("text.muted", fallback: ink2Color.opacity(0.84))
        let accentColor = accentRgba.map(Color.init(packRgba:)) ?? base.red
        let accentSoftColor = accentRgba.map {
            Color(packRgba: PackRgbaColor(r: $0.r, g: $0.g, b: $0.b, a: isDark ? 0.18 : 0.12))
        } ?? base.redSoft
        let accentBorderColor = accentRgba.map {
            Color(packRgba: PackRgbaColor(r: $0.r, g: $0.g, b: $0.b, a: isDark ? 0.45 : 0.35))
        } ?? base.redBorder

        // Compute readable foreground ink on accent button based on WCAG contrast
        let accentInkColor: Color = {
            guard let accentRgba else { return base.redInk }
            let white = PackRgbaColor(r: 1, g: 1, b: 1, a: 1)
            let dark = PackRgbaColor(r: 0.07, g: 0.09, b: 0.12, a: 1)
            return PackRgbaColor.contrastRatio(white, against: accentRgba) >= PackRgbaColor.contrastRatio(dark, against: accentRgba)
                ? Color.white
                : Color(csHex: 0x12151B)
        }()

        return CycleStopPalette(
            isDark: isDark,
            bg: bgColor,
            topbar: cardColor,
            card: cardColor,
            cardGlass: cardGlassColor,
            cardDashed: cardGlassColor,
            subtle: subtleColor,
            subtleHover: subtleHoverColor,
            stage: subtleColor,
            inputBg: cardColor,
            border: borderColor,
            borderStrong: color("border.strong", fallback: borderColor),
            borderDashed: borderColor,
            divider: borderColor,
            ink: inkColor,
            ink2: ink2Color,
            ink3: ink3Color,
            ink4: ink2Color.opacity(0.65),
            anchor: base.anchor,
            anchorSurface: base.anchorSurface,
            anchorInk: base.anchorInk,
            anchorMuted: base.anchorMuted,
            anchorLine: base.anchorLine,
            anchorGhost: base.anchorGhost,
            anchorGhostHover: base.anchorGhostHover,
            anchorGhostBorder: base.anchorGhostBorder,
            red: accentColor,
            redHover: accentColor.opacity(0.90),
            redInk: accentInkColor,
            redSoft: accentSoftColor,
            redBorder: accentBorderColor,
            ok: color("zone.endurance", fallback: base.ok),
            okDot: color("zone.endurance", fallback: base.okDot),
            okSoft: base.okSoft,
            okBright: base.okBright,
            warn: color("zone.threshold", fallback: base.warn),
            warnDot: color("zone.threshold", fallback: base.warnDot),
            warnSoft: base.warnSoft,
            warnBright: base.warnBright,
            info: color("status.info", fallback: base.info),
            infoSoft: base.infoSoft,
            infoBorder: base.infoBorder,
            off: base.off,
            offSoft: subtleColor,
            glassTag: base.glassTag,
            stampBg: cardGlassColor,
            stampInk: inkColor,
            overlay: base.overlay,
            overlaySoft: base.overlaySoft
        )
    }
}

/// Always-Dark Cockpit surface tokens (invariant across Light/Dark app themes).
public enum CycleStopCockpitColors {
    public static let bg = Color(csHex: 0x0A0E14)
    public static let skyTop = Color(csHex: 0x0D1520)
    public static let skyMid = Color(csHex: 0x162333)
    public static let skyBottom = Color(csHex: 0x101A24)
    public static let glass = Color(csHex: 0x0F151E, opacity: 0.78)
    public static let glassStrong = Color(csHex: 0x0D121A, opacity: 0.92)
    public static let border = Color(csHex: 0xFFFFFF, opacity: 0.12)
    public static let ink = Color(csHex: 0xF3F2ED)
    public static let muted = Color(csHex: 0x98A4B8)
    public static let gold = Color(csHex: 0xFFE39A)
    public static let cyan = Color(csHex: 0x65E9E1)
    public static let green = Color(csHex: 0x34D399)
    public static let greenSoft = Color(csHex: 0x34D399, opacity: 0.16)
    public static let dangerSoft = Color(csHex: 0xE03A2D, opacity: 0.24)
    public static let red = Color(csHex: 0xE03A2D)
    public static let oledTop = Color(csHex: 0x0D151E)
    public static let oledMid = Color(csHex: 0x080E14)
    public static let oledBottom = Color(csHex: 0x05090D)
    public static let shellTop = Color(csHex: 0x212A34)
    public static let shellMid1 = Color(csHex: 0x131922)
    public static let shellMid2 = Color(csHex: 0x0B0F15)
    public static let shellBottom = Color(csHex: 0x161D27)
    public static let introBgCenter = Color(csHex: 0x1C2330)
    public static let introBgMid = Color(csHex: 0x0E1219)
    public static let introBgEdge = Color(csHex: 0x090C11)
    public static let introRingBg = Color(csHex: 0xFFFFFF, opacity: 0.04)
    public static let introRingBorder = Color(csHex: 0xE03A2D, opacity: 0.45)
    public static let introRingShadow = Color(csHex: 0xE03A2D, opacity: 0.22)
    public static let introRailStart = Color(csHex: 0xE03A2D)
    public static let introRailEnd = Color(csHex: 0xF06D2F)

    public static let skyStops: [Gradient.Stop] = [
            .init(color: Color(csHex: 0x0D1520), location: 0.0),
            .init(color: Color(csHex: 0x162333), location: 0.44),
            .init(color: Color(csHex: 0x101A24), location: 1.0)
    ]

    public static let oledStops: [Gradient.Stop] = [
            .init(color: Color(csHex: 0x0D151E), location: 0.0),
            .init(color: Color(csHex: 0x080E14), location: 0.55),
            .init(color: Color(csHex: 0x05090D), location: 1.0)
    ]
}

/// Shared 6-step corner radii ladder (6 / 8 / 11 / 14 / 18 / 999 pt).
public enum CycleStopRadii {
    public static let xs: CGFloat = 6
    public static let sm: CGFloat = 8
    public static let md: CGFloat = 11
    public static let lg: CGFloat = 14
    public static let xl: CGFloat = 18
    public static let pill: CGFloat = 999
}

public struct CycleStopFtpZoneSpec: Sendable, Equatable, Identifiable {
    public let id: Int
    public let code: String
    public let name: String
    public let label: String
    public let maxRatio: Double
    public let color: Color
}

public struct CycleStopHrZoneSpec: Sendable, Equatable, Identifiable {
    public let id: Int
    public let code: String
    public let name: String
    public let maxRatio: Double
    public let color: Color
}

/// Authoritative cross-platform 7-Zone Power Palette (Z1–Z7), 6-Zone HR Palette (HR0–HR5),
/// and 5-tier Grade Slope scale.
public enum CycleStopZones {
    public static let z1 = Color(csHex: 0x8C98A4)
    public static let z2 = Color(csHex: 0x2B90D9)
    public static let z3 = Color(csHex: 0x22A86B)
    public static let z4 = Color(csHex: 0xE5B217)
    public static let z5 = Color(csHex: 0xF06D2F)
    public static let z6 = Color(csHex: 0xDC3545)
    public static let z7 = Color(csHex: 0x8A56C2)

    public static let hr0 = Color(csHex: 0x9AA5B1)
    public static let hr1 = Color(csHex: 0x629CD1)
    public static let hr2 = Color(csHex: 0x22A86B)
    public static let hr3 = Color(csHex: 0xE5B217)
    public static let hr4 = Color(csHex: 0xF06D2F)
    public static let hr5 = Color(csHex: 0xE03A2D)

    public static let slopeFlat = Color(csHex: 0x2B90D9)
    public static let slopeGentle = Color(csHex: 0x22A86B)
    public static let slopeModerate = Color(csHex: 0xE5B217)
    public static let slopeSteep = Color(csHex: 0xF06D2F)
    public static let slopeExtreme = Color(csHex: 0xDC3545)

    public static let ftpZones: [CycleStopFtpZoneSpec] = [
        CycleStopFtpZoneSpec(id: 1, code: "Z1", name: "恢复", label: "Z1 RECOVERY", maxRatio: 0.55, color: z1),
        CycleStopFtpZoneSpec(id: 2, code: "Z2", name: "耐力", label: "Z2 ENDURANCE", maxRatio: 0.75, color: z2),
        CycleStopFtpZoneSpec(id: 3, code: "Z3", name: "节奏", label: "Z3 TEMPO", maxRatio: 0.90, color: z3),
        CycleStopFtpZoneSpec(id: 4, code: "Z4", name: "阈值", label: "Z4 THRESHOLD", maxRatio: 1.05, color: z4),
        CycleStopFtpZoneSpec(id: 5, code: "Z5", name: "VO2Max", label: "Z5 VO2 MAX", maxRatio: 1.20, color: z5),
        CycleStopFtpZoneSpec(id: 6, code: "Z6", name: "无氧", label: "Z6 ANAEROBIC", maxRatio: 1.50, color: z6),
        CycleStopFtpZoneSpec(id: 7, code: "Z7", name: "爆发", label: "Z7 SPRINT", maxRatio: .infinity, color: z7)
    ]

    public static let hrZones: [CycleStopHrZoneSpec] = [
        CycleStopHrZoneSpec(id: 0, code: "HR0", name: "基础", maxRatio: 0.50, color: hr0),
        CycleStopHrZoneSpec(id: 1, code: "HR1", name: "恢复", maxRatio: 0.60, color: hr1),
        CycleStopHrZoneSpec(id: 2, code: "HR2", name: "有氧", maxRatio: 0.70, color: hr2),
        CycleStopHrZoneSpec(id: 3, code: "HR3", name: "节奏", maxRatio: 0.80, color: hr3),
        CycleStopHrZoneSpec(id: 4, code: "HR4", name: "阈值", maxRatio: 0.90, color: hr4),
        CycleStopHrZoneSpec(id: 5, code: "HR5", name: "极限", maxRatio: .infinity, color: hr5)
    ]

    public static func zone(forFtpRatio ratio: Double) -> CycleStopFtpZoneSpec {
        let safe = (ratio.isFinite && ratio >= 0.0) ? ratio : 0.0
        return ftpZones.first { safe <= $0.maxRatio } ?? ftpZones.last!
    }

    public static func zoneColor(forFtpRatio ratio: Double) -> Color {
        zone(forFtpRatio: ratio).color
    }

    public static func hrZone(forRatio ratio: Double) -> CycleStopHrZoneSpec {
        let safe = (ratio.isFinite && ratio >= 0.0) ? ratio : 0.0
        return hrZones.first { safe <= $0.maxRatio } ?? hrZones.last!
    }

    public static func hrZone(forBpm bpm: Int, maxHrBpm: Int = 190) -> CycleStopHrZoneSpec {
        guard bpm > 0, maxHrBpm > 0 else { return hrZones.first! }
        return hrZone(forRatio: Double(bpm) / Double(maxHrBpm))
    }

    public static func hrColor(forBpm bpm: Int, maxHrBpm: Int = 190) -> Color {
        hrZone(forBpm: bpm, maxHrBpm: maxHrBpm).color
    }

    public static func gradeColor(forPercent gradePct: Double) -> Color {
        if gradePct >= 9.0 {
            return z6
        } else if gradePct >= 6.5 {
            return z5
        } else if gradePct >= 4.0 {
            return z4
        } else if gradePct >= 1.5 {
            return z3
        } else {
            return z2
        }
    }
}

private struct CycleStopPaletteEnvironmentKey: EnvironmentKey {
    static let defaultValue: CycleStopPalette = .light
}

extension EnvironmentValues {
    public var cycleStopPalette: CycleStopPalette {
        get { self[CycleStopPaletteEnvironmentKey.self] }
        set { self[CycleStopPaletteEnvironmentKey.self] = newValue }
    }
}
