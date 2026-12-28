using System.Collections.ObjectModel;
using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace RoyTools;

public sealed partial class MainWindow
{
    private static string MusicKind(string kind) => kind switch
    {
        "lyrics" => "歌词", "cover" => "封面", _ => "曲目"
    };

    private void MusicDownloads()
    {
        Heading("正在下载", "music/settings");
        MusicOption("同时下载数", ["1项", "2项", "3项", "4项", "5项"],
            () => (int)musicState.Num("concurrency", 3) - 1, i => new { concurrency = i + 1 });
        var all = Btn("下载全部歌曲", () => MusicDownload(MusicData.Songs.Select(s => s.Id).ToArray(), confirm: true), "\uE896");
        var pause = Btn("暂停全部", () => MusicChange("pause", new { paused = !musicState.Flag("paused") }));
        var clear = Btn("清空下载队列", async () =>
        {
            if (await Confirm("清空下载队列？", "正在下载和排队的任务将取消，已下载的文件会保留。", "清空队列"))
                await MusicChange("clearQueue");
        }, "\uE74D");
        page.Children.Add(Inline(all, pause, clear));
        Section("下载队列");

        var list = new ListView();
        AutomationProperties.SetName(list, "下载队列");
        var empty = Text("暂无正在下载的项目", 14, true);
        var results = Text("", 13, true);
        results.Margin = new Thickness(0, 12, 0, 8);
        results.TextWrapping = TextWrapping.Wrap;
        list.Header = empty;
        list.Footer = results;
        var order = new ObservableCollection<string>();
        var tasks = new Dictionary<string, JsonElement>();
        var updateVisible = MusicPrepareList(list, id => MusicDownloadRow(id, tasks));
        list.ItemsSource = order;

        musicUpdateView = () =>
        {
            var snapshot = musicState.Arr("tasks");
            var paused = musicState.Flag("paused");
            var counts = new Dictionary<string, (int Completed, int Skipped)>();
            var pending = new List<string>();
            var canPause = false;
            tasks.Clear();
            foreach (var task in snapshot)
            {
                var state = task.Str("status");
                if (state == "done")
                {
                    var kind = task.Str("kind");
                    var pair = counts.GetValueOrDefault(kind);
                    if (task.Num("total") > 0) pair.Completed++;
                    else pair.Skipped++;
                    counts[kind] = pair;
                    continue;
                }
                var id = task.Str("id");
                tasks[id] = task;
                pending.Add(id);
                if (state is "queued" or "downloading" or "paused") canPause = true;
            }
            clear.IsEnabled = snapshot.Length > 0;
            pause.IsEnabled = paused || canPause;
            var label = paused ? "继续全部" : "暂停全部";
            pause.Content = label;
            AutomationProperties.SetName(pause, label);
            empty.Visibility = pending.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
            results.Visibility = counts.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
            var lines = counts.Select(pair => $"{MusicKind(pair.Key)}已完成{pair.Value.Completed}项" +
                (pair.Value.Skipped > 0 ? $" · 已跳过{pair.Value.Skipped}项" : ""));
            results.Text = "下载结果\n" + string.Join("\n", lines);

            // Preserve focus and scroll position across progress samples and priority changes.
            if (pending.Count == 0 && order.Count > 0) order.Clear();
            else if (pending.Count - order.Count > 64)
            {
                order = new ObservableCollection<string>(pending);
                list.ItemsSource = order;
            }
            else if (!order.SequenceEqual(pending))
            {
                for (int i = order.Count - 1; i >= 0; i--)
                    if (!tasks.ContainsKey(order[i])) order.RemoveAt(i);
                for (int i = 0; i < pending.Count; i++)
                {
                    if (i == order.Count) order.Add(pending[i]);
                    else if (order[i] != pending[i])
                    {
                        var existing = order.IndexOf(pending[i]);
                        if (existing < 0) order.Insert(i, pending[i]);
                        else order.Move(existing, i);
                    }
                }
            }
            updateVisible();
        };
        MusicChanged();
        Fill(list);
    }

    private (UIElement Content, Action? Update) MusicDownloadRow(string id, Dictionary<string, JsonElement> tasks)
    {
        if (!tasks.TryGetValue(id, out var task)) return (new Grid(), null);
        var title = MusicLabel(task.Str("title"));
        var caption = MusicLabel("", 12, true);
        var progress = new ProgressBar { Minimum = 0, Maximum = 1, Margin = new Thickness(0, 3, 0, 2) };
        AutomationProperties.SetName(progress, $"{title.Text}下载进度");
        var details = new StackPanel { Spacing = 3, Children = { title, caption, progress } };
        var prioritize = Icon("\uE74A", "移到队首", () => MusicChange("prioritize", new { id }));
        var retry = Icon("\uE72C", "重试", () => MusicChange("retry", new { id }));
        var remove = Icon("\uE74D", "移除", () => MusicChange("removeTask", new { id }));
        var row = MusicColumns(12, (details, 1), (Inline(prioritize, retry, remove), 0));
        row.Padding = new Thickness(10, 8, 6, 8);
        void Update()
        {
            if (!tasks.TryGetValue(id, out var data)) return;
            var status = data.Str("status");
            var paused = status == "paused" || (musicState.Flag("paused") && status is "queued" or "downloading");
            var received = data.Num("received");
            var total = data.Num("total");
            var speed = data.Num("speed");
            var state = paused ? "已暂停" : status switch
            {
                "queued" => "排队中", "downloading" => "下载中", "failed" => "失败", _ => status
            };
            var detail = $"{MusicKind(data.Str("kind"))} · {state}";
            if (total > 0) detail += $" · {MusicBytes(received)}/{MusicBytes(total)}";
            else if (received > 0) detail += $" · {MusicBytes(received)}";
            if (speed > 0 && status == "downloading" && !paused) detail += $" · {MusicBytes(speed)}/s";
            var error = data.Str("error");
            if (error.Length != 0) detail += $" · {error}";
            if (caption.Text != detail)
            {
                caption.Text = detail;
                ToolTipService.SetToolTip(caption, detail);
            }
            prioritize.Visibility = status == "queued" ? Visibility.Visible : Visibility.Collapsed;
            retry.Visibility = status == "failed" ? Visibility.Visible : Visibility.Collapsed;
            progress.Visibility = status == "failed" ? Visibility.Collapsed : Visibility.Visible;
            progress.IsIndeterminate = total <= 0 && status == "downloading" && !paused;
            progress.Value = total > 0 ? Math.Clamp(received / total, 0, 1) : 0;
        }
        return (row, Update);
    }
}
