import AppKit
import OSLog

@main
enum RoyToolsLoginItem {
    @MainActor
    static func main() async {
        guard let preferences = UserDefaults(suiteName: MacLoginLaunch.hostIdentifier),
              preferences.bool(forKey: MacLoginLaunch.notchKey) || preferences.bool(forKey: MacLoginLaunch.proxyKey)
        else { return }

        // Registration also launches the helper immediately while the settings window is open.
        guard !NSRunningApplication.runningApplications(withBundleIdentifier: MacLoginLaunch.hostIdentifier)
            .contains(where: { !$0.isTerminated }) else { return }

        let loginItems = Bundle.main.bundleURL.deletingLastPathComponent()
        let library = loginItems.deletingLastPathComponent()
        let contents = library.deletingLastPathComponent()
        let host = contents.deletingLastPathComponent()
        guard loginItems.lastPathComponent == "LoginItems", library.lastPathComponent == "Library",
              contents.lastPathComponent == "Contents", Bundle(url: host)?.bundleIdentifier == MacLoginLaunch.hostIdentifier
        else { return }

        let configuration = NSWorkspace.OpenConfiguration()
        configuration.arguments = [MacLoginLaunch.argument]
        configuration.activates = false
        configuration.hides = true
        configuration.addsToRecentItems = false
        configuration.promptsUserIfNeeded = false
        do {
            _ = try await NSWorkspace.shared.openApplication(at: host, configuration: configuration)
        } catch {
            Logger(subsystem: MacLoginLaunch.hostIdentifier, category: "LoginItem")
                .error("无法在登录时打开RoyTools：\(error.localizedDescription, privacy: .public)")
        }
    }
}
