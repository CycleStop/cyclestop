import CycleStopCore
import SwiftUI

/// Pure vector 14x14pt line icon matching Design v2 stroke spec (1.6pt, round caps, 0 Emoji).
struct AtmosphereVectorIcon: View {
    let iconId: AtmosphereIconId
    var size: CGFloat = 14
    var color: Color

    var body: some View {
        Canvas { ctx, canvasSize in
            let s = min(canvasSize.width, canvasSize.height) / 16.0
            let stroke = StrokeStyle(lineWidth: 1.6 * s, lineCap: .round, lineJoin: .round)
            let shading = GraphicsContext.Shading.color(color)

            func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
                CGPoint(x: x * s, y: y * s)
            }

            switch iconId {
            case .sun:
                let circle = Path(ellipseIn: CGRect(x: 5 * s, y: 5 * s, width: 6 * s, height: 6 * s))
                ctx.stroke(circle, with: shading, style: stroke)
                var rays = Path()
                for (x1, y1, x2, y2) in [
                    (8.0, 1.8, 8.0, 3.3), (8.0, 12.7, 8.0, 14.2),
                    (1.8, 8.0, 3.3, 8.0), (12.7, 8.0, 14.2, 8.0),
                    (3.6, 3.6, 4.7, 4.7), (11.3, 11.3, 12.4, 12.4),
                    (12.4, 3.6, 11.3, 4.7), (4.7, 11.3, 3.6, 12.4)
                ] {
                    rays.move(to: p(x1, y1))
                    rays.addLine(to: p(x2, y2))
                }
                ctx.stroke(rays, with: shading, style: stroke)

            case .sunCloudRain:
                var cloud = Path()
                cloud.addRoundedRect(in: CGRect(x: 3 * s, y: 6.2 * s, width: 10 * s, height: 4.8 * s), cornerSize: CGSize(width: 2.4 * s, height: 2.4 * s))
                ctx.stroke(cloud, with: shading, style: stroke)
                var drops = Path()
                drops.move(to: p(6.2, 12.6)); drops.addLine(to: p(5.6, 14.3))
                drops.move(to: p(9.8, 12.6)); drops.addLine(to: p(9.2, 14.3))
                drops.move(to: p(6.0, 3.2)); drops.addLine(to: p(6.0, 4.6))
                drops.move(to: p(10.0, 3.6)); drops.addLine(to: p(11.1, 4.6))
                ctx.stroke(drops, with: shading, style: stroke)

            case .rainShower:
                var cloud = Path()
                cloud.addRoundedRect(in: CGRect(x: 2.8 * s, y: 4.8 * s, width: 10.4 * s, height: 5.0 * s), cornerSize: CGSize(width: 2.5 * s, height: 2.5 * s))
                ctx.stroke(cloud, with: shading, style: stroke)
                var drops = Path()
                drops.move(to: p(5.5, 11.8)); drops.addLine(to: p(4.7, 14.2))
                drops.move(to: p(8.4, 11.8)); drops.addLine(to: p(7.6, 14.2))
                drops.move(to: p(11.3, 11.8)); drops.addLine(to: p(10.5, 14.2))
                ctx.stroke(drops, with: shading, style: stroke)

            case .sprout:
                var stem = Path()
                stem.move(to: p(8, 14)); stem.addLine(to: p(8, 6.8))
                stem.move(to: p(8, 9.2))
                stem.addQuadCurve(to: p(3.2, 4.6), control: p(3.6, 8.8))
                stem.addQuadCurve(to: p(8, 7.6), control: p(7.0, 4.4))
                stem.move(to: p(8, 7.6))
                stem.addQuadCurve(to: p(12.8, 3.2), control: p(12.4, 7.2))
                stem.addQuadCurve(to: p(8, 6.0), control: p(9.0, 3.0))
                ctx.stroke(stem, with: shading, style: stroke)

            case .snowflake:
                var flake = Path()
                flake.move(to: p(8, 1.8)); flake.addLine(to: p(8, 14.2))
                flake.move(to: p(2.6, 4.9)); flake.addLine(to: p(13.4, 11.1))
                flake.move(to: p(13.4, 4.9)); flake.addLine(to: p(2.6, 11.1))
                flake.move(to: p(6.6, 3.0)); flake.addLine(to: p(8, 4.3)); flake.addLine(to: p(9.4, 3.0))
                flake.move(to: p(6.6, 13.0)); flake.addLine(to: p(8, 11.7)); flake.addLine(to: p(9.4, 13.0))
                ctx.stroke(flake, with: shading, style: stroke)

            case .sunrise, .sunset:
                var path = Path()
                path.move(to: p(2, 12.2)); path.addLine(to: p(14, 12.2))
                path.addArc(center: p(8, 12.2), radius: 3.6 * s, startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false)
                path.move(to: p(8, 3.2)); path.addLine(to: p(8, 6.4))
                ctx.stroke(path, with: shading, style: stroke)

            case .moonStars:
                var moon = Path()
                moon.addArc(center: p(8.2, 8.2), radius: 4.5 * s, startAngle: .degrees(35), endAngle: .degrees(290), clockwise: false)
                ctx.stroke(moon, with: shading, style: stroke)

            case .fogMist:
                var mist = Path()
                mist.move(to: p(3, 6)); mist.addLine(to: p(13, 6))
                mist.move(to: p(2, 9)); mist.addLine(to: p(14, 9))
                mist.move(to: p(4, 12)); mist.addLine(to: p(12, 12))
                ctx.stroke(mist, with: shading, style: stroke)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

enum SceneAtmospherePickerVariant {
    case compact
    case cockpitPill
    case readonlyBadge
}

/// Theme T1 tone helper for atmosphere icons, badges, and poster mood veils.
enum SceneAtmosphereToneStyle {
    static func accentColor(_ tone: AtmosphereAccentTone, isDark: Bool, cockpit: Bool = false) -> Color {
        if cockpit {
            switch tone {
            case .amber: return Color(csHex: 0xFFE39A)
            case .jade: return Color(csHex: 0x34D399)
            case .sky: return Color(csHex: 0x65E9E1)
            case .slate: return Color(csHex: 0x98A4B8)
            }
        }
        if isDark {
            switch tone {
            case .amber: return Color(csHex: 0xFBBF24)
            case .jade: return Color(csHex: 0x4ADE80)
            case .sky: return Color(csHex: 0x60A5FA)
            case .slate: return Color(csHex: 0xA3ACBC)
            }
        }
        switch tone {
        case .amber: return Color(csHex: 0xC26B06)
        case .jade: return Color(csHex: 0x15803D)
        case .sky: return Color(csHex: 0x1D6FA8)
        case .slate: return Color(csHex: 0x5A6270)
        }
    }

    static func posterMoodVeil(for option: SceneWeatherOption) -> LinearGradient {
        switch option.accentTone {
        case .sky where option.id == "winter":
            return LinearGradient(
                colors: [
                    Color(csHex: 0x38BDF8).opacity(0.32),
                    Color(csHex: 0x1D4ED8).opacity(0.18),
                    Color(csHex: 0x0C182C).opacity(0.56)
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        case .jade where option.id == "after":
            return LinearGradient(
                colors: [
                    Color(csHex: 0x34D399).opacity(0.24),
                    Color(csHex: 0x10B981).opacity(0.12),
                    Color(csHex: 0x0F1816).opacity(0.48)
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        case .slate:
            return LinearGradient(
                colors: [
                    Color(csHex: 0x64748B).opacity(0.30),
                    Color(csHex: 0x334155).opacity(0.18),
                    Color(csHex: 0x0F172A).opacity(0.56)
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        case .amber:
            return LinearGradient(
                colors: [
                    Color(csHex: 0xFBBF24).opacity(0.14),
                    Color.black.opacity(0.08),
                    Color.black.opacity(0.44)
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        default:
            return LinearGradient(
                colors: [
                    Color(csHex: 0x34D399).opacity(0.14),
                    Color.black.opacity(0.08),
                    Color.black.opacity(0.42)
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        }
    }
}

/// Unique reusable cross-entry SceneAtmospherePicker (iPadOS SwiftUI).
/// Automatically collapses to EmptyView (0pt height) on single-atmosphere worlds (`options.count <= 1`).
struct SceneAtmospherePicker: View {
    let spec: WorldWeatherSpec?
    let selectedId: String?
    let variant: SceneAtmospherePickerVariant
    var isLowQuality: Bool = false
    var readOnlySuffix: String? = nil
    var showMemoryHint: Bool = false
    var onSelect: ((SceneWeatherOption) -> Void)? = nil

    @Environment(\.cycleStopPalette) private var palette
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        if let spec, spec.options.count >= 2 {
            let activeOption = spec.options.first(where: { $0.id == selectedId })
                ?? spec.options.first(where: { $0.id == spec.defaultOptionId })
                ?? spec.options[0]

            switch variant {
            case .readonlyBadge:
                readonlyBadgeView(option: activeOption)
            case .cockpitPill:
                cockpitPillView(spec: spec, activeOption: activeOption)
            case .compact:
                compactView(spec: spec, activeOption: activeOption)
            }
        }
    }

    private func readonlyBadgeView(option: SceneWeatherOption) -> some View {
        let tone = SceneAtmosphereToneStyle.accentColor(option.accentTone, isDark: colorScheme == .dark)
        return HStack(spacing: 5) {
            AtmosphereVectorIcon(iconId: option.iconId, size: 13, color: tone)
            Text(readOnlySuffix.map { "\(option.labelZh)（\($0)）" } ?? option.labelZh)
                .csFont(.ui(11.5, weight: .bold))
                .foregroundStyle(tone)
                .lineLimit(1)
        }
        .padding(.horizontal, 9)
        .frame(height: 24)
        .background(palette.subtle)
        .clipShape(Capsule())
        .overlay(Capsule().stroke(tone.opacity(0.36), lineWidth: 1))
    }

    private func cockpitPillView(spec: WorldWeatherSpec, activeOption: SceneWeatherOption) -> some View {
        HStack(spacing: 8) {
            Text(spec.dimensionTitleZh)
                .csFont(.ui(11.5, weight: .bold))
                .foregroundStyle(CycleStopCockpitColors.muted)
            HStack(spacing: 4) {
                ForEach(spec.options) { opt in
                    let isSelected = opt.id == activeOption.id
                    let tone = SceneAtmosphereToneStyle.accentColor(opt.accentTone, isDark: true, cockpit: true)
                    Button {
                        onSelect?(opt)
                    } label: {
                        HStack(spacing: 5) {
                            AtmosphereVectorIcon(
                                iconId: opt.iconId,
                                size: 14,
                                color: isSelected ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.muted
                            )
                            Text(opt.labelZh)
                                .csFont(.ui(12, weight: .bold))
                                .foregroundStyle(isSelected ? CockpitVisualTokens.goldActive : CycleStopCockpitColors.ink)
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 12)
                        .frame(minHeight: CSSpacing.minTouchTarget)
                        .background(isSelected ? CockpitVisualTokens.goldActiveBg : Color.clear)
                        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                        .overlay(
                            RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                                .stroke(isSelected ? tone.opacity(0.6) : Color.clear, lineWidth: 1)
                        )
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            }
            .padding(2)
            .background(Color.white.opacity(0.06))
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
            .overlay(
                RoundedRectangle(cornerRadius: CycleStopRadii.md)
                    .stroke(Color.white.opacity(0.14), lineWidth: 1)
            )
        }
    }

    private func compactView(spec: WorldWeatherSpec, activeOption: SceneWeatherOption) -> some View {
        let isScrollable = spec.options.count >= 4
        let hint = SceneWeatherCatalog.qualityHint(for: activeOption, isLowQuality: isLowQuality)

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(spec.dimensionTitleZh)
                    .csFont(.ui(12, weight: .bold))
                    .foregroundStyle(palette.ink)
                Spacer(minLength: 4)
                if showMemoryHint {
                    Text("自动记忆偏好")
                        .csFont(.ui(10.5, weight: .medium))
                        .foregroundStyle(palette.ink3)
                }
            }

            Group {
                if isScrollable {
                    ScrollView(.horizontal, showsIndicators: false) {
                        pillRow(spec: spec, activeOption: activeOption, equalWidth: false)
                    }
                } else {
                    pillRow(spec: spec, activeOption: activeOption, equalWidth: true)
                }
            }
            .padding(2)
            .background(palette.subtle)
            .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.md))
            .overlay(RoundedRectangle(cornerRadius: CycleStopRadii.md).stroke(palette.border, lineWidth: 1))

            if let hint {
                Text(hint)
                    .csFont(.ui(11.5, weight: .medium))
                    .foregroundStyle(palette.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func pillRow(spec: WorldWeatherSpec, activeOption: SceneWeatherOption, equalWidth: Bool) -> some View {
        HStack(spacing: 4) {
            ForEach(spec.options) { opt in
                let isSelected = opt.id == activeOption.id
                let tone = SceneAtmosphereToneStyle.accentColor(opt.accentTone, isDark: colorScheme == .dark)
                Button {
                    if opt.id != activeOption.id {
                        withAnimation(.easeOut(duration: 0.24)) {
                            onSelect?(opt)
                        }
                    }
                } label: {
                    HStack(spacing: 5) {
                        AtmosphereVectorIcon(
                            iconId: opt.iconId,
                            size: 14,
                            color: isSelected ? tone : palette.ink2
                        )
                        Text(opt.labelZh)
                            .csFont(.ui(12, weight: isSelected ? .bold : .semibold))
                            .foregroundStyle(isSelected ? palette.ink : palette.ink2)
                            .lineLimit(1)
                        if let tag = opt.highlightTagZh, !tag.isEmpty {
                            Text(tag)
                                .csFont(.ui(9.5, weight: .bold))
                                .foregroundStyle(tone)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1.5)
                                .background(tone.opacity(0.14))
                                .clipShape(Capsule())
                        }
                    }
                    .padding(.horizontal, 10)
                    .frame(maxWidth: equalWidth ? .infinity : nil)
                    .frame(minHeight: CSSpacing.minTouchTarget)
                    .background(isSelected ? palette.card : Color.clear)
                    .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
                    .overlay(
                        RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                            .stroke(isSelected ? palette.borderStrong : Color.clear, lineWidth: isSelected ? 1 : 0)
                    )
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
            }
        }
    }
}
