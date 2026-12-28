import Foundation
import Observation

enum MusicPage: Hashable, Codable {
    enum Settings: Hashable, Codable {
        case home, downloading, downloaded, cache
    }

    case songs, albums, playlists, favorites
    case album(String), artist(String), playlist(String)
    case settings(Settings)
}

// Own the stack outside the tab content. A sidebar change can discard all
// destination views, including their local search fields and scroll positions.
@MainActor
@Observable
final class MusicNavigation {
    private static let key = "music.navigationPath"
    private let defaults: UserDefaults?
    @ObservationIgnored private var browsers: [MusicPage: MusicBrowser] = [:]

    var path: [MusicPage] {
        didSet {
            guard path != oldValue else { return }
            browsers = browsers.filter { path.contains($0.key) }
            // Only persist routes, never searches, artwork or catalog snapshots.
            if let defaults { defaults.set(try? JSONEncoder().encode(path), forKey: Self.key) }
        }
    }

    init(defaults: UserDefaults? = nil) {
        self.defaults = defaults
        path = defaults?.data(forKey: Self.key)
            .flatMap { try? JSONDecoder().decode([MusicPage].self, from: $0) } ?? []
    }

    func browser(for page: MusicPage) -> MusicBrowser {
        if let browser = browsers[page] { return browser }
        let browser = MusicBrowser(page: page)
        browsers[page] = browser
        return browser
    }

    func validate(in catalog: MusicCatalog) {
        // After a manual catalog update, keep the deepest surviving parent.
        if let invalid = path.firstIndex(where: { page in
            switch page {
            case .album(let id): return !catalog.tracks.contains { $0.albumID == id }
            case .artist(let name): return !catalog.tracks.contains { $0.matchesArtist(name) }
            case .playlist(let id): return !catalog.appleMusic.playlists.contains { $0.id == id }
            default: return false
            }
        }) {
            path.removeSubrange(invalid...)
        }
    }
}

@MainActor
@Observable
final class MusicBrowser {
    var search = ""
    var filters: CollectionFilters
    var albumAnchor: String?
    @ObservationIgnored var trackAnchor: (index: Int, id: String)?

    init(page: MusicPage) {
        switch page {
        case .songs, .albums: filters = CollectionFilters(sort: .release)
        case .artist(let name): filters = CollectionFilters(artist: name, sort: .release)
        default: filters = CollectionFilters()
        }
    }
}

// List doesn't expose the same scroll-position binding as a SwiftUI ScrollView.
// Coalesce row removal so tearing down an entire tab can't save its last row.
@MainActor
final class MusicListPosition {
    private var visible: [Int: String] = [:]
    private var pending = false
    private var restored = false

    func restore(_ browser: MusicBrowser, tracks: [MusicTrack]) -> Int? {
        guard !restored else { return nil }
        restored = true
        guard let anchor = browser.trackAnchor else { return nil }
        if tracks.indices.contains(anchor.index), tracks[anchor.index].id == anchor.id { return anchor.index }
        return tracks.firstIndex { $0.id == anchor.id }
    }

    func record(_ id: String?, at index: Int, in browser: MusicBrowser) {
        visible[index] = id
        guard !pending else { return }
        pending = true
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.pending = false
            guard self.restored, let first = self.visible.keys.min(), let id = self.visible[first] else { return }
            browser.trackAnchor = first == 0 ? nil : (first, id)
        }
    }
}
