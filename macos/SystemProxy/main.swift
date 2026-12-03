import Darwin
import Foundation
import Security
import SystemConfiguration

private struct Options {
    let state: URL
    let port: UInt16?

    init(_ arguments: [String]) throws {
        let port: UInt16?
        let statePath: String
        switch arguments.count {
        case 3 where arguments[0] == "--restore" && arguments[1] == "--state":
            port = nil
            statePath = arguments[2]
        case 4 where arguments[0] == "--port" && arguments[2] == "--state":
            guard let value = UInt16(arguments[1]), value != 0 else {
                throw ProxyError("Invalid proxy port")
            }
            port = value
            statePath = arguments[3]
        default:
            throw ProxyError("Invalid arguments")
        }
        guard statePath.hasPrefix("/") else { throw ProxyError("Invalid recovery file path") }
        self.port = port
        state = URL(fileURLWithPath: statePath)
    }
}

private func withAuthorization<Result>(_ operation: (SCPreferences) throws -> Result) throws -> Result {
    var reference: AuthorizationRef?
    guard AuthorizationCreate(nil, nil, [], &reference) == errAuthorizationSuccess,
          let reference else { throw ProxyError("Could not create network authorization") }
    defer { AuthorizationFree(reference, []) }
    guard let preferences = SCPreferencesCreateWithAuthorization(nil, "RoyTools" as CFString, nil, reference) else {
        throw ProxyError("Could not open authorized network preferences")
    }
    return try operation(preferences)
}

private func withStateLock(_ state: URL, _ operation: () throws -> Void) throws {
    try FileManager.default.createDirectory(at: state.deletingLastPathComponent(), withIntermediateDirectories: true)
    let descriptor = open(state.path + ".lock", O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
    guard descriptor >= 0 else { throw ProxyError("Could not open the proxy session lock") }
    defer { close(descriptor) }
    guard flock(descriptor, LOCK_EX | LOCK_NB) == 0 else {
        throw ProxyError("Another proxy session is already active")
    }
    try operation()
}

private func report(_ status: String) throws {
    try FileHandle.standardOutput.write(contentsOf: Data("ROYTOOLS_SYSTEM_PROXY=\(status)\n".utf8))
}

private func run(_ options: Options) throws {
    try withStateLock(options.state) {
        if let port = options.port {
            guard !FileManager.default.fileExists(atPath: options.state.path) else {
                throw ProxyError("A prior proxy session requires recovery")
            }
            try withAuthorization { preferences in
                do {
                    try activate(port: port, state: options.state, preferences: preferences)
                    try report("on")
                    while let data = try FileHandle.standardInput.read(upToCount: 4096), !data.isEmpty {}
                } catch {
                    if FileManager.default.fileExists(atPath: options.state.path) {
                        try? restore(state: options.state, preferences: preferences)
                    }
                    throw error
                }
                try restore(state: options.state, preferences: preferences)
            }
        } else if FileManager.default.fileExists(atPath: options.state.path) {
            try withAuthorization { try restore(state: options.state, preferences: $0) }
        }
        try report("off")
    }
}

umask(0o077)
signal(SIGPIPE, SIG_IGN)
do {
    try run(Options(Array(CommandLine.arguments.dropFirst())))
} catch {
    let message = (error as? ProxyError)?.message ?? "System proxy operation failed"
    FileHandle.standardError.write(Data("RoyToolsMacSystemProxy: \(message)\n".utf8))
    exit(1)
}
