using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace RoyTools;

public sealed partial class MainWindow
{
    private bool musicRefreshing;
    private string musicCatalogStatus = "";

    private static string MusicBytes(double bytes) => bytes switch
    {
        >= 1_000_000_000 => $"{bytes / 1_000_000_000:0.#}GB",
        >= 1_000_000 => $"{bytes / 1_000_000:0.#}MB",
        > 0 => $"{Math.Ceiling(bytes / 1_000)}KB",
        _ => "0B"
    };

    private void MusicToggle(string label, Func<bool> read, Func<bool, Task> change, string? detail = null)
    {
        var toggle = new ToggleSwitch { OnContent = "", OffContent = "", MinWidth = 0, IsOn = read() };
        AutomationProperties.SetName(toggle, label);
        toggle.Toggled += (_, _) =>
        {
            if (!toggle.IsEnabled || toggle.IsOn == read()) return;
            Run(async () =>
            {
                toggle.IsEnabled = false;
                try { await change(toggle.IsOn); }
                finally
                {
                    toggle.IsOn = read();
                    toggle.IsEnabled = true;
                }
            });
        };
        page.Children.Add(Row(label, detail, toggle));
    }

    private void MusicOption(string label, string[] options, Func<int> read, Func<int, object> payload)
    {
        var box = MusicChoice(label, options, read());
        box.MinWidth = 106;
        box.SelectionChanged += (_, _) =>
        {
            if (!box.IsEnabled || box.SelectedIndex < 0 || box.SelectedIndex == read()) return;
            Run(async () =>
            {
                box.IsEnabled = false;
                try { await MusicChange("options", payload(box.SelectedIndex)); }
                finally
                {
                    box.SelectedIndex = read();
                    box.IsEnabled = true;
                }
            });
        };
        page.Children.Add(Row(label, null, box));
    }

    private void MusicSettings()
    {
        Heading("音乐设置", "music");
        Section("播放");
        MusicToggle("全屏播放时保持亮屏", () => keepAwake, SetKeepAwake);
        MusicToggle("预加载下一首", () => musicState.Flag("preload"), async enabled =>
        {
            await MusicChange("options", new { preload = enabled });
            if (enabled) await Player("preload");
        });
        MusicToggle("边听边存", () => musicState.Flag("saveWhileListening"),
            enabled => MusicChange("options", new { saveWhileListening = enabled }),
            "完整缓存的歌曲会加入「已下载曲目」。");

        Section("下载与缓存");
        TextBlock Entry(string label, string path)
        {
            var value = MusicLabel("", 14, true);
            var content = MusicColumns(12, (MusicLabel(label), 1), (value, 0), (MusicArrow(), 0));
            page.Children.Add(MusicLink(label, content, () => MusicOpen(path), true));
            return value;
        }
        var pending = Entry("正在下载", "music/downloads");
        var saved = Entry("已下载曲目", "music/downloaded");
        var cache = Entry("管理缓存", "music/cache");

        Section("曲库");
        var version = MusicLabel("", 14, true);
        page.Children.Add(Row("当前版本", null, version));
        var spinner = new ProgressRing { Width = 18, Height = 18 };
        var refresh = Btn("检查曲库更新", MusicRefresh, "\uE72C");
        var status = Text("", 13, true);
        status.TextWrapping = TextWrapping.Wrap;
        page.Children.Add(MusicColumns(10, (refresh, 0), (spinner, 0), (status, 1)));
        musicUpdateView = () =>
        {
            var tasks = musicState.Arr("tasks").Count(t => t.Str("status") != "done");
            var usage = musicState.Get("usage");
            pending.Text = musicState.Flag("paused") ? $"已暂停 · {tasks}项" : $"{tasks}项";
            saved.Text = $"{musicState.Arr("downloadedIds").Length}首";
            cache.Text = MusicBytes(usage.Num("audio") + usage.Num("lyrics") + usage.Num("cover"));
            version.Text = catalog.Str("version", "—");
            refresh.IsEnabled = !musicRefreshing;
            spinner.IsActive = musicRefreshing;
            spinner.Visibility = musicRefreshing ? Visibility.Visible : Visibility.Collapsed;
            status.Text = musicRefreshing ? "正在检查…" : musicCatalogStatus;
        };
        MusicChanged();
    }

    private async Task MusicRefresh()
    {
        if (musicRefreshing) return;
        musicRefreshing = true;
        MusicChanged();
        try
        {
            var result = await Call("music", "refresh");
            var next = result.Get("catalog");
            var changed = catalog.Str("version") != next.Str("version");
            SetCatalog(next);
            musicCatalogStatus = result.Str("message");
            if (changed && route.StartsWith("music/") && route != "music/settings" && route != "music/now") Redraw();
        }
        catch (Exception error)
        {
            musicCatalogStatus = error.Message;
            if (route != "music/settings") Notice(musicCatalogStatus);
        }
        finally
        {
            musicRefreshing = false;
            if (route == "music/settings") MusicChanged();
        }
    }

    private void MusicCache()
    {
        Heading("管理缓存", "music/settings");
        var labels = new Dictionary<string, TextBlock>();
        foreach (var (kind, title) in new[] { ("audio", "音乐缓存"), ("lyrics", "歌词"), ("cover", "专辑封面") })
        {
            Section(title);
            if (kind == "audio")
            {
                long[] limits = [-1, 0, 256_000_000, 512_000_000, 1_000_000_000, 2_000_000_000, 4_000_000_000, 8_000_000_000];
                string[] options = limits.Select(n => n < 0 ? "无限" : n == 0 ? "关闭" : MusicBytes(n)).ToArray();
                MusicOption("缓存上限", options, () => Array.IndexOf(limits, (long)musicState.Num("audioLimit", -1)),
                    index => new { audioLimit = limits[index] });
            }
            var size = labels[kind] = MusicLabel("", 14, true);
            page.Children.Add(Row("已缓存", kind == "audio" ? "达到上限后暂停新增音乐缓存。" : null, size));
            var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
            if (kind != "audio")
                actions.Children.Add(Btn(kind == "lyrics" ? "下载所有歌词" : "下载所有封面",
                    () => MusicDownload(MusicData.Songs.Select(s => s.Id).ToArray(), kind, true), "\uE896"));
            actions.Children.Add(Btn($"清理{title}", async () =>
            {
                var message = kind == "audio" ? "将清理播放缓存，保留已下载的歌曲。" : $"将移除本机保存的{title}。";
                if (await Confirm($"清理{title}？", message, "清理"))
                {
                    await MusicChange("clear", new { kind });
                    if(kind=="cover")pictures.Clear();
                }
            }, "\uE74D"));
            page.Children.Add(actions);
        }
        Section("全部数据");
        page.Children.Add(Btn("删除所有下载与缓存", async () =>
        {
            if (await Confirm("删除所有下载与缓存？", "将删除本机保存的歌曲、歌词和封面，并取消下载任务。", "全部删除"))
            {
                await MusicChange("clear", new { kind = "all" });
                pictures.Clear();
            }
        }, "\uE74D"));
        musicUpdateView = () =>
        {
            var usage = musicState.Get("usage");
            foreach (var (kind, label) in labels) label.Text = MusicBytes(usage.Num(kind));
        };
        MusicChanged();
    }
}
