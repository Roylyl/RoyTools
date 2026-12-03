#!/usr/bin/env python3
"""Prepare the generated Mac Catalyst project without changing the iOS source."""

import plistlib
import re
import shutil
import sys
from pathlib import Path


def replace(text, old, new, *, count=1):
    if text.count(old) != count:
        raise ValueError(f"Unexpected iOS source for {old!r}")
    return text.replace(old, new)


def substitute(text, pattern, new):
    text, count = re.subn(pattern, new, text, count=1, flags=re.DOTALL)
    if count != 1:
        raise ValueError(f"Unexpected iOS source for {pattern!r}")
    return text


def prepare_project(ios):
    project = ios / "RoyTools.xcodeproj/project.pbxproj"
    text = project.read_text()
    for line in (
        "A40000000000000000000001 /* Embed App Extensions */,",
        "A20000000000000000000005 /* PBXTargetDependency */,",
        "A20000000000000000000009 /* PBXTargetDependency */,",
    ):
        text = replace(text, f"\t\t\t\t{line}\n", "")
    text = replace(text, "\t\t\t\tCODE_SIGN_ENTITLEMENTS = Config/App.entitlements;\n", "", count=2)
    text = replace(
        text,
        "PRODUCT_BUNDLE_IDENTIFIER = com.roylyl.tools;",
        "PRODUCT_BUNDLE_IDENTIFIER = com.roylyl.tools.mac;\n"
        "\t\t\t\tSUPPORTS_MACCATALYST = YES;\n"
        "\t\t\t\tDERIVE_MACCATALYST_PRODUCT_BUNDLE_IDENTIFIER = NO;",
        count=2,
    )
    project.write_text(text)

    info = ios / "Config/App-Info.plist"
    values = plistlib.loads(info.read_bytes())
    values.pop("CFBundleURLTypes", None)
    values["LSApplicationCategoryType"] = "public.app-category.music"
    info.write_bytes(plistlib.dumps(values, sort_keys=False))


def prepare_updates(app):
    updates = app / "Features/Settings/SettingsSupportViews.swift"
    text = updates.read_text()
    for old, new in (
        ("noIOSBuild", "noMacBuild"),
        ("hasIOSBuild", "hasMacBuild"),
        ("iOSBuilds", "macBuilds"),
        ('hasSuffix(".ipa")', 'hasSuffix(".dmg")'),
        ("查询iOS安装包", "查询Mac安装包"),
        ("查看iOS", "查看Mac"),
        ("暂无iOS安装包", "暂无Mac安装包"),
    ):
        text = text.replace(old, new)
    updates.write_text(text)


def prepare_diagnostics(ios):
    file = ios / "SharedTunnel/RoyToolsDiagnosticLog.swift"
    text = file.read_text()
    text = substitute(
        text,
        r'        guard let group = manager\.containerURL\(forSecurityApplicationGroupIdentifier:.*?(?=        var settings = URLResourceValues\(\))',
        '        var directory = try manager.url(for: .applicationSupportDirectory, in: .userDomainMask,\n'
        '                                        appropriateFor: nil, create: true)\n'
        '            .appending(path: "RoyTools/Diagnostics", directoryHint: .isDirectory)\n'
        '        try manager.createDirectory(at: directory, withIntermediateDirectories: true)\n',
    )
    file.write_text(text)


def prepare_playback(app):
    player = app / "Features/Music/MusicPlayer.swift"
    text = replace(player.read_text(), "    private func setOrder(_ next: PlaybackOrder) {\n",
                   "    func toggleNotchShuffle() { setOrder(order == .shuffle ? .repeatAll : .shuffle) }\n"
                   "    func toggleNotchRepeat() { setOrder(order == .repeatOne ? .repeatAll : .repeatOne) }\n\n"
                   "    private func setOrder(_ next: PlaybackOrder) {\n")
    player.write_text(text)
    file = app / "Features/Music/MusicWidgetPlayback.swift"
    text = file.read_text()
    text = substitute(text, r"        let vpn = VPNController\.shared\n.*?(?=        try Task\.checkCancellation\(\))", "")
    text = replace(text, "        VPNController.shared.setBackgroundPlaybackActive(playingAudio)\n", "")
    text = replace(
        text,
        "        let (snapshot, playingAudio) = withObservationTracking {\n"
        "            (makeSnapshot(), player.isPlaying && !player.isBuffering)",
        "        let snapshot = withObservationTracking {\n"
        "            makeSnapshot()",
    )
    text = replace(
        text,
        "        let snapshot = makeSnapshot()\n"
        "        if snapshot.trackID == nil {\n"
        "            RoyToolsWidgetData.saveMusic(snapshot)\n"
        "        } else {\n"
        "            publish(snapshot)\n"
        "        }",
        "        publish(makeSnapshot())",
    )
    text = replace(text, "        RoyToolsWidgetData.saveMusic(snapshot)\n", "", count=2)
    text = replace(text, "        guard let bytes, let image = MusicCover.thumbnail(bytes, pixels: 108) else {", "        guard bytes != nil else {")
    text = replace(text, "        var snapshot = makeSnapshot()\n        snapshot.artwork = image.jpegData(compressionQuality: 0.8)\n", "")
    file.write_text(text)


