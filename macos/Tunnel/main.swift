import Darwin
import Foundation
import Security
import SystemConfiguration

private struct ServiceError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

private final class TUNService: NSObject, NSXPCListenerDelegate {
    private struct Session {
        let owner: UUID
        let process: Process
    }

    private let app: URL
    private let requirement: String
    private let queue = DispatchQueue(label: MacTUNServiceInfo.label)
    private let proxyState = URL(fileURLWithPath: "/private/var/db/com.roylyl.tools.mac.proxy/state.plist")
    private var connectedOwners: Set<UUID> = []
    private var running: Session?
    private var tunnelStopReplies: [(String?) -> Void] = []
    private var dns: MacTunnelDNS?
    private var systemProxyOwner: UUID?
    private var managedServiceID: String?
    private var networkChanges: SCDynamicStore?
    private var networkRetry: DispatchWorkItem?
    private var networkRetryDelay = 2
    private var bundleWatch: DispatchSourceFileSystemObject?
    private var bundleMoved = false

    init(app: URL) throws {
        self.app = app
        requirement = try MacTUNServiceInfo.signingRequirement(for: app)
    }

    func observeBundleReplacement() {
        let descriptor = open(app.path, O_EVTONLY | O_CLOEXEC)
        guard descriptor >= 0 else { return }
        let source = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: descriptor, eventMask: [.delete, .rename, .revoke], queue: queue
        )
        source.setEventHandler { [weak self] in
            guard let self else { return }
            self.bundleMoved = true
            self.retireIfIdle()
        }
        source.setCancelHandler { close(descriptor) }
        bundleWatch = source
        source.resume()
    }

    // The next launchd invocation pins the new app. Existing leases keep their original trust.
    private func retireIfIdle() {
        if bundleMoved && connectedOwners.isEmpty && running == nil && systemProxyOwner == nil && dns == nil {
            exit(EXIT_SUCCESS)
        }
    }

    func listener(_ listener: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection) -> Bool {
        var consoleUser = uid_t.max
        guard SCDynamicStoreCopyConsoleUser(nil, &consoleUser, nil) != nil,
              consoleUser != 0, connection.effectiveUserIdentifier == consoleUser else { return false }
        let owner = UUID()
        guard queue.sync(execute: {
            guard !bundleMoved else { return false }
            connectedOwners.insert(owner)
            return true
        }) else { return false }
        connection.setCodeSigningRequirement(requirement)
        connection.exportedInterface = NSXPCInterface(with: MacTUNControl.self)
        connection.exportedObject = Client(service: self, owner: owner)
        connection.invalidationHandler = { [weak self] in self?.disconnect(owner: owner) }
        connection.resume()
        return true
    }

    private func start(input: FileHandle, output: FileHandle, owner: UUID,
                       reply: @escaping (String?) -> Void) {
        queue.async {
            defer {
                try? input.close()
                try? output.close()
            }
            do {
                guard self.connectedOwners.contains(owner) else { throw ServiceError("代理连接已关闭。") }
                guard self.running == nil else { throw ServiceError("已有TUN会话正在运行，请先关闭该会话。") }
                if let current = self.systemProxyOwner, current != owner {
                    throw ServiceError("系统代理由其他会话管理。")
                }
                // During handover, keep the same client's proxy lease until TUN and DNS are ready.
                if self.systemProxyOwner == nil { try self.restoreSystemProxy() }
                let process = try self.launch(input: input, output: output)
                self.running = Session(owner: owner, process: process)
                reply(nil)
            } catch {
                reply((error as? ServiceError)?.message ?? "无法启动Mihomo TUN核心，请检查RoyTools安装包和代理配置。")
            }
        }
    }

    private func verifySignedApp() throws {
        var signedApp: SecStaticCode?
        var expectedApp: SecRequirement?
        let validation = SecCSFlags(rawValue: kSecCSCheckNestedCode | kSecCSStrictValidate)
        guard SecStaticCodeCreateWithPath(app as CFURL, [], &signedApp) == errSecSuccess,
              let signedApp,
              SecRequirementCreateWithString(requirement as CFString, [], &expectedApp) == errSecSuccess,
              let expectedApp,
              SecStaticCodeCheckValidity(signedApp, validation, expectedApp) == errSecSuccess
        else { throw ServiceError("RoyTools或其辅助程序的签名无效。") }
    }

    private func launch(input: FileHandle, output: FileHandle) throws -> Process {
        try verifySignedApp()
        var directoryTemplate = Array("/private/var/tmp/roytools-tun.XXXXXX".utf8CString)
        let directory = directoryTemplate.withUnsafeMutableBufferPointer { buffer in
            mkdtemp(buffer.baseAddress!).map { URL(fileURLWithPath: String(cString: $0), isDirectory: true) }
        }
        guard let directory else { throw ServiceError("无法为TUN创建私有运行目录。") }
        do {
            let core = directory.appendingPathComponent("RoyToolsMacCore")
            let bundledCore = app.appendingPathComponent("Contents/Helpers/RoyToolsMacCore")
            let values = try bundledCore.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            guard values.isRegularFile == true, values.isSymbolicLink != true
            else { throw ServiceError("Mihomo TUN核心文件无效。") }
            try FileManager.default.copyItem(at: bundledCore, to: core)
            var stagedCore: SecStaticCode?
            var expectedCore: SecRequirement?
            guard SecRequirementCreateWithString(tunCoreRequirement as CFString, [], &expectedCore) == errSecSuccess,
                  let expectedCore,
                  SecStaticCodeCreateWithPath(core as CFURL, [], &stagedCore) == errSecSuccess,
                  let stagedCore,
                  SecStaticCodeCheckValidity(stagedCore, [], expectedCore) == errSecSuccess
            else { throw ServiceError("Mihomo TUN核心的签名无效。") }
            // The privileged bridge only forwards to the fixed user-mode listener.
            // Profiles, rules and credentials stay in the ordinary user's process.
            let process = Process()
            process.executableURL = core
            process.currentDirectoryURL = directory
            process.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": directory.path, "TMPDIR": directory.path]
            process.arguments = ["-data-dir", directory.path,
                                 "-port", String(MacTUNServiceInfo.proxyPort), "-parent-pipe", "-tun"]
            process.standardInput = input
            process.standardOutput = output
            process.standardError = output
            process.terminationHandler = { [weak self] _ in
                guard let self else { return }
                self.queue.async {
                    self.dns?.close()
                    self.dns = nil
                    self.running = nil
                    try? FileManager.default.removeItem(at: directory)
                    let replies = self.tunnelStopReplies
                    self.tunnelStopReplies.removeAll()
                    replies.forEach { $0(nil) }
                    self.retireIfIdle()
                }
            }
            try process.run()
            return process
        } catch {
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
    }

    private func stopTunnel(owner: UUID, reply: @escaping (String?) -> Void) {
        queue.async {
            guard let session = self.running else { reply(nil); return }
            guard session.owner == owner else { reply("TUN由其他会话管理。"); return }
            self.tunnelStopReplies.append(reply)
            self.dns?.close()
            self.dns = nil
            // Acknowledge only from the termination handler, after the utun routes go away.
            if session.process.isRunning { session.process.terminate() }
        }
    }

    private func configureDNS(interfaceName: String, owner: UUID, reply: @escaping (String?) -> Void) {
        queue.async {
            guard let running = self.running, running.owner == owner, running.process.isRunning, self.dns == nil else {
                reply("TUN会话已断开或已经配置DNS。")
                return
            }
            do {
                self.dns = try MacTunnelDNS(interfaceName: interfaceName)
                reply(nil)
            } catch {
                reply("无法为TUN设置临时DNS。")
            }
        }
    }

    private func setSystemProxy(_ enabled: Bool, owner: UUID, reply: @escaping (String?) -> Void) {
        queue.async {
            do {
                guard self.connectedOwners.contains(owner) else { throw ServiceError("代理连接已关闭。") }
                if let current = self.running, current.owner != owner {
                    throw ServiceError("TUN由其他会话管理。")
                }
                if let activeOwner = self.systemProxyOwner, activeOwner != owner {
                    throw ServiceError("系统代理由另一窗口的会话管理，请先关闭对应会话。")
                }
                if enabled {
                    if self.systemProxyOwner == nil {
                        try self.enableSystemProxy(owner: owner)
                    } else {
                        try self.renewSystemProxy()
                    }
                } else {
                    try self.restoreSystemProxy()
                    self.stopObservingNetwork()
                    self.systemProxyOwner = nil
                }
                reply(nil)
            } catch {
                let message = enabled ? "无法开启系统代理，请检查网络连接后重试。" : "无法恢复系统代理设置，请重试。"
                reply((error as? ServiceError)?.message ?? message)
            }
        }
    }

    private func enableSystemProxy(owner: UUID) throws {
        try verifySignedApp()
        try restoreSystemProxy()
        _ = try proxyStateDirectory(create: true)
        do {
            try observePrimaryNetwork()
            managedServiceID = try activate(port: MacTUNServiceInfo.proxyPort, state: proxyState,
                                            preferences: systemPreferences())
            systemProxyOwner = owner
        } catch {
            stopObservingNetwork()
            try? restoreSystemProxy()
            throw error
        }
    }

    private func observePrimaryNetwork() throws {
        var context = SCDynamicStoreContext(version: 0, info: Unmanaged.passUnretained(self).toOpaque(),
                                            retain: nil, release: nil, copyDescription: nil)
        let store = SCDynamicStoreCreate(nil, "RoyTools proxy network changes" as CFString, { _, _, info in
            guard let info else { return }
            Unmanaged<TUNService>.fromOpaque(info).takeUnretainedValue().primaryNetworkChanged()
        }, &context)
        let keys = ["State:/Network/Global/IPv4", "State:/Network/Global/IPv6"] as CFArray
        guard let store, SCDynamicStoreSetNotificationKeys(store, keys, nil),
              SCDynamicStoreSetDispatchQueue(store, queue) else {
            throw ServiceError("无法监听系统当前使用的网络服务。")
        }
        networkChanges = store
    }

    private func stopObservingNetwork() {
        if let networkChanges { SCDynamicStoreSetDispatchQueue(networkChanges, nil) }
        networkChanges = nil
        networkRetry?.cancel()
        networkRetry = nil
        networkRetryDelay = 2
        managedServiceID = nil
    }

    private func primaryNetworkChanged() {
        guard systemProxyOwner != nil, networkChanges != nil else { return }
        networkRetry?.cancel()
        networkRetry = nil
        do {
            try renewSystemProxy()
            networkRetryDelay = 2
        } catch {
            let retry = DispatchWorkItem { [weak self] in self?.primaryNetworkChanged() }
            networkRetry = retry
            queue.asyncAfter(deadline: .now() + .seconds(networkRetryDelay), execute: retry)
            networkRetryDelay = min(60, networkRetryDelay * 2)
        }
    }

    private func renewSystemProxy() throws {
        let preferences = try systemPreferences()
        // A missing primary interface is a temporary outage. Keep the lease and
        // recovery file, and retry even if macOS misses the next path event.
        guard let (current, _) = currentNetworkService(preferences) else {
            throw ServiceError("等待网络恢复")
        }
        if current == managedServiceID, try hasProxyState() {
            try refreshProxyLease(serviceID: current, port: MacTUNServiceInfo.proxyPort,
                                  state: proxyState, preferences: preferences)
            return
        }
        managedServiceID = nil
        try restoreSystemProxy()
        do {
            managedServiceID = try activate(port: MacTUNServiceInfo.proxyPort, state: proxyState,
                                            preferences: preferences)
        } catch {
            try? restoreSystemProxy()
            throw error
        }
    }

    private func restoreSystemProxy() throws {
        guard try hasProxyState() else { return }
        try restore(state: proxyState, preferences: systemPreferences())
    }

    private func systemProxyNeedsRecovery(reply: @escaping (Bool) -> Void) {
        queue.async {
            // A healthy owned lease has a snapshot too, but must never be restored by another connection.
            reply(self.systemProxyOwner == nil && ((try? self.hasProxyState()) ?? true))
        }
    }

    private func systemPreferences() throws -> SCPreferences {
        guard let preferences = SCPreferencesCreate(nil, "RoyTools" as CFString, nil) else {
            throw ServiceError("无法打开系统网络设置。")
        }
        return preferences
    }

    private func proxyStateDirectory(create: Bool) throws -> Bool {
        let path = proxyState.deletingLastPathComponent().path
        var metadata = stat()
        if lstat(path, &metadata) != 0 {
            guard errno == ENOENT else { throw ServiceError("无法读取系统代理恢复目录。") }
            guard create else { return false }
            guard (mkdir(path, 0o700) == 0 || errno == EEXIST), lstat(path, &metadata) == 0 else {
                throw ServiceError("无法创建系统代理恢复目录。")
            }
        }
        guard metadata.st_mode & S_IFMT == S_IFDIR, metadata.st_uid == 0, metadata.st_mode & 0o077 == 0 else {
            throw ServiceError("系统代理恢复目录权限无效。")
        }
        return true
    }

    private func hasProxyState() throws -> Bool {
        guard try proxyStateDirectory(create: false) else { return false }
        var metadata = stat()
        if lstat(proxyState.path, &metadata) != 0 {
            guard errno == ENOENT else { throw ServiceError("无法读取系统代理恢复文件。") }
            return false
        }
        guard metadata.st_mode & S_IFMT == S_IFREG, metadata.st_uid == 0, metadata.st_nlink == 1,
              metadata.st_mode & 0o077 == 0 else { throw ServiceError("系统代理恢复文件权限无效。") }
        return true
    }

    private func disconnect(owner: UUID) {
        queue.async {
            self.connectedOwners.remove(owner)
            if let running = self.running, running.owner == owner, running.process.isRunning {
                running.process.terminate()
            }
            if self.systemProxyOwner == owner {
                self.stopObservingNetwork()
                // Retain failed recovery data for the next authorized session.
                try? self.restoreSystemProxy()
                self.systemProxyOwner = nil
            }
            self.retireIfIdle()
        }
    }

    private final class Client: NSObject, MacTUNControl {
        private let service: TUNService
        private let owner: UUID

        init(service: TUNService, owner: UUID) {
            self.service = service
            self.owner = owner
        }

        func start(input: FileHandle, output: FileHandle, reply: @escaping (String?) -> Void) {
            service.start(input: input, output: output, owner: owner, reply: reply)
        }

        func stopTunnel(reply: @escaping (String?) -> Void) {
            service.stopTunnel(owner: owner, reply: reply)
        }

        func configureDNS(_ interfaceName: String, reply: @escaping (String?) -> Void) {
            service.configureDNS(interfaceName: interfaceName, owner: owner, reply: reply)
        }

        func setSystemProxy(_ enabled: Bool, reply: @escaping (String?) -> Void) {
            service.setSystemProxy(enabled, owner: owner, reply: reply)
        }

        func systemProxyNeedsRecovery(reply: @escaping (Bool) -> Void) {
            service.systemProxyNeedsRecovery(reply: reply)
        }
    }
}

guard geteuid() == 0 else { exit(EXIT_FAILURE) }
umask(0o077)
var pathLength = UInt32(PATH_MAX)
var executablePath = [CChar](repeating: 0, count: Int(pathLength))
guard _NSGetExecutablePath(&executablePath, &pathLength) == 0 else { exit(EXIT_FAILURE) }
let app = URL(fileURLWithPath: String(cString: executablePath)).resolvingSymlinksInPath()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
private let service: TUNService
do {
    service = try TUNService(app: app)
} catch {
    exit(EXIT_FAILURE)
}
let listener = NSXPCListener(machServiceName: MacTUNServiceInfo.label)
listener.delegate = service
service.observeBundleReplacement()
listener.resume()
dispatchMain()
