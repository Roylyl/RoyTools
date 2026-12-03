import AppKit
import Combine
import QuartzCore
import SwiftUI

struct RoyToolsNotchMedia: Equatable {
    var title = ""
    var artist = ""
    var album = ""
    var artwork: Data?
    var sourceBundleIdentifier: String?
    var isPlaying = false
    var isShuffled = false
    var repeatMode = 0
    var position = 0.0
    var positionTimestamp = Date.distantPast
    var playbackRate = 1.0
    var duration = 0.0
    var canPrevious = false
    var canNext = false

    var hasTrack: Bool { !title.isEmpty }

    func position(at date: Date) -> Double {
        guard isPlaying else { return position }
        let advanced = max(0, position + playbackRate * max(0, date.timeIntervalSince(positionTimestamp)))
        return duration > 0 ? min(advanced, duration) : advanced
    }
}

@MainActor
final class RoyToolsNotchController {
    static let shared = RoyToolsNotchController()

    var onCommand: ((String, Double?) -> Void)?

    private var preferences = RoyToolsNotchPreferences()
    private var media = RoyToolsNotchMedia()
    private var artwork: NotchArtwork?
    private var sourceIcon: NSImage?
    private var surfaces: [UInt32: NotchSurface] = [:]
    private var localPointerMonitor: Any?
    private var globalPointerMonitor: Any?
    private var screenObserver: AnyCancellable?
    private var systemObserver: AnyCancellable?
    private var sessionObservers: [AnyCancellable] = []
    private var lockSpace: NotchLockSpace?
    private var screenLocked = false
    private var previousBattery: NotchBattery?
    private var powerVisibility: Task<Void, Never>?
    private var powerActivity: NotchPowerActivity?
    private var pauseFade: Task<Void, Never>?
    private var compactMediaVisible = false

