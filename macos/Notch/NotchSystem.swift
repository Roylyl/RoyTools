import AppKit
import AudioToolbox
import Combine
import CoreAudio
import IOKit.ps
import SwiftUI

struct NotchBattery: Equatable {
    var percent: Int
    var charging: Bool
    var pluggedIn: Bool
    var lowPowerMode = false
    var minutesToFull: Int?
    var maxCapacityPercent: Int?

    // Boring Notch delivers one changed property per second, in this order.
    func changes(to next: Self) -> [Self] {
        var state = self
        var changes: [Self] = []
        func append<Value: Equatable>(_ key: WritableKeyPath<Self, Value>) {
            guard state[keyPath: key] != next[keyPath: key] else { return }
            state[keyPath: key] = next[keyPath: key]
            changes.append(state)
        }
        append(\.pluggedIn)
        append(\.percent)
        append(\.charging)
        append(\.lowPowerMode)
        append(\.minutesToFull)
        append(\.maxCapacityPercent)
        return changes
    }
}

struct NotchHUD: Equatable {
    enum Kind: Equatable {
        case volume, displayBrightness, keyboardBrightness

        var title: String {
            switch self {
            case .volume: "音量"
            case .displayBrightness: "屏幕亮度"
            case .keyboardBrightness: "键盘背光"
            }
        }
    }

    let kind: Kind
    let value: Double
    let isMuted: Bool
}

@MainActor
final class NotchSystem: ObservableObject {
    static let shared = NotchSystem()
    @Published private(set) var battery: NotchBattery?
    private var volume: Double?
    private var displayBrightness: Double?
    private var keyboardBrightness: Double?
    private var muted = false
    @Published private(set) var hud: NotchHUD?

    private let brightness = NotchBrightness()
    private lazy var mediaKeys = NotchMediaKeys { [weak self] key, modifiers in
        self?.enqueueMediaKey(key, modifiers: modifiers) ?? false
    }
    private var maintenanceTimer: Timer?
    private var observesAudioOutput = false
    private var hardwareObservers: Set<AnyCancellable> = []
    private var powerSource: CFRunLoopSource?
    private var powerModeObserver: AnyCancellable?
    private var lastBatterySample: NotchBattery?
    private var pendingBatteryUpdates: [NotchBattery] = []
    private var batteryDelivery: Task<Void, Never>?
    private var hideHUD: Task<Void, Never>?
    private var audioDevice = kAudioObjectUnknown
    private var canSetVolume = false
    private var hasHardwareMute = false
    private var softwareMuteRestore: [AudioObjectID: Double] = [:]
    private var audioSettleUntil = ContinuousClock.now

    private init() {}

