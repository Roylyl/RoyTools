using System.Globalization;
using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Input;
using Windows.ApplicationModel.DataTransfer;

namespace RoyTools;

public sealed partial class MainWindow : Microsoft.UI.Xaml.Window
{
    static readonly (string Id, string Name, string Description)[] ProxyModes =
    [
        ("default", "默认", "使用当前订阅或本地配置自带的模式和规则。"),
        ("rule", "规则", "按仓库规则分流。需要代理时沿用订阅的出口选择。"),
        ("music", "音乐", "仅RoyTools音乐模块访问仓库指定的音乐域名时走代理，其余请求直连。"),
        ("ai", "AI", "仓库AI清单中的域名和IP网段走代理，其余请求直连。"),
        ("global", "全局", "进入RoyTools的流量全部走代理，可在「代理节点」选择全局出口。"),
        ("direct", "直连", "进入RoyTools的流量全部直连。")
    ];

    TextBlock? proxyUp, proxyDown;
    Button? proxyRuleButton;
    ProgressRing? proxyRuleProgress;
    bool proxyCheckingRules;
    JsonElement proxyPendingRules;

    static string ProxyRate(double value) => value >= 1048576 ? $"{value / 1048576:F2}MB/s" : $"{value / 1024:F1}KB/s";

    void ProxyChanged(JsonElement previous)
    {
        if (!proxy.Flag("connected") || previous.Str("profileId") != proxy.Str("profileId")) ProxyClearMeasurements();
        // A speed sample must not replace a focused control, a search box or a list of nodes.
        if (previous.ValueKind != JsonValueKind.Object || proxy.ValueKind != JsonValueKind.Object ||
            proxy.EnumerateObject().Any(p => p.Name is not ("up" or "down") &&
                (!previous.TryGetProperty(p.Name, out var old) || old.GetRawText() != p.Value.GetRawText())) ||
            previous.EnumerateObject().Any(p => p.Name is not ("up" or "down") && !proxy.TryGetProperty(p.Name, out _)))
        {
            Redraw();
            return;
        }
        if (route != "proxy") return;
        if (proxyUp != null) proxyUp.Text = ProxyRate(proxy.Num("up"));
        if (proxyDown != null) proxyDown.Text = ProxyRate(proxy.Num("down"));
    }

    void RenderProxy(string route)
    {
        proxyUp = proxyDown = null;
        proxyRuleButton = null;
        proxyRuleProgress = null;
        proxyMeasurementLabels.Clear();
        proxyMeasurementButtons.Clear();
        if (proxySearchRoute != route) { proxySearchRoute = route; proxySearch = ""; }
        if (!proxy.Flag("connected") || proxyMeasuredProfile != proxy.Str("profileId")) ProxyClearMeasurements();
        string group = route.StartsWith("proxy/nodes/", StringComparison.Ordinal)
            ? Uri.UnescapeDataString(route["proxy/nodes/".Length..]) : "";
        Heading(route switch
        {
            "proxy" => "代理", "proxy/profiles" => "配置", "proxy/lan" => "局域网共享",
            _ => group.Length == 0 ? "代理节点" : group
        }, route == "proxy" ? null : group.Length == 0 ? "proxy" : "proxy/nodes");
        if (proxy.ValueKind != JsonValueKind.Object) { page.Children.Add(Text("正在读取代理状态…", 13, true)); return; }
        switch (route)
        {
            case "proxy": ProxyHome(); break;
            case "proxy/profiles": ProxyProfiles(); break;
            case "proxy/lan": ProxyLan(); break;
            default: ProxyNodes(group); break;
        }
    }

