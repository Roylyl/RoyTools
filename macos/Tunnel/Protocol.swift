import Foundation
import Security

enum MacTUNServiceInfo {
    static let label = "com.roylyl.tools.mac.tun"
    static let helper = "Contents/Helpers/RoyToolsMacTUN"
    static let proxyPort: UInt16 = 17897

    static func signingRequirement(for path: URL) throws -> String {
        var code: SecStaticCode?
        try check(SecStaticCodeCreateWithPath(path as CFURL, [], &code))
        guard let code else { throw CocoaError(.fileReadUnknown) }
        var requirement: SecRequirement?
        try check(SecCodeCopyDesignatedRequirement(code, [], &requirement))
        guard let requirement else { throw CocoaError(.fileReadUnknown) }
        var expression: CFString?
        try check(SecRequirementCopyString(requirement, [], &expression))
        guard let expression else { throw CocoaError(.fileReadUnknown) }
        return expression as String
    }

    private static func check(_ status: OSStatus) throws {
        if status != errSecSuccess {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
        }
    }
}

@objc(RoyToolsTUNControl)
protocol MacTUNControl {
    func start(input: FileHandle, output: FileHandle, reply: @escaping (String?) -> Void)
    func stopTunnel(reply: @escaping (String?) -> Void)
    func configureDNS(_ interfaceName: String, reply: @escaping (String?) -> Void)
    func setSystemProxy(_ enabled: Bool, reply: @escaping (String?) -> Void)
    func systemProxyNeedsRecovery(reply: @escaping (Bool) -> Void)
}
