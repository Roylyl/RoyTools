#if ROYTOOLS_MAC_PROXY
import Foundation
import Observation
import Network

@MainActor
@Observable
final class MacProxyService: MacProxyHandoff {
    private struct Reply: Decodable {
        let id: Int
        let reply: RoyToolsTunnelReply
    }

    @MainActor
    private final class RunningProcess {
        let child: MacProxyProcess
        var received: Set<String> = []
        var tunnelInterface: String?
        var replies: [Int: RoyToolsTunnelReply] = [:]
        var pending: Set<Int> = []
        var finished = false
        var onExit: ((RunningProcess) -> Void)?

        init(_ child: MacProxyProcess) {
            self.child = child
            Task {
                for await line in child.lines() {
                    if line.hasPrefix("ROYTOOLS_TUN_INTERFACE=") {
                        tunnelInterface = String(line.dropFirst("ROYTOOLS_TUN_INTERFACE=".count))
                    } else if line.hasPrefix("ROYTOOLS_") {
                        received.insert(line)
                    } else if let decoded = try? JSONDecoder().decode(Reply.self, from: Data(line.utf8)),
                              pending.contains(decoded.id) {
                        replies[decoded.id] = decoded.reply
                    }
                }
                await Task.detached { child.waitForExit() }.value
                finished = true
                onExit?(self)
            }
        }
    }

    private let port = 17897
    @ObservationIgnored private var requestID = 0
    @ObservationIgnored private var core: RunningProcess?
    @ObservationIgnored private var bridge: RunningProcess?
    @ObservationIgnored private var lease: MacTUNConnection?
    @ObservationIgnored private var leaseID: UUID?
    @ObservationIgnored private var configuration: RoyToolsTunnelConfiguration?
    @ObservationIgnored private var activity: NSObjectProtocol?
    @ObservationIgnored private var pathMonitor: NWPathMonitor?
    @ObservationIgnored private var pathRefresh: Task<Void, Never>?
    @ObservationIgnored var onUnexpectedExit: (() -> Void)?
    @ObservationIgnored private var activeTransport: MacProxyTransport? {
        didSet {
            if activeTransport != oldValue { MacMenuBridge.publishActiveProxy(activeTransport) }
        }
    }
    private(set) var offline = false
    private var rootRecoveryPending = false
    private let manager = FileManager.default
    let authorization = MacProxyAuthorization.shared

    private var home: URL { URL.applicationSupportDirectory.appending(path: "RoyToolsMacProxy", directoryHint: .isDirectory) }
    private var stateFile: URL { home.appending(path: "system-proxy.json") }
    private var legacyRecoveryPending: Bool { manager.fileExists(atPath: stateFile.path) }
    var hasRecovery: Bool { legacyRecoveryPending || rootRecoveryPending }
    var isRunning: Bool { core?.finished == false }
    var isAttached: Bool {
        isRunning && lease != nil && activeTransport != nil &&
            (activeTransport != .tun || bridge?.finished == false)
    }

    func prepareForStart(allowUserInteraction: Bool) async throws {
        guard !authorization.isRepairing else { throw VPNError.transition }
        if allowUserInteraction {
            try await authorization.authorize()
        } else if !authorization.isAuthorized {
            throw VPNError.providerRejected("请先在RoyTools设置中授权代理后台服务。")
        }
        let health = await MacTUNConnection.checkService()
        if let problem = health.problem { throw VPNError.providerRejected(problem) }
        if legacyRecoveryPending {
            guard allowUserInteraction else {
                throw VPNError.providerRejected("请在代理页恢复上次的系统代理设置，再开启代理。")
            }
            try await restoreLegacy()
        }
    }

