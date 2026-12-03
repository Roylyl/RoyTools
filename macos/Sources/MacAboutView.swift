import SwiftUI

struct MacAboutView: View {
    @Binding var appearance: Appearance
    #if ROYTOOLS_MAC_PROXY
    let vpn: VPNController
    #endif

    var body: some View {
        NavigationStack {
            Form {
                Section("应用信息") {
                    LabeledContent("应用版本", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "—")
                    #if ROYTOOLS_MAC_PROXY
                    LabeledContent("代理核心", value: "Mihomo")
                    if let version = vpn.snapshot?.version {
                        LabeledContent("规则版本", value: version)
                    }
                    #endif
                    NavigationLink {
                        AppUpdateSettingsView()
                    } label: {
                        Label("应用更新", systemImage: "arrow.down.circle")
                    }
                }
                Section("外观") {
                    Picker("主题", selection: $appearance) {
                        ForEach(Appearance.allCases) { option in
                            Text(option.title).tag(option)
                        }
                    }
                }
                #if ROYTOOLS_MAC_PROXY
                DiagnosticLogSection()
                #else
                DiagnosticLogSection(modules: [.music, .app])
                #endif
                Section("开源") {
                    Link(destination: URL(string: "https://github.com/Roylyl/RoyTools")!) {
                        Label("开源项目", systemImage: "chevron.left.forwardslash.chevron.right")
                    }
                    NavigationLink {
                        OpenSourceLicensesView()
                    } label: {
                        Label("开源许可", systemImage: "doc.text")
                    }
                }
            }
            .iPadContentWidth()
            .navigationTitle("关于")
        }
    }
}
