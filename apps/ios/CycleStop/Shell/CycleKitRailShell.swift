import CycleStopCore
import SwiftUI
import UIKit

/// Plain UIKit container view that deterministically prunes its entire child accessibility subtree
/// (including embedded `_UIHostingView` / SwiftUI `GeometryReader` descendants) whenever a modal sheet
/// is presented above the workspace, while keeping the dimmed workspace visually rendered behind the backdrop.
final class IsolatedAccessibilityContainerView: UIView {
    var isAccessibilityIsolated: Bool = false {
        didSet {
            applyIsolationState()
        }
    }

    override var isAccessibilityElement: Bool {
        get { false }
        set {}
    }

    override var accessibilityElements: [Any]? {
        get { isAccessibilityIsolated ? [] : super.accessibilityElements }
        set { super.accessibilityElements = newValue }
    }

    override func accessibilityElementCount() -> Int {
        isAccessibilityIsolated ? 0 : super.accessibilityElementCount()
    }

    override func didAddSubview(_ subview: UIView) {
        super.didAddSubview(subview)
        applyIsolationState()
    }

    func applyIsolationState() {
        accessibilityElementsHidden = isAccessibilityIsolated
        isUserInteractionEnabled = !isAccessibilityIsolated
        for subview in subviews {
            subview.accessibilityElementsHidden = isAccessibilityIsolated
            subview.isUserInteractionEnabled = !isAccessibilityIsolated
        }
    }
}

final class IsolatedWorkspaceViewController<Content: View>: UIViewController {
    private let containerView = IsolatedAccessibilityContainerView()
    private let hostingController: UIHostingController<Content>

    init(rootView: Content, isIsolated: Bool) {
        self.hostingController = UIHostingController(rootView: rootView)
        super.init(nibName: nil, bundle: nil)
        containerView.isAccessibilityIsolated = isIsolated
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func loadView() {
        containerView.backgroundColor = .clear
        self.view = containerView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        addChild(hostingController)
        hostingController.view.backgroundColor = .clear
        hostingController.view.translatesAutoresizingMaskIntoConstraints = false
        containerView.addSubview(hostingController.view)
        NSLayoutConstraint.activate([
            hostingController.view.leadingAnchor.constraint(equalTo: containerView.leadingAnchor),
            hostingController.view.trailingAnchor.constraint(equalTo: containerView.trailingAnchor),
            hostingController.view.topAnchor.constraint(equalTo: containerView.topAnchor),
            hostingController.view.bottomAnchor.constraint(equalTo: containerView.bottomAnchor)
        ])
        hostingController.didMove(toParent: self)
        containerView.applyIsolationState()
    }

    func update(rootView: Content, isIsolated: Bool) {
        let changed = containerView.isAccessibilityIsolated != isIsolated
        hostingController.rootView = rootView
        containerView.isAccessibilityIsolated = isIsolated
        if changed {
            UIAccessibility.post(notification: .screenChanged, argument: nil)
        }
    }
}

/// UIKit-backed hosting container that enforces true UIKit `accessibilityElementsHidden`,
/// `accessibilityElements = []`, and `isUserInteractionEnabled` isolation on the underlying workspace
/// whenever a modal sheet is stacked above it, keeping `WKWebView` keep-alive and scroll identity intact.
struct AccessibilityIsolatedHostingContainer<Content: View>: UIViewControllerRepresentable {
    let isIsolated: Bool
    let content: Content

    init(isIsolated: Bool, @ViewBuilder content: () -> Content) {
        self.isIsolated = isIsolated
        self.content = content()
    }

    func makeUIViewController(context: Context) -> IsolatedWorkspaceViewController<Content> {
        IsolatedWorkspaceViewController(rootView: content, isIsolated: isIsolated)
    }

