import SwiftUI
import UIKit
#if targetEnvironment(macCatalyst)
import UniformTypeIdentifiers
#endif

struct AboutRoyToolsView: View {
    let vpn: VPNController

    var body: some View {
        List {
            Section("版本") {
                LabeledContent("应用版本", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "—")
                LabeledContent("代理核心", value: "Mihomo")
                if let version = vpn.snapshot?.version {
                    LabeledContent("规则版本", value: version)
                }
            }
            #if !targetEnvironment(macCatalyst)
            DiagnosticLogSection()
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
        .listStyle(.insetGrouped)
        .iPadContentWidth()
        .navigationTitle("关于RoyTools")
    }
}

struct DiagnosticLogSection: View {
    var modules = RoyToolsDiagnosticLog.Module.allCases
    @State private var showsClearConfirmation = false
    #if !targetEnvironment(macCatalyst)
    @State private var exportedLog: ExportedLog?
    #endif
    @State private var issue: String?
    @State private var busy = false

    var body: some View {
        Section("运行日志") {
            ForEach(modules) { module in
                #if targetEnvironment(macCatalyst)
                logLink(for: module)
                #else
                HStack {
                    logLink(for: module)
                    Button {
                        Task { await exportLog(module) }
                    } label: {
                        Label("导出\(module.title)", systemImage: "square.and.arrow.up")
                            .labelStyle(.iconOnly)
                    }
                    .buttonStyle(.borderless)
                    .disabled(busy)
                }
                #endif
            }
            #if !targetEnvironment(macCatalyst)
            clearButton
            #endif
        }
        #if !targetEnvironment(macCatalyst)
        .diagnosticExport($exportedLog) { issue = $0 }
        #endif
        #if targetEnvironment(macCatalyst)
        Section { clearButton }
        #endif
    }

    private func logLink(for module: RoyToolsDiagnosticLog.Module) -> some View {
        NavigationLink(module.title) { DiagnosticLogView(module: module) }
    }

    private var clearButton: some View {
        Button(role: .destructive) {
            showsClearConfirmation = true
        } label: {
            Label("清空所有日志", systemImage: "trash")
                #if targetEnvironment(macCatalyst)
                .foregroundStyle(.red)
                #endif
        }
        #if targetEnvironment(macCatalyst)
        .tint(.red)
        #endif
        .disabled(busy)
        .alert("清空所有日志？", isPresented: $showsClearConfirmation) {
            Button("取消", role: .cancel) {}
            Button("清空", role: .destructive) { Task { await clearLogs() } }
        } message: {
            if modules.contains(.proxy) {
                Text("清空音乐、代理和应用日志。新的运行日志会继续记录。")
            } else {
                Text("清空音乐和应用日志。新的运行日志会继续记录。")
            }
        }
        .alert("日志操作失败", isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })) {
            Button("好", role: .cancel) {}
        } message: {
            Text(issue ?? "请稍后重试。")
        }
    }

    #if !targetEnvironment(macCatalyst)
    private func exportLog(_ module: RoyToolsDiagnosticLog.Module) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do { exportedLog = try await ExportedLog.load(module) }
        catch { issue = "无法创建日志文件。" }
    }
    #endif

    private func clearLogs() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do { try await RoyToolsDiagnosticLog.clearAll() }
        catch { issue = "无法清空日志。" }
    }
}

private struct DiagnosticLogView: View {
    let module: RoyToolsDiagnosticLog.Module
    #if targetEnvironment(macCatalyst)
    @Environment(\.scenePhase) private var scenePhase
    #endif
    @State private var entries: [RoyToolsDiagnosticLog.Entry]?
    @State private var exportedLog: ExportedLog?
    @State private var issue: String?
    @State private var exporting = false

    var body: some View {
        Group {
            if let entries {
                List(entries) { entry in
                    Text(verbatim: entry.line)
                        .font(.system(.footnote, design: .monospaced))
                        .textSelection(.enabled)
                }
                .listStyle(.plain)
                .iPadContentWidth(980)
                .refreshable { await load() }
                .overlay {
                    if entries.isEmpty {
                        ContentUnavailableView("暂无日志", systemImage: "doc.text")
                            .allowsHitTesting(false)
                    }
                }
            } else {
                ProgressView()
            }
        }
        .navigationTitle(module.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("导出日志", systemImage: "square.and.arrow.up") {
                    Task { await exportLog() }
                }
                .labelStyle(.iconOnly)
                .disabled(exporting)
            }
        }
        #if targetEnvironment(macCatalyst)
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await load()
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(1)) }
                catch { break }
                await load(reportFailure: false)
            }
        }
        #else
        .task { await load() }
        #endif
        .diagnosticExport($exportedLog) { issue = $0 }
        .alert("日志操作失败", isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })) {
            Button("好", role: .cancel) {}
        } message: {
            Text(issue ?? "请稍后重试。")
        }
    }

    private func load(reportFailure: Bool = true) async {
        do {
            let latest = try await RoyToolsDiagnosticLog.read(module)
            guard !Task.isCancelled else { return }
            if entries?.map(\.id) != latest.map(\.id) { entries = latest }
        }
        catch {
            guard !Task.isCancelled, reportFailure else { return }
            entries = []
            issue = "无法读取日志。"
        }
    }

    private func exportLog() async {
        guard !exporting else { return }
        exporting = true
        defer { exporting = false }
        do { exportedLog = try await ExportedLog.load(module) }
        catch { issue = "无法创建日志文件。" }
    }
}

private struct ExportedLog: Identifiable {
    let url: URL
    var id: URL { url }
    #if targetEnvironment(macCatalyst)
    let document: DiagnosticLogDocument
    #endif

    static func load(_ module: RoyToolsDiagnosticLog.Module) async throws -> Self {
        let url = try await RoyToolsDiagnosticLog.export(module)
        #if targetEnvironment(macCatalyst)
        defer { try? FileManager.default.removeItem(at: url) }
        return Self(url: url, document: DiagnosticLogDocument(data: try Data(contentsOf: url)))
        #else
        return Self(url: url)
        #endif
    }
}

private extension View {
    @ViewBuilder
    func diagnosticExport(_ log: Binding<ExportedLog?>, onFailure: @escaping (String) -> Void) -> some View {
        #if targetEnvironment(macCatalyst)
        fileExporter(
            isPresented: Binding(get: { log.wrappedValue != nil }, set: { if !$0 { log.wrappedValue = nil } }),
            document: log.wrappedValue?.document,
            contentType: .plainText,
            defaultFilename: log.wrappedValue?.url.deletingPathExtension().lastPathComponent
        ) { result in
            if case .failure(let error) = result, (error as? CocoaError)?.code != .userCancelled {
                onFailure("无法写入所选位置。")
            }
        }
        #else
        sheet(item: log) { DiagnosticShareSheet(file: $0.url) }
        #endif
    }
}

#if targetEnvironment(macCatalyst)
private struct DiagnosticLogDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.plainText] }
    let data: Data

    init(data: Data) { self.data = data }

    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        self.data = data
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}
#else
private struct DiagnosticShareSheet: UIViewControllerRepresentable {
    let file: URL

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [file], applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
#endif