    ToggleSwitch ProxySwitch(string name, bool value, bool enabled, Func<bool, Task> change)
    {
        var toggle = new ToggleSwitch { OnContent = "", OffContent = "", MinWidth = 0, IsOn = value, IsEnabled = enabled };
        AutomationProperties.SetName(toggle, name);
        bool busy = false;
        toggle.Toggled += (_, _) => Run(async () =>
        {
            if (busy) return;
            busy = true;
            toggle.IsEnabled = false;
            try { await change(toggle.IsOn); }
            catch { toggle.IsOn = value; throw; }
            finally { busy = false; toggle.IsEnabled = enabled; }
        });
        return toggle;
    }

    Grid ProxyChoice(string name, IEnumerable<(string Id, string Name)> choices, string selected, bool enabled, Func<string, Task> choose)
    {
        var grid = new Grid { ColumnSpacing = 4 };
        AutomationProperties.SetName(grid, name);
        foreach (var (id, label) in choices)
        {
            var button = new ToggleButton
            {
                Content = label, IsChecked = id == selected, MinWidth = 0, IsEnabled = enabled,
                Padding = new Thickness(10, 5, 10, 6), HorizontalAlignment = HorizontalAlignment.Stretch
            };
            button.Click += (_, _) =>
            {
                button.IsChecked = id == selected;
                if (id == selected) return;
                Run(async () =>
                {
                    foreach (ToggleButton item in grid.Children) item.IsEnabled = false;
                    try { await choose(id); }
                    finally
                    {
                        button.IsChecked = false;
                        foreach (ToggleButton item in grid.Children) item.IsEnabled = enabled;
                    }
                });
            };
            Grid.SetColumn(button, grid.ColumnDefinitions.Count);
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.Children.Add(button);
        }
        return grid;
    }

    static ProgressRing ProxySpinner() => new() { Width = 18, Height = 18, IsActive = true, VerticalAlignment = VerticalAlignment.Center };

    void ProxyHome()
    {
        var status = proxy.Str("status");
        bool retrying = proxy.Flag("reconnecting") || status == "reconnecting";
        bool connected = proxy.Flag("connected");
        bool active = connected || retrying;
        bool switching = proxy.Flag("switching");
        bool waiting = active && proxy.Flag("waitingForNetwork");
        bool transition = status is "starting" or "stopping";
        var state = proxy.Flag("routing") ? "正在切换分流" : switching ? "正在切换接管方式" : waiting ? "等待网络恢复" : retrying ? "正在重新连接" : status switch
        {
            "starting" => "正在连接", "connected" => "已连接", "stopping" => "正在断开",
            "error" => "连接失败", _ => "未连接"
        };
        string id = proxy.Str("profileId");
        var toggle = ProxySwitch("代理开关", active, !transition && (active || id != ""), on => Call("proxy", on ? "start" : "stop"));
        Section("代理状态");
        page.Children.Add(Row("代理开关", state, transition || retrying || waiting || switching ? [ProxySpinner(), toggle] : [toggle]));
        page.Children.Add(Row("接管方式", null, ProxyChoice("接管方式", [("system", "系统代理"), ("tun", "TUN模式")],
            proxy.Str("takeover"), !transition && !retrying && !switching, takeover => Call("proxy", "setTakeover", new { takeover }))));
        proxyUp = Text(ProxyRate(proxy.Num("up")), 16);
        proxyDown = Text(ProxyRate(proxy.Num("down")), 16);
        var metrics = new Grid { ColumnSpacing = 8 };
        foreach (var (label, value) in new[] { ("代理上传", proxyUp), ("代理下载", proxyDown) })
        {
            var row = Row(label, null, value);
            Grid.SetColumn(row, metrics.ColumnDefinitions.Count);
            metrics.ColumnDefinitions.Add(new ColumnDefinition());
            metrics.Children.Add(row);
        }
        page.Children.Add(metrics);
        if (proxy.Str("error") is { Length: > 0 } error) page.Children.Add(Text(error, 13));
        else if (proxy.Str("takeoverWarning") is { Length: > 0 } warning) page.Children.Add(Text(warning, 13));
        else if (id == "") page.Children.Add(Text("导入订阅或配置文件后即可开启代理。", 13, true));
        if (proxy.Flag("recoveryPending")) page.Children.Add(Row("系统网络设置", null, Btn("重试恢复", () => Call("proxy", "stop"))));

        Section("代理模式");
        string mode = proxy.Str("mode", "default");
        page.Children.Add(ProxyChoice("代理模式", ProxyModes.Select(m => (m.Id, m.Name)), mode, !transition && !switching,
            mode => Call("proxy", "setMode", new { mode })));
        page.Children.Add(Text(ProxyModes.FirstOrDefault(m => m.Id == mode).Description ?? "", 13, true));
        Section("配置与连接");
        var profile = proxy.Arr("profiles").FirstOrDefault(p => p.Str("id") == id);
        string selection = proxy.Str("selectedGroup");
        page.Children.Add(Link("配置", "proxy/profiles", profile.Str("name", "未导入"), "\uE8A5"));
        page.Children.Add(Link("代理节点", "proxy/nodes", connected ? selection == "" ? "已连接" : selection : "连接后可选", "\uE968"));
        page.Children.Add(Link("局域网共享", "proxy/lan", proxy.Get("lan").Flag("enabled") ? "已开启" : "已关闭", "\uE701"));
        Section("规则更新");
        page.Children.Add(Row("本地版本", null, Text(proxy.Str("ruleVersion", "—"), 14, true)));
        proxyRuleProgress = ProxySpinner();
        proxyRuleButton = new Button();
        proxyRuleButton.Click += (_, _) => Run(ProxyCheckRules);
        ProxyRuleStatus();
        page.Children.Add(Row("仓库规则", null, proxyRuleProgress, proxyRuleButton));
    }

