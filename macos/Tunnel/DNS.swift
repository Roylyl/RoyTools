import Darwin
import Foundation
import SystemConfiguration

final class MacTunnelDNS {
    private let store: SCDynamicStore
    private let key: CFString

    init(interfaceName: String) throws {
        guard Self.isRoyToolsInterface(interfaceName) else { throw Failure.invalidInterface }
        guard let store = SCDynamicStoreCreate(nil, "RoyTools TUN DNS" as CFString, nil, nil) else {
            throw Failure.configuration(SCError())
        }
        let key = SCDynamicStoreKeyCreateNetworkServiceEntity(
            nil, kSCDynamicStoreDomainState, UUID().uuidString as CFString, kSCEntNetDNS
        )
        // Keep the existing network service settings. This match-all resolver belongs to
        // this dynamic-store session and disappears when the session closes.
        let resolver: [String: Any] = [
            kSCPropNetDNSServerAddresses as String: ["198.18.0.2"],
            kSCPropNetDNSSupplementalMatchDomains as String: [""],
            kSCPropNetDNSSupplementalMatchOrders as String: [10]
        ]
        guard SCDynamicStoreAddTemporaryValue(store, key, resolver as CFDictionary) else {
            throw Failure.configuration(SCError())
        }
        self.store = store
        self.key = key
    }

    func close() { SCDynamicStoreRemoveValue(store, key) }

    private static func isRoyToolsInterface(_ name: String) -> Bool {
        guard name.hasPrefix("utun"), let index = UInt32(name.dropFirst(4)), name == "utun\(index)" else {
            return false
        }
        var interfaces: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&interfaces) == 0, let interfaces else { return false }
        defer { freeifaddrs(interfaces) }
        var next: UnsafeMutablePointer<ifaddrs>? = interfaces
        while let entry = next {
            let interface = entry.pointee
            next = interface.ifa_next
            guard String(cString: interface.ifa_name) == name, (interface.ifa_flags & UInt32(IFF_UP)) != 0,
                  let address = interface.ifa_addr, address.pointee.sa_family == UInt8(AF_INET) else { continue }
            let matches = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) {
                $0.pointee.sin_addr.s_addr == inet_addr("198.18.0.1")
            }
            if matches { return true }
        }
        return false
    }

    private enum Failure: LocalizedError {
        case invalidInterface, configuration(Int32)

        var errorDescription: String? {
            switch self {
            case .invalidInterface: "无法验证RoyTools TUN接口。"
            case let .configuration(code): "无法设置TUN DNS（\(code)）。"
            }
        }
    }
}
