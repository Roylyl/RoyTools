import Foundation

public typealias TUNReply = @convention(block) (NSString?) -> Void
public typealias SystemProxyStateReply = @convention(block) (Bool, NSError?) -> Void

@_cdecl("roytools_tun_open")
public func roytools_tun_open(_ disconnected: @escaping @convention(block) () -> Void) -> UnsafeMutableRawPointer? {
    let path = Bundle.main.bundleURL.appending(path: MacTUNServiceInfo.helper)
    guard let requirement = try? MacTUNServiceInfo.signingRequirement(for: path) else { return nil }
    let connection = NSXPCConnection(machServiceName: MacTUNServiceInfo.label, options: .privileged)
    connection.setCodeSigningRequirement(requirement)
    connection.remoteObjectInterface = NSXPCInterface(with: MacTUNControl.self)
    connection.interruptionHandler = disconnected
    connection.invalidationHandler = disconnected
    connection.resume()
    return Unmanaged.passRetained(connection).toOpaque()
}

@_cdecl("roytools_tun_start")
public func roytools_tun_start(_ handle: UnsafeRawPointer,
                        _ input: UnsafeRawPointer, _ output: UnsafeRawPointer,
                        _ reply: @escaping TUNReply) {
    let read = Unmanaged<FileHandle>.fromOpaque(input).takeUnretainedValue()
    let write = Unmanaged<FileHandle>.fromOpaque(output).takeUnretainedValue()
    callService(handle, reply: reply) { service, completed in
        service.start(input: read, output: write, reply: completed)
    }
}

@_cdecl("roytools_tun_stop")
public func roytools_tun_stop(_ handle: UnsafeRawPointer, _ reply: @escaping TUNReply) {
    callService(handle, reply: reply) { service, completed in
        service.stopTunnel(reply: completed)
    }
}

@_cdecl("roytools_tun_dns")
public func roytools_tun_dns(_ handle: UnsafeRawPointer, _ interfaceName: UnsafeRawPointer, _ reply: @escaping TUNReply) {
    let name = Unmanaged<NSString>.fromOpaque(interfaceName).takeUnretainedValue() as String
    callService(handle, reply: reply) { service, completed in
        service.configureDNS(name, reply: completed)
    }
}

@_cdecl("roytools_system_proxy_set")
public func roytools_system_proxy_set(_ handle: UnsafeRawPointer, _ enabled: Bool, _ reply: @escaping TUNReply) {
    callService(handle, reply: reply) { service, completed in
        service.setSystemProxy(enabled, reply: completed)
    }
}

@_cdecl("roytools_system_proxy_state")
public func roytools_system_proxy_state(_ handle: UnsafeRawPointer, _ reply: @escaping SystemProxyStateReply) {
    let connection = Unmanaged<NSXPCConnection>.fromOpaque(handle).takeUnretainedValue()
    let service = connection.remoteObjectProxyWithErrorHandler { reply(false, $0 as NSError) } as? MacTUNControl
    guard let service else {
        reply(false, NSError(domain: NSCocoaErrorDomain, code: NSXPCConnectionInvalid))
        return
    }
    service.systemProxyNeedsRecovery { reply($0, nil) }
}

@_cdecl("roytools_tun_invalidate")
public func roytools_tun_invalidate(_ handle: UnsafeRawPointer) {
    Unmanaged<NSXPCConnection>.fromOpaque(handle).takeUnretainedValue().invalidate()
}

private func callService(_ handle: UnsafeRawPointer, reply: @escaping TUNReply,
                         operation: (MacTUNControl, @escaping (String?) -> Void) -> Void) {
    let connection = Unmanaged<NSXPCConnection>.fromOpaque(handle).takeUnretainedValue()
    let proxy = connection.remoteObjectProxyWithErrorHandler { _ in
        reply("RoyTools后台服务未响应，请检查是否已允许该服务运行。")
    } as? MacTUNControl
    guard let proxy else {
        reply("无法连接RoyTools后台服务。")
        return
    }
    operation(proxy) { reply($0.map { $0 as NSString }) }
}
