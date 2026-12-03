import AppKit
import Foundation

@MainActor
final class MacNotchPlayback {
    private static let ownBundleID = "com.roylyl.tools.mac"

    private struct Update: Decodable {
        struct Payload: Decodable {
            let bundleIdentifier: String?
            let parentApplicationBundleIdentifier: String?
            let title: String?
            let artist: String?
            let album: String?
            let artworkData: String?
            let playing: Bool?
            let duration: Double?
            let elapsedTime: Double?
            let timestamp: String?
            let playbackRate: Double?
            let shuffleMode: Int?
            let repeatMode: Int?
        }

        let diff: Bool?
        let payload: Payload?
    }

    private let hostApplication: Bundle
    private let send: (NotchIPCMessage) -> Void
    private var process: Process?
    private var streamLifetime: FileHandle?
    private var stream: Task<Void, Never>?
    private var wakeObserver: NSObjectProtocol?
    private var preferences = RoyToolsNotchPreferences()
    private var local = RoyToolsNotchMedia()
    private var system = RoyToolsNotchMedia()
    private var source = ""

    init(hostApplication: Bundle, send: @escaping (NotchIPCMessage) -> Void) {
        self.hostApplication = hostApplication
        self.send = send
        RoyToolsNotchController.shared.onCommand = { [weak self] action, position in
            self?.handle(action, position: position)
        }
    }