    func updatePreferences(_ preferences: RoyToolsNotchPreferences) {
        guard preferences != self.preferences else { return }
        self.preferences = preferences
        guard preferences.enabled else {
            if let localPointerMonitor { NSEvent.removeMonitor(localPointerMonitor) }
            if let globalPointerMonitor { NSEvent.removeMonitor(globalPointerMonitor) }
            localPointerMonitor = nil
            globalPointerMonitor = nil
            screenObserver = nil
            systemObserver = nil
            sessionObservers.removeAll()
            lockSpace = nil
            screenLocked = false
            previousBattery = nil
            powerVisibility?.cancel()
            powerActivity = nil
            NotchSystem.shared.stop()
            for surface in surfaces.values { surface.dismiss() }
            surfaces.removeAll()
            return
        }
        if screenObserver == nil {
            // A click-through window does not receive tracking events over its transparent area.
            let pointerEvents: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseUp]
            localPointerMonitor = NSEvent.addLocalMonitorForEvents(matching: pointerEvents) { [weak self] event in
                self?.refreshPointer()
                return event
            }
            globalPointerMonitor = NSEvent.addGlobalMonitorForEvents(matching: pointerEvents) { [weak self] _ in
                self?.refreshPointer()
            }
            screenObserver = NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)
                .sink { [weak self] _ in
                    Task { @MainActor in self?.updateScreens() }
                }
            previousBattery = NotchSystem.shared.battery
            systemObserver = NotchSystem.shared.$hud.combineLatest(NotchSystem.shared.$battery)
                .sink { [weak self] _, battery in
                    Task { @MainActor in
                        guard let self, self.preferences.enabled else { return }
                        self.updateBattery(battery)
                        for surface in self.surfaces.values { surface.refreshStatusLayout() }
                    }
                }
            let workspace = NSWorkspace.shared.notificationCenter
            sessionObservers.append(workspace.publisher(for: NSWorkspace.screensDidWakeNotification)
                .receive(on: RunLoop.main)
                .sink { [weak self] _ in
                    guard let self, self.preferences.enabled else { return }
                    self.updateScreens()
                    for surface in self.surfaces.values { surface.restoreVisibility() }
                })
            let center = DistributedNotificationCenter.default()
            for (name, locked) in [("com.apple.screenIsLocked", true), ("com.apple.screenIsUnlocked", false)] {
                sessionObservers.append(center.publisher(for: Notification.Name(name)).sink { [weak self] _ in
                    Task { @MainActor in self?.setScreenLocked(locked) }
                })
            }
            sessionObservers.append(NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)
                .sink { [weak self] _ in MainActor.assumeIsolated { self?.lockSpace = nil } })
        }
        updateScreens()
    }

    private func refreshPointer() {
        guard !screenLocked else { return }
        let location = NSEvent.mouseLocation
        for surface in surfaces.values { surface.refreshPointer(at: location) }
    }

    func updateMedia(_ media: RoyToolsNotchMedia) {
        guard media != self.media else { return }
        let playingChanged = media.isPlaying != self.media.isPlaying
        if media.artwork != self.media.artwork { artwork = media.artwork.flatMap(NotchArtwork.init) }
        if media.sourceBundleIdentifier != self.media.sourceBundleIdentifier {
            sourceIcon = media.sourceBundleIdentifier.flatMap { identifier in
                NSRunningApplication.runningApplications(withBundleIdentifier: identifier).first?.icon
                    ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: identifier)
                    .map { NSWorkspace.shared.icon(forFile: $0.path) }
            }
        }
        self.media = media
        if media.isPlaying || !media.hasTrack {
            pauseFade?.cancel()
            setCompactMediaVisible(media.isPlaying && media.hasTrack)
        } else if playingChanged {
            pauseFade?.cancel()
            pauseFade = Task { [weak self] in
                try? await Task.sleep(for: .seconds(3))
                guard !Task.isCancelled else { return }
                self?.setCompactMediaVisible(false)
            }
        }
        for surface in surfaces.values { surface.updateMedia(media, artwork: artwork, sourceIcon: sourceIcon) }
    }

    private func setCompactMediaVisible(_ visible: Bool) {
        guard compactMediaVisible != visible else { return }
        compactMediaVisible = visible
        for surface in surfaces.values { surface.setCompactMediaVisible(visible) }
    }

    private func updateBattery(_ battery: NotchBattery?) {
        defer { previousBattery = battery }
        guard let battery else {
            powerVisibility?.cancel()
            if powerActivity != nil { publishPowerActivity(nil) }
            return
        }
        guard let previousBattery, let activity = NotchPowerActivity(from: previousBattery, to: battery) else { return }
        publishPowerActivity(activity)
        powerVisibility?.cancel()
        powerVisibility = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            self?.publishPowerActivity(nil)
        }
    }

    private func publishPowerActivity(_ activity: NotchPowerActivity?) {
        powerActivity = activity
        for surface in surfaces.values { surface.updatePowerActivity(activity) }
    }

    private func setScreenLocked(_ locked: Bool) {
        guard preferences.enabled, screenLocked != locked else { return }
        screenLocked = locked
        if locked {
            lockSpace = NotchLockSpace()
        } else {
            lockSpace = nil
        }
        refreshLockWindows()
    }

    private func refreshLockWindows() {
        for surface in surfaces.values { surface.setLocked(screenLocked) }
        if screenLocked { lockSpace?.update(windows: Set(surfaces.values.map(\.windowNumber).filter { $0 > 0 })) }
    }

    private func updateScreens() {
        guard preferences.enabled else { return }
        // The first screen owns the primary menu bar, including when it is an external display.
        let displays = NSScreen.screens
        let selected = preferences.showOnAllDisplays ? displays[...] : displays.prefix(1)
        let screens = selected.filter { preferences.showOnNonNotchedDisplays || $0.safeAreaInsets.top > 0 }
        let ids = Set(screens.compactMap(\.royToolsDisplayID))
        for id in Set(surfaces.keys).subtracting(ids) {
            surfaces.removeValue(forKey: id)?.dismiss()
        }
        for screen in screens {
            guard let id = screen.royToolsDisplayID else { continue }
            if let surface = surfaces[id] {
                surface.update(screen: screen)
            } else {
                let surface = NotchSurface(screen: screen) { [weak self] action, value in
                    self?.onCommand?(action, value)
                } onExpand: { [weak self] in
                    for (otherID, surface) in self?.surfaces ?? [:] where otherID != id {
                        surface.setExpanded(false)
                    }
                }
                surfaces[id] = surface
                surface.updateMedia(media, artwork: artwork, sourceIcon: sourceIcon)
                surface.setCompactMediaVisible(compactMediaVisible)
                surface.updatePowerActivity(powerActivity)
            }
        }
        if surfaces.isEmpty {
            NotchSystem.shared.stop()
        } else {
            NotchSystem.shared.start()
        }
        refreshLockWindows()
    }
}

