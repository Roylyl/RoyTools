using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;

namespace RoyTools;

public sealed partial class MainWindow : Window
{
    private Action? musicUpdateView;
    private MusicLibrary? musicLibrary;
    private MusicLibrary MusicData => musicLibrary != null && musicLibrary.Source.Equals(catalog)
        ? musicLibrary : musicLibrary = new MusicLibrary(catalog);

    private static readonly StringComparer MusicComparer =
        StringComparer.Create(CultureInfo.GetCultureInfo("zh-CN"), true);

    private static string MusicSortKey(string value) =>
        Regex.Replace(value, @"[0-9]+", m => m.Value.PadLeft(12, '0'));

    private static string[] MusicIds(JsonElement data, string key) =>
        data.Arr(key).Select(id => id.GetString() ?? "").Where(id => id.Length != 0).ToArray();

    private static string[] MusicArtists(string artist) =>
        Regex.Split(artist, @"\s+(?:&|／|/)\s+|[、;；]").Select(a => a.Trim())
            .Where(a => a.Length > 0).Distinct().ToArray();

    private static string MusicPath(string page, string id) => $"music/{page}/{Uri.EscapeDataString(id)}";

    private sealed record MusicEntry(string Id, string Title, string Artist, int Year)
    {
        public string SortTitle { get; } = MusicSortKey(Title);
        public string SortArtist { get; } = MusicSortKey(Artist);
        public string Search { get; init; } = Title.Normalize(NormalizationForm.FormKC);
        public string[] Artists { get; init; } = [];
        public int Duration { get; init; }
        public bool Unavailable { get; init; }
        public bool Purchasable { get; init; }
        public bool HasSource { get; init; }
        public string Path { get; init; } = "";
        public string[] TrackIds { get; init; } = [];
        public MusicEntry[] Missing { get; init; } = [];

        public static MusicEntry Song(JsonElement data, bool unavailable = false)
        {
            var title = data.Str("title", "未命名歌曲");
            var artist = data.Str("artist");
            var albumArtist = data.Str("albumArtist");
            return new(data.Str("id"), title, artist, (int)data.Num("albumYear"))
            {
                Artists = MusicArtists(artist).Append(albumArtist).Where(a => a.Length != 0).Distinct().ToArray(),
                Search = string.Join(" ", title, artist, albumArtist, data.Str("album")).Normalize(NormalizationForm.FormKC),
                Duration = Math.Max(0, (int)data.Num("duration")),
                Unavailable = unavailable,
                Purchasable = data.Str("sourceStatus") == "purchasable",
                HasSource = data.Str("sourceUrl").Length > 0
            };
        }
    }

    // Parse once per catalog revision. Searches and album membership lookups stay local.
    private sealed class MusicLibrary
    {
        public readonly JsonElement Source;
        public readonly MusicEntry[] Songs, Albums, Playlists;
        public readonly Dictionary<string, MusicEntry> ById;
        public readonly HashSet<string> Favorites;

        public MusicLibrary(JsonElement source)
        {
            Source = source;
            Songs = source.Arr("tracks").Select(t => MusicEntry.Song(t)).ToArray();
            ById = Songs.ToDictionary(t => t.Id);
            Albums = source.Arr("albums").Select(album =>
            {
                var ids = MusicIds(album, "trackIds");
                var id = ids.FirstOrDefault() ?? "";
                var year = (int)album.Num("albumYear", ById.GetValueOrDefault(id)?.Year ?? 0);
                return new MusicEntry(id, album.Str("title"), album.Str("artist"), year)
                {
                    Path = MusicPath("album", id),
                    TrackIds = ids
                };
            }).ToArray();
            var favorite = new MusicEntry("favorites", "我喜欢", "", 0)
            {
                Path = "music/favorites",
                TrackIds = MusicIds(source, "favoriteTrackIds"),
                Missing = source.Arr("favoriteUnavailable").Select(t => MusicEntry.Song(t, true)).ToArray()
            };
            Favorites = favorite.TrackIds.ToHashSet();
            Playlists = source.Arr("playlists").Select(p =>
            {
                var ids = MusicIds(p, "trackIds");
                var year = ById.GetValueOrDefault(ids.FirstOrDefault() ?? "")?.Year ?? 0;
                return new MusicEntry(p.Str("id"), p.Str("title"), "", year)
                {
                    Path = MusicPath("playlist", p.Str("id")),
                    TrackIds = ids,
                    Missing = p.Arr("unavailable").Select(t => MusicEntry.Song(t, true)).ToArray()
                };
            }).Prepend(favorite).ToArray();
        }
    }

