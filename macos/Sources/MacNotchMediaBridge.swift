import Foundation

@MainActor
enum MacNotchMediaBridge {
    static let changed = Notification.Name("com.roylyl.tools.mac.notch.media")
    static let command = Notification.Name("com.roylyl.tools.mac.notch.command")
    static let requestSnapshot = Notification.Name("com.roylyl.tools.mac.notch.requestMedia")

    struct Snapshot: Equatable {
        let title: String
        let artist: String
        let album: String
        let artworkURL: URL?
        let playing: Bool
        let position: Double
        let duration: Double
        let canPrevious: Bool
        let canNext: Bool
        let shuffled: Bool
        let repeatMode: Int

        @MainActor
        init(player: MusicPlayer) {
            title = player.track?.title ?? ""
            artist = player.track?.artist ?? ""
            album = player.track?.album ?? ""
            artworkURL = player.track?.coverURL
            playing = player.isPlaying
            position = player.position
            duration = player.duration
            canPrevious = player.canPlayPrevious
            canNext = player.canPlayNext
            shuffled = player.order == .shuffle
            repeatMode = player.order == .repeatOne ? 2 : (shuffled ? 0 : 1)
        }
    }

    static func publish(_ state: Snapshot, artwork: Data?) {
        var data: [String: Any] = [
            "title": state.title, "artist": state.artist, "album": state.album,
            "playing": state.playing, "position": state.position, "duration": state.duration,
            "canPrevious": state.canPrevious, "canNext": state.canNext,
            "shuffled": state.shuffled, "repeatMode": state.repeatMode,
        ]
        if let artwork { data["artwork"] = artwork }
        NotificationCenter.default.post(name: changed, object: nil, userInfo: data)
    }
}
