import AppKit
import Darwin
import Foundation
import OSLog

@MainActor
final class MacNotchProcess {
    static let shared = MacNotchProcess()

    private static let mediaChanged = Notification.Name("com.roylyl.tools.mac.notch.media")
    private static let command = Notification.Name("com.roylyl.tools.mac.notch.command")
    private static let requestSnapshot = Notification.Name("com.roylyl.tools.mac.notch.requestMedia")
    private let log = Logger(subsystem: "com.roylyl.tools.mac", category: "notch")
    private var observers: [NSObjectProtocol] = []
    private var preferences = RoyToolsNotchPreferences()
    private var latestMedia: NotchIPCMedia?
    private var session: Session?
    private var silentLogin = false
    private var probeExpiry: Task<Void, Never>?
    private var shuttingDown = false
    private var nextRetrySeconds = 1
    private var restartTask: Task<Void, Never>?

    private struct Session {
        let process: Process
        let startedAt: SuspendingClock.Instant
        let writer: NotchPipeWriter
        let reader: Task<Void, Never>
    }

    func start(silentLogin: Bool = false) {
        guard observers.isEmpty else { return }
        self.silentLogin = silentLogin
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: RoyToolsNotchPreferences.changed, object: nil, queue: .main) { [weak self] note in
            MainActor.assumeIsolated { self?.loadPreferences(userInitiated: true, enabled: note.userInfo?["enabled"] as? Bool) }
        })
        observers.append(center.addObserver(forName: NotchPermissions.inspect, object: nil, queue: .main) { [weak self] note in
            MainActor.assumeIsolated { self?.inspectPermissions(prompt: note.userInfo?["prompt"] as? Bool == true) }
        })
        observers.append(center.addObserver(forName: NotchPermissions.openSettings, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
                    NSWorkspace.shared.open(url)
                }
            }
        })
        observers.append(center.addObserver(forName: Self.mediaChanged, object: nil, queue: .main) { [weak self] notice in
            MainActor.assumeIsolated { self?.acceptMedia(notice.userInfo ?? [:]) }
        })
        for name in [Notification.Name("com.roylyl.tools.mac.menu.terminate"), NSApplication.willTerminateNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.shuttingDown = true
                    self?.stop()
                }
            })
        }
        observers.append(NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification,
            object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.recoverOnWake() }
        })
        loadPreferences(userInitiated: false, enabled: silentLogin ? UserDefaults.standard.bool(forKey: MacLoginLaunch.notchKey) : nil)
    }

    private func stop() {
        probeExpiry?.cancel()
        probeExpiry = nil
        restartTask?.cancel()
        restartTask = nil
        guard let session else { return }
        self.session = nil
        session.reader.cancel()
        session.writer.finish()
        let process = session.process
        guard process.isRunning else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(1)) {
            if process.isRunning { process.terminate() }
        }
    }

    private func inspectPermissions(prompt: Bool) {
        guard !shuttingDown else { return }
        if session == nil, restartTask == nil { launch(requestPermission: false) }
        guard let session else {
            publishPermissions(.init(accessibility: .unavailable, mediaKeys: preferences.enabled ? .unavailable : .inactive))
            return
        }
        session.writer.send(.init(kind: .checkPermission, requestPermission: prompt))
        if !preferences.enabled {
            // The idle helper only answers permission checks. Release it once the settings page stops polling.
            probeExpiry?.cancel()
            probeExpiry = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(6)) } catch { return }
                guard let self, !self.preferences.enabled else { return }
                self.stop()
            }
        }
    }

    private func publishPermissions(_ state: NotchPermissions) {
        NotificationCenter.default.post(name: NotchPermissions.changed, object: nil,
            userInfo: ["accessibility": state.accessibility.rawValue, "mediaKeys": state.mediaKeys.rawValue])
    }

    private func loadPreferences(userInitiated: Bool, enabled: Bool?) {
        guard !shuttingDown else { return }
        let wasEnabled = preferences.enabled
        preferences = RoyToolsNotchPreferences.load()
        if let enabled { preferences.enabled = enabled }
        guard preferences.enabled else {
            latestMedia = nil
            stop()
            publishPermissions(.init(accessibility: .unchecked, mediaKeys: .inactive))
            return
        }
        probeExpiry?.cancel()
        probeExpiry = nil
        if !wasEnabled { nextRetrySeconds = 1 }
        let requestPermission = userInitiated && !wasEnabled
        if session == nil {
            if restartTask == nil { launch(requestPermission: requestPermission) }
        } else {
            session?.writer.send(.init(kind: .preferences, preferences: preferences, requestPermission: requestPermission,
                                       suppressPermissionPrompt: silentLogin && !requestPermission))
        }
    }

    private func launch(requestPermission: Bool, isRecovery: Bool = false) {
        let bundle = Bundle.main.bundleURL
        let helper = bundle.appending(path: "Contents/Helpers/RoyToolsMacNotch.app/Contents/MacOS/RoyToolsMacNotch")
        let process = Process()
        process.executableURL = helper
        process.arguments = [bundle.path]
        let input = Pipe()
        let output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.terminationHandler = { [weak self] ended in
            Task { @MainActor in self?.sessionEnded(ended) }
        }
        let control = input.fileHandleForWriting
        guard fcntl(control.fileDescriptor, F_SETNOSIGPIPE, 1) == 0 else {
            log.error("Could not configure the notch control pipe")
            scheduleRecovery()
            return
        }
        do {
            try process.run()
        } catch {
            log.error("Could not launch the notch helper: \(error.localizedDescription, privacy: .public)")
            scheduleRecovery()
            return
        }
        try? input.fileHandleForReading.close()
        try? output.fileHandleForWriting.close()
        let reader = Task { [weak self, stream = output.fileHandleForReading] in
            defer { try? stream.close() }
            do {
                for try await line in stream.bytes.lines {
                    guard !Task.isCancelled, let self, self.session?.process === process else { return }
                    guard line.utf8.count <= 1024,
                          let message = try? JSONDecoder().decode(NotchIPCMessage.self, from: Data(line.utf8)) else { continue }
                    self.acceptChild(message)
                }
            } catch {
                if !Task.isCancelled { self?.log.error("Notch helper command pipe closed") }
            }
            if !Task.isCancelled { self?.sessionEnded(process) }
        }
        let writer = NotchPipeWriter(control)
        session = Session(process: process, startedAt: .now, writer: writer, reader: reader)
        writer.send(.init(kind: .preferences, preferences: preferences, requestPermission: requestPermission,
                          suppressPermissionPrompt: isRecovery || (silentLogin && !requestPermission)))
        if let latestMedia { writer.send(.init(kind: .media, media: latestMedia)) }
    }

    private func sessionEnded(_ process: Process) {
        guard let session, session.process === process else { return }
        if session.startedAt.duration(to: .now) >= .seconds(60) { nextRetrySeconds = 1 }
        stop()
        publishPermissions(.init(accessibility: .unavailable, mediaKeys: preferences.enabled ? .unavailable : .inactive))
        scheduleRecovery()
    }

    private func scheduleRecovery() {
        guard preferences.enabled, !shuttingDown, session == nil, restartTask == nil else { return }
        let delay = nextRetrySeconds
        nextRetrySeconds = min(60, delay * 2)
        restartTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay), clock: .suspending) } catch { return }
            guard !Task.isCancelled, let self else { return }
            self.restartTask = nil
            guard self.preferences.enabled, !self.shuttingDown, self.session == nil else { return }
            self.launch(requestPermission: false, isRecovery: true)
        }
    }

    private func recoverOnWake() {
        guard preferences.enabled, !shuttingDown, session == nil else { return }
        restartTask?.cancel()
        restartTask = nil
        launch(requestPermission: false, isRecovery: true)
    }

    private func acceptMedia(_ fields: [AnyHashable: Any]) {
        guard preferences.enabled else { return }
        func number(_ name: String) -> Double {
            let value = fields[name] as? Double ?? 0
            return value.isFinite ? max(value, 0) : 0
        }
        let artwork = (fields["artwork"] as? Data).flatMap { $0.count <= (6 << 20) ? $0 : nil }
        let media = NotchIPCMedia(title: fields["title"] as? String ?? "", artist: fields["artist"] as? String ?? "",
                                  album: fields["album"] as? String ?? "", artwork: artwork,
                                  playing: fields["playing"] as? Bool ?? false,
                                  position: number("position"), duration: number("duration"),
                                  canPrevious: fields["canPrevious"] as? Bool ?? false,
                                  canNext: fields["canNext"] as? Bool ?? false,
                                  shuffled: fields["shuffled"] as? Bool ?? false,
                                  repeatMode: fields["repeatMode"] as? Int ?? 0)
        guard latestMedia != media else { return }
        latestMedia = media
        session?.writer.send(.init(kind: .media, media: media))
    }

    private func acceptChild(_ message: NotchIPCMessage) {
        switch message.kind {
        case .permissionStatus:
            if let permissions = message.permissions { publishPermissions(permissions) }
        case .requestSnapshot:
            NotificationCenter.default.post(name: Self.requestSnapshot, object: nil)
        case .command:
            guard let action = message.action else { return }
            var fields: [String: Any] = ["action": action]
            switch action {
            case "togglePlayback", "previous", "next", "shuffle", "repeat", "showApplication": break
            case "seek":
                guard let position = message.position, position.isFinite, position >= 0 else { return }
                fields["position"] = position
            default: return
            }
            NotificationCenter.default.post(name: Self.command, object: nil, userInfo: fields)
        default: break
        }
    }
}

