#if ROYTOOLS_MAC_PROXY
import Foundation
import Observation

@MainActor
@Observable
final class MacProxyService {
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
    @ObservationIgnored private var systemProxy: MacTUNConnection?
    @ObservationIgnored private var exitCleanup: Task<Void, Never>?
    @ObservationIgnored var onUnexpectedExit: (() -> Void)?
    @ObservationIgnored private var activeTransport: MacProxyTransport? {
        didSet {
            if activeTransport != oldValue { MacMenuBridge.publishActiveProxy(activeTransport) }
        }
    }
    private var rootRecoveryPending = false
    private let manager = FileManager.default
    let authorization = MacProxyAuthorization.shared

    private var home: URL { URL.applicationSupportDirectory.appending(path: "RoyToolsMacProxy", directoryHint: .isDirectory) }
    private var stateFile: URL { home.appending(path: "system-proxy.json") }
    private var legacyRecoveryPending: Bool { manager.fileExists(atPath: stateFile.path) }
    var hasRecovery: Bool { legacyRecoveryPending || rootRecoveryPending }
    var isRunning: Bool { core?.finished == false }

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

    func start(_ configuration: RoyToolsTunnelConfiguration, transport: MacProxyTransport) async throws -> RoyToolsTunnelReply {
        await exitCleanup?.value
        guard core?.finished != false else { throw VPNError.providerRejected("上一个代理会话仍在退出，请稍后重试。") }
        try manager.createDirectory(at: home, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let profile = try JSONEncoder().encode(configuration)
        let process: RunningProcess
        switch transport {
        case .system:
            try prepareGeoData()
            let input = home.appending(path: "active-config.json")
            try profile.write(to: input, options: .atomic)
            try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: input.path)
            defer { try? manager.removeItem(at: input) }
            process = try launch("RoyToolsMacCore", ["-config", input.path, "-data-dir", home.path, "-port", String(port), "-parent-pipe"])
            // The child reads the configuration before it reports readiness.
            core = process
            return try await finishStart(process, transport: transport)
        case .tun:
            process = try await RunningProcess(MacTUNClient.start(profile))
        }
        core = process
        return try await finishStart(process, transport: transport)
    }

    private func finishStart(_ process: RunningProcess, transport: MacProxyTransport) async throws -> RoyToolsTunnelReply {
        do {
            if transport == .tun {
                try await waitFor("ROYTOOLS_TUN=on", from: process, timeout: 50,
                                  message: "TUN启动失败，请检查网络连接和代理配置。")
            }
            try await waitFor("ROYTOOLS_PROXY_PORT=\(port)", from: process, timeout: 50, message: "本机Mihomo启动失败，请检查配置或端口。")
            let reply = try await request("status", timeout: 5)
            if transport == .tun {
                guard let interface = process.tunnelInterface else {
                    throw VPNError.providerRejected("Mihomo TUN未返回有效的虚拟网卡。")
                }
                try await process.child.configureTUNDNS(interface: interface)
            } else {
                let connection = try MacTUNConnection()
                systemProxy = connection
                try await connection.setSystemProxy(true)
            }
            rootRecoveryPending = false
            // The selected transport becomes effective only after its system settings have been applied.
            guard !process.finished else { throw VPNError.sessionUnavailable }
            activeTransport = transport
            process.onExit = { [weak self] ended in self?.coreDidExit(ended) }
            return reply
        } catch {
            // Keep recovery data if the system settings have already changed.
            systemProxy?.invalidate()
            systemProxy = nil
            process.child.stop()
            await refreshRecoveryState()
            throw error
        }
    }

    private func coreDidExit(_ process: RunningProcess) {
        guard core === process else { return }
        activeTransport = nil
        if let connection = systemProxy {
            systemProxy = nil
            // Release the system settings even while the UI is hidden and traffic polling is paused.
            exitCleanup = Task {
                do {
                    try await connection.setSystemProxy(false)
                    rootRecoveryPending = false
                } catch {
                    rootRecoveryPending = true
                }
                connection.invalidate()
                exitCleanup = nil
            }
        }
        onUnexpectedExit?()
    }

    func stop() async throws {
        await exitCleanup?.value
        if let systemProxy {
            self.systemProxy = nil
            do {
                try await systemProxy.setSystemProxy(false)
                rootRecoveryPending = false
            } catch {
                systemProxy.invalidate()
                rootRecoveryPending = true
                try await restore()
            }
            activeTransport = nil
            systemProxy.invalidate()
        } else if hasRecovery {
            try await restore()
        }
        core?.onExit = { [weak self] _ in self?.activeTransport = nil }
        core?.child.stop()
        let end = Date().addingTimeInterval(10)
        while let core, !core.finished, Date() < end {
            try await Task.sleep(for: .milliseconds(50))
        }
        guard core?.finished != false else {
            throw VPNError.providerRejected("本机代理核心仍在退出，请稍后重试。")
        }
        core = nil
        activeTransport = nil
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
        try await request("reload", payload: JSONEncoder().encode(configuration), timeout: 90)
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
