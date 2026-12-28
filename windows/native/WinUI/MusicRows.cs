using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace RoyTools;

public sealed partial class MainWindow
{
    private Grid MusicArtwork(string id, int size) => new()
    {
        Width = size, Height = size,
        CornerRadius = new CornerRadius(size > 60 ? 8 : 5),
        Background = ThemeBrush("SubtleFillColorSecondaryBrush"),
        Children =
        {
            new FontIcon { Glyph = "\uE93C", FontSize = Math.Min(36, size / 2), Foreground = ThemeBrush("TextFillColorSecondaryBrush") },
            Cover(id, size)
        }
    };

    private UIElement MusicAlbumTile(MusicEntry album)
    {
        var detail = $"{album.Artist} · {album.TrackIds.Length}首";
        var tile = new StackPanel { Spacing = 7, Width = 154 };
        if (album.TrackIds.Length > 0) tile.Children.Add(MusicArtwork(album.TrackIds[0], 154));
        tile.Children.Add(MusicInfo(album.Title, detail));
        var open = MusicLink($"{album.Title}，{detail}", tile, () => MusicOpen(album.Path));
        var play = Icon("\uE768", $"播放专辑《{album.Title}》", () => MusicPlayInOrder(album.TrackIds));
        play.Style = AccentStyle;
        play.VerticalAlignment = VerticalAlignment.Top;
        play.HorizontalAlignment = HorizontalAlignment.Right;
        play.Padding = new Thickness(0);
        play.Margin = new Thickness(0, 118, 14, 0);
        play.CornerRadius = new CornerRadius(17);
        play.MinHeight = play.MinWidth = play.Height = play.Width = 34;
        return new Grid { Margin = new Thickness(2, 1, 2, 6), Children = { open, play } };
    }

    private UIElement MusicPlaylistRow(MusicEntry playlist)
    {
        var count = $"{playlist.TrackIds.Length + playlist.Missing.Length}首";
        var symbol = playlist.Path == "music/favorites" ? "\uEB52" : "\uE8FD";
        var row = MusicColumns(12, (MusicBadge(symbol), 0), (MusicInfo(playlist.Title, count), 1), (MusicArrow(), 0));
        return MusicLink($"{playlist.Title}，{count}", row, () => MusicOpen(playlist.Path));
    }

    private UIElement MusicExternalRow(MusicEntry item)
    {
        var status = item.Purchasable ? "待购入" : "待补音源";
        var detail = item.Artist.Length == 0 ? status : $"{item.Artist} · {status}";
        var open = Icon("\uE8A7", item.Purchasable ? "待购入" : "外部收听",
            () => Call("desktop", "openMusicSource", item.Id));
        if (!item.HasSource) open.Visibility = Visibility.Collapsed;
        var row = MusicColumns(12, (MusicBadge("\uE8D6"), 0), (MusicInfo(item.Title, detail), 1), (open, 0));
        row.Margin = new Thickness(10, 6, 0, 6);
        return row;
    }

    private (UIElement Content, Action? Update) MusicSongRow(MusicEntry item, bool offline, Func<Task> start)
    {
        var id = item.Id;
        var detail = $"{item.Artist} · {item.Duration / 60}:{item.Duration % 60:00}";
        var info = MusicInfo(item.Title, detail);
        var cover = MusicArtwork(id, 42);
        var play = MusicLink($"播放{item.Title}，{item.Artist}", MusicColumns(12, (cover, 0), (info, 1)), start);
        play.RightTapped += (_, e) =>
        {
            e.Handled = true;
            Run(() => TrackMenu(id));
        };
        var actions = new StackPanel
        {
            Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, Spacing = 2
        };
        actions.Children.Add(Icon("\uE710", "下一首播放", async () =>
        {
            await Player("insert", id);
            Notice("已加入待播");
        }));
        var liked = MusicFavorite(id);
        var favorite = Icon(liked ? "\uEB52" : "\uEB51",
            liked ? "Apple Music已喜欢" : "Apple Music未喜欢", MusicFavoriteNotice);
        if (liked) favorite.Foreground = ThemeBrush("AccentTextFillColorPrimaryBrush");
        actions.Children.Add(favorite);
        actions.Children.Add(Icon("\uE712", "更多选项", () => TrackMenu(id)));
        if (offline) actions.Children.Add(Icon("\uE74D", "删除下载", async () =>
        {
            if (await Confirm("删除已下载曲目？", item.Title, "删除"))
                await MusicChange("removeDownload", new { id });
        }));
        var row = new Border
        {
            BorderThickness = new Thickness(3, 0, 0, 0),
            Margin = new Thickness(0, 1, 2, 1),
            CornerRadius = new CornerRadius(5),
            Child = MusicColumns(6, (play, 1), (actions, 0))
        };
        void Highlight()
        {
            var current = id == playback.Str("id");
            row.BorderBrush = current ? ThemeBrush("AccentFillColorDefaultBrush") : null;
            var status = current ? (playback.Flag("playing") ? "正在播放" : "已暂停") : "播放";
            AutomationProperties.SetName(play, $"{status}，{item.Title}，{item.Artist}");
        }
        return (row, Highlight);
    }
}
