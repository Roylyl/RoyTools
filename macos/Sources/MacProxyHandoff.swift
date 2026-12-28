#if ROYTOOLS_MAC_PROXY
import Foundation

enum MacProxyTransport: String {
    case system, tun

    static let preference = "proxy.mac.transport"

    static var saved: Self {
        Self(rawValue: UserDefaults.standard.string(forKey: preference) ?? "") ?? .system
    }
}

// Each step finishes only when the OS has applied the change. Both paths use
// the same mixed listener, so existing proxy streams keep their original exit.
@MainActor
protocol MacProxyHandoff: AnyObject {
    func setSystemProxy(_ enabled: Bool) async throws
    func attachTunnel() async throws
    func detachTunnel() async throws
    func handoffNeedsRecovery()
}

extension MacProxyHandoff {
    func handoff(to target: MacProxyTransport) async throws {
        switch target {
        case .tun:
            try await attachTunnel()
            do {
                try await setSystemProxy(false)
            } catch {
                // A preferences write may have committed before its reply failed.
                do {
                    try await setSystemProxy(true)
                    try await detachTunnel()
                } catch { handoffNeedsRecovery() }
                throw error
            }
        case .system:
            try await setSystemProxy(true)
            do {
                try await detachTunnel()
            } catch {
                do { try await setSystemProxy(false) }
                catch { handoffNeedsRecovery() }
                throw error
            }
        }
    }
}
#endif
