import CycleStopCore
import SwiftUI

/// Pure declarative read-only Cockpit HUD renderer driven strictly by `HudPackEntry` + immutable
/// `HudTelemetrySnapshot` (<= 10 Hz, zero blur, forced `.monospacedDigit()`, `.allowsHitTesting(false)`).
/// Never holds BLE write handles, ERG/FreeRide control callbacks, or account/device IDs.
/// Always rendered strictly below the host's highest-layer safety controls.
struct DeclarativeCockpitHudView: View {
    let pack: ValidatedOpenPack
    let hud: HudPackEntry
    let snapshot: HudTelemetrySnapshot
    var compact: Bool = false
    var ftpWatts: Double = 260
    var maxHrBpm: Double = 190
    var weightKg: Double = 70
    var targetWatts: Double? = nil
    var cadenceTarget: ClosedRange<Double>? = nil
    var isFreeRide: Bool = false
    var isCourseMode: Bool = false
    var altitudeMeters: Double? = nil
    var totalAscentMeters: Double? = nil
    var difficultyPercent: Int = 100
    var intensityPercent: Int = 100
    var historyByField: [String: [Double]] = [:]

    private var scrimFill: Color {
        let base = PackRgbaColor.parse(hud.scrim.color) ?? PackRgbaColor(r: 0.06, g: 0.09, b: 0.16, a: 1.0)
        return Color(packRgba: PackRgbaColor(r: base.r, g: base.g, b: base.b, a: max(0.45, min(0.92, hud.scrim.opacity))))
    }

    private var textColor: Color {
        PackRgbaColor.parse(hud.typography.textColor).map(Color.init(packRgba:)) ?? CycleStopCockpitColors.ink
    }

    private var accentColor: Color {
        PackRgbaColor.parse(hud.typography.accentColor).map(Color.init(packRgba:)) ?? CycleStopCockpitColors.cyan
    }

    private var trackColor: Color {
        PackRgbaColor.parse(hud.typography.trackColor).map(Color.init(packRgba:)) ?? CycleStopCockpitColors.muted
    }

    private var isV2Pack: Bool {
        hud.schemaVersion.hasPrefix("0.2")
    }

    private var compositionMode: HudV2CompositionMode {
        HudV2CompositionMode.resolve(for: hud)
    }

    private var renderContext: HudV2RenderContext {
        HudV2RenderContext(
            ftpW: ftpWatts,
            maxHrBpm: maxHrBpm,
            weightKg: weightKg,
            targetWatts: targetWatts,
            cadenceTarget: cadenceTarget,
            isFreeRide: isFreeRide,
            isCourseMode: isCourseMode,
            altitudeMeters: altitudeMeters,
            totalAscentMeters: totalAscentMeters,
            difficultyPercent: difficultyPercent,
            intensityPercent: intensityPercent,
            historyByField: historyByField
        )
    }

    var body: some View {
        switch compositionMode {
        case .watchmakerDualRing:
            DualRingSportHudView(isChrono: false, snapshot: snapshot, ctx: renderContext, compact: compact)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("座舱仪表包 · \(pack.displayName)")
        case .chronoDualRing:
            DualRingSportHudView(isChrono: true, snapshot: snapshot, ctx: renderContext, compact: compact)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("座舱仪表包 · \(pack.displayName)")
        case .digitsStealth:
            KineticDigitsHudView(isProblock: false, snapshot: snapshot, ctx: renderContext, compact: compact)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("座舱仪表包 · \(pack.displayName)")
        case .digitsProblock:
            KineticDigitsHudView(isProblock: true, snapshot: snapshot, ctx: renderContext, compact: compact)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("座舱仪表包 · \(pack.displayName)")
        case .actionWing:
            ActionWingRightGaugeView(snapshot: snapshot, ctx: renderContext, compact: compact)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("座舱仪表包 · \(pack.displayName)")
        case .actionAero:
            ActionAeroRightGaugeView(snapshot: snapshot, ctx: renderContext, compact: compact)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("座舱仪表包 · \(pack.displayName)")
        case .genericGrid:
            if isV2Pack {
                v2Body
            } else {
                v1LegacyBody
            }
        }
    }