private struct NotchPowerActivity {
    let title: String

    init?(from previous: NotchBattery, to current: NotchBattery) {
        if current.pluggedIn != previous.pluggedIn {
            title = current.pluggedIn ? "已接通电源" : "已断开电源"
        } else if current.charging != previous.charging {
            if current.charging {
                title = "充电中"
            } else {
                title = current.percent < (current.maxCapacityPercent ?? 100) ? "未充电" : "已充满"
            }
        } else if current.lowPowerMode != previous.lowPowerMode {
            title = current.lowPowerMode ? "低电量模式已开启" : "低电量模式已关闭"
        } else {
            return nil
        }
    }
}

private extension NSScreen {
    var royToolsDisplayID: UInt32? {
        (deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
    }

    var royToolsNotchWidth: CGFloat {
        guard safeAreaInsets.top > 0,
              let left = auxiliaryTopLeftArea, let right = auxiliaryTopRightArea else { return 0 }
        return max(0, frame.width - left.width - right.width)
    }
}

private enum NotchLayoutMetrics {
    static let openSize = CGSize(width: 640, height: 190)
    static let shadowPadding: CGFloat = 20
    static let closedSize = CGSize(width: 185, height: 32)
    static let openedCorners: (top: CGFloat, bottom: CGFloat) = (19, 24)
    static let closedCorners: (top: CGFloat, bottom: CGFloat) = (6, 14)
    static let openContentPadding: CGFloat = 12
}

@MainActor
private final class NotchSurfaceModel: ObservableObject {
    @Published var media = RoyToolsNotchMedia()
    @Published var artwork: NotchArtwork?
    @Published var sourceIcon: NSImage?
    @Published var expanded = false
    @Published var hovering = false
    @Published var closedHeight = NotchLayoutMetrics.closedSize.height
    @Published var surfaceSize = NotchLayoutMetrics.closedSize
    @Published var showingBatteryDetails = false
    @Published var compactMediaVisible = false
    @Published var powerActivity: NotchPowerActivity?
    @Published var hardwareNotchWidth: CGFloat = 0
    @Published var safeTop: CGFloat = 0
    var command: (String, Double?) -> Void = { _, _ in }
    var setExpanded: (Bool) -> Void = { _ in }
    var batteryDetailsDismissed: () -> Void = {}

}

@MainActor
private final class NotchSurface {
    private var screen: NSScreen
    private let model: NotchSurfaceModel
    private let panel: NotchWindow
    private let onExpand: () -> Void
    private var hoverTransition: Task<Void, Never>?
    private var locked = false

    var windowNumber: Int { panel.windowNumber }

    // Window geometry changes on resize or display changes, while mouse-moved
    // events can arrive much more often than the display refresh rate.
    private var interactiveFrame = NSRect.zero

