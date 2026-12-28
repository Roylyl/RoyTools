import SwiftUI
import UIKit

@main
@MainActor
struct RoyToolsApp: App {
    private enum Destination: String, CaseIterable, Identifiable {
        #if ROYTOOLS_MAC_PROXY
        case proxy
        #endif
        case music, notch, settings, about

        var id: Self { self }

        var label: Label<Text, Image> {
            switch self {
            case .music: Label("音乐", systemImage: "music.note")
            #if ROYTOOLS_MAC_PROXY
            case .proxy: Label("代理", systemImage: "globe")
            #endif
            case .notch: Label("刘海", systemImage: "rectangle.topthird.inset.filled")
            case .settings: Label("设置", systemImage: "gearshape")
            case .about: Label("关于", systemImage: "info.circle")
            }
        }
    }

    @AppStorage("appearance") private var appearance = Appearance.system
    @Environment(\.scenePhase) private var scenePhase
    @State private var player = MusicPlayer.shared
    @State private var catalog = MusicCatalogStore.shared
    #if ROYTOOLS_MAC_PROXY
    @State private var proxy = VPNController.shared
    #endif
    @AppStorage("lastDestination") private var destination: Destination = .music
    @State private var musicNavigation = MusicNavigation(defaults: .standard)
    @State private var showsPlayer = false
    @State private var showsLaunchTransition = true
    @State private var quitting = false
    @State private var notchPreferences: RoyToolsNotchPreferences
    @State private var notchArtwork: Data?

    private var onPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    init() {
        let login = MacMenuBridge.isSilentLoginLaunch
        var preferences = RoyToolsNotchPreferences.load()
        if login { preferences.enabled = MacLoginOptions.notch.enabled }
        _notchPreferences = State(initialValue: preferences)
        _showsLaunchTransition = State(initialValue: !login)
        MacMenuBridge.install()
        RoyToolsDiagnosticLog.record(.app, "RoyTools启动")
    }

    var body: some Scene {
        WindowGroup {
            LaunchTransition(isPresented: $showsLaunchTransition) { content }
                .modifier(MusicSessionLifecycle(catalog: catalog, player: player))
                .preferredColorScheme(appearance.colorScheme)
                .fullScreenCover(isPresented: $showsPlayer) {
                    NowPlayingView(player: player, catalog: catalog)
                }
                .onChange(of: scenePhase, initial: true) { _, phase in
                    #if ROYTOOLS_MAC_PROXY
                    proxy.setForeground(phase == .active)
                    #endif
                    if phase == .active {
                        RoyToolsDiagnosticLog.record(.app, "应用进入前台")
                    }
                    if phase == .background {
                        showsLaunchTransition = false
                        RoyToolsDiagnosticLog.record(.app, "应用进入后台")
                    }
                }
                .onChange(of: menuState, initial: true) { _, state in
                    MacMenuBridge.install()
                    MacMenuBridge.publish(state)
                }
                .onChange(of: notchPreferences) { old, current in
                    current.save(persistEnabled: old.enabled != current.enabled)
                }
                .onChange(of: notchPlayback, initial: true) { _, state in
                    if let state { publishNotchPlayback(state) }
                }
                .task(id: notchPlayback?.artworkURL) {
                    guard let url = notchPlayback?.artworkURL else {
                        notchArtwork = nil
                        return
                    }
                    let data = try? await MusicCover.artworkData(for: url)
                    guard !Task.isCancelled, let state = notchPlayback, state.artworkURL == url else { return }
                    notchArtwork = data
                    publishNotchPlayback(state)
                }
                .onReceive(NotificationCenter.default.publisher(for: MacNotchMediaBridge.requestSnapshot)) { _ in
                    if let state = notchPlayback { publishNotchPlayback(state) }
                }
                .onReceive(NotificationCenter.default.publisher(for: MacNotchMediaBridge.command)) { notice in
                    switch notice.userInfo?["action"] as? String {
                    case "togglePlayback": player.toggle()
                    case "previous": player.previous()
                    case "next": player.next()
                    case "shuffle": player.toggleNotchShuffle()
                    case "repeat": player.toggleNotchRepeat()
                    case "seek":
                        if let position = notice.userInfo?["position"] as? Double, position.isFinite {
                            player.seek(to: position)
                        }
                    case "showApplication":
                        destination = .music
                        MacMenuBridge.show()
                    default: break
                    }
                }
                .onReceive(NotificationCenter.default.publisher(for: MacMenuBridge.action)) { notice in
                    guard let action = notice.userInfo?["action"] as? String else { return }
                    Task { await handleMenu(action) }
                }
                #if ROYTOOLS_MAC_PROXY
                .task {
                    if MacMenuBridge.isSilentLoginLaunch && MacLoginOptions.takeProxyLoginRequest() {
                        await proxy.startMacProxyAtLogin()
                    } else {
                        await proxy.restoreIfNeeded()
                    }
                }
                .onChange(of: proxy.macProxyPermissionPrompt) { _, needsApproval in
                    guard needsApproval else { return }
                    showsPlayer = false
                    destination = .proxy
                    MacMenuBridge.show()
                }
                #endif
        }
        .commands {
            CommandGroup(replacing: .appTermination) {
                Button("收起RoyTools") { MacMenuBridge.background() }
                    .keyboardShortcut("q", modifiers: .command)
            }
        }
    }

