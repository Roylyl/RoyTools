import AppKit
import ApplicationServices
import OSLog

enum NotchMediaKey: Int {
    case soundUp = 0, soundDown = 1
    case brightnessUp = 2, brightnessDown = 3
    case mute = 7
    case keyboardUp = 21, keyboardDown = 22
}

@MainActor
final class NotchMediaKeys {
    typealias Handler = (NotchMediaKey, NSEvent.ModifierFlags) -> Bool

    private static let systemDefinedEventType: UInt32 = 14
    private static let auxiliaryControlSubtype: Int16 = 8
    private static let log = Logger(subsystem: "com.roylyl.tools.mac.notch", category: "MediaKeys")
    private let handle: Handler
    private var activeLocation: NotchPermissions.MediaKeys?
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var consumedKeys: Set<NotchMediaKey> = []

    init(handle: @escaping Handler) {
        self.handle = handle
    }

    static func requestPermission() {
        guard !AXIsProcessTrusted() else { return }
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)
    }

    func permissionStatus(intercepting: Bool) -> NotchPermissions {
        let trusted = AXIsProcessTrusted()
        if intercepting { synchronizePermission(trusted: trusted) }
        return NotchPermissions(accessibility: trusted ? .granted : .notGranted,
                                mediaKeys: intercepting ? (activeLocation ?? .unavailable) : .inactive)
    }

    func synchronizePermission(trusted: Bool = AXIsProcessTrusted()) {
        guard trusted else { stop(); return }
        if let tap, CFMachPortIsValid(tap), CGEvent.tapIsEnabled(tap: tap) { return }
        stop()
        if installTap(at: .cghidEventTap) {
            activeLocation = .hid
            Self.log.notice("已在HID层接管受支持的媒体键")
        } else if installTap(at: .cgSessionEventTap) {
            activeLocation = .session
            Self.log.notice("已在会话层接管受支持的媒体键")
        }
    }

    private func installTap(at location: CGEventTapLocation) -> Bool {
        // Only system-defined events are subscribed to; key-down and key-up events from text input never reach this tap.
        let mask = CGEventMask(1) << Self.systemDefinedEventType
        guard let tap = CGEvent.tapCreate(
            tap: location,
            place: .headInsertEventTap,
            options: .defaultTap,
            eventsOfInterest: mask,
            callback: { _, type, event, context in
                guard let context else { return Unmanaged.passUnretained(event) }
                let keys = Unmanaged<NotchMediaKeys>.fromOpaque(context).takeUnretainedValue()
                return MainActor.assumeIsolated {
                    keys.consume(type, event: event) ? nil : Unmanaged.passUnretained(event)
                }
            },
            userInfo: Unmanaged.passUnretained(self).toOpaque()
        ), let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0) else { return false }
        self.tap = tap
        self.source = source
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        if CGEvent.tapIsEnabled(tap: tap) { return true }
        stop()
        return false
    }

    func stop() {
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        if let tap { CFMachPortInvalidate(tap) }
        source = nil
        tap = nil
        activeLocation = nil
        consumedKeys.removeAll()
    }

    private func consume(_ type: CGEventType, event: CGEvent) -> Bool {
        guard let tap else { return false }
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            consumedKeys.removeAll()
            if AXIsProcessTrusted() { CGEvent.tapEnable(tap: tap, enable: true) }
            return false
        }
        guard type.rawValue == Self.systemDefinedEventType, let native = NSEvent(cgEvent: event) else { return false }
        return consumeMediaEvent(native)
    }

    private func consumeMediaEvent(_ native: NSEvent) -> Bool {
        guard native.type == .systemDefined, native.subtype.rawValue == Self.auxiliaryControlSubtype,
              let key = NotchMediaKey(rawValue: (native.data1 >> 16) & 0xffff) else { return false }
        switch (native.data1 >> 8) & 0xff {
        case 0x0a:
            if native.data1 & 1 != 0 {
                guard consumedKeys.contains(key) else { return false }
                if key != .mute { _ = handle(key, native.modifierFlags) }
                return true
            }
            let handled = handle(key, native.modifierFlags)
            if handled { consumedKeys.insert(key) } else { consumedKeys.remove(key) }
            return handled
        case 0x0b:
            return consumedKeys.remove(key) != nil
        default:
            return false
        }
    }
}