    func updatePreferences(_ preferences: RoyToolsNotchPreferences, requestPermission: Bool, suppressPrompt: Bool = false) {
        let wasEnabled = self.preferences.enabled
        self.preferences = preferences
        RoyToolsNotchController.shared.updatePreferences(preferences)
        if preferences.enabled && !wasEnabled {
            if !suppressPrompt { requestMediaKeyAccess(userInitiated: requestPermission) }
            wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
                forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.observeSystemPlayer() }
            }
            observeSystemPlayer()
            send(NotchIPCMessage(kind: .requestSnapshot))
        } else if !preferences.enabled && wasEnabled {
            stream?.cancel()
            stream = nil
            if let wakeObserver { NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver) }
            wakeObserver = nil
            stopSystemProcess()
            source = ""
            local = RoyToolsNotchMedia()
            system = RoyToolsNotchMedia()
        }
    }

    private func requestMediaKeyAccess(userInitiated: Bool) {
        // A replacement build may no longer have the previous helper's accessibility grant.
        let key = "lastMediaKeyPermissionRequestBuildDate"
        let executable = Bundle.main.executableURL
        let buildDate = try? executable?.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
        let defaults = UserDefaults.standard
        if !userInitiated, let buildDate, (defaults.object(forKey: key) as? Date) == buildDate { return }
        NotchSystem.shared.requestMediaKeyPermission()
        if let buildDate { defaults.set(buildDate, forKey: key) }
    }

    func stop() {
        var disabled = preferences
        disabled.enabled = false
        updatePreferences(disabled, requestPermission: false)
        RoyToolsNotchController.shared.onCommand = nil
    }

    private func adapter(_ arguments: [String]) -> Process? {
        guard let resources = hostApplication.resourceURL else { return nil }
        let adapter = resources.appending(path: "mediaremote-adapter.pl")
        let framework = hostApplication.bundleURL.appending(path: "Contents/Frameworks/MediaRemoteAdapter.framework")
        guard FileManager.default.fileExists(atPath: adapter.path),
              FileManager.default.fileExists(atPath: framework.path) else { return nil }
        let child = Process()
        child.executableURL = URL(fileURLWithPath: "/usr/bin/perl")
        child.arguments = [adapter.path, framework.path] + arguments
        child.environment = ["PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8"]
        child.standardInput = FileHandle.nullDevice
        child.standardError = FileHandle.nullDevice
        return child
    }

    private func observeSystemPlayer() {
        guard preferences.enabled else { return }
        stream?.cancel()
        stopSystemProcess()
        stream = Task { [weak self] in await self?.readSystemPlayer() }
    }

    private func readSystemPlayer() async {
        var retrySeconds = 5
        while !Task.isCancelled {
            let started = ContinuousClock.now
            guard let child = adapter(["stream", "--debounce=150"]) else { return }
            let pipe = Pipe()
            let lifetime = Pipe()
            child.standardInput = lifetime.fileHandleForReading
            child.environment?["ROYTOOLS_STREAM_LIFETIME_PIPE"] = "1"
            child.standardOutput = pipe
            do {
                try child.run()
                process = child
                streamLifetime = lifetime.fileHandleForWriting
                try? lifetime.fileHandleForReading.close()
                try? pipe.fileHandleForWriting.close()
                for try await line in pipe.fileHandleForReading.bytes.lines {
                    guard !Task.isCancelled else { return }
                    if line == "null" {
                        clearSystem()
                    } else if line.utf8.count <= (12 << 20),
                              let update = try? JSONDecoder().decode(Update.self, from: Data(line.utf8)) {
                        acceptSystem(update)
                    }
                }
            } catch {}
            guard !Task.isCancelled else { return }
            if process === child {
                stopSystemProcess()
                clearSystem()
            }
            if started.duration(to: .now) >= .seconds(60) { retrySeconds = 5 }
            do { try await Task.sleep(for: .seconds(retrySeconds)) } catch { return }
            retrySeconds = min(60, 2 * retrySeconds)
        }
    }

    private func stopSystemProcess() {
        try? streamLifetime?.close()
        streamLifetime = nil
        if let process, process.isRunning { process.terminate() }
        process = nil
    }

    func acceptLocal(_ fields: NotchIPCMedia, artworkUnchanged: Bool) {
        guard preferences.enabled else { return }
        if local.position != fields.position || local.isPlaying != fields.playing || local.title != fields.title {
            local.positionTimestamp = Date()
        }
        local.sourceBundleIdentifier = Self.ownBundleID
        local.title = fields.title
        local.artist = fields.artist
        local.album = fields.album
        if !artworkUnchanged { local.artwork = fields.artwork }
        local.isPlaying = fields.playing
        local.position = fields.position
        local.duration = fields.duration
        local.canPrevious = fields.canPrevious
        local.canNext = fields.canNext
        local.isShuffled = fields.shuffled
        local.repeatMode = fields.repeatMode
        publish()
    }

    private func acceptSystem(_ update: Update) {
        guard let fields = update.payload else { clearSystem(); return }
        let now = Date()
        let suppliedSource = fields.parentApplicationBundleIdentifier ?? fields.bundleIdentifier
        let replace = update.diff != true || suppliedSource.map { $0 != source } == true
        var media = replace ? RoyToolsNotchMedia() : system
        if replace { source = suppliedSource ?? "" }
        // The adapter reports elapsedTime at the player's timestamp, which can precede
        // subscription or wake by minutes. Metadata-only diffs keep the existing anchor.
        let timestamp = fields.timestamp.flatMap {
            (try? Date($0, strategy: .iso8601)) ??
                (try? Date($0, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
        }
        if replace || fields.elapsedTime != nil || timestamp != nil || fields.playing != nil || fields.playbackRate != nil {
            let eventDate = timestamp ?? now
            if !replace, fields.elapsedTime == nil, fields.playing != nil || fields.playbackRate != nil {
                media.position = media.position(at: eventDate)
            }
            media.positionTimestamp = eventDate
        }
        if let title = fields.title { media.title = title }
        if let artist = fields.artist { media.artist = artist }
        if let album = fields.album { media.album = album }
        if let duration = fields.duration, duration.isFinite { media.duration = max(0, duration) }
        if let position = fields.elapsedTime, position.isFinite { media.position = max(0, position) }
        if let playing = fields.playing { media.isPlaying = playing }
        if let rate = fields.playbackRate, rate.isFinite { media.playbackRate = rate }
        if let shuffle = fields.shuffleMode { media.isShuffled = shuffle == 2 || shuffle == 3 }
        if let mode = fields.repeatMode { media.repeatMode = mode == 3 ? 1 : (mode == 2 ? 2 : 0) }
        if let artwork = fields.artworkData, artwork.utf8.count <= (8 << 20) {
            media.artwork = artwork.isEmpty ? nil : Data(base64Encoded: artwork, options: .ignoreUnknownCharacters)
        } else if fields.artworkData == nil, replace, let suppliedSource, suppliedSource == system.sourceBundleIdentifier,
                  !media.title.isEmpty, media.title == system.title,
                  media.artist == system.artist, media.album == system.album {
            // Some players omit unchanged artwork even in a full pause/resume snapshot.
            media.artwork = system.artwork
        }
        media.canPrevious = !media.title.isEmpty
        media.canNext = !media.title.isEmpty
        media.sourceBundleIdentifier = source.isEmpty ? nil : source
        system = media
        publish()
    }

    private func clearSystem() {
        source = ""
        system = RoyToolsNotchMedia()
        publish()
    }

    private var usesSystem: Bool { !system.title.isEmpty && source != Self.ownBundleID }

    private func publish() {
        guard preferences.enabled else { return }
        RoyToolsNotchController.shared.updateMedia(usesSystem ? system : local)
    }

    private func handle(_ action: String, position: Double?) {
        if action == "showApplication", usesSystem,
           let app = NSRunningApplication.runningApplications(withBundleIdentifier: source).first {
            app.activate()
            return
        }
        guard usesSystem, action != "showApplication" else {
            send(NotchIPCMessage(kind: .command, action: action, position: position))
            return
        }
        let arguments: [String]
        switch action {
        case "togglePlayback": arguments = ["send", "2"]
        case "next": arguments = ["send", "4"]
        case "previous": arguments = ["send", "5"]
        case "shuffle": arguments = ["shuffle", system.isShuffled ? "1" : "3"]
        case "repeat": arguments = ["repeat", system.repeatMode == 0 ? "3" : (system.repeatMode == 1 ? "2" : "1")]
        case "seek":
            guard let position, position.isFinite, system.duration > 0 else { return }
            let micros = Int(min(max(0, position), system.duration, 86400) * 1_000_000)
            arguments = ["seek", String(micros)]
        default: return
        }
        if let child = adapter(arguments) {
            child.standardOutput = FileHandle.nullDevice
            try? child.run()
        }
    }
}