    private void RenderMusic(string route)
    {
        musicUpdateView = null;
        switch (route)
        {
            case "music": MusicHome(); break;
            case "music/settings": MusicSettings(); break;
            case "music/cache": MusicCache(); break;
            case "music/downloads": MusicDownloads(); break;
            default: MusicBrowser(route); break;
        }
    }

    private void MusicChanged() => musicUpdateView?.Invoke();

    private Task MusicOpen(string path)
    {
        Navigate(path);
        return Task.CompletedTask;
    }

    private void MusicAlbum(string id)
    {
        var album = MusicData.Albums.FirstOrDefault(album => album.TrackIds.Contains(id));
        if (album != null) Navigate(album.Path);
        else Notice("找不到这张专辑");
    }

    private async Task MusicArtist(string id)
    {
        if (!MusicData.ById.TryGetValue(id, out var song)) return;
        var artists = MusicArtists(song.Artist);
        if (artists.Length <= 1)
        {
            if (artists.Length == 1) Navigate(MusicPath("artist", artists[0]));
            else Notice("暂无歌手信息");
            return;
        }
        var choices = new StackPanel { Spacing = 6 };
        var dialog = new ContentDialog
        {
            XamlRoot = Content.XamlRoot,
            RequestedTheme = ((FrameworkElement)Content).ActualTheme,
            Title = "查看歌手",
            Content = choices,
            CloseButtonText = "取消"
        };
        string? selected = null;
        foreach (var artist in artists)
        {
            var choice = Btn(artist, () =>
            {
                selected = artist;
                dialog.Hide();
                return Task.CompletedTask;
            }, "\uE77B");
            choice.HorizontalAlignment = HorizontalAlignment.Stretch;
            choice.HorizontalContentAlignment = HorizontalAlignment.Left;
            choices.Children.Add(choice);
        }
        await dialog.ShowAsync();
        if (selected != null) Navigate(MusicPath("artist", selected));
    }

    private bool MusicFavorite(string id) => MusicData.Favorites.Contains(id);

    // The read-only Apple Music snapshot is authoritative, including in older installations.
    private Task MusicFavoriteNotice()
    {
        Notice("你不能点击，这个按钮仅限Roylyl操作");
        return Task.CompletedTask;
    }

    private async Task MusicChange(string action, object? payload = null)
    {
        musicState = await Call("music", action, payload);
        if (route.StartsWith("music", StringComparison.Ordinal) && route != "music/now") MusicChanged();
    }

    private async Task MusicDownload(string[] ids, string kind = "audio", bool confirm = false)
    {
        if (ids.Length == 0) return;
        var assets = kind switch { "cover" => "可用封面", "lyrics" => "可用歌词", _ => "音频及可用歌词和封面" };
        if (confirm && !await Confirm("批量下载", $"将下载{ids.Length}首曲目的{assets}。", "开始下载")) return;
        await MusicChange("enqueue", new { ids, kind, includeAssets = kind == "audio" });
        Notice("已加入下载队列");
    }

