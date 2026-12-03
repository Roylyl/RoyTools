import AppKit
import Darwin

// Runtime-only compatibility with the WindowServer lock-screen presentation used
// by Boring Notch and SkyLightWindow. Keep the normal panel if these APIs disappear.
private let skyLightPath = "/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/SkyLight"

final class NotchLockSpace {
    private typealias Connection = @convention(c) () -> Int32
    private typealias Create = @convention(c) (Int32, Int32, Int32) -> Int32
    private typealias SetLevel = @convention(c) (Int32, Int32, Int32) -> Int32
    private typealias Destroy = @convention(c) (Int32, Int32) -> Int32
    private typealias SetVisible = @convention(c) (Int32, CFArray) -> Int32
    private typealias SetWindows = @convention(c) (Int32, CFArray, CFArray) -> Int32

    private let library: UnsafeMutableRawPointer
    private let connection: Int32
    private let space: Int32
    private let destroy: Destroy
    private let hide: SetVisible
    private let add: SetWindows
    private let remove: SetWindows
    private var windows = Set<Int>()

    init?() {
        guard let library = dlopen(skyLightPath, RTLD_LAZY | RTLD_LOCAL) else { return nil }
        func load<T>(_ name: String, as type: T.Type) -> T? {
            dlsym(library, name).map { unsafeBitCast($0, to: type) }
        }
        guard let mainConnection = load("SLSMainConnectionID", as: Connection.self),
              let create = load("SLSSpaceCreate", as: Create.self),
              let setLevel = load("SLSSpaceSetAbsoluteLevel", as: SetLevel.self),
              let destroy = load("SLSSpaceDestroy", as: Destroy.self),
              let show = load("SLSShowSpaces", as: SetVisible.self),
              let hide = load("SLSHideSpaces", as: SetVisible.self),
              let add = load("SLSAddWindowsToSpaces", as: SetWindows.self),
              let remove = load("SLSRemoveWindowsFromSpaces", as: SetWindows.self) else {
            dlclose(library)
            return nil
        }
        let connection = mainConnection()
        guard connection > 0 else { dlclose(library); return nil }
        let space = create(connection, 1, 0)
        guard space > 0 else { dlclose(library); return nil }
        let spaces = [space] as CFArray
        guard setLevel(connection, space, 400) == 0, show(connection, spaces) == 0 else {
            _ = destroy(connection, space)
            dlclose(library)
            return nil
        }
        self.library = library
        self.connection = connection
        self.space = space
        self.destroy = destroy
        self.hide = hide
        self.add = add
        self.remove = remove
    }

    func update(windows next: Set<Int>) {
        let spaces = [space] as CFArray
        let removed = windows.subtracting(next)
        if !removed.isEmpty, remove(connection, Array(removed) as CFArray, spaces) == 0 {
            windows.subtract(removed)
        }
        let added = next.subtracting(windows)
        if !added.isEmpty, add(connection, Array(added) as CFArray, spaces) == 0 {
            windows.formUnion(added)
        }
    }

    deinit {
        let spaces = [space] as CFArray
        if !windows.isEmpty { _ = remove(connection, Array(windows) as CFArray, spaces) }
        _ = hide(connection, spaces)
        _ = destroy(connection, space)
        dlclose(library)
    }
}
