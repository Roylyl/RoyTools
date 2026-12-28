using System.Text;
using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.Storage;
using Windows.Storage.Pickers;

namespace RoyTools;

public sealed partial class MainWindow
{
    private string logModule = "app";
    private Action? stopLogWatch;
    private string releaseMessage = "";
    private JsonElement latestRelease;
    private bool checkingRelease;

    private void RenderSettings(string route)
    {
        switch (route)
        {
            case "settings/logs":
            case "about/logs":
                Heading("运行日志", route.Split('/')[0]);
                SettingsLogs();
                break;
            case "about": SettingsAbout(); break;
            case "about/update": SettingsUpdate(); break;
            case "about/licenses":
                Heading("开源许可", "about");
                Section("开源许可");
                page.Children.Add(Link("RoyTools项目许可", "about/licenses/project", null, "\uE8A5"));
                page.Children.Add(Link("仓库第三方声明", "about/licenses/third-party", null, "\uE8A5"));
                page.Children.Add(Row("组件与数据来源", null, Btn("查看来源", () => Call("desktop", "componentSources"), "\uE8A7")));
                break;
            case "about/licenses/project":
            case "about/licenses/third-party":
                var key = route.Split('/')[2];
                Heading(key == "project" ? "RoyTools项目许可" : "仓库第三方声明", "about/licenses");
                var license = SettingsDocument("正在读取…");
                page.Children.Add(license);
                Run(async () =>
                {
                    try { license.Text = (await Call("desktop", "licenses", key)).ToString(); }
                    catch (Exception ex) { license.Text = ex.Message; }
                });
                break;
            default: SettingsHome(); break;
        }
    }

    private ComboBox SettingsChoice(string label, (string Key, string Value)[] choices, string initial, Func<string, Task> change)
    {
        var box = new ComboBox { MinWidth = 115 };
        AutomationProperties.SetName(box, label);
        foreach (var item in choices) box.Items.Add(item.Value);
        int selected = Array.FindIndex(choices, item => item.Key == initial);
        box.SelectedIndex = selected;
        box.SelectionChanged += (_, _) =>
        {
            var index = box.SelectedIndex;
            if (!box.IsEnabled || index < 0 || index == selected) return;
            Run(async () =>
            {
                box.IsEnabled = false;
                try { await change(choices[index].Key); selected = index; }
                finally { box.SelectedIndex = selected; box.IsEnabled = true; }
            });
        };
        return box;
    }

    private void SettingsHome()
    {
        Heading("设置");
        Section("外观");
        var themes = SettingsChoice("主题", [("system", "跟随系统"), ("light", "浅色"), ("dark", "深色")], appearance, async value =>
        {
            string previous = appearance;
            ApplyTheme(value);
            try { await SaveWindow(); }
            catch { ApplyTheme(previous); throw; }
            if (route == "settings") Redraw();
        });
        page.Children.Add(Row("主题", null, themes));
        Section("权限");
        page.Children.Add(Row("代理后台服务", proxy.Str("service", "未检测"),
            Btn("检查状态", () => Call("proxy", "serviceStatus")),
            Btn("授权或修复", async () =>
            {
                if (await Confirm("注册RoyTools代理服务？", "Windows会请求管理员许可，供TUN启动和停止使用。", "继续"))
                    await Call("proxy", "installService");
            }, "\uEA18")));
        Section("登录时启动");
        page.Children.Add(Row("代理自启动", null, ProxySwitch("代理自启动", login, true, async value =>
        {
            login = (await Call("desktop", "setLogin", value)).ValueKind == JsonValueKind.True;
            if (route == "settings") Redraw();
        })));
        page.Children.Add(Text("登录后在托盘运行。选择「显示RoyTools」可打开主窗口。", 13, true));
        Section("诊断");
        page.Children.Add(Link("日志记录与导出", "settings/logs", null, "\uE9F9"));
    }

    private void SettingsAbout()
    {
        Heading("关于");
        Section("应用信息");
        page.Children.Add(Row("应用版本", null, Text(version, 14, true)));
        page.Children.Add(Row("代理核心", null, Text("Mihomo", 14, true)));
        page.Children.Add(Row("规则版本", null, Text(proxy.Str("ruleVersion", "—"), 14, true)));
        page.Children.Add(Link("应用更新", "about/update", null, "\uE896"));
        Section("诊断");
        page.Children.Add(Link("日志记录与导出", "about/logs", null, "\uE9F9"));
        Section("开源");
        page.Children.Add(Row("Roylyl/RoyTools", null, Btn("开源项目", () => Call("desktop", "openProject"), "\uE8A7")));
        page.Children.Add(Link("开源许可", "about/licenses", null, "\uE8F1"));
    }