    init(screen: NSScreen, command: @escaping (String, Double?) -> Void, onExpand: @escaping () -> Void) {
        self.screen = screen
        self.onExpand = onExpand
        model = NotchSurfaceModel()
        panel = NotchWindow(contentRect: .init(origin: .zero, size: NotchLayoutMetrics.closedSize),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.title = "RoyTools刘海"
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.isFloatingPanel = true
        panel.isMovable = false
        panel.ignoresMouseEvents = true
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.level = .init(rawValue: NSWindow.Level.mainMenu.rawValue + 3)
        panel.acceptsMouseMovedEvents = true
        panel.becomesKeyOnlyIfNeeded = true
        panel.hasShadow = false
        let content = NotchHost(rootView: NotchSurfaceView(model: model))
        panel.contentView = content
        model.command = command
        model.setExpanded = { [weak self] in self?.setExpanded($0) }
        model.batteryDetailsDismissed = { [weak self] in
            guard let self else { return }
            self.refreshPointer()
            if !self.model.hovering { self.scheduleHoverTransition() }
        }
        update(screen: screen)
        panel.orderFrontRegardless()
    }

    func update(screen: NSScreen) {
        self.screen = screen
        model.hardwareNotchWidth = screen.royToolsNotchWidth
        model.safeTop = screen.safeAreaInsets.top
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        // Keep the window stationary while SwiftUI animates the silhouette inside it.
        let width = min(screen.frame.width, NotchLayoutMetrics.openSize.width)
        let height = min(screen.frame.height, NotchLayoutMetrics.openSize.height + NotchLayoutMetrics.shadowPadding)
        let frame = NSRect(x: screen.frame.midX - width / 2, y: screen.frame.maxY - height,
                           width: width, height: height)
        if panel.frame != frame { panel.setFrame(frame, display: true) }
        updateSurfaceSize()
    }

    func updateMedia(_ media: RoyToolsNotchMedia, artwork: NotchArtwork?, sourceIcon: NSImage?) {
        let artworkChanged = model.media.artwork != media.artwork
        let sourceChanged = model.media.sourceBundleIdentifier != media.sourceBundleIdentifier
        if artworkChanged || sourceChanged || model.media.isPlaying != media.isPlaying {
            withAnimation(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? nil : .smooth) {
                if artworkChanged { model.artwork = artwork }
                if sourceChanged { model.sourceIcon = sourceIcon }
                model.media = media
            }
        } else {
            model.media = media
        }
    }

    func setCompactMediaVisible(_ visible: Bool) {
        refreshStatusLayout { model.compactMediaVisible = visible }
    }

    func refreshStatusLayout(updatingContent: () -> Void = {}) {
        withAnimation(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? nil : .smooth) {
            updatingContent()
            if !model.expanded { updateSurfaceSize() }
        }
    }

    func updatePowerActivity(_ activity: NotchPowerActivity?) {
        refreshStatusLayout { model.powerActivity = activity }
    }

    func setExpanded(_ expanded: Bool) {
        guard model.expanded != expanded, !expanded || !locked else { return }
        hoverTransition?.cancel()
        if expanded {
            onExpand()
            NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
        } else {
            model.showingBatteryDetails = false
        }
        let spring = Animation.spring(response: expanded ? 0.42 : 0.45,
                                      dampingFraction: expanded ? 0.8 : 1, blendDuration: 0)
        withAnimation(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? nil : spring) {
            model.expanded = expanded
            updateSurfaceSize()
        }
    }

    func restoreVisibility() {
        if !panel.isVisible { panel.orderFrontRegardless() }
    }

    func dismiss() {
        hoverTransition?.cancel()
        panel.close()
    }

    func setLocked(_ locked: Bool) {
        guard locked != self.locked else { return }
        self.locked = locked
        hoverTransition?.cancel()
        if locked {
            panel.ignoresMouseEvents = true
            model.hovering = false
            setExpanded(false)
        } else {
            refreshPointer()
        }
    }

    private func containsPointer(_ location: NSPoint) -> Bool {
        let frame = interactiveFrame
        // At the very top pixel NSEvent.mouseLocation.y can equal the display's maxY.
        return !frame.isEmpty && location.x >= frame.minX && location.x < frame.maxX &&
            location.y >= frame.minY && location.y <= frame.maxY
    }

    func refreshPointer(at location: NSPoint = NSEvent.mouseLocation) {
        guard !locked else { return }
        let inside = containsPointer(location)
        guard inside != model.hovering else { return }
        panel.ignoresMouseEvents = !inside
        if !model.expanded, model.powerActivity == nil, NotchSystem.shared.hud != nil {
            let spring = Animation.interactiveSpring(response: 0.38, dampingFraction: 0.8, blendDuration: 0)
            withAnimation(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? nil : spring) {
                model.hovering = inside
                updateSurfaceSize()
            }
        } else {
            model.hovering = inside
        }
        scheduleHoverTransition()
    }

    private func scheduleHoverTransition() {
        hoverTransition?.cancel()
        let inside = model.hovering
        guard !locked, inside != model.expanded, inside || !model.showingBatteryDetails else { return }
        guard !inside || NotchSystem.shared.hud == nil else { return }
        hoverTransition = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(100))
            guard !Task.isCancelled, let self, !self.locked else { return }
            self.refreshPointer()
            guard self.model.hovering == inside, inside || !self.model.showingBatteryDetails,
                  !inside || NotchSystem.shared.hud == nil else { return }
            self.setExpanded(inside)
        }
    }