    void ProxyRuleStatus()
    {
        if (proxyRuleButton == null || proxyRuleProgress == null) return;
        proxyRuleButton.Content = proxyPendingRules.Flag("available")
            ? (proxyPendingRules.Flag("repair") ? "修复规则" : "更新至") + proxyPendingRules.Str("version") : "检查规则更新";
        proxyRuleProgress.Visibility = proxyCheckingRules ? Visibility.Visible : Visibility.Collapsed;
        proxyRuleProgress.IsActive = proxyCheckingRules;
    }

    async Task ProxyCheckRules()
    {
        if (proxyCheckingRules) return;
        proxyCheckingRules = true;
        ProxyRuleStatus();
        var focus = FocusManager.GetFocusedElement(Content.XamlRoot);
        bool active = true;
        void OnActivated(object sender, WindowActivatedEventArgs args) => active = args.WindowActivationState != WindowActivationState.Deactivated;
        Activated += OnActivated;
        try
        {
            var check = proxyPendingRules.Flag("available") ? proxyPendingRules : await Call("proxy", "checkRules");
            bool here = route == "proxy" && active && Content.XamlRoot.IsHostVisible;
            var version = check.Str("version");
            if (!check.Flag("available"))
            {
                if (here) Notice("目前已是最新版本" + version);
                return;
            }
            proxyPendingRules = check;
            // A result is kept on the button when the user moved on during the request.
            if (!here || FocusManager.GetFocusedElement(Content.XamlRoot) != focus) return;
            bool repair = check.Flag("repair");
            bool accepted = repair
                ? await Confirm("修复本地分流规则" + version + "？", "本地规则包无法读取，将从RoyTools仓库重新下载当前版本。", "修复")
                : await Confirm("更新分流规则至" + version + "？", check.Str("notes") is { Length: > 0 } notes ? notes : "应用后将保留当前出口选择。", "更新");
            proxyPendingRules = default;
            if (!accepted) return;
            await Call("proxy", "updateRules");
            Notice((repair ? "已修复规则" : "已更新至") + version);
        }
        finally { Activated -= OnActivated; proxyCheckingRules = false; ProxyRuleStatus(); }
    }

