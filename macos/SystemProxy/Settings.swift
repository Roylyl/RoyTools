import Foundation
import SystemConfiguration

private typealias Settings = [String: Any]

struct ProxyError: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

private struct ProxyProtocol {
    let enabled: String
    let host: String
    let port: String
    let user: String

    var keys: [String] { [enabled, host, port, user] }
}

private let protocols = [
    ProxyProtocol(enabled: kSCPropNetProxiesHTTPEnable as String, host: kSCPropNetProxiesHTTPProxy as String,
                  port: kSCPropNetProxiesHTTPPort as String, user: "HTTPUser"),
    ProxyProtocol(enabled: kSCPropNetProxiesHTTPSEnable as String, host: kSCPropNetProxiesHTTPSProxy as String,
                  port: kSCPropNetProxiesHTTPSPort as String, user: "HTTPSUser"),
    ProxyProtocol(enabled: kSCPropNetProxiesSOCKSEnable as String, host: kSCPropNetProxiesSOCKSProxy as String,
                  port: kSCPropNetProxiesSOCKSPort as String, user: "SOCKSUser"),
]
private let pac = kSCPropNetProxiesProxyAutoConfigEnable as String
private let discovery = kSCPropNetProxiesProxyAutoDiscoveryEnable as String
private let pacSources = [
    kSCPropNetProxiesProxyAutoConfigURLString as String,
    kSCPropNetProxiesProxyAutoConfigJavaScript as String,
]
private let managedKeys = protocols.flatMap(\.keys) + [pac, discovery]

private func desiredSettings(port: UInt16) -> Settings {
    var values: Settings = [pac: 0, discovery: 0]
    for proxy in protocols {
        values[proxy.enabled] = 1
        values[proxy.host] = "127.0.0.1"
        values[proxy.port] = Int(port)
    }
    return values
}

private func sameValue(_ first: Any?, _ second: Any?) -> Bool {
    guard let first else { return second == nil }
    guard let second else { return false }
    return (first as? NSObject)?.isEqual(second) == true
}

private struct Snapshot {
    let serviceID: String
    let port: UInt16
    let hadProtocol: Bool
    let original: Settings

    static func read(from file: URL) throws -> Snapshot {
        let fileHandle = try FileHandle(forReadingFrom: file)
        defer { try? fileHandle.close() }
        let limit = 1 << 20
        guard let data = try fileHandle.read(upToCount: limit + 1), data.count <= limit,
              let stored = try PropertyListSerialization.propertyList(from: data, format: nil) as? Settings,
              stored["version"] as? Int == 1,
              let serviceID = stored["serviceID"] as? String, !serviceID.isEmpty,
              let portValue = stored["port"] as? Int, let port = UInt16(exactly: portValue), port > 0,
              let hadProtocol = stored["hadProtocol"] as? Bool,
              let original = stored["original"] as? Settings else {
            throw ProxyError("Invalid proxy recovery data")
        }
        return Snapshot(serviceID: serviceID, port: port, hadProtocol: hadProtocol, original: original)
    }

    func write(to file: URL) throws {
        let stored: Settings = [
            "version": 1, "serviceID": serviceID, "port": Int(port),
            "hadProtocol": hadProtocol, "original": original,
        ]
        let data = try PropertyListSerialization.data(fromPropertyList: stored, format: .binary, options: 0)
        guard data.count <= 1 << 20 else { throw ProxyError("Proxy recovery data is too large") }
        try data.write(to: file, options: .atomic)
    }

    func restoredSettings(_ current: Settings) -> Settings? {
        let applied = desiredSettings(port: port)
        var restored = current
        for proxy in protocols {
            // The address, port and switch constitute one endpoint. Keep a replacement endpoint intact.
            guard proxy.keys.allSatisfy({ sameValue(current[$0], applied[$0]) }) else { continue }
            for key in proxy.keys { restored[key] = original[key] }
        }
        if sameValue(current[pac], applied[pac]),
           pacSources.allSatisfy({ sameValue(current[$0], original[$0]) }) {
            restored[pac] = original[pac]
        }
        if sameValue(current[discovery], applied[discovery]) { restored[discovery] = original[discovery] }
        let unchanged = NSDictionary(dictionary: restored).isEqual(to: current)
        return unchanged ? nil : restored
    }
}

private func withNetworkLock<Result>(_ preferences: SCPreferences, _ operation: () throws -> Result) throws -> Result {
    SCPreferencesSynchronize(preferences)
    guard SCPreferencesLock(preferences, true) else {
        throw ProxyError("Could not lock network preferences. Authorization may be required.")
    }
    defer { SCPreferencesUnlock(preferences) }
    return try operation()
}

func currentNetworkService(_ preferences: SCPreferences) -> (String, SCNetworkService)? {
    guard let store = SCDynamicStoreCreate(nil, "RoyTools" as CFString, nil, nil) else { return nil }
    for family in ["IPv4", "IPv6"] {
        let key = "State:/Network/Global/\(family)" as CFString
        guard let network = SCDynamicStoreCopyValue(store, key) as? Settings,
              let id = network[kSCDynamicStorePropNetPrimaryService as String] as? String,
              let service = SCNetworkServiceCopy(preferences, id as CFString),
              SCNetworkServiceGetEnabled(service) else { continue }
        return (id, service)
    }
    return nil
}