    private func updateSurfaceSize() {
        let screenFrame = screen.frame
        let visibleInset = screenFrame.maxY - screen.visibleFrame.maxY
        // Auto-hide returns a zero top inset while the menu bar is out of sight.
        let menuHeight = visibleInset > 0 ? visibleInset : NSStatusBar.system.thickness
        let closedHeight = model.safeTop > 0 ? model.safeTop : menuHeight
        if model.closedHeight != closedHeight { model.closedHeight = closedHeight }
        let compactWidth: CGFloat
        var compactHeight = closedHeight
        if let activity = model.powerActivity, NotchSystem.shared.battery != nil {
            compactWidth = NotchCompactMetrics.batteryWidth(hardwareWidth: model.hardwareNotchWidth, title: activity.title)
        } else if NotchSystem.shared.hud != nil {
            compactWidth = NotchCompactMetrics.hudWidth(hardwareWidth: model.hardwareNotchWidth, hovering: model.hovering)
            if model.hovering { compactHeight += 8 }
        } else {
            compactWidth = NotchCompactMetrics.width(hardwareWidth: model.hardwareNotchWidth, height: closedHeight,
                                                     hasMusic: model.compactMediaVisible)
        }
        let desiredSize = model.expanded ? NotchLayoutMetrics.openSize : CGSize(width: compactWidth, height: compactHeight)
        let size = CGSize(width: min(panel.frame.width, desiredSize.width),
                          height: min(panel.frame.height, desiredSize.height))
        if model.surfaceSize != size { model.surfaceSize = size }
        let frame = panel.frame
        interactiveFrame = NSRect(x: frame.midX - size.width / 2, y: frame.maxY - size.height,
                                  width: size.width, height: size.height)
        refreshPointer()
    }
}

@MainActor
private struct NotchSurfaceView: View {
    @ObservedObject var model: NotchSurfaceModel
    @ObservedObject private var system = NotchSystem.shared
    @Namespace private var albumArtNamespace
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let tint = Color(red: 0, green: 122.0 / 255, blue: 1)
    private var artworkTint: Color { model.artwork?.accent.map(Color.init(nsColor:)) ?? tint }

