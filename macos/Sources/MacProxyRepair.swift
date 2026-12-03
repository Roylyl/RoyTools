#if ROYTOOLS_MAC_PROXY
import Darwin
import Foundation

enum MacProxyRepair {
    struct LaunchJob {
        var isRoyTools = false
        var hasPID = false
        var failedToSpawn = false
        var configurationFailure = false

        mutating func read(_ line: String) {
            let field = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if field == "system/com.roylyl.tools.mac.tun = {" { isRoyTools = true }
            if field.hasPrefix("pid = ") { hasPID = true }
            if field == "job state = spawn failed" { failedToSpawn = true }
            if field == "last exit code = 78" || field == "last exit code = 78: EX_CONFIG" {
                configurationFailure = true
            }
        }

        var isStoppedAfterConfigurationFailure: Bool {
            isRoyTools && !hasPID && failedToSpawn && configurationFailure
        }
    }

    // ServiceManagement does not expose active session ownership. Only replace a job
    // that launchd explicitly reports could not spawn. Unknown output must leave it alone.
    static func checkInactiveJob() async throws {
        let command = try MacProxyProcess(executable: URL(fileURLWithPath: "/bin/launchctl"),
                                          arguments: ["print", "system/com.roylyl.tools.mac.tun"])
        var job = LaunchJob()
        for await line in command.lines() { job.read(line) }
        await Task.detached { command.waitForExit() }.value
        guard job.isStoppedAfterConfigurationFailure else {
            throw VPNError.providerRejected("无法确认RoyTools旧后台服务已停止。请先退出其他RoyTools代理会话，并在系统设置中关闭RoyTools后台项。")
        }
        try checkNoProxyProcess()
    }

    // Use process names only; arguments can contain private configuration data.
    static func checkNoProxyProcess() throws {
        var query: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_ALL, 0]
        var size = 0
        guard sysctl(&query, 4, nil, &size, nil, 0) == 0, size > 0 else { throw unknownProcesses }
        let stride = MemoryLayout<kinfo_proc>.stride
        var records = [kinfo_proc](repeating: kinfo_proc(), count: size / stride + 64)
        size = records.count * stride
        let result = records.withUnsafeMutableBytes { bytes in
            sysctl(&query, 4, bytes.baseAddress, &size, nil, 0)
        }
        guard result == 0, size >= stride, size % stride == 0 else { throw unknownProcesses }
        let listed = records.prefix(size / stride)
        guard listed.contains(where: { $0.kp_proc.p_pid == 1 }),
              listed.contains(where: { $0.kp_proc.p_pid == getpid() }) else { throw unknownProcesses }
        for var record in listed {
            let name = withUnsafeBytes(of: &record.kp_proc.p_comm) {
                String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self)
            }
            if name == "RoyToolsMacTUN" || name == "RoyToolsMacCore" {
                throw VPNError.providerRejected("RoyTools代理进程仍在运行。请先从所属的RoyTools实例关闭代理，再试一次。")
            }
        }
    }

    private static var unknownProcesses: VPNError {
        .providerRejected("无法确认RoyTools代理进程是否空闲，已保留现有后台服务。")
    }
}
#endif
