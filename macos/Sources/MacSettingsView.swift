import ServiceManagement
import SwiftUI

enum MacLoginOptions {
    case notch, proxy

    var key: String { self == .notch ? MacLoginLaunch.notchKey : MacLoginLaunch.proxyKey }
    var enabled: Bool { UserDefaults.standard.bool(forKey: key) }

    @MainActor private static var checkedProxy = false

    @MainActor static func takeProxyLoginRequest() -> Bool {
        guard !checkedProxy else { return false }
        checkedProxy = true
        return Self.proxy.enabled
    }
}

struct MacSettingsView: View {
    @State private var permissions = MacPermissionCenter.shared
    @AppStorage(MacLoginOptions.notch.key) private var notchAtLogin = false
    @AppStorage(MacLoginOptions.proxy.key) private var proxyAtLogin = false
    @State private var loginStatus = MacMenuBridge.loginItemStatus
    @State private var changingLogin = false
    @State private var requestedAccessibility = false
    @State private var showsProxyRepair = false
    @State private var error: String?
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Form {
            Section {
                LabeledContent {
                    switch permissions.accessibility {
                    case .granted: Text("已允许")
                    case .notGranted:
                        Text("未允许")
                        if requestedAccessibility {
                            Button("打开系统设置") { permissions.openAccessibilitySettings() }
                        } else {
                            Button("申请授权") { requestAccessibility() }
                        }
                    case .unchecked, .unavailable:
                        Text(permissions.accessibility == .unchecked ? "尚未检测" : "暂时无法检测")
                        Button("申请授权") { requestAccessibility() }
                    }
                } label: {
                    Label("辅助功能", systemImage: "accessibility")
                }
                #if ROYTOOLS_MAC_PROXY
                LabeledContent {
                    switch permissions.proxy {
                    case .enabled: Text("已获准，可连接")
                    case .checking: Text(permissions.repairingProxy ? "正在修复后台服务" : "正在检查连接")
                    case .signatureMismatch, .unreachable:
                        Text(permissions.proxy == .signatureMismatch ? "签名不匹配" : "已获准，连接失败")
                        Button("修复后台服务") { showsProxyRepair = true }
                    case .requiresApproval:
                        Text("等待批准")
                        Button("打开系统设置") { permissions.openProxySettings() }
                    case .notRegistered:
                        Text("未注册")
                        Button("申请授权") {
                            do { try permissions.requestProxyApproval() }
                            catch { self.error = error.localizedDescription }
                        }
                    case .unavailable: Text("后台服务不可用")
                    }
                } label: {
                    Label("代理后台服务", systemImage: "network")
                }
                .alert("重新注册RoyTools后台服务？", isPresented: $showsProxyRepair) {
                    Button("取消", role: .cancel) {}
                    Button("重新注册") {
                        Task {
                            do { try await permissions.repairProxyService() }
                            catch { self.error = error.localizedDescription }
                        }
                    }
                } message: {
                    Text("RoyTools会检查是否有代理会话，再为当前版本重新注册停用的后台服务，并验证连接。macOS可能要求再次批准。")
                }
                #endif
            } header: {
                Text("权限")
            } footer: {
                if permissions.accessibility == .notGranted {
                    Text("若辅助功能列表里的RoyTools已开启，这里仍显示未允许，请移除旧条目，再用「＋」添加「应用程序」中的RoyTools。")
                }
            }
            Section {
                Toggle("刘海自启动", isOn: loginBinding(.notch))
                    .disabled(changingLogin)
                #if ROYTOOLS_MAC_PROXY
                Toggle("代理自启动", isOn: loginBinding(.proxy))
                    .disabled(changingLogin)
                #endif
                LabeledContent("系统登录项") {
                    Text(loginStatusText)
                    if loginStatus == .requiresApproval {
                        Button("打开系统设置") { SMAppService.openSystemSettingsLoginItems() }
                    } else if (notchAtLogin || proxyAtLogin) && loginStatus != .enabled {
                        Button("重新注册") { changeLoginItem(true) }
                            .disabled(changingLogin)
                    }
                }
            } header: {
                Text("登录时启动")
            } footer: {
                Text("登录后在菜单栏运行。点菜单栏图标，选择「显示RoyTools」可打开主窗口。")
            }
            Section {
                NavigationLink {
                    Form {
                        #if ROYTOOLS_MAC_PROXY
                        DiagnosticLogSection()
                        #else
                        DiagnosticLogSection(modules: [.music, .app])
                        #endif
                    }
                    .iPadContentWidth()
                    .navigationTitle("运行日志")
                } label: {
                    Label("日志记录与导出", systemImage: "doc.text")
                }
            }
        }
        .formStyle(.grouped)
        .buttonStyle(.borderless)
        .iPadContentWidth(720)
        .navigationTitle("设置")
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                permissions.refresh()
                loginStatus = MacMenuBridge.loginItemStatus
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
            }
        }
        .alert("设置未完成", isPresented: Binding(
            get: { error != nil }, set: { if !$0 { error = nil } }
        )) {
            Button("好", role: .cancel) {}
        } message: {
            Text(error ?? "")
        }
    }

    private func requestAccessibility() {
        requestedAccessibility = true
        permissions.requestAccessibility()
    }

    private var loginStatusText: String {
        switch loginStatus {
        case .enabled: "已启用"
        case .requiresApproval: "等待批准"
        case .notRegistered: "未启用"
        case .notFound: notchAtLogin || proxyAtLogin ? "未找到登录项" : "未启用"
        @unknown default: "未知"
        }
    }

    private func loginBinding(_ option: MacLoginOptions) -> Binding<Bool> {
        Binding {
            option == .notch ? notchAtLogin : proxyAtLogin
        } set: { enabled in
            let otherEnabled = option == .notch ? proxyAtLogin : notchAtLogin
            changeLoginItem(enabled || otherEnabled) {
                if option == .notch { notchAtLogin = enabled } else { proxyAtLogin = enabled }
            }
        }
    }

    private func changeLoginItem(_ enabled: Bool, didChange: @escaping () -> Void = {}) {
        guard !changingLogin else { return }
        changingLogin = true
        Task {
            defer {
                loginStatus = MacMenuBridge.loginItemStatus
                changingLogin = false
            }
            do {
                try await MacMenuBridge.setLoginItemEnabled(enabled)
                didChange()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