    var body: some View {
        let corners = model.expanded ? NotchLayoutMetrics.openedCorners : NotchLayoutMetrics.closedCorners
        VStack(alignment: .leading) {
            if model.expanded {
                headerRow
                    .frame(height: max(24, model.closedHeight))
                    .zIndex(2)
            } else {
                compactContent
                    .frame(height: model.surfaceSize.height)
                    .zIndex(2)
            }
            if model.expanded {
                expandedPlayer
                    .transition(reduceMotion ? .identity : .scale(scale: 0.8, anchor: .top)
                        .combined(with: .opacity)
                        .animation(.smooth(duration: 0.35)))
                    .zIndex(1)
            }
        }
        .padding(.horizontal, model.expanded ? corners.top + NotchLayoutMetrics.openContentPadding : 0)
        .padding(.bottom, model.expanded ? NotchLayoutMetrics.openContentPadding : 0)
        .frame(width: model.surfaceSize.width, height: model.surfaceSize.height, alignment: .top)
        .background(.black)
        .clipShape(NotchShape(topCornerRadius: corners.top, bottomCornerRadius: corners.bottom))
        .overlay(alignment: .top) {
            Rectangle()
                .fill(.black)
                .frame(height: 1)
                .padding(.horizontal, corners.top)
                .allowsHitTesting(false)
        }
        .shadow(color: model.expanded || model.hovering ? .black.opacity(0.7) : .clear, radius: 6)
        .contentShape(Rectangle())
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .compositingGroup()
        .tint(tint)
        .foregroundStyle(.white)
        .environment(\.colorScheme, .dark)
    }