    async Task<bool> ProxyForm(string title, string action, Func<string?> validate, params TextBox[] fields)
    {
        var form = new StackPanel { Spacing = 12 };
        foreach (var field in fields)
        {
            field.IsSpellCheckEnabled = false;
            field.IsTextPredictionEnabled = false;
            form.Children.Add(field);
        }
        var problem = Text("", 13);
        problem.Visibility = Visibility.Collapsed;
        form.Children.Add(problem);
        var dialog = new ContentDialog
        {
            XamlRoot = Content.XamlRoot, RequestedTheme = ((FrameworkElement)Content).RequestedTheme,
            Title = title, Content = form, PrimaryButtonText = action, CloseButtonText = "取消",
            DefaultButton = ContentDialogButton.Primary
        };
        dialog.PrimaryButtonClick += (_, e) =>
        {
            if (validate() is not string error) return;
            problem.Text = error;
            problem.Visibility = Visibility.Visible;
            e.Cancel = true;
        };
        return await dialog.ShowAsync() == ContentDialogResult.Primary;
    }

    static string ProxyProfileType(JsonElement profile) => profile.Str("type") switch
    {
        "url" => "订阅", "file" => "本地文件", "inline" => "粘贴节点", _ => "—"
    };

    readonly InfoBar proxyImportIssue = new() { IsClosable = true, Severity = InfoBarSeverity.Warning };
    readonly Dictionary<string, (Button Button, ProgressRing Ring)> proxyUpdateButtons = new();
    string? proxyUpdatingProfile;

    void ProxyImportResult(JsonElement state, string action)
    {
        var info = state.Get("importInfo");
        int profiles = (int)info.Num("profileCount", 1);
        int count = (int)info.Num("nodeCount");
        int skipped = (int)info.Num("skipped");
        int failed = (int)info.Num("failed");
        string result = profiles > 1 ? $"{action}{profiles}份配置" : $"{action}配置";
        if (info.Str("format") is { Length: > 0 } format && profiles == 1) result += "（" + format + "）";
        // Provider-backed profiles can resolve their nodes only after connecting.
        if (count > 0) result += $"，共{count}个节点";
        if (skipped > 0) result += $"，已跳过{skipped}个节点";
        proxyImportIssue.IsOpen = false;
        if (failed > 0)
        {
            proxyImportIssue.Title = profiles == 0 ? $"{failed}个订阅源失败" : $"{result}，{failed}个订阅源失败";
            proxyImportIssue.Message = state.Str("error");
            proxyImportIssue.IsOpen = true;
        }
        else if (route == "proxy/profiles") Notice(result);
    }

    void ProxyUpdateProgress()
    {
        bool hasSubscriptions = proxy.Arr("profiles").Any(p => p.Str("type") == "url");
        foreach (var (key, controls) in proxyUpdateButtons)
        {
            controls.Button.IsEnabled = proxyUpdatingProfile == null && (key.Length > 0 || hasSubscriptions);
            controls.Ring.IsActive = proxyUpdatingProfile == key;
            controls.Ring.Visibility = controls.Ring.IsActive ? Visibility.Visible : Visibility.Collapsed;
        }
    }

    Button ProxyUpdateButton(string id = "")
    {
        var label = id.Length == 0 ? "更新所有订阅" : "更新";
        var ring = ProxySpinner();
        var button = Btn(label, async () =>
        {
            if (proxyUpdatingProfile != null) return;
            proxyUpdatingProfile = id;
            ProxyUpdateProgress();
            try
            {
                var state = await Call("proxy", "updateProfiles", id.Length == 0 ? null : new { id });
                ProxyImportResult(state, "已更新");
            }
            catch (Exception error)
            {
                proxyImportIssue.Title = "更新订阅失败";
                proxyImportIssue.Message = error.Message;
                proxyImportIssue.IsOpen = true;
            }
            finally
            {
                proxyUpdatingProfile = null;
                ProxyUpdateProgress();
            }
        });
        button.Content = Inline(ring, Text(label));
        proxyUpdateButtons[id] = (button, ring);
        return button;
    }

