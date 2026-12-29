import CycleStopCore
import os
import SwiftUI

/// CycleStop Typography System:
/// - In `official` mode (without an active open skin override): activates bundled `Inter-*`
///   and `NotoSerifSC-SemiBold` registered in `Info.plist` (`UIAppFonts`).
/// - In `CYCLESTOP_PACK_MODE=demo` or when a validated open `SkinPackEntry` is active:
///   strictly uses Apple system fonts (`system-sans` / `system-rounded` / `system-serif` / `system-mono`)
///   with `.monospacedDigit()` tabular numerals and zero custom font files.
public enum CSFontWeight: Sendable {
    case regular
    case medium
    case semibold
    case bold
    case extrabold

    public static var heavy: CSFontWeight { .extrabold }

    public var interPostScriptName: String {
        switch self {
        case .regular: return "Inter-Regular"
        case .medium: return "Inter-Medium"
        case .semibold: return "Inter-SemiBold"
        case .bold: return "Inter-Bold"
        case .extrabold: return "Inter-ExtraBold"
        }
    }

    public var swiftUIWeight: Font.Weight {
        switch self {
        case .regular: return .regular
        case .medium: return .medium
        case .semibold: return .semibold
        case .bold: return .bold
        case .extrabold: return .heavy
        }
    }
}

public enum CSFontRole: Sendable {
    case editorialDisplay(CGFloat = 30)
    case brandWordmark(CGFloat = 19)
    case cardTitle(CGFloat = 20)
    case sectionTitle(CGFloat = 16)
    case ui(CGFloat, weight: CSFontWeight = .regular)
    case metric(CGFloat, weight: CSFontWeight = .bold)
    case body(CGFloat = 14, weight: CSFontWeight = .regular)
    case caption(CGFloat = 12, weight: CSFontWeight = .medium)
    case eyebrow(CGFloat = 11)
    case metricLarge(CGFloat = 28)
    case metricMedium(CGFloat = 18)
    case metricSmall(CGFloat = 12)
}

private struct CSFontPolicyState: Sendable {
    var useSystemFontsOnly: Bool
    var systemFontRole: String
}

public enum CSFont {
    public static let serifPostScriptName = "NotoSerifSC-SemiBold"
    public static let interSemiBold = "Inter-SemiBold"

    private static let policyLock: OSAllocatedUnfairLock<CSFontPolicyState> = {
        let mode = PackBuildMode.parse(Bundle.main.infoDictionary?["CycleStopPackMode"] as? String)
        let hasBundledInter = (Bundle.main.infoDictionary?["UIAppFonts"] as? [String])?.isEmpty == false
        return OSAllocatedUnfairLock(
            initialState: CSFontPolicyState(
                useSystemFontsOnly: mode == .demo || !hasBundledInter,
                systemFontRole: "system-sans"
            )
        )
    }()

    public static var isUsingSystemFontsOnly: Bool {
        policyLock.withLock { $0.useSystemFontsOnly }
    }

    public static var activeSystemFontRole: String {
        policyLock.withLock { $0.systemFontRole }
    }

    public static func configureSystemFontPolicy(useSystemFontsOnly: Bool, systemFontRole: String = "system-sans") {
        policyLock.withLock { state in
            state.useSystemFontsOnly = useSystemFontsOnly
            state.systemFontRole = systemFontRole
        }
    }

    private static func systemDesign(for role: String) -> Font.Design {
        switch role {
        case "system-rounded": return .rounded
        case "system-serif": return .serif
        case "system-mono": return .monospaced
        default: return .default
        }
    }

    /// Editorial display font (`NotoSerifSC-SemiBold` in official mode; system font in demo/open-skin mode).
    public static func editorialDisplay(_ size: CGFloat) -> Font {
        let state = policyLock.withLock { $0 }
        if state.useSystemFontsOnly {
            return .system(size: size, weight: .bold, design: systemDesign(for: state.systemFontRole))
        }
        return .custom(serifPostScriptName, size: size)
    }

    /// UI sans-serif font (`Inter-*` in official mode; system font in demo/open-skin mode).
    public static func ui(_ size: CGFloat, weight: CSFontWeight = .regular) -> Font {
        let state = policyLock.withLock { $0 }
        if state.useSystemFontsOnly {
            return .system(size: size, weight: weight.swiftUIWeight, design: systemDesign(for: state.systemFontRole))
        }
        return .custom(weight.interPostScriptName, size: size)
    }

    /// Tabular numeric font (`.monospacedDigit()`) preventing horizontal jitter in live telemetry.
    public static func metric(_ size: CGFloat, weight: CSFontWeight = .bold) -> Font {
        let state = policyLock.withLock { $0 }
        if state.useSystemFontsOnly {
            return .system(size: size, weight: weight.swiftUIWeight, design: systemDesign(for: state.systemFontRole))
                .monospacedDigit()
        }
        return .custom(weight.interPostScriptName, size: size).monospacedDigit()
    }

    public static func resolve(_ role: CSFontRole) -> Font {
        switch role {
        case .editorialDisplay(let size):
            return editorialDisplay(size)
        case .brandWordmark(let size):
            return ui(size, weight: .bold)
        case .cardTitle(let size):
            return ui(size, weight: .extrabold)
        case .sectionTitle(let size):
            return ui(size, weight: .bold)
        case .ui(let size, let weight):
            return ui(size, weight: weight)
        case .metric(let size, let weight):
            return metric(size, weight: weight)
        case .body(let size, let weight):
            return ui(size, weight: weight)
        case .caption(let size, let weight):
            return ui(size, weight: weight)
        case .eyebrow(let size):
            return ui(size, weight: .extrabold)
        case .metricLarge(let size):
            return metric(size, weight: .extrabold)
        case .metricMedium(let size):
            return metric(size, weight: .bold)
        case .metricSmall(let size):
            return metric(size, weight: .semibold)
        }
    }
}

private struct CSFontModifier: ViewModifier {
    let role: CSFontRole

    func body(content: Content) -> some View {
        switch role {
        case .editorialDisplay:
            content
                .font(CSFont.resolve(role))
                .tracking(-0.4)
        case .eyebrow:
            content
                .font(CSFont.resolve(role))
                .tracking(1.1)
        case .metric, .metricLarge, .metricMedium, .metricSmall:
            content
                .font(CSFont.resolve(role))
                .monospacedDigit()
        default:
            content
                .font(CSFont.resolve(role))
        }
    }
}

extension View {
    public func csFont(_ role: CSFontRole) -> some View {
        modifier(CSFontModifier(role: role))
    }
}
