import Darwin
import Foundation
import OSLog
import ServiceManagement

@MainActor
enum MacMenuBridge {
    static let action = Notification.Name("com.roylyl.tools.mac.menu.action")
    private static let prefix = "com.roylyl.tools.mac.menu."
    private static let logger = Logger(subsystem: "com.roylyl.tools.mac", category: "MenuBridge")
    private static var library: UnsafeMutableRawPointer?
    private static var loadFailureReported = false

    static var isSilentLoginLaunch: Bool { MacLoginLaunch.isSilent }

    private static var loginItem: SMAppService { .loginItem(identifier: MacLoginLaunch.helperIdentifier) }
    static var loginItemStatus: SMAppService.Status { loginItem.status }

    static func setLoginItemEnabled(_ enabled: Bool) async throws {
        let item = loginItem
        switch (enabled, item.status) {
        case (true, .enabled), (true, .requiresApproval), (false, .notRegistered), (false, .notFound):
            return
        default:
            if enabled {
                do { try item.register() }
                catch {
                    guard item.status != .enabled, item.status != .requiresApproval else { return }
                    throw error
                }
            } else {
                try await item.unregister()
            }
        }
    }

    struct State: Equatable {
        var proxyOn = false
        var proxyBusy = false
        var canProxy = false
        var playing = false
    }

    static func install() {
        guard library == nil,
              let plugins = Bundle.main.builtInPlugInsURL else { return }
        let executable = plugins.appending(path: "RoyToolsMenuBar.bundle/Contents/MacOS/RoyToolsMenuBar")
        guard let handle = dlopen(executable.path, RTLD_NOW | RTLD_LOCAL) else {
            reportLoadFailure()
            return
        }
        guard let entry = dlsym(handle, "roytools_install_mac_menu") else {
            reportLoadFailure()
            dlclose(handle)
            return
        }
        library = handle
        typealias Install = @convention(c) () -> Void
        unsafeBitCast(entry, to: Install.self)()
    }

    private static func reportLoadFailure() {
        guard !loadFailureReported else { return }
        loadFailureReported = true
        let reason = dlerror().map { String(cString: $0) } ?? "Unknown dynamic loader error"
        logger.error("Mac menu bridge failed to load. \(reason, privacy: .private)")
        RoyToolsDiagnosticLog.record(.app, "读取Mac菜单组件", level: .error, outcome: .failed)
    }

    #if ROYTOOLS_MAC_PROXY
    static func publishActiveProxy(_ transport: MacProxyTransport?) {
        NotificationCenter.default.post(name: Notification.Name(prefix + "activeProxyTransport"), object: nil,
                                          userInfo: transport.map { ["transport": $0.rawValue] })
    }
    #endif

    static func publish(_ state: State) {
        NotificationCenter.default.post(name: Notification.Name(prefix + "state"), object: nil, userInfo: [
            "proxyOn": state.proxyOn,
            "proxyBusy": state.proxyBusy,
            "canProxy": state.canProxy,
            "playing": state.playing,
        ])
    }

    static func symbol(_ name: String) -> UnsafeMutableRawPointer? {
        install()
        guard let library else { return nil }
        return dlsym(library, name)
    }

    static func show() {
        NotificationCenter.default.post(name: Notification.Name(prefix + "show"), object: nil)
    }

    static func background() {
        NotificationCenter.default.post(name: Notification.Name(prefix + "background"), object: nil)
    }

    static func terminate() {
        NotificationCenter.default.post(name: Notification.Name(prefix + "terminate"), object: nil)
    }
}