    func updateUIViewController(_ uiViewController: IsolatedWorkspaceViewController<Content>, context: Context) {
        uiViewController.update(rootView: content, isIsolated: isIsolated)
    }
}

/// Fixed `54pt` left compact labeled Rail + right full-bleed clipped stage + Z2 physical bottom-right `D1` arc fan.
/// Aligned 1:1 with Desktop `CycleKitNavRail.tsx` & Android `CycleKitNavRail.kt`:
/// - Clickable A1 `CycleStopBrandMark` jumping to `.today`.
/// - `2.5×22pt` left-edge crimson indicator bar + `palette.redSoft` active capsule.
/// - Unified `CycleStopIcon` vector icons across all 6 channels & 3 bottom tools.
/// - Live Bluetooth connection status dot (`okDot / warnDot / off`) & dark charcoal `palette.anchor` avatar even logged out.
/// - Right stage ignores bottom safe area so Hero artwork & D1 quarter-pie flush cleanly against the physical screen edge
///   while passing `csBottomSafeInset` into foreground channels.
struct CycleKitRailShell<Content: View>: View {
    static var railWidth: CGFloat { 54 }

    let activeChannel: CycleKitChannel
    let overlayStack: OverlayStackState
    let isModalOverlayPresented: Bool
    let isDarkTheme: Bool
    let isAuthenticated: Bool
    let avatarInitials: String
    let horizontalSizeClass: UserInterfaceSizeClass?
    let initiallyExpandD1: Bool
    let trainerConnected: Bool
    let hrConnected: Bool
    let isFakeTrainerActive: Bool
    let onSelectChannel: (CycleKitChannel) -> Void
    let onOpenDevices: () -> Void
    let onToggleTheme: () -> Void
    let onOpenAvatarSheet: () -> Void
    let onRadialStateChanged: (RadialD1State) -> Void
    @ViewBuilder let content: () -> Content

    @Environment(\.cycleStopPalette) private var palette

    init(
        activeChannel: CycleKitChannel,
        overlayStack: OverlayStackState,
        isModalOverlayPresented: Bool = false,
        isDarkTheme: Bool,
        isAuthenticated: Bool,
        avatarInitials: String,
        horizontalSizeClass: UserInterfaceSizeClass?,
        initiallyExpandD1: Bool,
        trainerConnected: Bool = false,
        hrConnected: Bool = false,
        isFakeTrainerActive: Bool = false,
        onSelectChannel: @escaping (CycleKitChannel) -> Void,
        onOpenDevices: @escaping () -> Void,
        onToggleTheme: @escaping () -> Void,
        onOpenAvatarSheet: @escaping () -> Void,
        onRadialStateChanged: @escaping (RadialD1State) -> Void,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.activeChannel = activeChannel
        self.overlayStack = overlayStack
        self.isModalOverlayPresented = isModalOverlayPresented
        self.isDarkTheme = isDarkTheme
        self.isAuthenticated = isAuthenticated
        self.avatarInitials = avatarInitials
        self.horizontalSizeClass = horizontalSizeClass
        self.initiallyExpandD1 = initiallyExpandD1
        self.trainerConnected = trainerConnected
        self.hrConnected = hrConnected
        self.isFakeTrainerActive = isFakeTrainerActive
        self.onSelectChannel = onSelectChannel
        self.onOpenDevices = onOpenDevices
        self.onToggleTheme = onToggleTheme
        self.onOpenAvatarSheet = onOpenAvatarSheet
        self.onRadialStateChanged = onRadialStateChanged
        self.content = content
    }

    private var bleStatusDotColor: Color {
        if trainerConnected || hrConnected {
            return isFakeTrainerActive ? palette.warnDot : palette.okDot
        }
        return palette.off
    }