    func start() {
        guard maintenanceTimer == nil else { return }
        startBatteryMonitoring()
        observesAudioOutput = NotchAudio.setOutputObservation(enabled: true)
        NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.refreshBrightness() }
            .store(in: &hardwareObservers)
        NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.didWakeNotification)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.resumeHardware() }
            .store(in: &hardwareObservers)
        refreshAudio(forceDeviceCheck: true)
        refreshBrightness()
        mediaKeys.synchronizePermission()
        // The settings page requests an immediate permission check. This low-frequency
        // fallback also picks up grants made directly in System Settings.
        let timer = Timer(timeInterval: 15, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.mediaKeys.synchronizePermission()
                // Some devices briefly lack controls while their audio driver is starting.
                if !self.observesAudioOutput || (self.audioDevice != kAudioObjectUnknown && self.volume == nil) {
                    self.refreshAudio(forceDeviceCheck: true)
                }
                if self.powerSource == nil { self.refreshBattery() }
            }
        }
        timer.tolerance = 3
        maintenanceTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    func stop() {
        maintenanceTimer?.invalidate()
        maintenanceTimer = nil
        hardwareObservers.removeAll()
        if observesAudioOutput {
            _ = NotchAudio.setOutputObservation(enabled: false)
            observesAudioOutput = false
        }
        if let powerSource { CFRunLoopSourceInvalidate(powerSource) }
        powerSource = nil
        powerModeObserver = nil
        resetBattery()
        mediaKeys.stop()
        hideHUD?.cancel()
        hideHUD = nil
        hud = nil
    }

    func requestMediaKeyPermission() {
        NotchMediaKeys.requestPermission()
        if maintenanceTimer != nil { mediaKeys.synchronizePermission() }
    }

    func mediaKeyPermissions(prompt: Bool) -> NotchPermissions {
        if prompt { NotchMediaKeys.requestPermission() }
        return mediaKeys.permissionStatus(intercepting: maintenanceTimer != nil)
    }

    func setVolume(_ level: Double) {
        _ = applyVolume(level)
    }

    private func applyVolume(_ level: Double) -> Bool {
        let device = NotchAudio.outputDevice()
        guard device == audioDevice, let value = normalized(level),
              NotchAudio.setVolume(Float32(value), on: device) else { return false }
        var newMuted = muted
        if hasHardwareMute {
            let shouldMute = value == 0
            if newMuted != shouldMute && NotchAudio.setMuted(shouldMute, on: device) { newMuted = shouldMute }
        } else if value > 0 {
            softwareMuteRestore[device] = nil
            newMuted = false
        } else {
            if softwareMuteRestore[device] == nil {
                let previous = volume ?? 0
                softwareMuteRestore[device] = previous > 0 ? previous : 0.2
            }
            newMuted = true
        }
        publishAudio(value, muted: newMuted)
        return true
    }

    func toggleMute() {
        _ = applyMute()
    }

    private func applyMute() -> Bool {
        let device = NotchAudio.outputDevice()
        guard device == audioDevice, let volume else { return false }
        if hasHardwareMute {
            guard NotchAudio.setMuted(!muted, on: device) else { return false }
            publishAudio(volume, muted: !muted)
        } else if let restore = softwareMuteRestore[device] {
            guard NotchAudio.setVolume(Float32(restore), on: device) else { return false }
            softwareMuteRestore[device] = nil
            publishAudio(restore, muted: false)
        } else {
            guard NotchAudio.setVolume(0, on: device) else { return false }
            softwareMuteRestore[device] = volume > 0 ? volume : 0.2
            publishAudio(0, muted: true)
        }
        return true
    }

    private func publishAudio(_ value: Double, muted: Bool) {
        // HAL setters may acknowledge before readback reflects the new value.
        audioSettleUntil = ContinuousClock.now + .milliseconds(300)
        if volume != value { volume = value }
        if self.muted != muted { self.muted = muted }
        showHUD(.volume, value: muted ? 0 : value, muted: muted)
    }

    func setDisplayBrightness(_ level: Double) {
        _ = applyDisplayBrightness(level)
    }

    private func applyDisplayBrightness(_ level: Double) -> Bool {
        guard let value = normalized(level), brightness.setDisplay(Float(value)) else { return false }
        displayBrightness = value
        showHUD(.displayBrightness, value: value)
        return true
    }

    func setKeyboardBrightness(_ level: Double) {
        _ = applyKeyboardBrightness(level)
    }

    private func applyKeyboardBrightness(_ level: Double) -> Bool {
        guard let value = normalized(level), brightness.setKeyboard(Float(value)) else { return false }
        keyboardBrightness = value
        showHUD(.keyboardBrightness, value: value)
        return true
    }

    private func enqueueMediaKey(_ key: NotchMediaKey, modifiers: NSEvent.ModifierFlags) -> Bool {
        guard maintenanceTimer != nil else { return false }
        let option = modifiers.contains(.option)
        let shift = modifiers.contains(.shift)
        if option && !shift { return true }
        let keyboard = modifiers.contains(.command) || key == .keyboardUp || key == .keyboardDown
        switch key {
        case .soundUp, .soundDown: guard canSetVolume && volume != nil else { return false }
        case .mute: guard (hasHardwareMute || canSetVolume) && volume != nil else { return false }
        default: guard (keyboard ? keyboardBrightness : displayBrightness) != nil else { return false }
        }
        let step = option && shift ? 1.0 / 64 : 1.0 / 16
        // Keep Core Audio and brightness I/O out of the synchronous event tap.
        DispatchQueue.main.async { [weak self] in
            guard let self, self.maintenanceTimer != nil else { return }
            switch key {
            case .soundUp, .soundDown:
                self.refreshAudio()
                if let volume = self.volume { self.setVolume(volume + (key == .soundUp ? step : -step)) }
            case .mute:
                self.refreshAudio()
                self.toggleMute()
            default:
                let delta = key == .keyboardUp || key == .brightnessUp ? step : -step
                if keyboard, let current = self.brightness.keyboard() {
                    self.setKeyboardBrightness(current + delta)
                } else if !keyboard, let current = self.brightness.display() {
                    self.setDisplayBrightness(current + delta)
                }
            }
        }
        return true
    }

    fileprivate func outputDeviceDidChange() {
        guard maintenanceTimer != nil else { return }
        refreshAudio(forceDeviceCheck: true)
    }

    private func resumeHardware() {
        guard maintenanceTimer != nil else { return }
        refreshAudio(forceDeviceCheck: true)
        refreshBrightness()
        refreshBattery()
        mediaKeys.synchronizePermission()
    }

    private func startBatteryMonitoring() {
        powerSource = IOPSNotificationCreateRunLoopSource({ context in
            guard let context else { return }
            let system = Unmanaged<NotchSystem>.fromOpaque(context).takeUnretainedValue()
            MainActor.assumeIsolated { system.refreshBattery() }
        }, Unmanaged.passUnretained(self).toOpaque())?.takeRetainedValue()
        if let powerSource { CFRunLoopAddSource(CFRunLoopGetMain(), powerSource, .commonModes) }
        powerModeObserver = NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.refreshBattery() }
        refreshBattery()
    }

    private func resetBattery() {
        batteryDelivery?.cancel()
        batteryDelivery = nil
        pendingBatteryUpdates.removeAll()
        lastBatterySample = nil
        if battery != nil { battery = nil }
    }

    private func refreshBattery() {
        guard let sample = Self.readBattery() else { resetBattery(); return }
        defer { lastBatterySample = sample }
        guard let previous = lastBatterySample else { battery = sample; return }
        pendingBatteryUpdates += previous.changes(to: sample)
        guard batteryDelivery == nil, !pendingBatteryUpdates.isEmpty else { return }
        batteryDelivery = Task { [weak self] in
            guard let self else { return }
            while !pendingBatteryUpdates.isEmpty {
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
                guard !Task.isCancelled else { return }
                let next = pendingBatteryUpdates.removeFirst()
                withAnimation(NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? nil : .default) {
                    self.battery = next
                }
            }
            batteryDelivery = nil
        }
    }

    private static func readBattery() -> NotchBattery? {
        guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
              let sources = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef] else { return nil }
        for source in sources {
            guard let values = IOPSGetPowerSourceDescription(info, source)?.takeUnretainedValue() as? [String: Any],
                  values[kIOPSTypeKey] as? String == kIOPSInternalBatteryType,
                  let current = values[kIOPSCurrentCapacityKey] as? Int,
                  let maximum = values[kIOPSMaxCapacityKey] as? Int, maximum > 0 else { continue }
            guard let charging = values[kIOPSIsChargingKey] as? Bool,
                  let supply = values[kIOPSPowerSourceStateKey] as? String else { continue }
            let percent = maximum <= 100 ? current : Int((Double(current) * 100 / Double(maximum)).rounded())
            return NotchBattery(percent: min(100, max(0, percent)), charging: charging, pluggedIn: supply == kIOPSACPowerValue,
                                lowPowerMode: ProcessInfo.processInfo.isLowPowerModeEnabled,
                                minutesToFull: values[kIOPSTimeToFullChargeKey] as? Int,
                                maxCapacityPercent: min(maximum, 100))
        }
        return nil
    }

    private func refreshAudio(forceDeviceCheck: Bool = false) {
        let device = NotchAudio.outputDevice()
        if forceDeviceCheck || device != audioDevice {
            audioDevice = device
            canSetVolume = NotchAudio.canSetVolume(on: device)
            hasHardwareMute = NotchAudio.canSetMute(on: device)
            audioSettleUntil = .now
        }
        if ContinuousClock.now >= audioSettleUntil {
            let nextVolume = NotchAudio.volume(of: device)
            if let nextVolume, nextVolume > 0 { softwareMuteRestore[device] = nil }
            let nextMuted = hasHardwareMute ? NotchAudio.isMuted(device) : softwareMuteRestore[device] != nil
            if volume != nextVolume { volume = nextVolume }
            if muted != nextMuted { muted = nextMuted }
        }
    }

    private func refreshBrightness() {
        displayBrightness = brightness.display()
        keyboardBrightness = brightness.keyboard()
    }

    private func showHUD(_ kind: NotchHUD.Kind, value: Double, muted: Bool = false) {
        hideHUD?.cancel()
        let animation: Animation? = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? nil : .smooth
        let next = NotchHUD(kind: kind, value: value, isMuted: muted)
        if hud != next { withAnimation(animation) { hud = next } }
        hideHUD = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
            guard !Task.isCancelled else { return }
            withAnimation(animation) { self?.hud = nil }
        }
    }

    private func normalized(_ value: Double) -> Double? {
        value.isFinite ? max(0, min(1, value)) : nil
    }
}