    async Task ProxyEditProfile(JsonElement profile = default)
    {
        var id = profile.Str("id");
        bool adding = id.Length == 0;
        bool subscription = adding || profile.Str("type") is "url" or "inline";
        var form = new StackPanel { Spacing = 10 };
        // Never request the existing URL or node content from the backend.
        var source = new TextBox
        {
            Header = adding ? "订阅链接、节点或订阅文本" : "新链接或订阅文本（留空保留原配置）",
            PlaceholderText = "粘贴订阅地址、clash://安装链接、节点分享链接或Base64文本",
            AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, MinHeight = 112, MaxHeight = 172,
            IsSpellCheckEnabled = false, IsTextPredictionEnabled = false
        };
        if (subscription)
        {
            ScrollViewer.SetVerticalScrollBarVisibility(source, ScrollBarVisibility.Auto);
            form.Children.Add(source);
            form.Children.Add(Text(adding
                ? "多条订阅地址或节点链接请每行粘贴一条。优先使用HTTPS，HTTP会明文传输。"
                : "可在订阅和粘贴节点之间切换。优先使用HTTPS，HTTP会明文传输。", 12, true));
        }
        var name = new TextBox
        {
            Header = "配置名称（可选）", Text = profile.Str("name"), MaxLength = 100,
            IsSpellCheckEnabled = false, IsTextPredictionEnabled = false
        };
        form.Children.Add(name);
        var problem = Text("", 13);
        problem.Visibility = Visibility.Collapsed;
        form.Children.Add(problem);
        var ring = ProxySpinner();
        ring.IsActive = false;
        var progress = Inline(ring, Text(adding ? "正在导入配置…" : "正在保存配置…", 13, true));
        progress.Visibility = Visibility.Collapsed;
        form.Children.Add(progress);

        var dialog = Dialog(adding ? "添加订阅" : "编辑配置", form, "取消");
        dialog.PrimaryButtonText = adding ? "添加" : "保存";
        bool busy = false;
        JsonElement state = default;
        dialog.Closing += (_, e) => { if (busy) e.Cancel = true; };
        dialog.PrimaryButtonClick += async (_, e) =>
        {
            e.Cancel = true;
            if (busy) return;
            var url = source.Text.Trim();
            if (adding && url.Length == 0)
            {
                problem.Text = "请粘贴订阅地址、节点链接或订阅文本。";
                problem.Visibility = Visibility.Visible;
                source.Focus(FocusState.Programmatic);
                return;
            }

            // Keep the same dialog and input on errors. Only a primary click submits.
            var deferral = e.GetDeferral();
            busy = true;
            try
            {
                dialog.IsPrimaryButtonEnabled = false;
                name.IsReadOnly = source.IsReadOnly = true;
                problem.Visibility = Visibility.Collapsed;
                progress.Visibility = Visibility.Visible;
                ring.IsActive = true;
                var label = name.Text.Trim();
                state = adding
                    ? await Call("proxy", "importUrl", new { name = label, url })
                    : await Call("proxy", "editProfile", new { id, name = label, url });
                e.Cancel = false;
            }
            catch (Exception error)
            {
                problem.Text = error.Message;
                problem.Visibility = Visibility.Visible;
            }
            finally
            {
                ring.IsActive = false;
                progress.Visibility = Visibility.Collapsed;
                name.IsReadOnly = source.IsReadOnly = false;
                dialog.IsPrimaryButtonEnabled = true;
                busy = false;
                deferral.Complete();
            }
        };
        if (await dialog.ShowAsync() == ContentDialogResult.Primary)
            ProxyImportResult(state, adding ? "已导入" : "已保存");
    }

