import Foundation

struct RoyToolsNotchPreferences: Codable, Equatable {
    static let changed = Notification.Name("com.roylyl.tools.mac.notch.preferences")
    private static let storageKey = "roytools.notch.preferences"

    var enabled = false
    var showOnAllDisplays = false
    var showOnNonNotchedDisplays = true

    static func load() -> Self {
        guard let data = UserDefaults.standard.data(forKey: storageKey) else { return Self() }
        return (try? JSONDecoder().decode(Self.self, from: data)) ?? Self()
    }

    func save(persistEnabled: Bool = true) {
        var stored = self
        if !persistEnabled { stored.enabled = Self.load().enabled }
        guard let data = try? JSONEncoder().encode(stored) else { return }
        UserDefaults.standard.set(data, forKey: Self.storageKey)
        NotificationCenter.default.post(name: Self.changed, object: nil, userInfo: ["enabled": enabled])
    }
}
