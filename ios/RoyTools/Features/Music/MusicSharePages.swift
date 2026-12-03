import Foundation

struct MusicSharePages: Sendable {
    private static let root = "https://roylyl.github.io/music/"
    private static let componentCharacters = CharacterSet(charactersIn:
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"
    )
    static let indexURL = URL(string: root + "share-pages.js")!
    static let maximumIndexBytes = 1_000_000

    let trackIDs: Set<String>

    func url(for trackID: String) -> URL {
        let encodedID = trackID.addingPercentEncoding(withAllowedCharacters: Self.componentCharacters)!
        let path = trackIDs.contains(trackID) ? "share/\(encodedID).html" : "?track=\(encodedID)&full=1"
        return URL(string: Self.root + path)!
    }

    static func read(at url: URL) -> MusicSharePages? {
        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else { return nil }
        return try? decode(data)
    }

    static func decode(_ data: Data) throws -> MusicSharePages {
        guard data.count <= maximumIndexBytes else { throw CocoaError(.fileReadTooLarge) }
        return MusicSharePages(trackIDs: try JSONDecoder().decode(Set<String>.self, from: data))
    }

    static func publishedJSON(from script: Data) throws -> Data {
        let prefix = "window.RoylylMusicShareIds=new Set("
        let suffix = ");"
        guard let source = String(data: script, encoding: .utf8),
              let line = source.split(whereSeparator: \.isNewline).first(where: { $0.hasPrefix(prefix) }),
              line.hasSuffix(suffix) else { throw CocoaError(.fileReadCorruptFile) }
        return Data(line.dropFirst(prefix.count).dropLast(suffix.count).utf8)
    }
}
