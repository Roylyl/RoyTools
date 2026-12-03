import Foundation

struct NotchPermissions: Codable, Equatable {
    enum Accessibility: String, Codable { case unchecked, notGranted, granted, unavailable }
    enum MediaKeys: String, Codable { case inactive, checking, unavailable, hid, session }

    var accessibility: Accessibility
    var mediaKeys: MediaKeys

    // These notifications cross the native AppKit bundle / Catalyst module boundary in the same process.
    static let inspect = Notification.Name("com.roylyl.tools.mac.notch.inspectPermission")
    static let changed = Notification.Name("com.roylyl.tools.mac.notch.permissionChanged")
    static let openSettings = Notification.Name("com.roylyl.tools.mac.notch.openAccessibilitySettings")
}