/// A blocked helper never blocks Catalyst or queues an unbounded number of media updates.
private final class NotchPipeWriter: @unchecked Sendable {
    private struct Pending {
        var preferences: NotchIPCMessage?
        var permission: NotchIPCMessage?
        var media: NotchIPCMessage?
        var closing = false
        var draining = false
    }

    private let handle: FileHandle
    private let work = DispatchQueue(label: "com.roylyl.tools.mac.notch.pipe")
    private let lock = NSLock()
    private var pending = Pending()
    private var deliveredArtwork: Data?
    private var hasDeliveredMedia = false

    init(_ handle: FileHandle) { self.handle = handle }

    func send(_ message: NotchIPCMessage) {
        lock.withLock {
            guard !pending.closing else { return }
            switch message.kind {
            case .preferences:
                var update = message
                if update.preferences?.enabled == true, pending.preferences?.requestPermission == true {
                    update.requestPermission = true
                    update.suppressPermissionPrompt = false
                }
                pending.preferences = update
            case .checkPermission:
                var check = message
                check.requestPermission = message.requestPermission == true || pending.permission?.requestPermission == true
                pending.permission = check
            case .media: pending.media = message
            default: return
            }
            scheduleDrain()
        }
    }

    func finish() {
        lock.withLock {
            pending.preferences = nil
            pending.permission = nil
            pending.media = nil
            pending.closing = true
            scheduleDrain()
        }
    }

    private func scheduleDrain() {
        guard !pending.draining else { return }
        pending.draining = true
        work.async { self.drain() }
    }

    private func drain() {
        while var next = takeNext() {
            do {
                let artwork = next.media?.artwork
                if next.kind == .media, hasDeliveredMedia, artwork == deliveredArtwork {
                    next.media?.artwork = nil
                    next.artworkUnchanged = true
                }
                let line = try next.line()
                try handle.write(contentsOf: line)
                if next.kind == .media {
                    deliveredArtwork = artwork
                    hasDeliveredMedia = true
                }
                if next.kind == .shutdown { try handle.close(); return }
            } catch {
                lock.withLock { pending = Pending(closing: true, draining: true) }
                try? handle.close()
                return
            }
        }
    }

    private func takeNext() -> NotchIPCMessage? {
        lock.withLock {
            if pending.closing { return .init(kind: .shutdown) }
            if let preferences = pending.preferences { pending.preferences = nil; return preferences }
            if let check = pending.permission { pending.permission = nil; return check }
            if let media = pending.media { pending.media = nil; return media }
            pending.draining = false
            return nil
        }
    }
}