    var body: some View {
        GeometryReader { proxy in
            let isWide = proxy.size.width >= 600 && horizontalSizeClass != .compact
            let d1Hidden = overlayStack.isD1Hidden(activeChannel: activeChannel)
            let bottomSafeInset = proxy.safeAreaInsets.bottom
            let topSafeInset = proxy.safeAreaInsets.top

            if isWide {
                HStack(spacing: 0) {
                    leftRail(bottomSafeInset: bottomSafeInset)
                        .allowsHitTesting(!isModalOverlayPresented)
                        .accessibilityElement(children: isModalOverlayPresented ? .ignore : .contain)
                        .accessibilityHidden(isModalOverlayPresented)
                        .zIndex(10)

                    Rectangle()
                        .fill(palette.divider)
                        .frame(width: 1)
                        .ignoresSafeArea(edges: .vertical)

                    // Right Stage: ignores `.bottom` safe area so full-bleed Hero images & D1 quarter-pie
                    // never get sliced by a bottom white Home Indicator strip, while `.clipped()` prevents
                    // horizontal carousels from bleeding over the 54pt Rail.
                    ZStack(alignment: .bottomTrailing) {
                        content()
                            .environment(\.csBottomSafeInset, bottomSafeInset)
                            .environment(\.csTopSafeInset, topSafeInset)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .clipped()

                        RadialD1Navigation(
                            activeChannel: activeChannel,
                            hidden: d1Hidden,
                            initiallyOpenTap: initiallyExpandD1,
                            onSelectChannel: onSelectChannel,
                            onStateChanged: onRadialStateChanged
                        )
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .clipped()
                    .ignoresSafeArea(edges: .bottom)
                    .allowsHitTesting(!isModalOverlayPresented)
                    .accessibilityElement(children: isModalOverlayPresented ? .ignore : .contain)
                    .accessibilityHidden(isModalOverlayPresented)
                }
            } else {
                // Compact Split View / Stage Manager / future iPhone layout
                VStack(spacing: 0) {
                    content()
                        .environment(\.csBottomSafeInset, 0)
                        .environment(\.csTopSafeInset, topSafeInset)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .clipped()
                        .allowsHitTesting(!isModalOverlayPresented)
                        .accessibilityElement(children: isModalOverlayPresented ? .ignore : .contain)
                        .accessibilityHidden(isModalOverlayPresented)

                    Rectangle()
                        .fill(palette.divider)
                        .frame(height: 1)

                    compactBottomBar
                        .allowsHitTesting(!isModalOverlayPresented)
                        .accessibilityElement(children: isModalOverlayPresented ? .ignore : .contain)
                        .accessibilityHidden(isModalOverlayPresented)
                }
            }
        }
    }

    private func leftRail(bottomSafeInset: CGFloat) -> some View {
        VStack(spacing: 0) {
            // Top clickable A1 Brand Mark (`CycleStop`) -> returns to `.today`
            Button {
                onSelectChannel(.today)
            } label: {
                CycleStopBrandMark(size: 28)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(CSPressableButtonStyle(pressedScale: 0.93))
            .padding(.top, 8)
            .padding(.bottom, 6)
            .accessibilityLabel("CycleStop，返回今日")

            // Upper 3 native channels: 今日 / 课程 / 赛段
            VStack(spacing: 3) {
                ForEach(CycleKitChannel.allCases.filter { $0.group == .rideDeparture }) { channel in
                    railChannelButton(channel)
                }
            }

            Rectangle()
                .fill(palette.divider)
                .frame(width: 26, height: 1)
                .padding(.vertical, 8)

            // Lower 3 cloud channels: 日历 / 活动 / 功率
            VStack(spacing: 3) {
                ForEach(CycleKitChannel.allCases.filter { $0.group == .trainAnalyze }) { channel in
                    railChannelButton(channel)
                }
            }

            Spacer(minLength: 8)

            // Bottom tool divider (Desktop 1:1)
            Rectangle()
                .fill(palette.divider)
                .frame(width: 26, height: 1)
                .padding(.bottom, 8)

            // Bottom 3 utility controls: Bluetooth (+ status dot) / Theme / Dark Charcoal Avatar (>=44x44pt real hit targets)
            VStack(spacing: 2) {
                Button(action: onOpenDevices) {
                    ZStack(alignment: .bottomTrailing) {
                        CycleStopIcon(
                            .bluetooth,
                            size: 17,
                            strokeWidth: 1.8,
                            color: (trainerConnected || hrConnected) ? palette.ink : palette.ink2
                        )

                        Circle()
                            .fill(bleStatusDotColor)
                            .frame(width: 7, height: 7)
                            .overlay(Circle().stroke(palette.topbar, lineWidth: 1.5))
                            .offset(x: 2, y: 2)
                    }
                    .frame(width: 22, height: 22)
                    .frame(width: CSSpacing.minTouchTarget, height: CSSpacing.minTouchTarget)
                    .background(Color.black.opacity(0.001))
                    .contentShape(Rectangle())
                }
                .buttonStyle(CSPressableButtonStyle(pressedScale: 0.92))
                .accessibilityLabel("设备与蓝牙")

                Button(action: onToggleTheme) {
                    CycleStopIcon(
                        isDarkTheme ? .sun : .moon,
                        size: 17,
                        strokeWidth: 1.8,
                        color: palette.ink2
                    )
                    .frame(width: CSSpacing.minTouchTarget, height: CSSpacing.minTouchTarget)
                    .background(Color.black.opacity(0.001))
                    .contentShape(Rectangle())
                }
                .buttonStyle(CSPressableButtonStyle(pressedScale: 0.92))
                .accessibilityLabel(isDarkTheme ? "切换浅色主题" : "切换深色主题")

                Button(action: onOpenAvatarSheet) {
                    ZStack {
                        Circle()
                            .fill(palette.anchor)
                            .frame(width: 30, height: 30)
                            .overlay(
                                Circle().stroke(
                                    isAuthenticated ? palette.borderStrong : palette.warnDot.opacity(0.85),
                                    lineWidth: isAuthenticated ? 1 : 1.5
                                )
                            )
                        Text(avatarInitials)
                            .csFont(.ui(11, weight: .bold))
                            .foregroundStyle(palette.anchorInk)
                    }
                    .frame(width: CSSpacing.minTouchTarget, height: CSSpacing.minTouchTarget)
                    .background(Color.black.opacity(0.001))
                    .contentShape(Rectangle())
                }
                .buttonStyle(CSPressableButtonStyle(pressedScale: 0.92))
                .accessibilityLabel(isAuthenticated ? "账号与设置" : "未登录，打开账号与设置")
            }
            .padding(.bottom, max(8, bottomSafeInset > 0 ? 4 : 8))
        }
        .frame(width: Self.railWidth)
        .frame(maxHeight: .infinity)
        .background(palette.topbar.ignoresSafeArea(edges: .vertical))
    }

    private func railChannelButton(_ channel: CycleKitChannel) -> some View {
        let selected = (channel == activeChannel)
        return Button {
            onSelectChannel(channel)
        } label: {
            ZStack(alignment: .leading) {
                VStack(spacing: 2) {
                    CycleStopIcon(
                        CSIconName.channel(channel),
                        size: 17,
                        strokeWidth: selected ? 2.0 : 1.8,
                        color: selected ? palette.red : palette.ink2
                    )
                    Text(channel.label)
                        .csFont(.ui(10, weight: selected ? .bold : .medium))
                        .foregroundStyle(selected ? palette.red : palette.ink2)
                }
                .frame(width: 44, height: 44)
                .background(
                    RoundedRectangle(cornerRadius: CycleStopRadii.sm)
                        .fill(selected ? palette.redSoft : Color.clear)
                )
                .frame(width: Self.railWidth, height: 44)

                // Desktop/Android 1:1 `2.5×24pt` flush left-edge crimson indicator bar
                if selected {
                    UnevenRoundedRectangle(
                        topLeadingRadius: 0,
                        bottomLeadingRadius: 0,
                        bottomTrailingRadius: 2.5,
                        topTrailingRadius: 2.5
                    )
                    .fill(palette.red)
                    .frame(width: 2.5, height: 24)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(CSPressableButtonStyle(pressedScale: 0.95))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var compactBottomBar: some View {
        HStack(spacing: 0) {
            ForEach(CycleKitChannel.allCases) { channel in
                let selected = (channel == activeChannel)
                Button {
                    onSelectChannel(channel)
                } label: {
                    VStack(spacing: 3) {
                        CycleStopIcon(
                            CSIconName.channel(channel),
                            size: 17,
                            strokeWidth: selected ? 2.0 : 1.75,
                            color: selected ? palette.red : palette.ink2
                        )
                        Text(channel.label)
                            .csFont(.ui(10, weight: selected ? .bold : .medium))
                            .foregroundStyle(selected ? palette.red : palette.ink2)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .background(palette.topbar.ignoresSafeArea(edges: .bottom))
    }
}