def prepare_mac_music_navigation(app):
    file = app / "Features/Music/MusicView.swift"
    text = replace(file.read_text(), "struct MusicView: View {\n    let catalog: MusicCatalogStore\n    let player: MusicPlayer\n",
                   "struct MusicView: View {\n    let catalog: MusicCatalogStore\n    let player: MusicPlayer\n"
                   "    @Binding var macFavoritesRequest: Int\n    @State private var macShowsFavorites = false\n")
    text = replace(text, '                .navigationTitle("音乐")\n', '''                .navigationTitle("音乐")
                .onChange(of: macFavoritesRequest, initial: true) { _, request in
                    guard request > 0 else { return }
                    macShowsFavorites = true
                    macFavoritesRequest = 0
                }
                .navigationDestination(isPresented: $macShowsFavorites) {
                    if let current = catalog.catalog {
                        PlaylistsView(catalog: current, player: player).macFavorites()
                    } else {
                        ProgressView("正在加载曲库")
                    }
                }
''')
    text = replace(text,
                   "    private func playlist(title: String, icon: String, items: [String]) -> some View {\n",
                   '''    func macFavorites() -> some View {
        playlistScreen(title: "我喜欢", items: catalog.appleMusic.favorites).screen
    }

    private func playlistScreen(title: String, items: [String]) -> (screen: TrackList, count: Int) {
''')
    text = replace(text, r'''        return NavigationLink {
            TrackList(title: title, tracks: tracks, player: player, catalog: catalog,
                      playlist: MusicPlaylistDetail(unavailable: unavailable, updatedAt: updated))
        } label: {
            LabeledContent {
                Text("\(tracks.count + unavailable.count)首")
''', r'''        return (TrackList(title: title, tracks: tracks, player: player, catalog: catalog,
                          playlist: MusicPlaylistDetail(unavailable: unavailable, updatedAt: updated)),
                tracks.count + unavailable.count)
    }

    private func playlist(title: String, icon: String, items: [String]) -> some View {
        let playlist = playlistScreen(title: title, items: items)
        return NavigationLink {
            playlist.screen
        } label: {
            LabeledContent {
                Text("\(playlist.count)首")
''')
    file.write_text(text)


def swift_method(text, name, implementation):
    return substitute(text, rf"(?m)^    (?:private )?func {name}\([^\n]*\n.*?^    }}\n", implementation)