    private void SettingsUpdate()
    {
        Heading("应用更新", "about");
        Section("应用版本");
        page.Children.Add(Row("当前版本", null, Text(version, 14, true)));
        var check = Btn("检查更新", SettingsCheckRelease);
        check.IsEnabled = !checkingRelease;
        var spinner = new ProgressRing
        {
            IsActive = checkingRelease, Width = 18, Height = 18,
            Visibility = checkingRelease ? Visibility.Visible : Visibility.Collapsed
        };
        page.Children.Add(Row("GitHub发行页", checkingRelease ? "正在检查…" : releaseMessage, spinner, check,
            Btn("打开发行页", () => Call("desktop", "openRelease"), "\uE8A7")));
        if (latestRelease.Flag("available"))
        {
            var tag = latestRelease.Str("tag");
            page.Children.Add(Row("新版发行说明与下载", null, Btn("查看Windows" + latestRelease.Str("version") + "更新",
                () => Call("desktop", "openRelease", tag), "\uE8A7")));
        }
    }

    private async Task SettingsCheckRelease()
    {
        if (checkingRelease) return;
        checkingRelease = true;
        latestRelease = default;
        Redraw();
        try
        {
            latestRelease = await Call("desktop", "release");
            releaseMessage = latestRelease.Flag("available") ? "发现新版本" + latestRelease.Str("version")
                : latestRelease.Get("hasBuild").ValueKind == JsonValueKind.False ? "发行页暂无Windows安装包。" : "目前已是最新版本" + version;
        }
        catch (Exception ex) { releaseMessage = ex.Message; }
        finally
        {
            checkingRelease = false;
            if (route == "about/update") Redraw();
        }
    }

    private static TextBlock SettingsDocument(string content)
    {
        var block = Text(content, 13);
        block.FontFamily = new FontFamily("Consolas, Microsoft YaHei UI");
        block.IsTextSelectionEnabled = true;
        block.LineHeight = 21;
        block.Margin = new Thickness(12);
        return block;
    }

    private async Task SettingsExportLogs(string module)
    {
        var snapshot = await Call("desktop", "readLogs", new { module });
        var picker = new FileSavePicker
        {
            SuggestedStartLocation = PickerLocationId.DocumentsLibrary,
            SuggestedFileName = $"RoyTools-{module}-{DateTime.Now:yyyy-MM-dd}"
        };
        WinRT.Interop.InitializeWithWindow.Initialize(picker, WinRT.Interop.WindowNative.GetWindowHandle(this));
        picker.FileTypeChoices.Add("文本文件", new List<string> { ".txt" });
        var file = await picker.PickSaveFileAsync();
        if (file == null) return;
        await FileIO.WriteBytesAsync(file, Encoding.UTF8.GetBytes(snapshot.Str("text")));
        Notice("日志已导出");
    }

    private void StopLogWatch()
    {
        stopLogWatch?.Invoke();
        stopLogWatch = null;
    }

    private void SettingsLogs()
    {
        Section("运行日志");
        var preview = SettingsDocument("正在读取…");
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        string? revision = null;
        int request = 0;
        bool disposed = false, reading = false;
        async Task ReadLogs(bool force = false)
        {
            if (disposed || (reading && !force)) return;
            int token = ++request;
            reading = true;
            try
            {
                var snapshot = await Call("desktop", "readLogs", new { module = logModule, revision = force ? null : revision });
                // A null result means this revision is still current. Ignore late replies from an earlier selection.
                if (disposed || token != request || snapshot.ValueKind != JsonValueKind.Object) return;
                revision = snapshot.Str("revision");
                preview.Text = snapshot.Str("text") is { Length: > 0 } content ? content : "暂无日志。";
            }
            catch (Exception ex)
            {
                if (disposed || token != request) return;
                revision = null;
                preview.Text = ex.Message;
            }
            finally { if (token == request) reading = false; }
        }
        var modules = SettingsChoice("日志模块", [("music", "音乐"), ("proxy", "代理"), ("app", "应用")], logModule, async value =>
        {
            logModule = value;
            revision = null;
            preview.Text = "正在读取…";
            await ReadLogs(true);
        });
        page.Children.Add(Row("模块", null, modules, Btn("刷新", () => ReadLogs(true)), Btn("导出", () => SettingsExportLogs(logModule))));
        var scroll = new ScrollViewer
        {
            Content = preview, MaxHeight = 420, MinHeight = 180, VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollMode = ScrollMode.Disabled, HorizontalContentAlignment = HorizontalAlignment.Stretch,
            Background = ThemeBrush("CardBackgroundFillColorDefaultBrush"), CornerRadius = new CornerRadius(8)
        };
        AutomationProperties.SetName(scroll, "日志预览");
        page.Children.Add(scroll);
        page.Children.Add(Row("本机日志", null, Btn("清空所有日志", async () =>
        {
            if (!await Confirm("清空所有日志？", "这会删除本机的音乐、代理和应用日志。此操作无法撤销。", "清空")) return;
            await Call("desktop", "clearLogs");
            await ReadLogs(true);
        })));

        void Watch(bool active)
        {
            timer.Stop();
            if (!active || disposed) return;
            _ = ReadLogs();
            timer.Start();
        }
        void OnActivated(object sender, WindowActivatedEventArgs args) => Watch(args.WindowActivationState != WindowActivationState.Deactivated);
        timer.Tick += (_, _) => { _ = ReadLogs(); };
        Activated += OnActivated;
        stopLogWatch = () =>
        {
            disposed = true;
            timer.Stop();
            Activated -= OnActivated;
        };
        Watch(AppWindow.IsVisible);
    }
}