private enum NotchAudio {
    private static let output = kAudioObjectPropertyScopeOutput
    private static let main = kAudioObjectPropertyElementMain

    private static var defaultOutputAddress: AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultOutputDevice,
                                   mScope: kAudioObjectPropertyScopeGlobal, mElement: main)
    }

    private static let outputChanged: AudioObjectPropertyListenerProc = { _, _, _, _ in
        DispatchQueue.main.async { NotchSystem.shared.outputDeviceDidChange() }
        return noErr
    }

    static func setOutputObservation(enabled: Bool) -> Bool {
        var property = defaultOutputAddress
        let system = AudioObjectID(kAudioObjectSystemObject)
        if enabled {
            return AudioObjectAddPropertyListener(system, &property, outputChanged, nil) == noErr
        }
        return AudioObjectRemovePropertyListener(system, &property, outputChanged, nil) == noErr
    }

    static func outputDevice() -> AudioObjectID {
        read(AudioObjectID(kAudioObjectSystemObject), defaultOutputAddress, as: kAudioObjectUnknown) ?? kAudioObjectUnknown
    }

    static func volume(of device: AudioObjectID) -> Double? {
        guard device != kAudioObjectUnknown else { return nil }
        if let master = masterVolume(device) { return Double(master.value) }
        return channelVolumes(device).map(\.value).max().map(Double.init)
    }

    static func isMuted(_ device: AudioObjectID) -> Bool {
        device != kAudioObjectUnknown && read(device, address(kAudioDevicePropertyMute), as: UInt32(0)) == 1
    }

    static func canSetVolume(on device: AudioObjectID) -> Bool {
        guard device != kAudioObjectUnknown else { return false }
        if masterVolume(device, writableOnly: true) != nil { return true }
        return channelVolumes(device).contains { writable(device, $0.address) }
    }

    static func canSetMute(on device: AudioObjectID) -> Bool {
        return device != kAudioObjectUnknown && writable(device, address(kAudioDevicePropertyMute))
    }

    static func setVolume(_ value: Float32, on device: AudioObjectID) -> Bool {
        guard device != kAudioObjectUnknown else { return false }
        if let master = masterVolume(device, writableOnly: true), write(device, master.address, value: value) { return true }
        let channels = channelVolumes(device)
        guard let peak = channels.map(\.value).max() else { return false }
        var changed = false
        for channel in channels {
            // Scale both channels together when the device exposes no master control.
            let target = peak > 0 ? value * channel.value / peak : value
            if write(device, channel.address, value: target) { changed = true }
        }
        return changed
    }

    static func setMuted(_ muted: Bool, on device: AudioObjectID) -> Bool {
        return device != kAudioObjectUnknown && write(device, address(kAudioDevicePropertyMute), value: UInt32(muted ? 1 : 0))
    }

    private typealias Volume = (address: AudioObjectPropertyAddress, value: Float32)

    private static func masterVolume(_ device: AudioObjectID, writableOnly: Bool = false) -> Volume? {
        for selector in [kAudioHardwareServiceDeviceProperty_VirtualMainVolume, kAudioDevicePropertyVolumeScalar] {
            let property = address(selector)
            if (!writableOnly || writable(device, property)), let level = readVolume(device, property) {
                return (property, level)
            }
        }
        return nil
    }

    private static func channelVolumes(_ device: AudioObjectID) -> [Volume] {
        (1...4).compactMap { channel in
            let property = address(kAudioDevicePropertyVolumeScalar, element: UInt32(channel))
            return readVolume(device, property).map { (property, $0) }
        }
    }

    private static func readVolume(_ device: AudioObjectID, _ address: AudioObjectPropertyAddress) -> Float32? {
        guard let value = read(device, address, as: Float32(0)), value.isFinite else { return nil }
        return max(0, min(1, value))
    }

    private static func address(_ selector: AudioObjectPropertySelector, element: UInt32 = main) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: output, mElement: element)
    }

    private static func read<T>(_ device: AudioObjectID, _ property: AudioObjectPropertyAddress, as initial: T) -> T? {
        var address = property
        guard AudioObjectHasProperty(device, &address) else { return nil }
        var data = initial
        var size = UInt32(MemoryLayout<T>.size)
        let result = withUnsafeMutablePointer(to: &data) { pointer in
            AudioObjectGetPropertyData(device, &address, 0, nil, &size, UnsafeMutableRawPointer(pointer))
        }
        return result == noErr && size == MemoryLayout<T>.size ? data : nil
    }

    private static func writable(_ device: AudioObjectID, _ property: AudioObjectPropertyAddress) -> Bool {
        var address = property
        var settable = DarwinBoolean(false)
        return AudioObjectIsPropertySettable(device, &address, &settable) == noErr && settable.boolValue
    }

    private static func write<T>(_ device: AudioObjectID, _ property: AudioObjectPropertyAddress, value: T) -> Bool {
        guard writable(device, property) else { return false }
        var address = property
        var data = value
        return withUnsafePointer(to: &data) { pointer in
            AudioObjectSetPropertyData(device, &address, 0, nil, UInt32(MemoryLayout<T>.size), UnsafeRawPointer(pointer)) == noErr
        }
    }
}