    private var v2Body: some View {
        let rows = CockpitHudGridProjection.resolveRows(for: hud)
        let ctx = HudV2RenderContext(
            ftpW: ftpWatts,
            maxHrBpm: maxHrBpm,
            historyByField: historyByField
        )
        return VStack(alignment: .leading, spacing: compact ? 5 : 6) {
            ForEach(rows) { row in
                HStack(spacing: compact ? 5 : 6) {
                    ForEach(row.widgets) { widget in
                        HudV2PrimitiveRendererView(
                            widget: widget,
                            snapshot: snapshot,
                            context: ctx
                        )
                        .frame(maxWidth: .infinity)
                    }
                }
            }
        }
        .padding(compact ? 7 : 9)
        .background(scrimFill)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.lg, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.lg, style: .continuous)
                .stroke(Color.white.opacity(0.14), lineWidth: 1)
        )
        .allowsHitTesting(false)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("座舱仪表包 · \(pack.displayName)")
    }

    @ViewBuilder
    private var v1LegacyBody: some View {
        let sortedWidgets = hud.widgets.sorted {
            if $0.grid.row != $1.grid.row { return $0.grid.row < $1.grid.row }
            return $0.grid.col < $1.grid.col
        }
        let numberWidgets = sortedWidgets.filter { $0.kind == "number" || $0.kind == "ring" }
        let barWidgets = sortedWidgets.filter { $0.kind == "bar" }
        let labelWidgets = sortedWidgets.filter { $0.kind == "label" }

        VStack(alignment: .leading, spacing: compact ? 6 : 8) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(pack.displayName)
                        .csFont(.ui(compact ? 10.5 : 11.5, weight: .bold))
                        .foregroundStyle(accentColor)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                    if !compact {
                        Text("· \(pack.manifest.author.name)")
                            .csFont(.ui(10.5, weight: .medium))
                            .foregroundStyle(textColor.opacity(0.84))
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                    }
                    Spacer(minLength: 4)
                    ForEach(labelWidgets) { lbl in
                        Text(HudTelemetryProjector.formatWidgetLabel(lbl, maxLength: 16))
                            .csFont(.metric(compact ? 9.5 : 10, weight: .bold))
                            .foregroundStyle(textColor)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.white.opacity(0.14))
                            .clipShape(Capsule())
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }
                if compact {
                    Text(pack.manifest.author.name)
                        .csFont(.ui(9.5, weight: .medium))
                        .foregroundStyle(textColor.opacity(0.82))
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                }
            }

            // Declarative metric grid (3-col sidebar layout prevents truncation while keeping tabular digits crisp)
            let colCount = compact ? 3 : min(max(numberWidgets.count, 3), 4)
            let cols = Array(repeating: GridItem(.flexible(), spacing: compact ? 6 : 8), count: colCount)
            LazyVGrid(columns: cols, alignment: .leading, spacing: compact ? 6 : 8) {
                ForEach(numberWidgets) { widget in
                    widgetCell(widget)
                }
            }

            // Progress bar widgets
            ForEach(barWidgets) { bar in
                progressBarWidget(bar)
            }
        }
        .padding(.horizontal, compact ? 10 : 14)
        .padding(.vertical, compact ? 8 : 10)
        .background(scrimFill)
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.lg))
        .overlay(
            RoundedRectangle(cornerRadius: CycleStopRadii.lg)
                .stroke(trackColor.opacity(0.35), lineWidth: 1)
        )
        // Strict input passthrough so HUD never blocks 3D viewport or host safety controls
        .allowsHitTesting(false)
        .accessibilityElement(children: .combine)
    }

    private func widgetCell(_ widget: HudWidgetSpec) -> some View {
        let field = widget.bind ?? "elapsedSec"
        let valueStr = snapshot.formattedDisplayValue(
            forField: field,
            emptyFallback: widget.emptyFallback ?? "--"
        )
        let unit = HudTelemetrySnapshot.unitLabel(forField: field)
        let state = snapshot.state(forField: field)
        let fg: Color = {
            if let custom = widget.foregroundColor.flatMap(PackRgbaColor.parse) {
                return Color(packRgba: custom)
            }
            return widget.slot == "primary" ? accentColor : textColor
        }()

        return VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 3) {
                Text(unit)
                    .csFont(.ui(compact ? 9.5 : 10, weight: .semibold))
                    .foregroundStyle(textColor.opacity(0.76))
                    .lineLimit(1)
                if state == .stale {
                    Text("过期")
                        .csFont(.ui(8.5, weight: .bold))
                        .foregroundStyle(CycleStopPalette.dark.warn)
                        .lineLimit(1)
                } else if state == .disconnected {
                    Text("断连")
                        .csFont(.ui(8.5, weight: .bold))
                        .foregroundStyle(CycleStopPalette.dark.warn)
                        .lineLimit(1)
                }
            }

            if widget.kind == "ring" {
                let frac = min(max((state.numericValue ?? 0) / 400.0, 0), 1)
                HStack(spacing: 6) {
                    ZStack {
                        Circle()
                            .stroke(trackColor.opacity(0.35), lineWidth: 3)
                        Circle()
                            .trim(from: 0, to: frac)
                            .stroke(accentColor, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                    }
                    .frame(width: 22, height: 22)
                    Text(valueStr)
                        .csFont(.metric(compact ? 14 : 18, weight: .extrabold))
                        .monospacedDigit()
                        .foregroundStyle(fg)
                        .lineLimit(1)
                }
            } else {
                Text(valueStr)
                    .csFont(.metric(widget.slot == "primary" ? (compact ? 17 : 22) : (compact ? 14 : 17), weight: .extrabold))
                    .monospacedDigit()
                    .foregroundStyle(fg)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
        }
        .padding(.horizontal, compact ? 6 : 8)
        .padding(.vertical, compact ? 4 : 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.black.opacity(0.18))
        .clipShape(RoundedRectangle(cornerRadius: CycleStopRadii.sm))
    }

    private func progressBarWidget(_ widget: HudWidgetSpec) -> some View {
        let field = widget.bind ?? "progress01"
        let progress = min(max(snapshot.state(forField: field).numericValue ?? 0, 0), 1)
        let pctText = snapshot.formattedDisplayValue(forField: field)

        return HStack(spacing: 8) {
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(trackColor.opacity(0.32))
                    Capsule()
                        .fill(accentColor)
                        .frame(width: max(4, geo.size.width * CGFloat(progress)))
                }
            }
            .frame(height: 6)

            Text(pctText)
                .csFont(.metric(10.5, weight: .bold))
                .monospacedDigit()
                .foregroundStyle(textColor)
                .frame(minWidth: 32, alignment: .trailing)
        }
    }
}

/// Deterministic offline preview card for HUD selection (renders real `DeclarativeCockpitHudView`
/// with synthetic read-only telemetry showcasing zero/fresh/elapsed/speed fields).
struct HudPackMiniPreviewView: View {
    let pack: ValidatedOpenPack
    let hud: HudPackEntry

    private static let previewSnapshot = HudTelemetrySnapshot(
        sampleTimestampMs: 1_000,
        elapsedSec: .value(742),
        powerW: .value(228),
        heartRateBpm: .value(154),
        cadenceRpm: .value(89),
        gradePct: .value(5.8),
        progress01: .value(0.62),
        speedKmh: .value(26.4)
    )

    var body: some View {
        // P1-2: Fixed dark cockpit backing (`#0D1117`, zero blur) so HUD mini previews retain
        // crisp dial ticks and high-contrast numbers even in Light mode Settings.
        DeclarativeCockpitHudView(
            pack: pack,
            hud: hud,
            snapshot: Self.previewSnapshot,
            compact: true
        )
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .center)
        .background(Color(csHex: 0x0D1117))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color.white.opacity(0.10), lineWidth: 1)
        )
    }
}
