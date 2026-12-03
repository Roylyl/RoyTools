import CoreGraphics
import Darwin
import Foundation
import IOKit.graphics
import ObjectiveC

@MainActor
final class NotchBrightness {
    private typealias DisplayGet = @convention(c) (CGDirectDisplayID, UnsafeMutablePointer<Float>) -> Int32
    private typealias DisplaySet = @convention(c) (CGDirectDisplayID, Float) -> Int32
    private typealias KeyboardGet = @convention(c) (NSObject, Selector, UInt64) -> Float
    private typealias KeyboardSet = @convention(c) (NSObject, Selector, Float, UInt64) -> ObjCBool

    // Apple Silicon display and keyboard controls are optional for a locally distributed Mac build.
    private lazy var displayLibrary = dlopen("/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices",
                                            RTLD_LAZY | RTLD_LOCAL)
    private lazy var displayGet = displayLibrary.flatMap { dlsym($0, "DisplayServicesGetBrightness") }
        .map { unsafeBitCast($0, to: DisplayGet.self) }
    private lazy var displaySet = displayLibrary.flatMap { dlsym($0, "DisplayServicesSetBrightness") }
        .map { unsafeBitCast($0, to: DisplaySet.self) }
    private lazy var keyboardClient: NSObject? = {
        guard dlopen("/System/Library/PrivateFrameworks/CoreBrightness.framework/CoreBrightness", RTLD_LAZY | RTLD_LOCAL) != nil,
              let type = NSClassFromString("KeyboardBrightnessClient") as? NSObject.Type else { return nil }
        return type.init()
    }()
    private let keyboardID: UInt64 = 1
    private let keyboardRead = NSSelectorFromString("brightnessForKeyboard:")
    private let keyboardWrite = NSSelectorFromString("setBrightness:forKeyboard:")

    func display() -> Double? {
        guard let displayID = builtInDisplay() else { return nil }
        var level: Float = 0
        if let displayGet, displayGet(displayID, &level) == 0, let value = valid(level) { return value }
        guard let service = legacyService(for: displayID) else { return nil }
        defer { IOObjectRelease(service) }
        guard IODisplayGetFloatParameter(service, 0, kIODisplayBrightnessKey as CFString, &level) == kIOReturnSuccess
        else { return nil }
        return valid(level)
    }

    func setDisplay(_ value: Float) -> Bool {
        guard let displayID = builtInDisplay() else { return false }
        if let displaySet, displaySet(displayID, value) == 0 { return true }
        guard let service = legacyService(for: displayID) else { return false }
        defer { IOObjectRelease(service) }
        return IODisplaySetFloatParameter(service, 0, kIODisplayBrightnessKey as CFString, value) == kIOReturnSuccess
    }

    func keyboard() -> Double? {
        guard builtInDisplay() != nil, let client = keyboardClient,
              let implementation = method(client, selector: keyboardRead, returnTypes: ["f"]) else { return nil }
        return valid(unsafeBitCast(implementation, to: KeyboardGet.self)(client, keyboardRead, keyboardID))
    }

    func setKeyboard(_ value: Float) -> Bool {
        guard builtInDisplay() != nil, let client = keyboardClient,
              let implementation = method(client, selector: keyboardWrite, returnTypes: ["B", "c"]) else { return false }
        return unsafeBitCast(implementation, to: KeyboardSet.self)(client, keyboardWrite, value, keyboardID).boolValue
    }

    private func method(_ client: NSObject, selector: Selector, returnTypes: Set<Character>) -> IMP? {
        guard let type = object_getClass(client), let method = class_getInstanceMethod(type, selector),
              let encoding = method_getTypeEncoding(method), let returnType = String(cString: encoding).first,
              returnTypes.contains(returnType) else { return nil }
        return method_getImplementation(method)
    }

    private func builtInDisplay() -> CGDirectDisplayID? {
        let main = CGMainDisplayID()
        if CGDisplayIsBuiltin(main) != 0 { return main }
        var displays = [CGDirectDisplayID](repeating: 0, count: 16)
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(UInt32(displays.count), &displays, &count) == .success else { return nil }
        return displays.prefix(Int(count)).first { CGDisplayIsBuiltin($0) != 0 }
    }

    private func legacyService(for displayID: CGDirectDisplayID) -> io_service_t? {
        var iterator: io_iterator_t = 0
        guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IODisplayConnect"), &iterator) == kIOReturnSuccess
        else { return nil }
        defer { IOObjectRelease(iterator) }
        while case let service = IOIteratorNext(iterator), service != 0 {
            if let fields = IODisplayCreateInfoDictionary(service, 0)?.takeRetainedValue() as? [String: Any],
               fields[kDisplayVendorID] as? UInt32 == CGDisplayVendorNumber(displayID),
               fields[kDisplayProductID] as? UInt32 == CGDisplayModelNumber(displayID) {
                return service
            }
            IOObjectRelease(service)
        }
        return nil
    }

    private func valid(_ value: Float) -> Double? {
        value.isFinite && (0...1).contains(value) ? Double(value) : nil
    }
}