    void ProxyProfiles()
    {
        var profiles = proxy.Arr("profiles");
        string selectedId = proxy.Str("profileId");
        var selected = profiles.FirstOrDefault(p => p.Str("id") == selectedId);
        proxyUpdateButtons.Clear();
        page.Children.Add(proxyImportIssue);
        Section("当前配置");
        page.Children.Add(Row("名称", null, Text(selected.Str("name", "未导入"), 14, true)));
        page.Children.Add(Row("来源", null, Text(ProxyProfileType(selected), 14, true)));
        if (profiles.Length > 0) Section("已保存配置");
        foreach (var item in profiles)
        {
            var id = item.Str("id");
            var name = item.Str("name");
            var actions = new List<UIElement>
            {
                id == selectedId ? Text("使用中", 13, true) : Btn("使用", () => Call("proxy", "selectProfile", new { id })),
                Btn("编辑", () => ProxyEditProfile(item))
            };
            if (item.Str("type") == "url") actions.Add(ProxyUpdateButton(id));
            if (item.Str("type") == "file") actions.Add(Btn("更换文件", () => Call("proxy", "replaceFile", new { id })));
            actions.Add(Btn("删除", async () =>
            {
                if (await Confirm("删除配置？", "将删除「" + name + "」。", "删除")) await Call("proxy", "removeProfile", new { id });
            }));
            page.Children.Add(Row(name, ProxyProfileType(item), actions.ToArray()));
        }
        Section("管理配置");
        page.Children.Add(Row("本地文件", null, Btn("导入配置文件", async () =>
        {
            var state = await Call("proxy", "importFile");
            if (state.Get("importInfo").ValueKind == JsonValueKind.Object) ProxyImportResult(state, "已导入");
        })));
        page.Children.Add(Row("订阅与节点", "支持订阅链接、节点分享链接和订阅文本。", Btn("添加订阅", () => ProxyEditProfile())));
        page.Children.Add(Row("订阅更新", null, ProxyUpdateButton()));
        ProxyUpdateProgress();
    }

    readonly Dictionary<(string Group, string Node), string> proxyDelays = new();
    readonly Dictionary<(string Group, string Node), TextBlock> proxyMeasurementLabels = new();
    readonly List<Button> proxyMeasurementButtons = new();
    string proxySearchRoute = "", proxySearch = "", proxyMeasuredProfile = "";
    object? proxyBatch;

    void ProxyClearMeasurements()
    {
        proxyBatch = null;
        proxyDelays.Clear();
        proxyMeasuredProfile = proxy.Str("profileId");
    }

    Button ProxyMeasureButton(string label, string group, string[] nodes)
    {
        var button = Btn(label, () => ProxyMeasure(group, nodes));
        button.IsEnabled = nodes.Length > 0 && proxyBatch == null;
        if (nodes.Length > 0) proxyMeasurementButtons.Add(button);
        return button;
    }

    async Task ProxyMeasure(string group, string[] nodes)
    {
        if (proxyBatch != null || !proxy.Flag("connected")) return;
        var batch = new object();
        proxyBatch = batch;
        int next = 0;
        foreach (var button in proxyMeasurementButtons) button.IsEnabled = false;
        async Task Worker()
        {
            // Workers resume on the UI thread. A disconnect or profile switch invalidates the whole batch.
            while (proxyBatch == batch && next < nodes.Length)
            {
                var node = nodes[next++];
                if (proxyMeasurementLabels.TryGetValue((group, node), out var label)) label.Text = "测速中…";
                string result = "失败";
                try
                {
                    var response = await Call("proxy", "latency", new { group, node });
                    if (response.ValueKind == JsonValueKind.Number && response.TryGetInt32(out int ms) && ms > 0) result = ms + "ms";
                }
                catch { /* An unavailable node must not interrupt the other measurements. */ }
                if (proxyBatch != batch || !proxy.Flag("connected") || proxyMeasuredProfile != proxy.Str("profileId")) return;
                proxyDelays[(group, node)] = result;
                if (proxyMeasurementLabels.TryGetValue((group, node), out label)) label.Text = result;
            }
        }
        try { await Task.WhenAll(Enumerable.Range(0, Math.Min(4, nodes.Length)).Select(_ => Worker())); }
        finally
        {
            if (proxyBatch == batch)
            {
                proxyBatch = null;
                foreach (var button in proxyMeasurementButtons) button.IsEnabled = true;
            }
        }
    }

