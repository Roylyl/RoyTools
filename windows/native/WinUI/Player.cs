using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Windows.Foundation;
using Windows.System;
using System.Text.Json;

namespace RoyTools;

public sealed partial class MainWindow
{
    private Task Player(string action,object? value=null)=>Call("player",action,value);
    private Task Play(string[] ids,string? target=null,bool shuffle=false)=>Player("start",new {ids,target,shuffle});
    private string CurrentId=>playback.Str("id");
    private Button? toggleButton,orderButton,previousButton;
    private TextBlock? elapsed,length,playerStatus;
    private Slider? seek;
    private bool dragging,syncing;
    private string dockId="", fullId="";
    private static string Clock(double seconds) => $"{(int)(seconds/60)}:{(int)seconds%60:00}";
    private static Border Artwork(Image image,int radius)=>new(){Child=image,CornerRadius=new CornerRadius(radius)};
    private Button TogglePlay(int size)
    {
        var button=Icon("\uE768","播放",()=>Player("toggle"));
        button.Style=AccentStyle;button.Width=size;button.Height=size;button.Padding=new Thickness(0);
        button.CornerRadius=new CornerRadius(size/2);
        button.HorizontalContentAlignment=HorizontalAlignment.Center;
        button.VerticalContentAlignment=VerticalAlignment.Center;
        return button;
    }
    private void ClearPlayer()
    {
        fullId="";
        if(route=="music/now"||dockId!=CurrentId){dock.Child=null;dockId="";toggleButton=null;}
        seek=null;orderButton=null;previousButton=null;dragging=false;
        lyricPanel=null;lyricList.Clear();followTimer.Stop();
    }
    private void UpdatePlayer()
    {
        string id=CurrentId;
        bool full=route=="music/now";
        if(id.Length==0)
        {
            dock.Child=null;dock.Visibility=Visibility.Collapsed;dockId="";
            if(full)Back();
            return;
        }
        dock.Visibility=full?Visibility.Collapsed:Visibility.Visible;
        if(full && fullId!=id)RenderPlayer();
        if(!full && dockId!=id)MakeDock(id);
        var playing=playback.Flag("playing")||playback.Flag("preparing");
        if(toggleButton!=null)
        {
            var symbol=playing?"\uE769":"\uE768";
            if(toggleButton.Content is not FontIcon f||f.Glyph!=symbol||f.FontSize==16)
                toggleButton.Content=Glyph(symbol,full?23:18);
            Hint(toggleButton,playback.Flag("preparing")?"取消准备播放":playing?"暂停":"播放");
        }
        if(!full||seek==null)return;
        var order=queue.Str("order") switch {"shuffle"=>("\uE8B1","随机播放"),"repeatOne"=>("\uE8ED","单曲循环"),_=>("\uE8EE","列表循环")};
        if(orderButton?.Content is FontIcon icon&&icon.Glyph!=order.Item1)icon.Glyph=order.Item1;
        Hint(orderButton!,order.Item2);
        previousButton!.IsEnabled=playback.Flag("canPlayPrevious");
        double duration=playback.Num("duration"),position=playback.Num("position");
        if(!dragging)
        {
            syncing=true;seek.IsEnabled=duration>0;seek.Maximum=Math.Max(1,duration);seek.Value=position;syncing=false;
            elapsed!.Text=Clock(position);
        }
        length!.Text=Clock(duration);
        playerStatus!.Text=playback.Flag("preparing")?"正在准备播放…":queue.Str("error");
        SyncLyric(position);
    }
    private void MakeDock(string id)
    {
        dockId=id;
        var play=TogglePlay(42);
        toggleButton=play;
        var row=GridColumns(Star,Auto,Auto);
        var info=GridColumns(Auto,Star);
        var label=Labels(playback.Str("title"),playback.Str("artist")+" · "+playback.Str("album"));
        foreach(TextBlock t in label.Children){t.TextWrapping=TextWrapping.NoWrap;t.TextTrimming=TextTrimming.CharacterEllipsis;}
        ((TextBlock)label.Children[0]).FontWeight=FontWeights.SemiBold;
        Place(info,Artwork(Cover(id,46),9));Place(info,label,1);
        info.Background=new SolidColorBrush(Microsoft.UI.Colors.Transparent);
        info.IsTabStop=true;
        AutomationProperties.SetName(info,"打开正在播放");
        info.KeyDown+=(_,e)=>{if(e.Key==VirtualKey.Enter||e.Key==VirtualKey.Space){e.Handled=true;Navigate("music/now");}};
        row.Background=info.Background;
        WireSwipe(row,info);
        Place(row,info);Place(row,play,1);Place(row,Icon("\uE8FD","播放队列",OpenQueue),2);
        dock.Background=ThemeBrush("LayerFillColorDefaultBrush");
        dock.BorderBrush=ThemeBrush("CardStrokeColorDefaultBrush");dock.BorderThickness=new Thickness(1);
        dock.CornerRadius=new CornerRadius(36);dock.Padding=new Thickness(13,9,15,9);
        dock.MaxWidth=840;dock.Margin=new Thickness(22,8,22,18);dock.Child=row;
    }
    private long lastDockWheel;
    private int dockWheelDelta;
    private void SkipFromDock(bool forward)
    {
        if(queue.Get("queue").ValueKind!=JsonValueKind.Array||queue.Get("queue").GetArrayLength()<2){Notice("播放队列中只有一首曲目");return;}
        if(!forward&&!playback.Flag("canPlayPrevious")){Notice("已是随机队列的第一首");return;}
        Run(()=>Player(forward?"next":"previous"));
    }
    private void EndDockDrag(double dx,double dy)
    {
        if(Math.Abs(dx)>=36&&Math.Abs(dx)>Math.Abs(dy)*1.3)SkipFromDock(dx<0);
        else if(Math.Abs(dx)<8&&Math.Abs(dy)<8)Navigate("music/now");
    }
    private void DockWheel(int delta,long now)
    {
        // The tail of a precision touchpad gesture can outlive the old track.
        // Keep the latch on the window, independent of the rendered cover.
        if(now-lastDockWheel>210||Math.Sign(delta)!=Math.Sign(dockWheelDelta))dockWheelDelta=0;
        lastDockWheel=now;
        if(Math.Abs(dockWheelDelta)>=36)return;
        dockWheelDelta+=delta;
        if(Math.Abs(dockWheelDelta)>=36)SkipFromDock(dockWheelDelta>0);
    }
    private void WireSwipe(Grid surface, Grid metadata)
    {
        Point start=default;uint? finger=null;
        var shift=new TranslateTransform();metadata.RenderTransform=shift;
        surface.ManipulationMode=ManipulationModes.None;
        surface.PointerPressed+=(_,e)=>{
            if(finger!=null||(!e.GetCurrentPoint(root).Properties.IsLeftButtonPressed&&
                e.Pointer.PointerDeviceType!=Microsoft.UI.Input.PointerDeviceType.Touch))return;
            start=e.GetCurrentPoint(root).Position;
            if(surface.CapturePointer(e.Pointer)){finger=e.Pointer.PointerId;e.Handled=true;}
        };
        surface.PointerMoved+=(_,e)=>{
            if(finger!=e.Pointer.PointerId)return;
            var position=e.GetCurrentPoint(root).Position;
            var dx=position.X-start.X;
            shift.X=Math.Abs(dx)>8&&Math.Abs(dx)>Math.Abs(position.Y-start.Y)*1.3?Math.Clamp(dx*.25,-14,14):0;
        };
        surface.PointerReleased+=(_,e)=>{
            if(finger!=e.Pointer.PointerId)return;
            var pt=e.GetCurrentPoint(root).Position;
            double dx=pt.X-start.X,dy=Math.Abs(pt.Y-start.Y);
            finger=null;shift.X=0;surface.ReleasePointerCapture(e.Pointer);e.Handled=true;
            EndDockDrag(dx,dy);
        };
        surface.PointerCaptureLost+=(_,e)=>{if(finger==e.Pointer.PointerId){finger=null;shift.X=0;}};
        surface.PointerCanceled+=(_,e)=>{if(finger==e.Pointer.PointerId){finger=null;shift.X=0;}};
        surface.PointerWheelChanged+=(_,e)=>{
            var p=e.GetCurrentPoint(surface).Properties;
            if(p.MouseWheelDelta==0||e.KeyModifiers.HasFlag(VirtualKeyModifiers.Control))return;
            if(!p.IsHorizontalMouseWheel&&!e.KeyModifiers.HasFlag(VirtualKeyModifiers.Shift))
            {
                var list=fill==null?null:ListScroller(fill);
                // The floating bar is a sibling of the page, so forward normal
                // vertical wheel input to the active list or the outer scroll.
                double distance=-p.MouseWheelDelta*.8;
                var target=list!=null && (distance>0?list.VerticalOffset<list.ScrollableHeight:list.VerticalOffset>0)?list:scroll;
                target.ChangeView(null,Math.Clamp(target.VerticalOffset+distance,0,target.ScrollableHeight),null,true);
                e.Handled=true;return;
            }
            e.Handled=true;
            DockWheel(p.IsHorizontalMouseWheel?p.MouseWheelDelta:-p.MouseWheelDelta,Environment.TickCount64);
        };
    }
    private static ScrollViewer? ListScroller(DependencyObject view)
    {
        if(view is ScrollViewer viewer)return viewer;
        for(int i=0;i<VisualTreeHelper.GetChildrenCount(view);++i)
            if(ListScroller(VisualTreeHelper.GetChild(view,i)) is { } child)return child;
        return null;
    }
    private void RenderPlayer()
    {
        if(CurrentId.Length==0)return;
        var id=fullId=CurrentId;
        viewport.Children.Clear();
        var full=new Grid {Padding=new Thickness(22,16,22,18),RowSpacing=12,MaxWidth=1200};
        full.RowDefinitions.Add(new(){Height=Auto});
        full.RowDefinitions.Add(new(){Height=Star});
        full.RowDefinitions.Add(new(){Height=Auto});
        Place(viewport,full);
        var header=GridColumns(Auto,Star,Auto);
        Place(header,Icon("\uE70D","收起播放器",()=>{Back();return Task.CompletedTask;}));
        var title=Text("正在播放",17);title.FontWeight=FontWeights.SemiBold;Place(header,title,1);
        Place(header,Icon("\uE712","更多播放选项",()=>TrackMenu(id)),2);
        Place(full,header);
        var main=GridColumns(new GridLength(45,GridUnitType.Star),new GridLength(55,GridUnitType.Star));
        main.ColumnSpacing=22;
        var image=Cover(id,420);
        var cover=Artwork(image,16);cover.VerticalAlignment=VerticalAlignment.Center;cover.HorizontalAlignment=HorizontalAlignment.Center;
        main.SizeChanged+=(_,e)=>{ image.Height=image.Width=Math.Max(1,Math.Min(460,Math.Min(e.NewSize.Height,(e.NewSize.Width-22)*.45))); };
        Place(main,cover);
        var right=new Grid{RowSpacing=10};
        right.RowDefinitions.Add(new(){Height=Auto});right.RowDefinitions.Add(new(){Height=Star});
        var info=GridColumns(Star,Auto);
        var names=new StackPanel();
        var song=Text(playback.Str("title"),23);song.FontWeight=FontWeights.SemiBold;
        song.MaxLines=2;song.TextTrimming=TextTrimming.CharacterEllipsis;
        names.Children.Add(song);
        Button Metadata(string value,Func<Task> action)
        {
            var b=Btn(value,action);b.Style=Subtle;b.Padding=new Thickness(0,2,0,2);b.MinHeight=24;
            var t=Text(value,14,true);t.MaxLines=1;t.TextTrimming=TextTrimming.CharacterEllipsis;b.Content=t;Hint(b,value);return b;
        }
        names.Children.Add(Metadata(playback.Str("artist"),()=>MusicArtist(id)));
        names.Children.Add(Metadata(playback.Str("album"),()=>{MusicAlbum(id);return Task.CompletedTask;}));
        Place(info,names);Place(info,Icon(MusicFavorite(id)?"\uEB52":"\uEB51","Apple Music喜欢状态",MusicFavoriteNotice),1);
        Place(right,info);Place(right,Lyrics(id),0,1);Place(main,right,1);Place(full,main,0,1);
        var bottom=new StackPanel {MaxWidth=680};
        var time=GridColumns(Auto,Star,Auto);
        elapsed=Text("0:00",12,true);length=Text("0:00",12,true);
        seek=new Slider{Minimum=0,Maximum=Math.Max(1,playback.Num("duration")),StepFrequency=.1,IsThumbToolTipEnabled=false,VerticalAlignment=VerticalAlignment.Center};
        WireSeek(seek);
        Place(time,elapsed);Place(time,seek,1);Place(time,length,2);bottom.Children.Add(time);
        orderButton=Icon("\uE8EE","播放顺序",()=>Player("order",queue.Str("order") switch{"repeatAll"=>"shuffle","shuffle"=>"repeatOne",_=>"repeatAll"}));
        previousButton=Icon("\uE892","上一首",()=>Player("previous"));
        toggleButton=TogglePlay(52);
        var controls=Inline(orderButton,previousButton,toggleButton,Icon("\uE893","下一首",()=>Player("next")),Icon("\uE8FD","播放队列",OpenQueue));
        controls.Spacing=18;controls.HorizontalAlignment=HorizontalAlignment.Center;
        bottom.Children.Add(controls);
        playerStatus=Text("",12,true);playerStatus.HorizontalAlignment=HorizontalAlignment.Center;bottom.Children.Add(playerStatus);
        Place(full,bottom,0,2);
    }
    private void WireSeek(Slider bar)
    {
        AutomationProperties.SetName(bar,"播放进度");
        // Slider can capture the pointer internally. Commit only at release, including capture loss.
        var start=new PointerEventHandler((_,_)=>dragging=true);
        bar.AddHandler(UIElement.PointerPressedEvent,start,true);
        void Finish()
        {
            if(!dragging||seek!=bar)return;
            dragging=false;Run(()=>Player("seek",bar.Value));
        }
        bar.AddHandler(UIElement.PointerReleasedEvent,new PointerEventHandler((_,_)=>Finish()),true);
        bar.AddHandler(UIElement.PointerCanceledEvent,new PointerEventHandler((_,_)=>dragging=false),true);
        bar.AddHandler(UIElement.PointerCaptureLostEvent,new PointerEventHandler((_,_)=>Finish()),true);
        bar.ValueChanged+=(_,_)=>{
            if(syncing||bar!=seek)return;
            elapsed!.Text=Clock(bar.Value);
            if(!dragging) DispatcherQueue.TryEnqueue(()=>{if(!dragging&&bar==seek)Run(()=>Player("seek",bar.Value));});
        };
    }
}
