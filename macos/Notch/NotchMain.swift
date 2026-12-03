import AppKit
import Darwin

@main
struct RoyToolsMacNotch {
    @MainActor
    static func main() {
        let parentPID = getppid()
        guard let host = hostApplication(parentPID: parentPID) else { return }
        signal(SIGPIPE, SIG_IGN)

        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let delegate = NotchHelper(host: host, parentPID: parentPID)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    private static func hostApplication(parentPID: pid_t) -> Bundle? {
        let arguments = CommandLine.arguments
        guard arguments.count == 2, parentPID > 1,
              isPipe(STDIN_FILENO), isPipe(STDOUT_FILENO) else { return nil }

        let helper = Bundle.main.bundleURL.resolvingSymlinksInPath()
        let helpers = helper.deletingLastPathComponent()
        let enclosing = helpers.deletingLastPathComponent().deletingLastPathComponent()
        let suppliedHost = URL(fileURLWithPath: arguments[1]).resolvingSymlinksInPath()
        guard helpers.lastPathComponent == "Helpers", enclosing.path == suppliedHost.path,
              let host = Bundle(url: enclosing), host.bundleIdentifier == "com.roylyl.tools.mac",
              let expectedParent = host.executableURL?.resolvingSymlinksInPath().path else { return nil }

        var parentPath = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
        guard proc_pidpath(parentPID, &parentPath, UInt32(parentPath.count)) > 0 else { return nil }
        let parent = parentPath.withUnsafeBufferPointer { URL(fileURLWithPath: String(cString: $0.baseAddress!)) }
        return parent.resolvingSymlinksInPath().path == expectedParent ? host : nil
    }

    private static func isPipe(_ descriptor: Int32) -> Bool {
        var info = stat()
        return fstat(descriptor, &info) == 0 && info.st_mode & S_IFMT == S_IFIFO
    }
}

@MainActor
private final class NotchHelper: NSObject, NSApplicationDelegate {
    private let host: Bundle
    private let parentPID: pid_t
    private var parentExit: DispatchSourceProcess?
    private var input: Task<Void, Never>?
    private lazy var playback = MacNotchPlayback(hostApplication: host) { [weak self] in self?.send($0) }

    init(host: Bundle, parentPID: pid_t) {
        self.host = host
        self.parentPID = parentPID
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let exit = DispatchSource.makeProcessSource(identifier: parentPID, eventMask: .exit, queue: .main)
        exit.setEventHandler { NSApp.terminate(nil) }
        parentExit = exit
        exit.resume()
        guard getppid() == parentPID else { NSApp.terminate(nil); return }

        input = Task.detached(priority: .userInitiated) { [weak self] in
            let decoder = JSONDecoder()
            let lineLimit = NotchIPCMessage.maximumLineBytes
            var buffer = [UInt8](repeating: 0, count: 65536)
            var pending = Data()
            readLoop: while !Task.isCancelled {
                let count = buffer.withUnsafeMutableBytes { read(STDIN_FILENO, $0.baseAddress, $0.count) }
                if count == -1 && errno == EINTR { continue }
                guard count > 0 else { break }
                let fragments = buffer.prefix(count).split(separator: 10, omittingEmptySubsequences: false)
                for (index, fragment) in fragments.enumerated() {
                    guard pending.count + fragment.count <= lineLimit else { break readLoop }
                    pending.append(contentsOf: fragment)
                    if index < fragments.count - 1 {
                        if let message = try? decoder.decode(NotchIPCMessage.self, from: pending) {
                            await self?.receive(message)
                        }
                        pending.removeAll(keepingCapacity: true)
                    }
                }
            }
            await MainActor.run { NSApp.terminate(nil) }
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        input?.cancel()
        parentExit?.cancel()
        playback.stop()
    }

    private func receive(_ message: NotchIPCMessage) {
        switch message.kind {
        case .preferences:
            if let preferences = message.preferences {
                playback.updatePreferences(preferences, requestPermission: message.requestPermission ?? false,
                                           suppressPrompt: message.suppressPermissionPrompt == true)
            }
        case .media:
            if let media = message.media {
                playback.acceptLocal(media, artworkUnchanged: message.artworkUnchanged == true)
            }
        case .checkPermission:
            let permissions = NotchSystem.shared.mediaKeyPermissions(prompt: message.requestPermission == true)
            send(.init(kind: .permissionStatus, permissions: permissions))
        case .shutdown:
            NSApp.terminate(nil)
        case .command, .requestSnapshot, .permissionStatus:
            break
        }
    }

    private func send(_ message: NotchIPCMessage) {
        guard let data = try? message.line() else { return }
        do { try FileHandle.standardOutput.write(contentsOf: data) }
        catch { NSApp.terminate(nil) }
    }
}
