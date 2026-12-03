#if ROYTOOLS_MAC_PROXY
import Foundation
import Observation
import ServiceManagement

@MainActor
@Observable
final class MacProxyAuthorization {
    static let shared = MacProxyAuthorization()
    private static let daemonPlist = "com.roylyl.tools.mac.tun.plist"
    private let service = SMAppService.daemon(plistName: daemonPlist)
    private var pending: Task<Void, Error>?
    private(set) var showsPrompt = false
    private(set) var isRepairing = false

    var isWaiting: Bool { pending != nil }
    var status: SMAppService.Status { service.status }
    var isAuthorized: Bool { status == .enabled }
    var isInstalled: Bool {
        let contents = Bundle.main.bundleURL.appending(path: "Contents", directoryHint: .isDirectory)
        let plist = contents.appending(path: "Library/LaunchDaemons/\(Self.daemonPlist)")
        let helper = contents.appending(path: "Helpers/RoyToolsMacTUN")
        return FileManager.default.isReadableFile(atPath: plist.path) && FileManager.default.isExecutableFile(atPath: helper.path)
    }

    func openSettings(alwaysOpen: Bool = false) throws {
        guard !isRepairing else { throw VPNError.transition }
        do {
            let status = try registeredStatus()
            dismissPrompt()
            if alwaysOpen || status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
        } catch {
            cancel()
            throw error
        }
    }

    func dismissPrompt() { showsPrompt = false }

    func cancel() {
        dismissPrompt()
        pending?.cancel()
    }

    func authorize() async throws {
        guard !isRepairing else { throw VPNError.transition }
        if try registeredStatus() == .enabled { return }

        let clock = ContinuousClock()
        let deadline = clock.now + .seconds(180)
        let approval = Task { [service] in
            while clock.now < deadline {
                try Task.checkCancellation()
                switch service.status {
                case .enabled:
                    return
                case .notRegistered, .requiresApproval:
                    try await Task.sleep(for: .milliseconds(500))
                default:
                    throw VPNError.providerRejected("RoyTools后台服务已不可用，请重新开启代理。")
                }
            }
            throw VPNError.providerRejected("等待后台服务授权超时。再次开启代理可继续。")
        }
        pending = approval
        showsPrompt = true
        defer {
            pending = nil
            dismissPrompt()
        }
        try await withTaskCancellationHandler {
            try await approval.value
            try Task.checkCancellation()
            if approval.isCancelled { throw CancellationError() }
        } onCancel: {
            approval.cancel()
        }
    }

    // Called only after the user confirms repair in the host app. Reopening the
    // settings page, logging in and normal proxy toggles never unregister a job.
    func repair() async throws -> SMAppService.Status {
        guard !isRepairing, !isWaiting, !VPNController.shared.isEnabled, !VPNController.shared.busy,
              !VPNController.shared.isTransitioning else { throw VPNError.transition }
        guard isInstalled else { throw VPNError.providerRejected("当前安装缺少RoyTools后台服务组件。") }
        isRepairing = true
        defer { isRepairing = false }
        if service.status == .enabled {
            if case .ready = await MacTUNConnection.checkService() { return .enabled }
            try await MacProxyRepair.checkInactiveJob()
            guard service.status == .enabled, !VPNController.shared.busy,
                  !VPNController.shared.isEnabled, !VPNController.shared.isTransitioning else {
                throw VPNError.transition
            }
            try await service.unregister()
        }
        let registered = try registeredStatus()
        guard registered == .enabled else { return registered }
        var health = await MacTUNConnection.checkService()
        if health == .unreachable {
            try await Task.sleep(for: .milliseconds(750))
            health = await MacTUNConnection.checkService()
        }
        if let problem = health.problem { throw VPNError.providerRejected(problem) }
        return .enabled
    }

    private func registeredStatus() throws -> SMAppService.Status {
        let status = service.status
        switch status {
        case .enabled, .requiresApproval:
            return status
        case .notRegistered, .notFound:
            // Service Management can report .notFound before the first registration,
            // even when the installed bundle contains a valid daemon definition.
            guard isInstalled else {
                throw VPNError.providerRejected("RoyTools安装包缺少后台服务组件，请重新安装完整Mac版本。")
            }
            do {
                try service.register()
            } catch {
                let registered = service.status
                if registered == .enabled || registered == .requiresApproval { return registered }
                let failure = error as NSError
                throw VPNError.providerRejected("macOS无法注册RoyTools后台服务。\(failure.localizedDescription)（\(failure.domain) \(failure.code)）")
            }
            let registered = service.status
            if registered == .enabled || registered == .requiresApproval { return registered }
            throw VPNError.providerRejected("RoyTools已请求注册后台服务，macOS尚未确认。请稍后重试。")
        @unknown default:
            throw VPNError.providerRejected("macOS返回了无法识别的RoyTools后台服务状态。")
        }
    }
}
#endif
