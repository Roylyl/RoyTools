import SwiftUI

struct MacNotchSettingsView: View {
    @Binding var preferences: RoyToolsNotchPreferences

    var body: some View {
        Form {
            Section("显示") {
                Toggle("启用刘海面板", isOn: $preferences.enabled)
                Picker("显示位置", selection: $preferences.showOnAllDisplays) {
                    Text("主显示器").tag(false)
                    Text("所有显示器").tag(true)
                }
                .pickerStyle(.menu)
                Toggle("在无刘海的显示器上显示", isOn: $preferences.showOnNonNotchedDisplays)
            }
        }
        .formStyle(.grouped)
        .iPadContentWidth(720)
        .navigationTitle("刘海")
    }
}
