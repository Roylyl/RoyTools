// swiftc -D ROYTOOLS_MAC_PROXY -parse-as-library macos/Sources/MacProxyHandoff.swift macos/Tests/MacProxyHandoffTests.swift -o /tmp/handoff && /tmp/handoff
private enum Step: Error {
    case systemOn, systemOff, attach, detach, recover
}

@MainActor
private final class FakeService: MacProxyHandoff {
    var active: Set<MacProxyTransport>
    var calls: [Step] = []
    let failures: [Step]

    init(from source: MacProxyTransport, failures: [Step]) {
        active = [source]
        self.failures = failures
    }

    private func apply(_ step: Step) throws {
        calls.append(step)
        // Model an error reply after the system proxy was already removed.
        if step == .systemOff { active.remove(.system) }
        precondition(!active.isEmpty, "Lost both paths during \(calls)")
        if failures.contains(step) { throw step }
        switch step {
        case .systemOn: active.insert(.system)
        case .detach: active.remove(.tun)
        case .attach: active.insert(.tun)
        case .systemOff, .recover: break
        }
        precondition(!active.isEmpty, "Lost both paths during \(calls)")
    }

    func setSystemProxy(_ enabled: Bool) async throws { try apply(enabled ? .systemOn : .systemOff) }
    func attachTunnel() async throws { try apply(.attach) }
    func detachTunnel() async throws { try apply(.detach) }
    func handoffNeedsRecovery() { calls.append(.recover) }
}

@main
@MainActor
private struct MacProxyHandoffTests {
    static func check(_ target: MacProxyTransport, failing failures: [Step] = [],
                      calls: [Step], active: Set<MacProxyTransport>) async {
        let service = FakeService(from: target == .tun ? .system : .tun, failures: failures)
        do {
            try await service.handoff(to: target)
            precondition(failures.isEmpty, "Expected failure in \(calls)")
        } catch {
            precondition(error as? Step == failures.first, "Unexpected error in \(calls): \(error)")
        }
        precondition(service.calls == calls, "Expected \(calls), got \(service.calls)")
        precondition(service.active == active, "Unexpected final state after \(calls): \(service.active)")
    }

    static func main() async {
        await check(.tun, calls: [.attach, .systemOff], active: [.tun])
        await check(.system, calls: [.systemOn, .detach], active: [.system])

        await check(.tun, failing: [.attach], calls: [.attach], active: [.system])
        await check(.system, failing: [.systemOn], calls: [.systemOn], active: [.tun])
        await check(.tun, failing: [.systemOff], calls: [.attach, .systemOff, .systemOn, .detach], active: [.system])
        await check(.system, failing: [.detach], calls: [.systemOn, .detach, .systemOff], active: [.tun])

        await check(.tun, failing: [.systemOff, .systemOn],
                    calls: [.attach, .systemOff, .systemOn, .recover], active: [.tun])
        await check(.tun, failing: [.systemOff, .detach],
                    calls: [.attach, .systemOff, .systemOn, .detach, .recover], active: [.system, .tun])
        await check(.system, failing: [.detach, .systemOff],
                    calls: [.systemOn, .detach, .systemOff, .recover], active: [.tun])
        print("PASS: Mac proxy handoff, rollback and recovery")
    }
}