    private static Grid MusicColumns(double spacing, params (FrameworkElement Element, double Weight)[] contents)
    {
        var grid = new Grid { ColumnSpacing = spacing };
        foreach (var (child, weight) in contents)
        {
            var width = weight == 0 ? GridLength.Auto : new GridLength(weight, GridUnitType.Star);
            Grid.SetColumn(child, grid.ColumnDefinitions.Count);
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = width });
            grid.Children.Add(child);
        }
        return grid;
    }

    private TextBlock MusicLabel(string text, double size = 14, bool muted = false)
    {
        var label = Text(text, size, muted);
        label.TextWrapping = TextWrapping.NoWrap;
        label.TextTrimming = TextTrimming.CharacterEllipsis;
        label.VerticalAlignment = VerticalAlignment.Center;
        if (text.Length > 0) ToolTipService.SetToolTip(label, text);
        return label;
    }

    private StackPanel MusicInfo(string title, string detail, double size = 14)
    {
        var name = MusicLabel(title, size);
        name.FontWeight = Microsoft.UI.Text.FontWeights.SemiBold;
        return new StackPanel
        {
            VerticalAlignment = VerticalAlignment.Center, Spacing = 3,
            Children = { name, MusicLabel(detail, 12, true) }
        };
    }

    private static Border MusicBadge(string glyph) => new()
    {
        Width = 42, Height = 42, CornerRadius = new CornerRadius(10),
        VerticalAlignment = VerticalAlignment.Center,
        Background = ThemeBrush("SubtleFillColorSecondaryBrush"),
        Child = new FontIcon { Glyph = glyph, FontSize = 21, Foreground = ThemeBrush("AccentTextFillColorPrimaryBrush") }
    };

    private static FontIcon MusicArrow() => new()
    {
        Glyph = "\uE76C", FontSize = 13, VerticalAlignment = VerticalAlignment.Center,
        Foreground = ThemeBrush("TextFillColorSecondaryBrush")
    };

    private Button MusicLink(string label, UIElement content, Func<Task> action, bool card = false)
    {
        var button = new Button
        {
            Content = content,
            HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch,
            VerticalAlignment = VerticalAlignment.Stretch, VerticalContentAlignment = VerticalAlignment.Center,
            Padding = card ? new Thickness(15, 12, 15, 12) : new Thickness(6, 5, 6, 5),
            CornerRadius = new CornerRadius(card ? 10 : 6)
        };
        if (!card) button.Style = Subtle;
        AutomationProperties.SetName(button, label);
        button.Click += (_, _) => Run(action);
        return button;
    }

    private void MusicHome()
    {
        Heading("音乐");
        var tiles = new Grid { MaxWidth = 820, ColumnSpacing = 16, RowSpacing = 16, Margin = new Thickness(0, 8, 0, 0) };
        void Add(string path, string glyph, string title, string detail)
        {
            var content = MusicColumns(13, (MusicBadge(glyph), 0), (MusicInfo(title, detail, 16), 1), (MusicArrow(), 0));
            var tile = MusicLink(title, content, () => MusicOpen(path), true);
            tile.MinHeight = 90;
            tiles.Children.Add(tile);
        }
        Add("music/tracks", "\uE8D6", "全部歌曲", "搜索歌曲、歌手和专辑");
        Add("music/albums", "\uE93C", "专辑", "按专辑浏览私人乐库");
        Add("music/playlists", "\uE8FD", "歌单", "收藏与云端歌单");
        Add("music/settings", "\uE713", "设置", "缓存与预加载");

        void Layout(int columns)
        {
            if (columns == tiles.ColumnDefinitions.Count) return;
            tiles.ColumnDefinitions.Clear();
            tiles.RowDefinitions.Clear();
            for (var i = 0; i < columns; i++) tiles.ColumnDefinitions.Add(new ColumnDefinition());
            for (var i = 0; i < tiles.Children.Count; i++)
            {
                if (i % columns == 0) tiles.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
                var tile = (FrameworkElement)tiles.Children[i];
                Grid.SetColumn(tile, i % columns);
                Grid.SetRow(tile, i / columns);
            }
        }
        Layout(2);
        tiles.SizeChanged += (_, e) => Layout(e.NewSize.Width < 548 ? 1 : 2);
        page.Children.Add(tiles);
    }

    // Only realized rows own controls, cover requests and progress handlers.
    private static Action MusicPrepareList(ListViewBase list, Func<string, (UIElement Content, Action? Update)> create)
    {
        var visible = new Dictionary<SelectorItem, Action>();
        // The stock text template cannot present a custom row. Keep a single
        // presenter per realized container so recycling never displays an old row.
        list.ItemTemplate = (DataTemplate)Microsoft.UI.Xaml.Markup.XamlReader.Load(
            """<DataTemplate xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"><ContentPresenter HorizontalContentAlignment="Stretch"/></DataTemplate>""");
        list.SelectionMode = ListViewSelectionMode.None;
        list.IsItemClickEnabled = false;
        list.HorizontalContentAlignment = HorizontalAlignment.Stretch;
        list.ContainerContentChanging += (_, args) =>
        {
            var item = args.ItemContainer;
            visible.Remove(item);
            if (item.ContentTemplateRoot is not ContentPresenter host) return;
            if (args.InRecycleQueue || args.Item is not string key) { host.Content = null; return; }
            item.HorizontalContentAlignment = HorizontalAlignment.Stretch;
            item.Padding = new Thickness(0);
            item.Margin = new Thickness(0);
            var (content, update) = create(key);
            host.Content = content;
            if (update != null)
            {
                visible[item] = update;
                update();
            }
            args.Handled = true;
        };
        return () =>
        {
            foreach (var update in visible.Values) update();
        };
    }
}