private func saveNetworkChanges(_ preferences: SCPreferences) throws {
    guard SCPreferencesCommitChanges(preferences) else {
        throw ProxyError("Could not save system proxy settings")
    }
    guard SCPreferencesApplyChanges(preferences) else {
        throw ProxyError("Could not apply system proxy settings")
    }
}

// Keep the original recovery snapshot when macOS resets a returning service.
// A newly configured proxy or PAC belongs to somebody else. Leave it intact.
func refreshProxyLease(serviceID: String, port: UInt16, state: URL, preferences: SCPreferences) throws {
    let snapshot = try Snapshot.read(from: state)
    guard snapshot.serviceID == serviceID, snapshot.port == port else {
        throw ProxyError("Proxy service changed while restoring its lease")
    }
    try withNetworkLock(preferences) {
        guard let (id, service) = currentNetworkService(preferences), id == serviceID else {
            throw ProxyError("Network service is changing")
        }
        let type = kSCNetworkProtocolTypeProxies
        var proxy = SCNetworkServiceCopyProtocol(service, type)
        let current = proxy.flatMap { SCNetworkProtocolGetConfiguration($0) as? Settings } ?? [:]
        let desired = desiredSettings(port: port)
        guard managedKeys.contains(where: { !sameValue(current[$0], desired[$0]) }) else { return }
        for field in managedKeys + pacSources {
            let value = current[field]
            if value == nil || sameValue(value, desired[field]) || sameValue(value, snapshot.original[field]) { continue }
            if protocols.contains(where: { $0.enabled == field }) && sameValue(value, 0) { continue }
            return
        }
        if proxy == nil, SCNetworkServiceAddProtocolType(service, type) {
            proxy = SCNetworkServiceCopyProtocol(service, type)
        }
        var updated = current
        for field in managedKeys { updated[field] = desired[field] }
        guard let proxy, SCNetworkProtocolSetConfiguration(proxy, updated as CFDictionary) else {
            throw ProxyError("Could not renew system proxy settings")
        }
        try saveNetworkChanges(preferences)
    }
}

@discardableResult
func activate(port: UInt16, state: URL, preferences: SCPreferences) throws -> String {
    try withNetworkLock(preferences) {
        guard let (id, service) = currentNetworkService(preferences) else {
            throw ProxyError("Could not find the active network service")
        }
        let protocolType = kSCNetworkProtocolTypeProxies
        let existing = SCNetworkServiceCopyProtocol(service, protocolType)
        let configuration = existing.flatMap { SCNetworkProtocolGetConfiguration($0) as? Settings } ?? [:]
        let fields = managedKeys + pacSources
        let previous = configuration.filter { fields.contains($0.key) }
        try Snapshot(serviceID: id, port: port, hadProtocol: existing != nil, original: previous).write(to: state)

        var protocolReference = existing
        if protocolReference == nil, SCNetworkServiceAddProtocolType(service, protocolType) {
            protocolReference = SCNetworkServiceCopyProtocol(service, protocolType)
        }
        guard let protocolReference else { throw ProxyError("Could not prepare network proxy settings") }
        var updated = configuration
        let applied = desiredSettings(port: port)
        for key in managedKeys { updated[key] = applied[key] }
        guard SCNetworkProtocolSetConfiguration(protocolReference, updated as CFDictionary) else {
            throw ProxyError("Could not set system proxy settings")
        }
        try saveNetworkChanges(preferences)
        return id
    }
}

func restore(state: URL, preferences: SCPreferences) throws {
    let snapshot = try Snapshot.read(from: state)
    try withNetworkLock(preferences) {
        guard let service = SCNetworkServiceCopy(preferences, snapshot.serviceID as CFString) else {
            // A deleted service no longer has settings to restore. Keep the snapshot
            // if the preferences could not be read instead of treating that as deletion.
            guard let services = SCNetworkServiceCopyAll(preferences) as? [SCNetworkService],
                  !services.contains(where: { SCNetworkServiceGetServiceID($0) as String? == snapshot.serviceID })
            else { throw ProxyError("The network service for recovery is unavailable") }
            return
        }
        let protocolType = kSCNetworkProtocolTypeProxies
        if let proxy = SCNetworkServiceCopyProtocol(service, protocolType) {
            let current = SCNetworkProtocolGetConfiguration(proxy) as? Settings ?? [:]
            if let restored = snapshot.restoredSettings(current) {
                let success = !snapshot.hadProtocol && restored.isEmpty
                    ? SCNetworkServiceRemoveProtocolType(service, protocolType)
                    : SCNetworkProtocolSetConfiguration(proxy, restored as CFDictionary)
                guard success else { throw ProxyError("Could not restore system proxy settings") }
                try saveNetworkChanges(preferences)
                return
            }
        }
        guard SCPreferencesApplyChanges(preferences) else {
            throw ProxyError("Could not apply recovered network settings")
        }
    }
    try FileManager.default.removeItem(at: state)
}
