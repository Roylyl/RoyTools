import Foundation

struct NotchIPCMessage: Codable {
    enum Kind: String, Codable {
        case preferences, media, command, requestSnapshot, checkPermission, permissionStatus, shutdown
    }

    static let maximumLineBytes = 12 << 20

    var kind: Kind
    var preferences: RoyToolsNotchPreferences?
    var media: NotchIPCMedia?
    var artworkUnchanged: Bool?
    var requestPermission: Bool?
    var suppressPermissionPrompt: Bool?
    var permissions: NotchPermissions?
    var action: String?
    var position: Double?

    func line() throws -> Data {
        var data = try JSONEncoder().encode(self)
        guard data.count <= Self.maximumLineBytes else { throw CocoaError(.fileWriteOutOfSpace) }
        data.append(0x0A)
        return data
    }
}

struct NotchIPCMedia: Codable, Equatable {
    let title: String
    let artist: String
    let album: String
    var artwork: Data?
    let playing: Bool
    let position: Double
    let duration: Double
    let canPrevious: Bool
    let canNext: Bool
    let shuffled: Bool
    let repeatMode: Int
}
