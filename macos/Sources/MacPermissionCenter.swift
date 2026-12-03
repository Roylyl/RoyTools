import Foundation
import Observation
import ServiceManagement

@MainActor
@Observable
final class MacPermissionCenter {
    static let shared = MacPermissionCenter()

    enum ProxyApproval { case notRegistered, requiresApproval, checking, enabled, signatureMismatch, unreachable, unavailable }

    private(set) var accessibility: NotchPermissions.Accessibility = .unchecked
    private(set) var mediaKeys: NotchPermissions.MediaKeys = .checking
    private(set) var proxy: ProxyApproval = .unavailable

    #if ROYTOOLS_MAC_PROXY
    @ObservationIgnored private let proxyAuthorization = MacProxyAuthorization.shared
    @ObservationIgnored private var checkingService: Task<Void, Never>?
    @ObservationIgnored private var lastServiceCheck: ContinuousClock.Instant?
    #endif
    @ObservationIgnored private var permissionObserver: NSObjectProtocol?
    @ObservationIgnored private var awaitingReplySince: ContinuousClock.Instant?

    private init() {
        permissionObserver = NotificationCenter.default.addObserver(forName: NotchPermissions.changed, object: nil, queue: .main) { [weak self] notice in
            MainActor.assumeIsolated {
                guard let self, let fields = notice.userInfo,
                      let access = fields["accessibility"] as? String,
                      let keys = fields["mediaKeys"] as? String,
                      let accessibility = NotchPermissions.Accessibility(rawValue: access),
                      let mediaKeys = NotchPermissions.MediaKeys(rawValue: keys) else { return }
                self.awaitingReplySince = nil
                self.accessibility = accessibility
                self.mediaKeys = mediaKeys
            }
        }
    }

    func refresh() {
        refreshProxy()
        let now = ContinuousClock.now
        if let awaitingReplySince {
            if now - awaitingReplySince > .seconds(5) {
                accessibility = .unavailable
                mediaKeys = .unavailable
            }
        } else {
            awaitingReplySince = now
        }
        NotificationCenter.default.post(name: NotchPermissions.inspect, object: nil)
    }

    func requestAccessibility() {
        NotificationCenter.default.post(name: NotchPermissions.inspect, object: nil, userInfo: ["prompt": true])
    }

    func openAccessibilitySettings() {
        NotificationCenter.default.post(name: NotchPermissions.openSettings, object: nil)
    }

    func requestProxyApproval() throws {
        #if ROYTOOLS_MAC_PROXY
        defer { refreshProxy() }
        try proxyAuthorization.openSettings()
        #endif
    }

    func openProxySettings() {
        SMAppService.openSystemSettingsLoginItems()
    }

    #if ROYTOOLS_MAC_PROXY
    var repairingProxy: Bool { proxyAuthorization.isRepairing }

    func repairProxyService() async throws {
        checkingService?.cancel()
        checkingService = nil
        lastServiceCheck = nil
        proxy = .checking
        do {
            let status = try await proxyAuthorization.repair()
            if status == .enabled {
                proxy = .enabled
                lastServiceCheck = .now
            } else {
                refreshProxy()
            }
        } catch {
            refreshProxy()
            throw error
        }
    }
    #endif

    private func refreshProxy() {
        #if ROYTOOLS_MAC_PROXY
        guard !proxyAuthorization.isRepairing else { return }
        if proxyAuthorization.status != .enabled {
            checkingService?.cancel()
            checkingService = nil
            lastServiceCheck = nil
        }
        switch proxyAuthorization.status {
        case .enabled:
            guard checkingService == nil else { return }
            if let lastServiceCheck, lastServiceCheck.duration(to: .now) < .seconds(10) { return }
            if lastServiceCheck == nil { proxy = .checking }
            checkingService = Task {
                let health = await MacTUNConnection.checkService()
                guard !Task.isCancelled else { return }
                checkingService = nil
                lastServiceCheck = .now
                guard proxyAuthorization.status == .enabled else { refreshProxy(); return }
                switch health {
                case .ready: proxy = .enabled
                case .signatureMismatch: proxy = .signatureMismatch
                case .unreachable: proxy = .unreachable
                }
            }
        case .requiresApproval: proxy = .requiresApproval
        case .notRegistered, .notFound: proxy = proxyAuthorization.isInstalled ? .notRegistered : .unavailable
        @unknown default: proxy = .unavailable
        }
        #else
        proxy = .unavailable
        #endif
    }
}