    func start(_ config: RoyToolsTunnelConfiguration, transport: MacProxyTransport) async throws -> RoyToolsTunnelReply {
        guard configuration == nil else { throw VPNError.transition }
        configuration = config
        do {
            let reply = try await recover(transport: transport)
            // Keep the counter timer and service pipe responsive while the window is hidden.
            activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep,
                                                              reason: "RoyTools代理转发与流量统计")
            observeNetwork()
            return reply
        } catch {
            // The service owns its recovery snapshot. Never block another start
            // on a second settings restore when the original acquisition failed.
            try? await endSession()
            throw error
        }
    }

    private func startCore(_ config: RoyToolsTunnelConfiguration) async throws {
        try manager.createDirectory(at: home, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try prepareGeoData()
        let input = home.appending(path: "active-config.json")
        try JSONEncoder().encode(config).write(to: input, options: .atomic)
        defer { try? manager.removeItem(at: input) }
        try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: input.path)
        let process = try launch("RoyToolsMacCore", ["-config", input.path, "-data-dir", home.path, "-port", String(port), "-parent-pipe"])
        core = process
        do {
            try await waitFor("ROYTOOLS_PROXY_PORT=\(port)", from: process, timeout: 50,
                              message: "本机Mihomo启动失败，请检查配置或端口。")
        } catch {
            process.child.stop()
            throw error
        }
        process.onExit = { [weak self] ended in
            guard let self, self.core === ended else { return }
            self.handoffNeedsRecovery()
        }
    }

    // Ordinary path changes never come here. Only replace a process that actually exited.
    func recover(transport: MacProxyTransport) async throws -> RoyToolsTunnelReply {
        guard let configuration else { throw VPNError.sessionUnavailable }
        if !isRunning { try await startCore(configuration) }
        let reply = try await request("status", timeout: 5)
        let id = UUID()
        let connection = try MacTUNConnection { [weak self] in
            Task { @MainActor in
                guard let self, self.leaseID == id else { return }
                self.handoffNeedsRecovery()
            }
        }
        lease = connection
        leaseID = id
        do {
            switch transport {
            case .system:
                try await setSystemProxy(true)
                // An interrupted TUN may have left the live core bound to the old uplink.
                _ = try await request("releaseTun", timeout: 5)
            case .tun:
                try await attachTunnel()
            }
            guard isRunning, leaseID == id, transport != .tun || bridge?.finished == false else {
                throw VPNError.sessionUnavailable
            }
            activeTransport = transport
            return reply
        } catch {
            invalidateLease()
            await refreshRecoveryState()
            throw error
        }
    }

    func switchTransport(to target: MacProxyTransport) async throws {
        guard let current = activeTransport, let id = leaseID, isRunning else { throw VPNError.sessionUnavailable }
        guard target != current else { return }
        try await handoff(to: target)
        guard isRunning, leaseID == id, target != .tun || bridge?.finished == false else {
            handoffNeedsRecovery()
            throw VPNError.sessionUnavailable
        }
        activeTransport = target
    }

    func setSystemProxy(_ enabled: Bool) async throws {
        guard let lease else { throw VPNError.sessionUnavailable }
        try await lease.setSystemProxy(enabled)
        rootRecoveryPending = false
    }

    func attachTunnel() async throws {
        guard let lease, bridge == nil else { throw VPNError.sessionUnavailable }
        do {
            _ = try await request("prepareTun", timeout: 8)
            let process = try await RunningProcess(lease.openTunnel())
            bridge = process
            try await waitFor("ROYTOOLS_TUN=on", from: process, timeout: 20,
                              message: "TUN启动失败，请检查网络连接。")
            guard let interface = process.tunnelInterface else {
                throw VPNError.providerRejected("Mihomo TUN未返回有效的虚拟网卡。")
            }
            try await lease.configureDNS(interface)
            guard !process.finished, self.lease === lease, isRunning else { throw VPNError.sessionUnavailable }
            process.onExit = { [weak self] ended in
                guard let self, self.bridge === ended else { return }
                self.handoffNeedsRecovery()
            }
        } catch {
            do { try await detachTunnel() }
            catch { handoffNeedsRecovery() }
            throw error
        }
    }

    func detachTunnel() async throws {
        guard let lease else { throw VPNError.sessionUnavailable }
        if let process = bridge {
            let handler = process.onExit
            process.onExit = nil
            do {
                try await lease.stopTunnel()
            } catch {
                process.onExit = handler
                if process.finished { handoffNeedsRecovery() }
                throw error
            }
            process.child.stop()
            bridge = nil
        }
        // Keep egress pinned until the helper confirms that the virtual routes are gone.
        do { _ = try await request("releaseTun", timeout: 8) }
        catch {
            handoffNeedsRecovery()
            throw error
        }
    }

    func handoffNeedsRecovery() {
        invalidateLease()
        if configuration != nil { onUnexpectedExit?() }
    }

    private func invalidateLease() {
        leaseID = nil
        bridge?.onExit = nil
        bridge?.child.stop()
        bridge = nil
        lease?.invalidate()
        lease = nil
        activeTransport = nil
    }

    private func observeNetwork() {
        let monitor = NWPathMonitor()
        pathMonitor = monitor
        monitor.pathUpdateHandler = { [weak self, weak monitor] path in
            Task { @MainActor in
                guard let self, let monitor, self.pathMonitor === monitor else { return }
                self.offline = path.status != .satisfied
                self.pathRefresh?.cancel()
                self.pathRefresh = Task { @MainActor [weak self] in
                    do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
                    guard let self, self.isRunning else { return }
                    _ = try? await self.request("networkChanged", timeout: 5)
                }
            }
        }
        monitor.start(queue: DispatchQueue(label: "com.roylyl.tools.mac.uplink"))
    }

    func stop() async throws {
        do {
            if lease != nil {
                if activeTransport == .system { try await setSystemProxy(false) }
                if bridge != nil { try await detachTunnel() }
            } else if hasRecovery {
                try await restore()
            }
        } catch {
            // If the lease is still intact the user can retry the failed stop.
            // Once it is gone a live child alone cannot forward system traffic.
            if !isAttached {
                try? await endSession()
                await refreshRecoveryState()
            }
            throw error
        }
        try await endSession()
    }

    private func endSession() async throws {
        configuration = nil
        pathMonitor?.cancel()
        pathMonitor = nil
        pathRefresh?.cancel()
        pathRefresh = nil
        offline = false
        if let activity { ProcessInfo.processInfo.endActivity(activity) }
        activity = nil
        invalidateLease()
        core?.onExit = nil
        core?.child.stop()
        let end = Date().addingTimeInterval(10)
        while let core, !core.finished, Date() < end {
            try await Task.sleep(for: .milliseconds(50))
        }
        guard !isRunning else { throw VPNError.providerRejected("本机代理核心仍在退出，请稍后重试。") }
        core = nil
    }

    func refreshRecoveryState() async {
        guard authorization.isAuthorized else { return }
        if case let .ready(needsRecovery) = await MacTUNConnection.checkService() {
            rootRecoveryPending = needsRecovery
        }
    }

    func restore() async throws {
        if legacyRecoveryPending { try await restoreLegacy() }
        guard rootRecoveryPending else { return }
        try await authorization.authorize()
        let connection = try MacTUNConnection()
        defer { connection.invalidate() }
        try await connection.setSystemProxy(false)
        rootRecoveryPending = false
    }

    private func restoreLegacy() async throws {
        let process = try launch("RoyToolsMacSystemProxy", ["--restore", "--state", stateFile.path])
        defer { process.child.stop() }
        try await waitFor("ROYTOOLS_SYSTEM_PROXY=off", from: process, timeout: 120, message: "无法恢复系统代理，请允许macOS授权。")
    }

    func reload(_ configuration: RoyToolsTunnelConfiguration) async throws -> RoyToolsTunnelReply {
        let reply = try await request("reload", payload: JSONEncoder().encode(configuration), timeout: 90)
        self.configuration = configuration
        return reply
    }

    func request(_ kind: String, payload: Data? = nil, timeout: TimeInterval) async throws -> RoyToolsTunnelReply {
        guard let core, !core.finished else { throw VPNError.sessionUnavailable }
        requestID += 1
        let id = requestID
        var command: [String: Any] = ["id": id, "kind": kind]
        if let payload { command["payload"] = try JSONSerialization.jsonObject(with: payload) }
        core.pending.insert(id)
        defer {
            core.pending.remove(id)
            core.replies.removeValue(forKey: id)
        }
        var data = try JSONSerialization.data(withJSONObject: command)
        data.append(0x0a)
        try await core.child.send(data)
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if let reply = core.replies[id] {
                guard reply.ok else { throw VPNError.providerRejected(reply.message) }
                return reply
            }
            guard !core.finished else { throw VPNError.sessionUnavailable }
            try await Task.sleep(for: .milliseconds(25))
        }
        throw VPNError.messageTimeout
    }

    private func launch(_ name: String, _ arguments: [String]) throws -> RunningProcess {
        let path = Bundle.main.bundleURL.appending(path: "Contents/Helpers/\(name)")
        return try RunningProcess(MacProxyProcess(executable: path, arguments: arguments))
    }

    private func waitFor(_ marker: String, from process: RunningProcess, timeout: TimeInterval, message: String) async throws {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if process.received.contains(marker) { return }
            if process.finished { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        throw VPNError.providerRejected(message)
    }

    private func prepareGeoData() throws {
        guard let resources = Bundle.main.resourceURL?.appending(path: "GeoData", directoryHint: .isDirectory) else { return }
        for name in ["geoip.metadb", "geoip.dat", "geosite.dat", "ASN.mmdb"] {
            let source = resources.appending(path: name)
            let destination = home.appending(path: name)
            if manager.fileExists(atPath: source.path), !manager.fileExists(atPath: destination.path) {
                try manager.copyItem(at: source, to: destination)
            }
        }
    }
}
#endif