    @ViewBuilder
    private var compactContent: some View {
        if let activity = model.powerActivity, let battery = system.battery {
            HStack(spacing: 0) {
                Button {
                    model.setExpanded(true)
                } label: {
                    HStack(spacing: 0) {
                        Text(activity.title)
                            .font(.subheadline)
                            .foregroundStyle(.white)
                            .lineLimit(1)
                        Rectangle()
                            .fill(.black)
                            .frame(width: NotchCompactMetrics.batteryMiddleWidth(hardwareWidth: model.hardwareNotchWidth))
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                batteryButton(battery)
                    .frame(width: NotchCompactMetrics.batteryReadoutWidth, alignment: .trailing)
            }
            .padding(.horizontal, NotchCompactMetrics.edgePadding)
        } else if let hud = system.hud {
            NotchInlineHUD(hud: hud, hovering: model.hovering, closedHeight: model.closedHeight,
                           middleWidth: NotchCompactMetrics.hudMiddleWidth(hardwareWidth: model.hardwareNotchWidth),
                           expand: { model.setExpanded(true) }, adjust: { adjustHUD(hud.kind, value: $0) })
                .padding(.horizontal, NotchCompactMetrics.edgePadding)
                .transition(.opacity)
        } else {
            Button {
                model.setExpanded(true)
            } label: {
                compactMediaOrIdle
                    .padding(.horizontal, NotchCompactMetrics.edgePadding)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("展开RoyTools刘海")
        }
    }

    private var showsCompactMusic: Bool {
        model.compactMediaVisible && model.media.hasTrack
    }

    @ViewBuilder
    private var compactMediaOrIdle: some View {
        if showsCompactMusic {
            GeometryReader { geometry in
                let side = NotchCompactMetrics.mediaSide(height: geometry.size.height)
                HStack(spacing: NotchCompactMetrics.mediaSpacing) {
                    compactArtwork(size: side)
                    Rectangle()
                        .fill(.black)
                        .frame(width: NotchCompactMetrics.mediaMiddleWidth(hardwareWidth: model.hardwareNotchWidth))
                    playingIndicator
                        .frame(width: side, height: side)
                }
                .frame(width: geometry.size.width, height: geometry.size.height)
            }
        } else {
            Color.clear
        }
    }

    private func compactArtwork(size: CGFloat) -> some View {
        ZStack {
            if let picture = model.artwork?.image {
                Image(nsImage: picture).resizable().scaledToFill()
                    .contentTransition(.opacity)
            } else {
                RoundedRectangle(cornerRadius: 4).fill(.white.opacity(0.1))
                Image(systemName: "music.note")
                    .font(.system(size: size * 0.38))
                    .foregroundStyle(.secondary)
            }
        }
        .clipShape(.rect(cornerRadius: 4))
        .matchedGeometryEffect(id: "albumArt", in: albumArtNamespace)
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private var playingIndicator: some View {
        Rectangle()
            .fill((model.artwork?.accent.map(Color.init(nsColor:)) ?? .white).gradient)
            .frame(width: 16, height: 12)
            .mask { NotchCompactSpectrum(playing: model.media.isPlaying && !reduceMotion) }
            .accessibilityHidden(true)
    }

    private var headerRow: some View {
        HStack(spacing: 0) {
            Spacer(minLength: 0)
                .frame(maxWidth: .infinity, alignment: .leading)
            Rectangle()
                .fill(model.safeTop > 0 ? .black : .clear)
                .frame(width: model.hardwareNotchWidth > 0 ? model.hardwareNotchWidth + 4 : NotchLayoutMetrics.closedSize.width)
                .mask { NotchShape() }
                .accessibilityHidden(true)
            expandedHeader
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }

    private var expandedPlayer: some View {
        MusicPlayerView(media: model.media, artwork: model.artwork, sourceIcon: model.sourceIcon,
                        albumArtNamespace: albumArtNamespace, onCommand: model.command)
    }

    private var expandedHeader: some View {
        HStack(spacing: 4) {
            if let hud = system.hud {
                NotchOpenHUD(hud: hud, adjust: { adjustHUD(hud.kind, value: $0) })
                    .foregroundStyle(.gray)
                    .onAppear {
                        if model.showingBatteryDetails {
                            model.showingBatteryDetails = false
                            model.batteryDetailsDismissed()
                        }
                    }
                    .transition(reduceMotion ? .identity : .scale(scale: 0.8).combined(with: .opacity))
            } else if let battery = system.battery {
                batteryButton(battery)
            }
        }
        .font(.system(.headline, design: .rounded))
    }

    private func batteryButton(_ battery: NotchBattery) -> some View {
        BoringBatteryView(isCharging: battery.charging, isInLowPowerMode: battery.lowPowerMode,
                          isPluggedIn: battery.pluggedIn, levelBattery: Float(battery.percent),
                          maxCapacity: battery.maxCapacityPercent, timeToFullCharge: battery.minutesToFull ?? 0,
                          showPopupMenu: $model.showingBatteryDetails)
            .accessibilityLabel("电池状态")
            .accessibilityValue("\(battery.percent)%")
            .onChange(of: model.showingBatteryDetails) { _, visible in
                if !visible { model.batteryDetailsDismissed() }
            }
    }

    private func adjustHUD(_ kind: NotchHUD.Kind, value: Double) {
        switch kind {
        case .volume: system.setVolume(value)
        case .displayBrightness: system.setDisplayBrightness(value)
        case .keyboardBrightness: system.setKeyboardBrightness(value)
        }
    }

    private func artwork(size: CGFloat) -> some View {
        ZStack {
            RoundedRectangle(cornerRadius: size / 6).fill(.white.opacity(0.1))
            if let picture = model.artwork?.image {
                Image(nsImage: picture).resizable().scaledToFill()
            } else {
                Image(systemName: "music.note").font(.system(size: size * 0.38)).foregroundStyle(.secondary)
            }
        }
        .frame(width: size, height: size)
        .clipShape(.rect(cornerRadius: size / 6))
        .accessibilityHidden(true)
    }

}

private final class NotchWindow: NSPanel {
    override var canBecomeMain: Bool { false }
    override var canBecomeKey: Bool { true }
}

private final class NotchHost: NSHostingView<NotchSurfaceView> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}
