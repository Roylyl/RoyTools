import AppKit
import Darwin

@_cdecl("roytools_install_mac_menu")
public func roytools_install_mac_menu() {
    if Thread.isMainThread {
        MainActor.assumeIsolated { MacMenuBar.install() }
    } else {
        DispatchQueue.main.async { MacMenuBar.install() }
    }
}

@MainActor
private final class MacMenuBar: NSObject {
    private static let namespace = "com.roylyl.tools.mac.menu"
    private static let actions = Notification.Name(namespace + ".action")
    private static let state = Notification.Name(namespace + ".state")
    private static let transport = Notification.Name(namespace + ".activeProxyTransport")
    private static let show = Notification.Name(namespace + ".show")
    private static let background = Notification.Name(namespace + ".background")
    private static let terminate = Notification.Name(namespace + ".terminate")
    private static var installed: MacMenuBar?

    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let proxyItem = NSMenuItem(title: "启动代理", action: #selector(toggleProxy), keyEquivalent: "")
    private let playbackItem = NSMenuItem(title: "播放", action: #selector(togglePlayback), keyEquivalent: "")
    private var observers: [NSObjectProtocol] = []
    private var wordmark: NSImage?
    private weak var primaryWindow: NSWindow?
    private weak var centeredTitle: NSTextField?
    private weak var titleCloseButton: NSButton?
    private var waitingForExplicitOpen = MacLoginLaunch.isSilent
    private let hiddenWindows = NSMapTable<NSWindow, NSNumber>.weakToStrongObjects()

    static func install() {
        guard installed == nil else { return }
        installed = MacMenuBar()
        MacNotchProcess.shared.start(silentLogin: MacLoginLaunch.isSilent)
    }

    private override init() {
        super.init()
        let app = NSApplication.shared
        app.setActivationPolicy(waitingForExplicitOpen ? .accessory : .regular)
        installApplicationEventHandlers()
        observe(NSApplication.didFinishLaunchingNotification) { [weak self] _ in
            self?.installApplicationEventHandlers()
        }
        // Catch the first restored Catalyst window on a silent launch. Once it exists,
        // window notifications handle it without enumerating windows during menu tracking.
        if waitingForExplicitOpen {
            observe(NSApplication.willUpdateNotification) { [weak self] _ in
                guard let self, self.waitingForExplicitOpen, self.primaryWindow == nil else { return }
                for window in NSApp.windows { self.hideBackgroundWindow(window) }
            }
        }
        for event in [NSWindow.didChangeScreenNotification, NSWindow.didResizeNotification, NSWindow.didUpdateNotification] {
            observe(event) { [weak self] note in self?.hideBackgroundWindow(note.object as? NSWindow) }
        }
        if !waitingForExplicitOpen { app.activate() }
        if let button = statusItem.button {
            if let path = Bundle.main.builtInPlugInsURL?
                .appending(path: "RoyToolsMenuBar.bundle/Contents/Resources/MenuWordmark.svg"),
               let wordmark = NSImage(contentsOf: path) {
                wordmark.size = NSSize(width: 22, height: 22 * 223 / 260)
                wordmark.isTemplate = false
                self.wordmark = wordmark
            }
            displayWordmark(transport: nil)
            button.toolTip = "RoyTools"
            button.setAccessibilityLabel("RoyTools")
        }

        let menu = NSMenu(title: "RoyTools")
        menu.autoenablesItems = false
        proxyItem.isEnabled = false
        for item in [
            proxyItem,
            playbackItem,
            NSMenuItem(title: "打开收藏歌单", action: #selector(openFavorites), keyEquivalent: ""),
            NSMenuItem(title: "显示RoyTools", action: #selector(requestShowApplication), keyEquivalent: ""),
            NSMenuItem(title: "退出RoyTools", action: #selector(requestQuit), keyEquivalent: "")
        ] {
            item.target = self
            menu.addItem(item)
        }
        statusItem.menu = menu

        observe(Self.state) { [weak self] notification in
            let proxyOn = notification.userInfo?["proxyOn"] as? Bool ?? false
            let busy = notification.userInfo?["proxyBusy"] as? Bool ?? false
            let canProxy = notification.userInfo?["canProxy"] as? Bool ?? false
            let playing = notification.userInfo?["playing"] as? Bool ?? false
            self?.proxyItem.title = proxyOn ? "关闭代理" : "启动代理"
            self?.proxyItem.isEnabled = !busy && (proxyOn || canProxy)
            self?.playbackItem.title = playing ? "暂停" : "播放"
        }
        observe(Self.transport) { [weak self] note in
            self?.displayWordmark(transport: note.userInfo?["transport"] as? String)
        }
        observe(Self.show) { [weak self] _ in self?.requestShowApplication() }
        observe(Self.background) { [weak self] _ in self?.enterMenuBarMode() }
        observe(Self.terminate) { _ in
            // The Catalyst host has already saved playback and restored proxy settings.
            // AppKit can block its main run loop while terminating a Catalyst process.
            DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(350)) {
                Darwin._exit(EXIT_SUCCESS)
            }
            NSApp.terminate(nil)
        }
        observe(NSWindow.didBecomeMainNotification) { [weak self] notification in
            self?.installCloseButton(on: notification.object as? NSWindow)
        }
        observe(NSWindow.didBecomeKeyNotification) { [weak self] notification in
            self?.installCloseButton(on: notification.object as? NSWindow)
        }
        installCloseButton(on: NSApp.mainWindow)
    }

    private func displayWordmark(transport: String?) {
        let color: NSColor
        switch transport {
        case "system": color = .systemYellow
        case "tun": color = .systemRed
        default: color = .white
        }
        guard let button = statusItem.button else { return }
        guard let wordmark else {
            button.attributedTitle = NSAttributedString(string: "RoyTools", attributes: [.foregroundColor: color])
            return
        }
        button.image = Self.tintedWordmark(wordmark, color: color)
    }

    static func tintedWordmark(_ wordmark: NSImage, color: NSColor) -> NSImage {
        if color == .white { return wordmark }
        return NSImage(size: wordmark.size, flipped: false) { rect in
            wordmark.draw(in: rect)
            color.setFill()
            rect.fill(using: .sourceAtop)
            return true
        }
    }

    private func observe(_ name: Notification.Name, handle: @escaping @MainActor (Notification) -> Void) {
        observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { notification in
            MainActor.assumeIsolated { handle(notification) }
        })
    }

    private func isPrimaryWindow(_ window: NSWindow) -> Bool {
        window.level == .normal && window.canBecomeMain && window.parent == nil && !window.isSheet
            && !(window is NSPanel) && window.styleMask.contains([.titled, .closable])
    }

    private func hideBackgroundWindow(_ window: NSWindow?) {
        guard waitingForExplicitOpen, let window,
              window === primaryWindow || isPrimaryWindow(window) else { return }
        if hiddenWindows.object(forKey: window) == nil {
            hiddenWindows.setObject(NSNumber(value: window.animationBehavior.rawValue), forKey: window)
            window.animationBehavior = .none
        }
        if primaryWindow == nil { primaryWindow = window }
        if window.alphaValue != 0 { window.alphaValue = 0 }
        if window.isVisible { window.orderOut(nil) }
    }

    private func installApplicationEventHandlers() {
        let manager = NSAppleEventManager.shared()
        manager.setEventHandler(
            self, andSelector: #selector(handleQuit(_:withReplyEvent:)),
            forEventClass: AEEventClass(kCoreEventClass), andEventID: AEEventID(kAEQuitApplication)
        )
        // Finder sends a reopen Apple event even when a menu-bar-only app has no Dock icon.
        manager.setEventHandler(
            self, andSelector: #selector(handleReopen(_:withReplyEvent:)),
            forEventClass: AEEventClass(kCoreEventClass), andEventID: AEEventID(kAEReopenApplication)
        )
    }

    @objc private func handleQuit(_ event: NSAppleEventDescriptor, withReplyEvent reply: NSAppleEventDescriptor) {
        switch event.paramDescriptor(forKeyword: AEKeyword(kAEQuitReason))?.enumCodeValue {
        case OSType(kAEQuitAll), OSType(kAEShutDown), OSType(kAERestart), OSType(kAEReallyLogOut):
            NSApp.terminate(nil)
        default:
            enterMenuBarMode()
            reply.setParam(NSAppleEventDescriptor(int32: Int32(userCanceledErr)), forKeyword: AEKeyword(keyErrorNumber))
        }
    }

    @objc private func enterMenuBarMode() {
        guard !waitingForExplicitOpen else { return }
        waitingForExplicitOpen = true
        for window in NSApp.windows { hideBackgroundWindow(window) }
        NSApp.setActivationPolicy(.accessory)
    }

    @objc private func handleReopen(_ event: NSAppleEventDescriptor, withReplyEvent reply: NSAppleEventDescriptor) {
        showApplication()
    }

    private func installCloseButton(on candidate: NSWindow?) {
        hideBackgroundWindow(candidate)
        if let window = primaryWindow,
           NSApp.windows.contains(where: { $0 === window }) {
            setCenteredTitle(on: window)
            setCloseAction(on: window)
            return
        }
        let window = ([NSApp.mainWindow, candidate].compactMap { $0 } + NSApp.windows).first(where: isPrimaryWindow)
        guard let window else { return }
        primaryWindow = window
        setCenteredTitle(on: window)
        setCloseAction(on: window)
    }

    private func setCenteredTitle(on window: NSWindow) {
        guard let close = window.standardWindowButton(.closeButton), var frame = close.superview else { return }
        while let parent = frame.superview { frame = parent }
        defer { if window.titleVisibility != .hidden { window.titleVisibility = .hidden } }
        guard centeredTitle?.superview !== frame || titleCloseButton !== close else { return }
        centeredTitle?.removeFromSuperview()
        let title = WindowTitle(labelWithString: "RoyTools")
        title.font = .systemFont(ofSize: NSFont.systemFontSize, weight: .semibold)
        title.translatesAutoresizingMaskIntoConstraints = false
        title.setAccessibilityElement(false)
        frame.addSubview(title, positioned: .above, relativeTo: nil)
        NSLayoutConstraint.activate([
            title.centerXAnchor.constraint(equalTo: frame.centerXAnchor),
            title.centerYAnchor.constraint(equalTo: close.centerYAnchor)
        ])
        centeredTitle = title
        titleCloseButton = close
    }

    private final class WindowTitle: NSTextField {
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }

    private func setCloseAction(on window: NSWindow) {
        guard let button = window.standardWindowButton(.closeButton) else { return }
        button.target = self
        button.action = #selector(hidePrimaryWindow)
    }

    @objc private func hidePrimaryWindow() {
        if let window = primaryWindow,
           UserDefaults(suiteName: "com.apple.dock")?.bool(forKey: "minimize-to-application") == true,
           window.styleMask.contains(.miniaturizable),
           !window.styleMask.contains(.fullScreen) {
            window.miniaturize(nil)
        } else {
            NSApp.hide(nil)
        }
    }

    @objc private func requestShowApplication() {
        showApplication()
        // Menu tracking can temporarily make us active even when the window is on another Space.
        // Ask Launch Services to bring it forward after the menu action returns.
        DispatchQueue.main.async { [weak self] in
            guard let self, !self.waitingForExplicitOpen else { return }
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.createsNewApplicationInstance = false
            configuration.addsToRecentItems = false
            NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: configuration) { _, _ in }
        }
    }

    private func showApplication() {
        if waitingForExplicitOpen {
            waitingForExplicitOpen = false
            NSApp.setActivationPolicy(.regular)
            for case let window as NSWindow in hiddenWindows.keyEnumerator() {
                if let saved = hiddenWindows.object(forKey: window)?.intValue,
                   let behavior = NSWindow.AnimationBehavior(rawValue: saved) { window.animationBehavior = behavior }
                window.alphaValue = 1
            }
            hiddenWindows.removeAllObjects()
        }
        if NSApp.isHidden { NSApp.unhide(nil) }
        installCloseButton(on: NSApp.mainWindow)
        if let window = primaryWindow {
            if window.isMiniaturized { window.deminiaturize(nil) }
            window.makeKeyAndOrderFront(nil)
        }
        NSApp.activate()
    }

    private func post(_ action: String) {
        NotificationCenter.default.post(name: Self.actions, object: nil, userInfo: ["action": action])
    }

    @objc private func toggleProxy() { post("toggleProxy") }
    @objc private func togglePlayback() { post("togglePlayback") }
    @objc private func openFavorites() {
        requestShowApplication()
        post("favorites")
    }
    @objc private func requestQuit() { post("quit") }
}
