using Microsoft.UI;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using System.Runtime.InteropServices;
using Windows.Graphics;
using Windows.System;
using Microsoft.UI.Text;

namespace RoyTools;

public sealed partial class MainWindow : Window
{
    private readonly Grid root=new(), body=new(), viewport=new();
    private readonly NavigationView nav=new();
    private readonly StackPanel page=new(){Spacing=6,MaxWidth=1080};
    private readonly ScrollViewer scroll=new(){HorizontalScrollMode=ScrollMode.Disabled,HorizontalScrollBarVisibility=ScrollBarVisibility.Disabled};
    private readonly Border dock=new();
    private readonly TitleBar titleBar=new(){IsBackButtonVisible=true,IsBackButtonEnabled=false};
    private readonly TextBlock totalUp=Text("—",12), totalDown=Text("—",12);
    private void ShowSpeed(System.Text.Json.JsonElement speed)
    {
        totalUp.Text=speed.Str("up","—");
        totalDown.Text=speed.Str("down","—");
    }
    private StackPanel SpeedDisplay()
    {
        var speeds=new StackPanel{Orientation=Orientation.Horizontal,Margin=new Thickness(10,0,0,0),
            HorizontalAlignment=HorizontalAlignment.Left,VerticalAlignment=VerticalAlignment.Center,Spacing=5};
        foreach(var (arrow,caption,rate) in new[]{("\uE74A","全机上传",totalUp),("\uE74B","全机下载",totalDown)})
        {
            var icon=Glyph(arrow,12);
            icon.Foreground=ThemeBrush("AccentTextFillColorPrimaryBrush");
            rate.Width=84;rate.TextWrapping=TextWrapping.NoWrap;
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(rate,caption);
            speeds.Children.Add(icon);speeds.Children.Add(rate);
        }
        return speeds;
    }
    private readonly Stack<string> history=new();
    private string route="";
    private string musicRoute="music";
    private string[] musicHistory=[];
    private string? fallback;
    private FrameworkElement? fill;
    private bool showing;
    private static readonly (string key,string label,string glyph)[] tabs=[
        ("proxy","代理","\uE774"),("music","音乐","\uE8D6"),("settings","设置","\uE713"),("about","关于","\uE946")
    ];
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr handle);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr handle);
    [DllImport("shell32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern int SetCurrentProcessExplicitAppUserModelID(string id);
    [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
    private IntPtr Handle=>WinRT.Interop.WindowNative.GetWindowHandle(this);
    public MainWindow()
    {
        SetCurrentProcessExplicitAppUserModelID("io.github.roylyl.roytools");
        AppWindow.IsShownInSwitchers=true;
        Title="RoyTools";
        Content=root;
        BindPalette();
        ExtendsContentIntoTitleBar=true;
        SystemBackdrop=new MicaBackdrop();
        root.RowDefinitions.Add(new(){Height=Auto});
        root.RowDefinitions.Add(new(){Height=Star});
        var title=Text("RoyTools",13);
        title.HorizontalAlignment=HorizontalAlignment.Center;
        title.FontWeight=FontWeights.SemiBold;
        titleBar.LeftHeader=SpeedDisplay();
        titleBar.BackRequested+=(_,_)=>Back();
        Place(root,titleBar);
        SetTitleBar(titleBar);
        // Center against the entire window, irrespective of the caption buttons and speed labels.
        title.IsHitTestVisible=false;
        Place(root,title);
        nav.IsSettingsVisible=false;
        nav.IsBackButtonVisible=NavigationViewBackButtonVisible.Collapsed;
        nav.IsPaneToggleButtonVisible=false;
        nav.IsTitleBarAutoPaddingEnabled=false;
        nav.OpenPaneLength=214;
        nav.CompactPaneLength=52;
        nav.PaneDisplayMode=NavigationViewPaneDisplayMode.Left;
        nav.IsPaneOpen=true;
        foreach(var tab in tabs)
        {
            var entry=new NavigationViewItem{Content=tab.label,Tag=tab.key,Icon=Glyph(tab.glyph,18)};
            Hint(entry,tab.label);
            nav.MenuItems.Add(entry);
        }
        nav.ItemInvoked+=(_,args)=>{
            if(args.InvokedItemContainer?.Tag is string tab && initialized) SelectTab(tab);
        };
        root.SizeChanged+=(_,e)=>{
            bool expand=e.NewSize.Width>=850;
            var mode=expand?NavigationViewPaneDisplayMode.Left:NavigationViewPaneDisplayMode.LeftCompact;
            if(nav.PaneDisplayMode!=mode){nav.PaneDisplayMode=mode; nav.IsPaneOpen=expand;}
        };
        body.RowDefinitions.Add(new(){Height=Star});body.RowDefinitions.Add(new(){Height=Auto});
        nav.Content=body; Place(root,nav,0,1);
        Place(body,viewport);
        Place(body,dock,0,1);
        Place(body,notice);
        followTimer.Tick+=(_,_)=>ResumeFollow();
        clearNotice.Tick+=(_,_)=>{notice.IsOpen=false;clearNotice.Stop();};
        scroll.Content=page;
        scroll.Padding=new Thickness(26,16,26,22);
        scroll.SizeChanged+=(_,_)=>SizeList();page.SizeChanged+=(_,_)=>SizeList();
        root.KeyDown+=(_,args)=>{
            if(args.Key==VirtualKey.Escape && fallback!=null){Back();args.Handled=true;}
        };
        var back=new KeyboardAccelerator{Key=VirtualKey.Left,Modifiers=VirtualKeyModifiers.Menu};
        back.Invoked+=(_,e)=>{Back();e.Handled=true;};root.KeyboardAccelerators.Add(back);
        root.ActualThemeChanged+=(_,_)=>{
            Caption();
            if(initialized)DispatcherQueue.TryEnqueue(()=>{dockId="";Redraw();});
        };
        AppWindow.Closing+=(_,args)=>{
            if(ending)return;
            args.Cancel=true;
            showing=false;
            AppWindow.Hide();UpdateAwake();
            Run(()=>Call("window","hide"));
        };
        var scale=GetDpiForWindow(Handle)/96.0;
        int Pixels(int n)=>(int)Math.Round(n*scale);
        var area=DisplayArea.GetFromWindowId(AppWindow.Id,DisplayAreaFallback.Primary).WorkArea;
        int w=Math.Min(Pixels(1260),area.Width),h=Math.Min(Pixels(870),area.Height);
        AppWindow.MoveAndResize(new RectInt32(area.X+(area.Width-w)/2,area.Y+(area.Height-h)/2,w,h));
        if(AppWindow.Presenter is OverlappedPresenter presenter)
        {
            presenter.PreferredMinimumWidth=Math.Min(w,Pixels(720));
            presenter.PreferredMinimumHeight=Math.Min(h,Pixels(520));
        }
        AppWindow.Changed+=(_,e)=>{if(e.DidPresenterChange||e.DidSizeChange) UpdateAwake();};
        AppWindow.TitleBar.ButtonBackgroundColor=Colors.Transparent;
        AppWindow.TitleBar.ButtonInactiveBackgroundColor=Colors.Transparent;
    }

    private void Reveal()
    {
        showing=true;
        if(!AppWindow.IsVisible) AppWindow.Show(true);
        if(AppWindow.Presenter is OverlappedPresenter {State:OverlappedPresenterState.Minimized} p)p.Restore(true);
        Activate();SetForegroundWindow(Handle);
        UpdateAwake();
    }
    private void SetIcon(string mode)
    {
        var icon=mode switch {"system"=>"system","tun"=>"tun",_=>"off"};
        var file=Path.Join(AppContext.BaseDirectory,icon+".ico");
        if(File.Exists(file))AppWindow.SetIcon(file);
    }
    private void Caption()
    {
        AppWindow.TitleBar.ButtonForegroundColor=root.ActualTheme==ElementTheme.Dark?Colors.White:Colors.Black;
    }
    private void ApplyTheme(string value)
    {
        appearance=value;
        root.RequestedTheme=value switch {"dark"=>ElementTheme.Dark,"light"=>ElementTheme.Light,_=>ElementTheme.Default};
        Caption();
        Run(()=>Call("desktop","theme",value));
    }
    private Task SaveWindow()=>Call("window","save",new {route,musicRoute,theme=appearance,keepAwake});
    private Task SetKeepAwake(bool enabled){keepAwake=enabled;UpdateAwake();return SaveWindow();}
    private void UpdateAwake()
    {
        bool screen=showing&&keepAwake&&route=="music/now"&&AppWindow.Presenter is not OverlappedPresenter {State:OverlappedPresenterState.Minimized};
        SetThreadExecutionState(screen?0x80000002u:0x80000000u);
    }
    private void Heading(string title,string? back=null)
    {
        fallback=back;
        var label=Text(title,27);label.FontWeight=FontWeights.SemiBold;
        label.Margin=new Thickness(0,0,0,13);
        page.Children.Add(label);
    }
    private static bool IsMusic(string path)=>path=="music"||path.StartsWith("music/",StringComparison.Ordinal);
    private void SelectTab(string tab)
    {
        if(tab=="music"&&IsMusic(route)){saveBrowser=null;browserPositions.Clear();}
        if(tab!="music"||IsMusic(route)){Navigate(tab,true);return;}
        history.Clear();
        foreach(var item in musicHistory.Reverse())history.Push(item);
        var target=musicRoute;
        if(target=="music/now"&&CurrentId.Length==0)target=history.TryPop(out var prior)?prior:"music";
        Navigate(target,back:true);
    }
    private void Back()
    {
        if(fallback==null)return;
        string target=history.TryPop(out var previous)?previous:fallback;
        if(target=="music/now"&&string.IsNullOrEmpty(playback.Str("id")))target="music";
        Navigate(target,false,true);
    }
    private void Navigate(string target,bool reset=false,bool back=false)
    {
        if(IsMusic(route)&&!IsMusic(target))
            musicHistory=history.TakeWhile(IsMusic).ToArray();
        if(reset)history.Clear();
        else if(!back && route.Length!=0 && target!=route)history.Push(route);
        route=target;
        if(IsMusic(route))musicRoute=route;
        var tab=route.Split('/')[0];
        nav.SelectedItem=nav.MenuItems.OfType<NavigationViewItem>().FirstOrDefault(i=>(string)i.Tag==tab);
        if(nav.PaneDisplayMode==NavigationViewPaneDisplayMode.LeftCompact)nav.IsPaneOpen=false;
        Redraw();scroll.ChangeView(null,0,null,true);UpdateAwake();
        if(initialized)Run(SaveWindow);
        if(route=="settings")Run(()=>Call("proxy","serviceStatus"));
    }
    private void Redraw()
    {
        saveBrowser?.Invoke();
        saveBrowser=null;
        StopLogWatch();
        fallback=null;fill=null;musicUpdateView=null;
        page.Children.Clear();viewport.Children.Clear();
        ClearPlayer();
        if(route=="music/now")
        {
            fallback="music";RenderPlayer();
        }
        else
        {
            Place(viewport,scroll);
            if(route.StartsWith("proxy"))RenderProxy(route);
            else if(route.StartsWith("music"))RenderMusic(route);
            else RenderSettings(route);
        }
        titleBar.IsBackButtonEnabled=fallback!=null;
        UpdatePlayer();
    }
    private void Fill(UIElement element)
    {
        fill=(FrameworkElement)element;fill.Height=160;
        fill.Loaded+=(_,_)=>SizeList();
        page.Children.Add(fill);
    }
    private void SizeList()
    {
        if(fill==null||!fill.IsLoaded||scroll.ActualHeight<=0)return;
        var y=fill.TransformToVisual(page).TransformPoint(default).Y;
        double h=Math.Max(160,Math.Floor(scroll.ActualHeight-scroll.Padding.Top-scroll.Padding.Bottom-y));
        if(!double.IsFinite(fill.Height)||Math.Abs(fill.Height-h)>1)fill.Height=h;
    }
}
