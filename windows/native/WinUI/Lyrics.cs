using System.Text.RegularExpressions;
using System.Globalization;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;

namespace RoyTools;

public sealed partial class MainWindow
{
    private StackPanel? lyricPanel;
    private ScrollViewer? lyricScroll;
    private Button? follow;
    private readonly DispatcherTimer followTimer=new(){Interval=TimeSpan.FromSeconds(5)};
    private readonly List<(double time,Button line)> lyricList=[];
    private int highlighted=-1;
    private UIElement Lyrics(string id)
    {
        highlighted=-1;lyricList.Clear();followTimer.Stop();
        var lines=lyricPanel=new StackPanel{Spacing=4,Children={Text("正在读取歌词…",14,true)}};
        var box=lyricScroll=new ScrollViewer {Content=lines,VerticalScrollBarVisibility=ScrollBarVisibility.Auto};
        box.SizeChanged+=(_,e)=>{
            if(lyricPanel!=lines)return;
            double pad=Math.Max(6,e.NewSize.Height*.5-22);
            lines.Padding=new Thickness(5,pad,5,pad);
            CenterLyric(false);
        };
        var resume=follow=Btn("跟随播放",()=>{ResumeFollow();return Task.CompletedTask;},"\uE81D");
        resume.HorizontalAlignment=HorizontalAlignment.Right;resume.VerticalAlignment=VerticalAlignment.Bottom;
        resume.Margin=new Thickness(0,0,14,4);
        resume.Visibility=Visibility.Collapsed;
        void Pause()
        {
            if(lyricPanel!=lines||lyricList.Count==0)return;
            resume.Visibility=Visibility.Visible;followTimer.Stop();followTimer.Start();
        }
        box.AddHandler(UIElement.PointerWheelChangedEvent,new PointerEventHandler((_,_)=>Pause()),true);
        box.AddHandler(UIElement.PointerPressedEvent,new PointerEventHandler((_,_)=>Pause()),true);
        box.AddHandler(UIElement.KeyDownEvent,new KeyEventHandler((_,_)=>Pause()),true);
        Run(()=>LoadLyrics(id,lines));
        return new Grid{Children={box,resume}};
    }
    private static IEnumerable<(double seconds,string text)> ParseLyrics(string lrc)
    {
        var offset=Regex.Match(lrc,@"\[offset:([+-]?\d+)\]",RegexOptions.IgnoreCase);
        double delta=double.TryParse(offset.Groups[1].Value,CultureInfo.InvariantCulture,out var ms)?ms/1000:0;
        var timed=new List<(double seconds,string text)>();
        var plain=new List<(double seconds,string text)>();
        foreach(var row in lrc.Split('\n'))
        {
            string words=Regex.Replace(row,@"\[[^\]]+\]","").Trim();
            if(words.Length==0)continue;
            var tags=Regex.Matches(row,@"\[(\d{1,3}):(\d{1,2}(?:[.:]\d+)?)\]");
            if(tags.Count==0)plain.Add((-1,words));
            foreach(Match stamp in tags)
            {
                double time=60*int.Parse(stamp.Groups[1].Value,CultureInfo.InvariantCulture)
                    +double.Parse(stamp.Groups[2].Value.Replace(':','.'),CultureInfo.InvariantCulture);
                timed.Add((Math.Max(0,time-delta),words));
            }
        }
        return timed.Count==0?plain:timed.OrderBy(l=>l.seconds);
    }
    private async Task LoadLyrics(string id,StackPanel lines)
    {
        try
        {
            var raw=(await Call("music","lyrics",new{id})).ToString();
            if(lyricPanel!=lines||id!=CurrentId)return;
            lines.Children.Clear();
            foreach(var (time,words) in ParseLyrics(raw))
            {
                var t=Text(words,16);
                t.TextAlignment=TextAlignment.Center;
                if(time<0){lines.Children.Add(t);continue;}
                var line=Btn(words,()=>{ResumeFollow();return Player("seek",time);});
                line.Style=Subtle;line.Content=t;line.HorizontalAlignment=HorizontalAlignment.Stretch;
                line.HorizontalContentAlignment=HorizontalAlignment.Stretch;
                line.Foreground=ThemeBrush("TextFillColorSecondaryBrush");
                line.IsTabStop=lyricList.Count==0;
                lyricList.Add((time,line)); lines.Children.Add(line);
            }
            if(lines.Children.Count==0)
            {
                var empty=Text("暂无歌词",15,true);empty.TextAlignment=TextAlignment.Center;lines.Children.Add(empty);
            }
            SyncLyric(playback.Num("position"));
            lines.UpdateLayout();CenterLyric(false);
        }
        catch
        {
            if(lyricPanel!=lines)return;
            lines.Children.Clear();
            lines.Children.Add(Btn("重新加载歌词",()=>LoadLyrics(id,lines),"\uE72C"));
        }
    }
    private void SyncLyric(double position)
    {
        int next=lyricList.FindLastIndex(l=>l.time<=position+.08);
        if(next==highlighted)return;
        if(highlighted>=0&&highlighted<lyricList.Count)
        {
            var b=lyricList[highlighted].line;
            b.Foreground=ThemeBrush("TextFillColorSecondaryBrush");b.FontWeight=FontWeights.Normal;b.IsTabStop=false;
        }
        highlighted=next;
        if(next<0){lyricScroll?.ChangeView(null,0,null,true);return;}
        var line=lyricList[next].line;
        line.Foreground=ThemeBrush("AccentTextFillColorPrimaryBrush");line.FontWeight=FontWeights.SemiBold;line.IsTabStop=true;
        CenterLyric(true);
    }
    private void ResumeFollow()
    {
        followTimer.Stop();if(follow!=null)follow.Visibility=Visibility.Collapsed;CenterLyric(true);
    }
    private void CenterLyric(bool animate)
    {
        if(followTimer.IsEnabled||lyricPanel==null||lyricScroll==null||highlighted<0||highlighted>=lyricList.Count)return;
        var line=lyricList[highlighted].line;
        var offset=line.TransformToVisual(lyricPanel).TransformPoint(default).Y;
        lyricScroll.ChangeView(null,Math.Max(0,offset+(line.ActualHeight-lyricScroll.ViewportHeight)*.5),null,!animate);
    }
}