def prepare_proxy(ios, app):
    controller = app / "Features/Proxy/VPNController.swift"
    text = controller.read_text()
    text = replace(text, "    static let shared = VPNController()\n",
                   "    static let shared = VPNController()\n"
                   "    @ObservationIgnored private let macProxy = MacProxyService()\n"
                   "    private(set) var macProxyTransport = MacProxyTransport.saved\n"
                   "    var macProxyRecoveryPending: Bool { !isEnabled && macProxy.hasRecovery }\n\n"
                   "    var macProxyAwaitingApproval: Bool { macProxy.authorization.isWaiting }\n"
                   "    var macProxyServiceAuthorized: Bool { macProxy.authorization.isAuthorized }\n"
                   "    var macProxyPermissionPrompt: Bool { macProxy.authorization.showsPrompt }\n\n"
                   "    func requestMacProxyPermission() async {\n"
                   "        await perform(\"授权后台服务\") { try await macProxy.authorization.authorize() }\n"
                   "    }\n\n"
                   "    func openMacProxyPermissions(alwaysOpen: Bool = false) {\n"
                   "        do {\n"
                   "            try macProxy.authorization.openSettings(alwaysOpen: alwaysOpen)\n"
                   "            errorMessage = nil\n"
                   "        } catch {\n"
                   "            errorMessage = Self.describeVPNError(error)\n"
                   "        }\n"
                   "    }\n\n"
                   "    func dismissMacProxyPrompt() { macProxy.authorization.dismissPrompt() }\n"
                   "    func cancelMacProxyApproval() { macProxy.authorization.cancel() }\n\n"
                   "    func selectMacProxyTransport(_ transport: MacProxyTransport) {\n"
                   "        guard !isEnabled, !isTransitioning, !busy else { return }\n"
                   "        macProxyTransport = transport\n"
                   "        UserDefaults.standard.set(transport.rawValue, forKey: MacProxyTransport.preference)\n"
                   "    }\n\n"
                   "    func restoreMacProxySettings() async {\n"
                   "        await perform(\"恢复系统代理\") { try await macProxy.restore() }\n"
                   "    }\n")
    text = replace(text, "    @ObservationIgnored private var manager: NETunnelProviderManager?\n", "")
    text = replace(text, "    @ObservationIgnored private var events: Task<Void, Never>?\n", "")
    text = substitute(text, r"(?<=snapshot = await rules.current\(\)\n)        do \{\n.*?        observeStatus\(\)\n",
                      """        status = .disconnected
        restored = true
        macProxy.onUnexpectedExit = { [weak self] in
            guard let self, self.status == .connected else { return }
            self.proxyConfigurationRevision &+= 1
            self.status = .disconnected
            self.refreshStatus()
            self.errorMessage = "本机代理核心已退出，代理已断开。"
            RoyToolsDiagnosticLog.record(.proxy, "本机代理意外退出", level: .error, outcome: .failed)
            self.publishWidgetState()
        }
        await macProxy.refreshRecoveryState()
""")
    text = swift_method(text, "enabledManager", "")
    text = swift_method(text, "observeStatus", "")
    text = replace(text, "        let next = manager?.connection.status ?? .invalid\n", "        let next = status\n")
    text = replace(text, "                stopTunnel()\n", "")
    text = replace(text, "            if profile?.id == saved.id {\n",
                   "            if profile?.id == saved.id {\n"
                   "                if isRunning { try await stopTunnel() }\n")
    text = swift_method(text, "setPower", """    func startMacProxyAtLogin() async {
        await restoreIfNeeded()
        guard !isEnabled, !isTransitioning else { return }
        await perform("登录时启动代理") { try await setPower(true, mayRegisterVPN: false) }
    }

    private func setPower(_ on: Bool, mayRegisterVPN: Bool) async throws {
        guard on else { try await stopTunnel(); return }
        guard let profile else { throw VPNError.missingProfile }
        let config = try configuration(profile: profile, mode: mode, group: selectedGroup, node: selectedNode)
        status = .connecting
        do {
            try await macProxy.prepareForStart(allowUserInteraction: mayRegisterVPN)
            if mode == .music {
                startingMusicDomains = config.musicDomains
                MusicNetwork.shared.expectProxy(domains: config.musicDomains)
            }
            let reply = try await macProxy.start(config, transport: macProxyTransport)
            guard macProxy.isRunning else { throw VPNError.sessionUnavailable }
            try? RoyToolsTunnelStorage.saveApplied(config)
            status = .connected
            accept(reply, fallbackMode: config.mode)
        } catch {
            status = .disconnected
            refreshStatus()
            throw error
        }
    }
""")
    text = swift_method(text, "stopTunnel", """    private func stopTunnel() async throws {
        status = .disconnecting
        do {
            try await macProxy.stop()
            status = .disconnected
        } catch {
            status = macProxy.isRunning ? .connected : .disconnected
            refreshStatus()
            throw error
        }
        refreshStatus()
    }
""")
    text = replace(text, "        try RoyToolsTunnelStorage.saveRequested(config)\n"
                         "        let reply = try await request(.reload, timeout: 90)\n",
                   "        let reply = try await macProxy.reload(config)\n"
                   "        try? RoyToolsTunnelStorage.saveApplied(config)\n")
    text = replace(text, "    private func pollCounters() async {\n        guard isRunning else { return }\n",
                   "    private func pollCounters() async {\n        guard isRunning, !busy else { return }\n"
                   "        if !macProxy.isRunning {\n"
                   "            await perform(\"本机代理退出\") { try await stopTunnel() }\n"
                   "            return\n"
                   "        }\n")
    text = swift_method(text, "providerReply", """    private func providerReply(_ message: Data, timeout: TimeInterval) async throws -> RoyToolsTunnelReply {
        if let command = try? JSONDecoder().decode(RoyToolsTunnelCommand.self, from: message) {
            return try await macProxy.request(command.rawValue, timeout: timeout)
        }
        return try await macProxy.request("latencies", payload: message, timeout: timeout)
    }
""")
    controller.write_text(text.replace("VPN连接", "代理连接").replace("开启VPN", "开启代理")
                               .replace("关闭VPN", "关闭代理").replace("VPN扩展", "本机代理"))

    configuration = ios / "SharedTunnel/RoyToolsTunnelConfiguration.swift"
    text = substitute(configuration.read_text(), r"(?m)^    private static func sharedVPNDirectory\(\)[^\n]*\n.*?^    }\n",
                      '    private static func sharedVPNDirectory() throws -> URL {\n'
                      '        URL.applicationSupportDirectory.appending(path: "RoyToolsMacProxy/Session", directoryHint: .isDirectory)\n'
                      '    }\n')
    configuration.write_text(text)

    view = app / "Features/Proxy/ProxyView.swift"
    text = view.read_text().replace("VPN开关", "代理开关").replace("开启VPN", "开启代理")
    text = text.replace("进入隧道的流量", "交给RoyTools的流量").replace("请让iPhone连接Wi-Fi。", "请确认Mac已连接Wi-Fi。")
    text = text.replace("请在iPhone上开启个人热点，并让另一台设备连入。",
                        "使用Mac的互联网共享时，请先让另一台设备连入。")
    text = text.replace("个人热点地址", "互联网共享地址").replace("Wi-Fi或热点", "Wi-Fi或共享网络")
    text = replace(text, '''                    VStack(alignment: .leading, spacing: 3) {
                        Text("代理开关")
                        Text(vpn.statusText)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
                .disabled(!vpn.canToggle)''', '''                    HStack(spacing: 8) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("代理开关")
                            if !vpn.isTransitioning {
                                Text(vpn.statusText)
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        Spacer(minLength: 8)
                        if vpn.isTransitioning {
                            ProgressView()
                                .controlSize(.small)
                                .accessibilityHidden(true)
                        }
                    }
                }
                .accessibilityLabel("代理开关")
                .accessibilityValue(Text(vpn.macProxyAwaitingApproval && vpn.isTransitioning
                                         ? "等待后台服务授权" : vpn.statusText))
                .disabled(!vpn.canToggle)''')
    text = replace(text, "                trafficRates\n", """
                Picker("接管方式", selection: Binding(
                    get: { vpn.macProxyTransport },
                    set: { vpn.selectMacProxyTransport($0) }
                )) {
                    Text("系统代理").tag(MacProxyTransport.system)
                    Text("TUN模式").tag(MacProxyTransport.tun)
                }
                .pickerStyle(.segmented)
                .disabled(vpn.isEnabled || vpn.isTransitioning || vpn.busy)
                Button {
                    if vpn.macProxyServiceAuthorized || vpn.macProxyAwaitingApproval {
                        vpn.openMacProxyPermissions(alwaysOpen: true)
                    } else {
                        Task { await vpn.requestMacProxyPermission() }
                    }
                } label: {
                    Label(vpn.macProxyAwaitingApproval ? "等待后台服务授权" : (vpn.macProxyServiceAuthorized ? "后台服务已获准" : "后台服务授权"),
                          systemImage: vpn.macProxyServiceAuthorized ? "checkmark.circle" : "gearshape")
                }
                .disabled(vpn.busy && !vpn.macProxyAwaitingApproval)
                if vpn.macProxyAwaitingApproval {
                    Button("取消", role: .cancel, action: vpn.cancelMacProxyApproval)
                }
                if vpn.macProxyRecoveryPending {
                    Button("恢复系统代理") { Task { await vpn.restoreMacProxySettings() } }
                        .disabled(vpn.busy)
                }
                trafficRates
""")
    text = replace(text, '''                if vpn.isTransitioning || (vpn.busy && !vpn.checkingRules) {
                    ProgressView(vpn.isTransitioning ? vpn.statusText : "正在处理…")
                }
''', "")
    text = replace(text, '        .navigationTitle("代理")\n', """        .navigationTitle("代理")
        .alert("允许RoyTools在后台运行？", isPresented: Binding(
            get: { vpn.macProxyPermissionPrompt },
            set: { if !$0 { vpn.dismissMacProxyPrompt() } }
        )) {
            Button("取消", role: .cancel, action: vpn.cancelMacProxyApproval)
            Button("打开系统设置") { vpn.openMacProxyPermissions() }
        } message: {
            Text("请在“登录项与扩展”中允许RoyTools后台运行。批准后，RoyTools会继续当前操作。")
        }
""")
    view.write_text(text)
    nodes = app / "Features/Proxy/ProxyNodesView.swift"
    nodes.write_text(nodes.read_text().replace("连接VPN后", "开启代理后"))


def main():
    ios = Path(sys.argv[1])
    proxy_enabled = len(sys.argv) > 2 and sys.argv[2] == "proxy"
    sources = Path(__file__).resolve().parent / "Sources"
    app = ios / "RoyTools"
    prepare_project(ios)
    prepare_updates(app)
    prepare_diagnostics(ios)
    prepare_playback(app)
    prepare_mac_music_navigation(app)
    if proxy_enabled:
        prepare_proxy(ios, app)
    shutil.copyfile(sources / "RoyToolsApp.swift", app / "RoyToolsApp.swift")
    shutil.copytree(sources, app / "MacPlatform", ignore=shutil.ignore_patterns("RoyToolsApp.swift"))
    for name in ("RoyToolsNotchPreferences.swift", "NotchPermissions.swift"):
        shutil.copyfile(sources.parent / "Notch" / name, app / "MacPlatform" / name)


if __name__ == "__main__":
    main()
