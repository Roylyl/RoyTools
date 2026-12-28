using System.Globalization;
using System.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace RoyTools;

public sealed partial class MainWindow
{
    // Search text is session-only. Never serialize it into window.json.
    private sealed record BrowserPosition(string Query,string Artist,int Primary,int Secondary,int Direction,double Offset,double Outer);
    private readonly Dictionary<string,BrowserPosition> browserPositions=new();
    private Action? saveBrowser;

    private static ComboBox MusicChoice(string title, IEnumerable<string> labels, int selected = 0)
    {
        var box = new ComboBox { HorizontalAlignment = HorizontalAlignment.Stretch, MinWidth = 0 };
        AutomationProperties.SetName(box, title);
        foreach (var label in labels) box.Items.Add(label);
        box.SelectedIndex = selected;
        return box;
    }

    private async Task MusicPlayInOrder(string[] ids)
    {
        if (ids.Length == 0) return;
        await Player("order", "repeatAll");
        await Play(ids);
    }

    private void MusicBrowser(string path)
    {
        var library = MusicData;
        var parts = path.Split('/', 3);
        var section = parts.Length > 1 ? parts[1] : "tracks";
        var id = parts.Length > 2 ? Uri.UnescapeDataString(parts[2]) : "";
        var group = section switch
        {
            "favorites" => library.Playlists[0],
            "playlist" => library.Playlists.Skip(1).FirstOrDefault(p => p.Id == id),
            "album" => library.Albums.FirstOrDefault(a => a.TrackIds.Contains(id)),
            _ => null
        };
        var back = section switch
        {
            "favorites" or "playlist" => "music/playlists",
            "album" => "music/albums",
            "downloaded" => "music/settings",
            _ => "music"
        };
        var artist = section == "artist" ? id : "";
        var albums = section is "albums" or "artist";
        var playlists = section == "playlists";
        var downloaded = section == "downloaded";
        var title = group?.Title ?? (section switch
        {
            "albums" => "专辑", "playlists" => "歌单", "artist" => artist,
            "downloaded" => "已下载曲目", "album" => "专辑", "playlist" => "歌单",
            _ => "全部歌曲"
        });
        Heading(title, back);
        if (group == null && section is "album" or "playlist")
        {
            page.Children.Add(Text("当前曲库中找不到此项目。", 14, true));
            return;
        }

        MusicEntry[] Resolve(string[] ids) => ids.Where(library.ById.ContainsKey).Select(key => library.ById[key]).ToArray();
        var saved = downloaded ? MusicIds(musicState, "downloadedIds") : [];
        var tracks = group != null ? Resolve(group.TrackIds) : downloaded ? Resolve(saved) :
            artist.Length > 0 ? library.Songs.Where(t => t.Artists.Contains(artist)).ToArray() : library.Songs;
        string[] collection = tracks.Select(t => t.Id).ToArray();
        string[] playable = [];
        Button? play = null, shuffle = null, download = null;

        if (group != null || downloaded)
        {
            var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
            play = Btn(section == "album" ? "播放专辑" : "顺序播放", () => MusicPlayInOrder(playable), "\uE768");
            actions.Children.Add(play);
            if (section != "album")
            {
                shuffle = Btn("随机播放", () => Play(playable, null, true), "\uE8B1");
                actions.Children.Add(shuffle);
            }
            download = Btn("下载全部", () => MusicDownload(collection, confirm: true), "\uE896");
            actions.Children.Add(download);
            if (section == "album" && group != null && collection.Length > 0)
            {
                var artistLink = new HyperlinkButton { Content = group.Artist, Padding = new Thickness(0) };
                artistLink.Click += (_, _) => Navigate(MusicPath("artist", group.Artist));
                var year = group.Year > 0 ? $"{group.Year}年 · " : "";
                var info = new StackPanel
                {
                    Spacing = 6, VerticalAlignment = VerticalAlignment.Center,
                    Children = { artistLink, MusicLabel($"{year}{collection.Length}首", 12, true), actions }
                };
                page.Children.Add(MusicColumns(16, (MusicArtwork(collection[0], 96), 0), (info, 1)));
            }
            else
            {
                if (!downloaded && DateTimeOffset.TryParse(catalog.Str("playlistUpdatedAt"), out var updated))
                    page.Children.Add(MusicColumns(8, (actions, 0), (MusicLabel($"更新于{updated.LocalDateTime:yyyy/M/d}", 12, true), 1)));
                else page.Children.Add(actions);
            }
        }

        var query = new TextBox { PlaceholderText = playlists ? "搜索歌单" : "搜索歌曲、歌手或专辑" };
        AutomationProperties.SetName(query, "搜索曲库");
        string[] ArtistNames() => tracks.SelectMany(t => t.Artists).Distinct().OrderBy(MusicSortKey, MusicComparer)
            .Prepend("全部歌手").ToArray();
        var showFilters = !playlists && section != "album";
        var names = showFilters ? ArtistNames() : ["全部歌手"];
        var singer = MusicChoice("歌手", names, Math.Max(0, Array.IndexOf(names, artist)));
        singer.IsEnabled = artist.Length == 0;
        var direction = MusicChoice("方向", ["升序", "降序"]);
        var sort = MusicChoice("第一顺序", ["默认排序", "发行时间", "歌手", "名称"],
            section is "tracks" or "albums" or "artist" or "downloaded" ? 1 : 0);
        var second = MusicChoice("第二顺序", ["不设置"]);
        foreach (var name in new[] { "发行时间", "歌手", "名称" }) second.Items.Add(new ComboBoxItem { Content = name });

        ListViewBase list = albums ? new GridView() : new ListView();
        AutomationProperties.SetName(list, title);
        var count = MusicLabel("", 12, true);
        Action? reset = null;
        var clear = Btn("清空筛选", () => { reset?.Invoke(); return Task.CompletedTask; });
        var top = Icon("\uE74A", "回到顶部", () =>
        {
            if (list.Items.Count > 0) list.ScrollIntoView(list.Items[0], ScrollIntoViewAlignment.Leading);
            return Task.CompletedTask;
        });
        var locate = Icon("\uE81D", "定位当前曲目", () =>
        {
            var now = playback.Str("id");
            if (!playable.Contains(now)) reset?.Invoke();
            var index = Array.IndexOf(playable, now);
            if (index >= 0 && index < list.Items.Count)
                list.ScrollIntoView(list.Items[index], ScrollIntoViewAlignment.Leading);
            return Task.CompletedTask;
        });
        page.Children.Add(MusicColumns(8, (clear, 0), (query, 1), (count, 0), (top, 0), (locate, 0)));
        if (showFilters)
        {
            StackPanel Filter(string label, ComboBox box) => new()
            {
                Spacing = 3, Children = { MusicLabel(label, 12, true), box }
            };
            page.Children.Add(MusicColumns(8, (Filter("歌手", singer), 1.45), (Filter("方向", direction), .84),
                (Filter("第一顺序", sort), 1.1), (Filter("第二顺序", second), 1.1)));
        }

        MusicEntry[] rows = [];
        var refreshVisible = MusicPrepareList(list, key =>
        {
            var index = int.Parse(key, CultureInfo.InvariantCulture);
            if (index >= rows.Length) return (new Grid(), null);
            var item = rows[index];
            if (albums) return (MusicAlbumTile(item), null);
            if (playlists) return (MusicPlaylistRow(item), null);
            if (item.Unavailable) return (MusicExternalRow(item), null);
            return MusicSongRow(item, downloaded, () => Play(playable, item.Id));
        });

        var editing = false;
        var current = "";
        var playing = false;
        void RefreshPlayback()
        {
            current = playback.Str("id");
            playing = playback.Flag("playing");
            locate.Visibility = !albums && !playlists && collection.Contains(current)
                ? Visibility.Visible : Visibility.Collapsed;
            refreshVisible();
        }

        reset = () =>
        {
            editing = true;
            query.Text = "";
            if (artist.Length == 0) singer.SelectedIndex = 0;
            editing = false;
            FilterRows();
        };

        void FilterRows()
        {
            if (editing) return;
            editing = true;
            var primary = sort.SelectedIndex;
            if (primary == 0 || second.SelectedIndex == primary) second.SelectedIndex = 0;
            if (primary == 0) direction.SelectedIndex = 0;
            direction.IsEnabled = second.IsEnabled = primary != 0;
            for (var i = 1; i < second.Items.Count; i++) ((ComboBoxItem)second.Items[i]).IsEnabled = i != primary;
            var secondary = second.SelectedIndex;
            var descending = direction.SelectedIndex == 1;
            var selected = artist.Length > 0 ? artist : singer.SelectedIndex > 0 ? (string)singer.SelectedItem : "";
            var term = query.Text.Trim().Normalize(NormalizationForm.FormKC);
            bool Match(MusicEntry item) => (selected.Length == 0 || item.Artists.Contains(selected))
                && item.Search.Contains(term, StringComparison.OrdinalIgnoreCase);
            clear.IsEnabled = term.Length > 0 || (selected.Length > 0 && artist.Length == 0);
            IEnumerable<MusicEntry> filtered = albums
                ? library.Albums.Where(a => a.TrackIds.Any(key => library.ById.TryGetValue(key, out var t) && Match(t)))
                : playlists ? library.Playlists.Where(Match) : tracks.Where(Match);
            int Compare(MusicEntry left, MusicEntry right, int by)
            {
                if (by == 1 && (left.Year == 0 || right.Year == 0))
                    return (left.Year == 0).CompareTo(right.Year == 0);
                var result = by switch
                {
                    1 => left.Year.CompareTo(right.Year),
                    2 => MusicComparer.Compare(left.SortArtist, right.SortArtist),
                    3 => MusicComparer.Compare(left.SortTitle, right.SortTitle),
                    _ => 0
                };
                return descending ? -result : result;
            }
            if (primary > 0)
                filtered = filtered.OrderBy(item => item, Comparer<MusicEntry>.Create((left, right) =>
                {
                    var order = Compare(left, right, primary);
                    return order != 0 ? order : Compare(left, right, secondary);
                }));
            if (group != null) filtered = filtered.Concat(group.Missing.Where(Match));
            list.ItemsSource = null;
            rows = filtered.ToArray();
            playable = albums || playlists ? [] : rows.Where(t => !t.Unavailable).Select(t => t.Id).ToArray();
            if (play != null) play.IsEnabled = playable.Length > 0;
            if (shuffle != null) shuffle.IsEnabled = playable.Length > 0;
            if (download != null) download.IsEnabled = collection.Length > 0;
            var unit = albums ? "张专辑" : playlists ? "个歌单" : "首歌曲";
            count.Text = $"{rows.Length}{unit}";
            top.Visibility = rows.Length > 1 ? Visibility.Visible : Visibility.Collapsed;
            list.ItemsSource = Enumerable.Range(0, rows.Length).Select(n => n.ToString(CultureInfo.InvariantCulture)).ToList();
            list.Header = rows.Length > 0 ? null : Text(library.Songs.Length == 0 ? "暂无曲库，请在音乐设置中检查更新。" :
                downloaded && collection.Length == 0 ? "暂无已下载曲目" : "没有符合条件的结果", 14, true);
            RefreshPlayback();
            editing = false;
        }

        browserPositions.Remove(path,out var position);
        if(position!=null)
        {
            query.Text=position.Query;
            if(artist.Length==0)singer.SelectedIndex=Math.Max(0,Array.IndexOf(names,position.Artist));
            sort.SelectedIndex=position.Primary;
            second.SelectedIndex=position.Secondary;
            direction.SelectedIndex=position.Direction;
            list.Loaded+=(_,_)=>DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low,()=>{
                if(!list.IsLoaded||route!=path)return;
                ListScroller(list)?.ChangeView(null,position.Offset,null,true);
                scroll.ChangeView(null,position.Outer,null,true);
            });
        }
        saveBrowser=()=>browserPositions[path]=new(query.Text,singer.SelectedItem as string??"",
            sort.SelectedIndex,second.SelectedIndex,direction.SelectedIndex,ListScroller(list)?.VerticalOffset??0,scroll.VerticalOffset);
        query.TextChanged += (_, _) => FilterRows();
        foreach (var choice in new[] { singer, direction, sort, second }) choice.SelectionChanged += (_, _) => FilterRows();
        FilterRows();
        Fill(list);
        musicUpdateView = () =>
        {
            if (downloaded)
            {
                var next = MusicIds(musicState, "downloadedIds");
                if (!saved.SequenceEqual(next))
                {
                    saved = next;
                    tracks = Resolve(saved);
                    collection = tracks.Select(t => t.Id).ToArray();
                    var chosen = singer.SelectedItem as string;
                    editing = true;
                    singer.Items.Clear();
                    names = ArtistNames();
                    foreach (var name in names) singer.Items.Add(name);
                    singer.SelectedIndex = Math.Max(0, Array.IndexOf(names, chosen));
                    editing = false;
                    FilterRows();
                }
            }
            if (current != playback.Str("id") || playing != playback.Flag("playing")) RefreshPlayback();
        };
    }
}