    void ProxyNodes(string groupName)
    {
        if (!proxy.Flag("connected"))
        {
            page.Children.Add(Text("连接代理后可选择节点和测试延迟。", 13, true));
            return;
        }
        var groups = proxy.Arr("groups");
        bool inGroup = groupName != "";
        var group = groups.FirstOrDefault(g => g.Str("name") == groupName);
        if (inGroup && group.ValueKind != JsonValueKind.Object)
        {
            page.Children.Add(Text("当前连接中没有此代理组。", 13, true));
            return;
        }
        string mode = proxy.Str("mode"), selection = proxy.Str("selectedGroup");
        bool provider = mode == "default", direct = mode == "direct";
        var choices = proxy.Arr("globalChoices").Select(x => x.ToString()).ToHashSet(StringComparer.Ordinal);
        bool CanChoose(string name) => !direct && (!provider || choices.Contains(name));
        string exit = provider ? "订阅全局出口" : mode == "global" ? "全局出口" : "备用出口";
        var search = new TextBox { PlaceholderText = inGroup ? "搜索组内节点" : "搜索代理组和节点", Text = proxySearch };
        AutomationProperties.SetName(search, search.PlaceholderText);
        page.Children.Add(search);
        var groupRows = new List<(string Name, UIElement Row)>();
        UIElement? groupsHeader = null;
        if (!inGroup)
        {
            Section("代理选择");
            if (provider)
            {
                var saved = proxy.Get("selections");
                var manual = groups.Where(g => g.Flag("selectable") && g.Str("current").Length > 0 && saved.Str(g.Str("name")) == g.Str("current"))
                    .Select(g => g.Str("name") + " · " + g.Str("current")).ToList();
                if (selection != "") manual.Insert(0, selection);
                string current = manual.Count > 1 ? $"已手动选择{manual.Count}项" : manual.FirstOrDefault() ?? "服务商默认";
                page.Children.Add(Row("当前选择", null, Text(current, 14, true)));
                var restore = Btn("恢复服务商默认", async () =>
                {
                    if (await Confirm("恢复服务商默认选择？", "将清除这份配置中手动选择的代理组和节点。", "恢复"))
                        await Call("proxy", "restoreDefaults");
                });
                restore.IsEnabled = saved.ValueKind == JsonValueKind.Object && saved.EnumerateObject().Any();
                page.Children.Add(Row("手动选择", null, restore));
            }
            else if (direct) page.Children.Add(Row("当前模式", null, Text("直连", 14, true)));
            else
            {
                if (mode != "global") page.Children.Add(Row("节点选择", null, Text("按订阅规则", 14, true)));
                page.Children.Add(Row(exit, null, Text(selection == "" ? "自动" : selection, 14, true)));
            }
            if (groups.Length != 0)
            {
                Section("代理组");
                groupsHeader = page.Children[page.Children.Count - 1];
                foreach (var item in groups)
                {
                    string name = item.Str("name");
                    var detail = item.Str("current");
                    if (!direct && name == selection) detail = detail.Length > 0 ? detail + " · 已选择" : "已选择";
                    var row = Link(name, "proxy/nodes/" + Uri.EscapeDataString(name), detail, "\uE968");
                    page.Children.Add(row);
                    groupRows.Add((name, row));
                }
            }
        }
        else if (CanChoose(groupName))
        {
            Section("代理选择");
            UIElement action = selection == groupName ? Text("已选择", 14, true)
                : Btn("选作" + exit, () => Call("proxy", "setExit", new { group = groupName }));
            page.Children.Add(Row(exit, null, action));
        }

        Section(inGroup ? "组内选择" : "节点");
        var nodes = (inGroup ? group : proxy).Arr("nodes").Select(n => n.ToString()).ToArray();
        page.Children.Add(Row("延迟", null, ProxyMeasureButton("批量测试", groupName, nodes)));
        var nodeRows = new List<(string Name, UIElement Row)>();
        foreach (var node in nodes)
        {
            var latency = Text(proxyDelays.GetValueOrDefault((groupName, node), ""), 13, true);
            proxyMeasurementLabels[(groupName, node)] = latency;
            var actions = new List<UIElement> { latency };
            if (inGroup ? group.Flag("selectable") : CanChoose(node))
            {
                bool chosen = (inGroup ? group.Str("current") : selection) == node;
                actions.Add(chosen ? Text("已选择", 13, true) : Btn("选择", () => inGroup
                    ? Call("proxy", "setNode", new { group = groupName, node }) : Call("proxy", "setExit", new { group = node })));
            }
            actions.Add(ProxyMeasureButton("测速", groupName, [node]));
            var row = Row(node, null, actions.ToArray());
            nodeRows.Add((node, row));
            page.Children.Add(row);
        }
        var empty = Text(nodes.Length == 0 ? "暂无可用节点" : "没有匹配的节点", 13, true);
        page.Children.Add(empty);
        bool Filter(List<(string Name, UIElement Row)> rows)
        {
            bool any = false;
            foreach (var (name, row) in rows)
            {
                bool match = name.Contains(proxySearch, StringComparison.OrdinalIgnoreCase);
                row.Visibility = match ? Visibility.Visible : Visibility.Collapsed;
                any |= match;
            }
            return any;
        }
        void ApplyFilter()
        {
            proxySearch = search.Text;
            if (groupsHeader != null) groupsHeader.Visibility = Filter(groupRows) ? Visibility.Visible : Visibility.Collapsed;
            empty.Visibility = Filter(nodeRows) ? Visibility.Collapsed : Visibility.Visible;
        }
        search.TextChanged += (_, _) => ApplyFilter();
        ApplyFilter();
    }