    private var notchPlayback: MacNotchMediaBridge.Snapshot? {
        notchPreferences.enabled ? MacNotchMediaBridge.Snapshot(player: player) : nil
    }

    private func publishNotchPlayback(_ state: MacNotchMediaBridge.Snapshot) {
        // Keep the visible cover during a switch until the new request has finished.
        MacNotchMediaBridge.publish(state, artwork: state.artworkURL == nil ? nil : notchArtwork)
    }

    private var menuState: MacMenuBridge.State {
        var state = MacMenuBridge.State(playing: player.isPlaying || player.isPreparing)
        #if ROYTOOLS_MAC_PROXY
        state.proxyOn = proxy.isEnabled
        state.proxyBusy = proxy.busy || proxy.isTransitioning || quitting
        state.canProxy = true
        #endif
        return state
    }

    private func handleMenu(_ action: String) async {
        switch action {
        case "toggleProxy":
            #if ROYTOOLS_MAC_PROXY
            await proxy.restoreIfNeeded()
            if proxy.profile != nil || proxy.isEnabled {
                await proxy.toggle(!proxy.isEnabled)
                if proxy.errorMessage != nil {
                    destination = .proxy
                    MacMenuBridge.show()
                }
            } else {
                showsPlayer = false
                destination = .proxy
                MacMenuBridge.show()
            }
            #endif
        case "togglePlayback":
            if player.track != nil {
                player.toggle()
            } else {
                destination = .music
                MacMenuBridge.show()
            }
        case "favorites":
            showsPlayer = false
            destination = .music
            musicNavigation.path = [.favorites]
        case "quit":
            guard !quitting else { return }
            quitting = true
            defer { quitting = false }
            #if ROYTOOLS_MAC_PROXY
            if proxy.macProxyAwaitingApproval {
                proxy.cancelMacProxyApproval()
            } else {
                if proxy.isEnabled {
                    await proxy.toggle(false)
                } else if proxy.macProxyRecoveryPending {
                    await proxy.restoreMacProxySettings()
                }
                if proxy.isEnabled || proxy.macProxyRecoveryPending {
                    showsPlayer = false
                    destination = .proxy
                    MacMenuBridge.show()
                    return
                }
            }
            #endif
            player.saveSession()
            RoyToolsDiagnosticLog.flush()
            MacMenuBridge.terminate()
        default:
            break
        }
    }

    @ViewBuilder
    private var content: some View {
        if #available(iOS 26.1, *) {
            adaptiveTabs
                .tabBarMinimizeBehavior(onPad ? .never : .onScrollDown)
                .tabViewBottomAccessory(isEnabled: player.track != nil) { miniPlayer }
        } else if #available(iOS 26.0, *) {
            adaptiveTabs
                .tabBarMinimizeBehavior(onPad ? .never : .onScrollDown)
                .tabViewBottomAccessory { miniPlayer }
        } else {
            adaptiveTabs.safeAreaInset(edge: .bottom, spacing: 0) {
                if player.track != nil {
                    miniPlayer
                        .background(.regularMaterial, in: .capsule)
                        .padding(.horizontal, 12)
                        .padding(.bottom, 8)
                }
            }
        }
    }

    @ViewBuilder
    private var adaptiveTabs: some View {
        if #available(iOS 18.0, *), onPad {
            tabs.tabViewStyle(.sidebarAdaptable)
        } else {
            tabs
        }
    }

    @ViewBuilder
    private var miniPlayer: some View {
        if player.track != nil {
            MiniPlayerView(player: player) { showsPlayer = true }
                .frame(maxWidth: onPad ? 680 : .infinity)
        }
    }

    @ViewBuilder
    private var tabs: some View {
        if #available(iOS 18.0, *) {
            TabView(selection: $destination) {
                ForEach(Destination.allCases) { tab in
                    Tab(value: tab) {
                        screen(for: tab)
                    } label: {
                        tab.label
                    }
                }
            }
        } else {
            TabView(selection: $destination) {
                ForEach(Destination.allCases) { tab in
                    screen(for: tab)
                        .tabItem { tab.label }
                        .tag(tab)
                }
            }
        }
    }

    @ViewBuilder
    private func screen(for tab: Destination) -> some View {
        switch tab {
        case .music:
            MusicView(catalog: catalog, player: player, navigation: musicNavigation,
                      isSelected: destination == .music)
        #if ROYTOOLS_MAC_PROXY
        case .proxy:
            NavigationStack { ProxyView(vpn: proxy) }
        #endif
        case .notch:
            NavigationStack { MacNotchSettingsView(preferences: $notchPreferences) }
        case .settings:
            NavigationStack { MacSettingsView() }
        case .about:
            #if ROYTOOLS_MAC_PROXY
            MacAboutView(appearance: $appearance, vpn: proxy)
            #else
            MacAboutView(appearance: $appearance)
            #endif
        }
    }
}
