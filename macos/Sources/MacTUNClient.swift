#if ROYTOOLS_MAC_PROXY
import Foundation

enum MacProxyServiceHealth: Equatable, Sendable {
    case ready(needsRecovery: Bool), signatureMismatch, unreachable

    init(needsRecovery: Bool, error: NSError?) {
        guard let error else {
            self = .ready(needsRecovery: needsRecovery)
            return
        }
        let cause = error.userInfo[NSUnderlyingErrorKey] as? NSError
        let signatureFailure = [error, cause].contains { item in
            item?.domain == NSCocoaErrorDomain && item?.code == NSXPCConnectionCodeSigningRequirementFailure
        }
        self = signatureFailure ? .signatureMismatch : .unreachable
    }

    var problem: String? {
        switch self {
        case .ready: return nil
        case .signatureMismatch: return "后台服务与当前RoyTools的签名不匹配，请在「设置」中修复后台服务。"
        case .unreachable: return "已获准的代理后台服务未响应，请在「设置」中修复后台服务。"
        }
    }
}

final class MacTUNConnection: @unchecked Sendable {
    private typealias Reply = @convention(block) (NSString?) -> Void
    private typealias RecoveryReply = @convention(block) (Bool, NSError?) -> Void
    private typealias Open = @convention(c) () -> UnsafeMutableRawPointer?
    private typealias Start = @convention(c) (UnsafeRawPointer, UnsafeRawPointer, UnsafeRawPointer, UnsafeRawPointer, @escaping Reply) -> Void
    private typealias DNS = @convention(c) (UnsafeRawPointer, UnsafeRawPointer, @escaping Reply) -> Void
    private typealias SystemProxy = @convention(c) (UnsafeRawPointer, Bool, @escaping Reply) -> Void
    private typealias Recovery = @convention(c) (UnsafeRawPointer, @escaping RecoveryReply) -> Void
    private typealias Invalidate = @convention(c) (UnsafeRawPointer) -> Void

    private let native: AnyObject
    private let startRemote: Start
    private let configureRemoteDNS: DNS
    private let setRemoteSystemProxy: SystemProxy
    private let getRemoteRecoveryState: Recovery
    private let invalidateRemote: Invalidate

    private var pointer: UnsafeRawPointer { UnsafeRawPointer(Unmanaged.passUnretained(native).toOpaque()) }

    @MainActor
    init() throws {
        guard let open = MacMenuBridge.symbol("roytools_tun_open"),
              let start = MacMenuBridge.symbol("roytools_tun_start"),
              let dns = MacMenuBridge.symbol("roytools_tun_dns"),
              let systemProxy = MacMenuBridge.symbol("roytools_system_proxy_set"),
              let recovery = MacMenuBridge.symbol("roytools_system_proxy_state"),
              let invalidate = MacMenuBridge.symbol("roytools_tun_invalidate"),
              let handle = unsafeBitCast(open, to: Open.self)()
        else { throw VPNError.providerRejected("无法读取代理后台服务组件。") }
        native = Unmanaged<AnyObject>.fromOpaque(handle).takeRetainedValue()
        startRemote = unsafeBitCast(start, to: Start.self)
        configureRemoteDNS = unsafeBitCast(dns, to: DNS.self)
        setRemoteSystemProxy = unsafeBitCast(systemProxy, to: SystemProxy.self)
        getRemoteRecoveryState = unsafeBitCast(recovery, to: Recovery.self)
        invalidateRemote = unsafeBitCast(invalidate, to: Invalidate.self)
    }

    func invalidate() { invalidateRemote(pointer) }

    @MainActor
    func setSystemProxy(_ enabled: Bool) async throws {
        try await request { setRemoteSystemProxy(pointer, enabled, $0) }
    }

    @MainActor
    static func checkService() async -> MacProxyServiceHealth {
        guard let connection = try? MacTUNConnection() else { return .unreachable }
        defer { connection.invalidate() }
        let (results, continuation) = AsyncStream<MacProxyServiceHealth>.makeStream(bufferingPolicy: .bufferingOldest(1))
        connection.getRemoteRecoveryState(connection.pointer) { needed, error in
            continuation.yield(.init(needsRecovery: needed, error: error))
            continuation.finish()
        }
        let deadline = Task {
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
            continuation.finish()
        }
        defer { deadline.cancel() }
        var iterator = results.makeAsyncIterator()
        return await iterator.next() ?? .unreachable
    }

    @MainActor
    func start(_ profile: Data, input: FileHandle, output: FileHandle) async throws {
        let data = profile as NSData
        try await request { reply in
            startRemote(pointer, Unmanaged.passUnretained(data).toOpaque(),
                        Unmanaged.passUnretained(input).toOpaque(), Unmanaged.passUnretained(output).toOpaque(), reply)
            withExtendedLifetime(data) {}
        }
    }

    @MainActor
    func configureDNS(_ interface: String) async throws {
        let name = interface as NSString
        try await request { reply in
            configureRemoteDNS(pointer, Unmanaged.passUnretained(name).toOpaque(), reply)
            withExtendedLifetime(name) {}
        }
    }

    @MainActor
    private func request(_ operation: (@escaping Reply) -> Void) async throws {
        let deadline = Task {
            try? await Task.sleep(for: .seconds(25))
            if !Task.isCancelled { invalidate() }
        }
        defer { deadline.cancel() }
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                operation { message in
                    if let message {
                        continuation.resume(throwing: VPNError.providerRejected(message as String))
                    } else {
                        continuation.resume()
                    }
                }
            }
        } onCancel: {
            invalidate()
        }
    }
}

enum MacProxyTransport: String {
    case system, tun

    static let preference = "proxy.mac.transport"

    static var saved: Self {
        Self(rawValue: UserDefaults.standard.string(forKey: preference) ?? "") ?? .system
    }
}

@MainActor
enum MacTUNClient {
    static func start(_ profile: Data) async throws -> MacProxyProcess {
        let input = Pipe()
        let output = Pipe()
        let connection = try MacTUNConnection()
        defer {
            try? input.fileHandleForReading.close()
            try? output.fileHandleForWriting.close()
        }
        do {
            let process = try MacProxyProcess(control: input.fileHandleForWriting,
                                              output: output.fileHandleForReading, connection: connection)
            try await connection.start(profile, input: input.fileHandleForReading, output: output.fileHandleForWriting)
            return process
        } catch {
            connection.invalidate()
            throw error
        }
    }
}
#endif