    void ProxyLan()
    {
        var lan = proxy.Get("lan");
        bool enabled = lan.Flag("enabled");
        int port = (int)lan.Num("port", 7890);
        Section("共享设置");
        page.Children.Add(Row("允许来自局域网的连接", null, ProxySwitch("允许局域网共享", enabled, true,
            value => Call("proxy", "setLan", new { enabled = value, port }))));
        page.Children.Add(Row("固定共享端口", null, Text(port.ToString(), 14, true), Btn("更改", async () =>
        {
            var value = new TextBox { Header = "端口", Text = port.ToString(), MaxLength = 5 };
            int next = 0;
            string? Validate() => int.TryParse(value.Text.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out next)
                && next is >= 1 and <= 65535 ? null : "请输入1至65535之间的端口";
            if (await ProxyForm("固定共享端口", "保存", Validate, value)) await Call("proxy", "setLan", new { enabled, port = next });
        })));
        Section("连接地址");
        var addresses = lan.Arr("addresses");
        bool listening = proxy.Flag("connected") && enabled && addresses.Length > 0;
        page.Children.Add(Row("监听状态", null, Text(listening ? "正在监听" : "未监听", 14, true)));
        if (!listening) return;
        foreach (var address in addresses)
        {
            var host = address.ToString();
            int separator = host.IndexOf("://", StringComparison.Ordinal);
            if (separator >= 0) host = host[(separator + 3)..];
            if (!host.EndsWith(":" + port, StringComparison.Ordinal)) host += ":" + port;
            foreach (var scheme in new[] { "http", "socks5" })
            {
                string url = scheme + "://" + host;
                page.Children.Add(Row(scheme.ToUpperInvariant(), url, Btn("复制", () =>
                {
                    var data = new DataPackage();
                    data.SetText(url);
                    Clipboard.SetContent(data);
                    Clipboard.Flush();
                    Notice("已复制地址");
                    return Task.CompletedTask;
                })));
            }
        }
    }
}
