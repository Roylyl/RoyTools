using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace RoyTools;

public sealed partial class MainWindow
{
    private Action? renderQueue;
    private void RefreshQueue()=>renderQueue?.Invoke();
    private async Task OpenQueue()
    {
        var list=new ListView{Height=Math.Clamp(root.ActualHeight-290,190,450),Width=440};
        var undo=Btn("撤销",()=>Player("undo"),"\uE7A7");
        var clear=Btn("清空待插队",()=>Player("clearInsertions"),"\uE74D");
        var box=new StackPanel{Spacing=8,Children={Inline(undo,clear),list}};
        var dialog=Dialog("播放队列",box);
        JsonElement[] entries=[];
        Func<Task>? after=null;
        void Later(Func<Task> next){after=next;dialog.Hide();}
        var live=MusicPrepareList(list,key=>{
            int index=int.Parse(key);
            if(index>=entries.Length)return (new Grid(),null);
            var entry=entries[index];
            var id=entry.Str("id");
            if(!tracks.TryGetValue(id,out var song))return (Text("曲目已移除"),null);
            var info=MusicInfo(song.Str("title"),(entry.Flag("inserted")?"待插播 · ":"")+song.Str("artist"));
            var play=MusicLink(song.Str("title"),MusicColumns(10,(Cover(id,42),0),(info,1)),()=>Player("select",entry.Num("pos")));
            var menu=new MenuFlyout();
            void Add(string text,string glyph,Func<Task> fn,bool close)
            {
                var item=new MenuFlyoutItem{Text=text,Icon=Glyph(glyph)};
                item.Click+=(_,_)=>{if(close)Later(fn);else Run(fn);};menu.Items.Add(item);
            }
            Add("分享歌曲","\uE72D",()=>Call("desktop","shareTrack",id),true);
            Add("下载","\uE896",()=>MusicDownload([id]),true);
            if(int.Parse(key)>queue.Num("index"))
                Add(entry.Flag("inserted")?"取消此次插队":"删除待播","\uE74D",()=>Player("remove",entry.Num("pos")),false);
            var more=Icon("\uE712","更多选项",()=>Task.CompletedTask);
            more.Flyout=menu;
            play.ContextFlyout=menu;
            if(int.Parse(key)==queue.Num("index"))play.Foreground=ThemeBrush("AccentTextFillColorPrimaryBrush");
            return (MusicColumns(4,(play,1),(more,0)),null);
        });
        var source=new List<string>();
        void Refresh()
        {
            entries=queue.Arr("queue");
            undo.Visibility=queue.Flag("undo")?Visibility.Visible:Visibility.Collapsed;
            clear.Visibility=queue.Flag("pending")?Visibility.Visible:Visibility.Collapsed;
            source=Enumerable.Range(0,entries.Length).Select(i=>i.ToString()).ToList();
            list.ItemsSource=source;live();
            int at=(int)queue.Num("index",-1);
            if(at>=0&&at<source.Count)list.ScrollIntoView(source[at]);
        }
        list.Loaded+=(_,_)=>Refresh();
        renderQueue=Refresh;
        try {await dialog.ShowAsync();}
        finally {renderQueue=null;}
        if(after!=null)await after();
    }
    private async Task TrackMenu(string id)
    {
        if(!tracks.TryGetValue(id,out var track))return;
        var actions=new StackPanel{Spacing=4,MinWidth=275};
        var menu=Dialog(track.Str("title"),actions,"取消");
        Func<Task>? selected=null;
        void Add(string label,string glyph,Func<Task> callback)
        {
            var item=Btn(label,()=>{selected=callback;menu.Hide();return Task.CompletedTask;},glyph);
            item.Style=Subtle;item.HorizontalAlignment=HorizontalAlignment.Stretch;item.HorizontalContentAlignment=HorizontalAlignment.Left;
            actions.Children.Add(item);
        }
        Add("下一首播放","\uE710",async()=>{await Player("insert",id);Notice("已加入待播");});
        Add("分享歌曲","\uE72D",()=>Call("desktop","shareTrack",id));
        Add("下载","\uE896",()=>MusicDownload([id]));
        Add("查看专辑","\uE93C",()=>{MusicAlbum(id);return Task.CompletedTask;});
        Add("查看歌手","\uE77B",()=>MusicArtist(id));
        Add("歌曲详情","\uE946",async()=>{
            var props=track.Get("properties");
            var rows=new StackPanel {Spacing=4};
            void Detail(string label,string value){if(value.Length!=0)rows.Children.Add(Row(label,null,Text(value)));}
            Detail("编码",props.Str("codec"));
            if(props.Num("sampleRate")>0)Detail("采样率",$"{props.Num("sampleRate")/1000:g}kHz");
            if(props.Num("bitDepth")>0)Detail("位深",$"{props.Num("bitDepth")}bit");
            Detail("声道",props.Get("channels").ToString());
            if(props.Num("bitRate")>0)Detail("比特率",$"{props.Num("bitRate")/1000:0}kbps");
            if(props.Num("fileSize")>0)Detail("文件大小",$"{props.Num("fileSize")/1e6:0.00}MB");
            Detail("时长",Clock(track.Num("duration")));
            await Dialog("歌曲详情",rows).ShowAsync();
        });
        if(route=="music/now")
        {
            Add("定时关闭","\uE916",SleepTimer);
            if(queue.Flag("pending"))Add("清空待插队","\uE74D",()=>Player("clearInsertions"));
        }
        await menu.ShowAsync();
        if(selected!=null)await selected();
    }
    private async Task SleepTimer()
    {
        var minutes=new NumberBox {Header="分钟",Minimum=1,Maximum=1440,Value=30,SpinButtonPlacementMode=NumberBoxSpinButtonPlacementMode.Compact};
        var presets=Inline();
        foreach(int n in new[]{30,60,120,180})presets.Children.Add(Btn(n==30?"30分钟":n/60+"小时",()=>{minutes.Value=n;return Task.CompletedTask;}));
        var body=new StackPanel{Spacing=8,Children={presets,minutes}};
        var dialog=Dialog("定时关闭",body,"返回");
        dialog.PrimaryButtonText="开始计时";
        if(queue.Num("deadline")>DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())
        {
            var deadline=DateTimeOffset.FromUnixTimeMilliseconds((long)queue.Num("deadline")).ToLocalTime();
            body.Children.Add(Text($"将在{deadline:HH:mm}暂停"));dialog.SecondaryButtonText="取消定时";
        }
        var result=await dialog.ShowAsync();
        if(result==ContentDialogResult.Primary&&double.IsFinite(minutes.Value))
        {
            await Player("sleep",DateTimeOffset.UtcNow.AddMinutes(minutes.Value).ToUnixTimeMilliseconds());
            Notice($"将在{minutes.Value}分钟后暂停");
        }
        else if(result==ContentDialogResult.Secondary)await Player("sleep",0);
    }
}
