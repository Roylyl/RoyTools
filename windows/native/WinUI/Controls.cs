using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.Storage;
using Microsoft.UI.Text;

namespace RoyTools;
public sealed partial class MainWindow
{
    // Resolve custom chrome in the same XamlRoot as built-in WinUI controls.
    // Application.Resources alone resolves against the OS theme even on an
    // explicitly dark (or light) window. Reuse the theme bindings across rows.
    private static readonly Dictionary<string,Border> palette=new();
    private void BindPalette()
    {
        var samples=new Grid { Height=0, Width=0, IsHitTestVisible=false };
        foreach(string key in new[]{"CardBackgroundFillColorDefaultBrush","CardStrokeColorDefaultBrush",
            "TextFillColorSecondaryBrush","SubtleFillColorSecondaryBrush","LayerFillColorDefaultBrush",
            "AccentTextFillColorPrimaryBrush","AccentFillColorDefaultBrush"})
        {
            string markup=$"<Border xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' Background='{{ThemeResource {key}}}'/>";
            var sample=(Border)Microsoft.UI.Xaml.Markup.XamlReader.Load(markup);
            samples.Children.Add(sample);
            palette[key]=sample;
        }
        root.Children.Add(samples);
    }
    private static Brush ThemeBrush(string key)=>palette[key].Background;

    private static Grid GridColumns(params GridLength[] columns)
    {
        var grid=new Grid { ColumnSpacing=10 };
        foreach (var width in columns) grid.ColumnDefinitions.Add(new ColumnDefinition{Width=width});
        return grid;
    }
    private static readonly GridLength Auto=GridLength.Auto, Star=new(1,GridUnitType.Star);
    private static void Place(Grid grid,UIElement child,int column=0,int row=0)
    {
        Grid.SetColumn((FrameworkElement)child,column); Grid.SetRow((FrameworkElement)child,row); grid.Children.Add(child);
    }
    private static TextBlock Text(string text,double size=14,bool muted=false)
    {
        var block=new TextBlock { Text=text,FontSize=size,TextWrapping=TextWrapping.Wrap,VerticalAlignment=VerticalAlignment.Center };
        if(muted)block.Foreground=ThemeBrush("TextFillColorSecondaryBrush");
        return block;
    }
    private static FontIcon Glyph(string glyph, double size=16) => new(){Glyph=glyph,FontSize=size};
    private static StackPanel Inline(params UIElement[] children)
    {
        var stack=new StackPanel {Orientation=Orientation.Horizontal,Spacing=8,VerticalAlignment=VerticalAlignment.Center};
        foreach(var child in children) stack.Children.Add(child);
        return stack;
    }
    private static StackPanel Labels(string title,string? detail=null)
    {
        var stack=new StackPanel {Spacing=2, VerticalAlignment=VerticalAlignment.Center};
        stack.Children.Add(Text(title));
        if(!string.IsNullOrEmpty(detail))stack.Children.Add(Text(detail,12,true));
        return stack;
    }
    private static void Hint(FrameworkElement el,string hint)
    {
        AutomationProperties.SetName(el,hint);
        ToolTipService.SetToolTip(el,hint);
    }
    private static Style Subtle=>(Style)Application.Current.Resources["SubtleButtonStyle"];
    private static Style AccentStyle=>(Style)Application.Current.Resources["AccentButtonStyle"];
    private Button Btn(string label,Func<Task> click,string? glyph=null)
    {
        var b=new Button { Content=glyph==null ? label : Inline(Glyph(glyph),Text(label)), VerticalAlignment=VerticalAlignment.Center };
        AutomationProperties.SetName(b,label);
        bool running=false;
        b.Click+=(_,_)=>Run(async ()=>{
            if(running)return;
            running=true;
            try {await click();}
            finally{running=false;}
        });
        return b;
    }
    private Button Icon(string glyph,string hint,Func<Task> click)
    {
        var b=Btn(hint,click);
        b.Style=Subtle;b.Content=Glyph(glyph);b.MinWidth=36;b.MinHeight=36;b.Padding=new Thickness(8);
        Hint(b,hint);return b;
    }
    private static Grid Row(string title,string? detail=null,params UIElement[] actions)
    {
        var row=GridColumns(Star,Auto);
        row.Padding=new Thickness(16,10,12,10);
        row.MinHeight=58;
        row.Background=ThemeBrush("CardBackgroundFillColorDefaultBrush");
        row.BorderBrush=ThemeBrush("CardStrokeColorDefaultBrush");
        row.BorderThickness=new Thickness(1);row.CornerRadius=new CornerRadius(8);
        Place(row,Labels(title,detail));Place(row,Inline(actions),1);
        return row;
    }
    private Button Link(string label,string destination,string? detail=null,string? glyph=null)
    {
        var b=Btn(label,()=>{Navigate(destination);return Task.CompletedTask;});
        b.HorizontalAlignment=HorizontalAlignment.Stretch;b.HorizontalContentAlignment=HorizontalAlignment.Stretch;
        b.CornerRadius=new CornerRadius(8);b.Padding=new Thickness(16,12,16,12);b.MinHeight=56;
        var row=GridColumns(Auto,Star,Auto);
        if(glyph!=null) Place(row,Glyph(glyph,18));
        Place(row,Labels(label,detail),1);Place(row,Glyph("\uE76C",12),2);
        b.Content=row; return b;
    }
    private void Section(string text)
    {
        var title=Text(text,15); title.FontWeight=FontWeights.SemiBold;
        title.Margin=new Thickness(0,14,0,3);page.Children.Add(title);
    }
    private async void Run(Func<Task> action)
    {
        try {await action();}
        catch(Exception ex) when(!ending) { Notice(ex.Message); }
        catch(Exception) when(ending) {}
    }
    private readonly InfoBar notice=new(){IsClosable=true,HorizontalAlignment=HorizontalAlignment.Center,MaxWidth=600,VerticalAlignment=VerticalAlignment.Bottom,Margin=new Thickness(16,0,16,12)};
    private readonly DispatcherTimer clearNotice=new(){Interval=TimeSpan.FromSeconds(4)};
    private void Notice(string text)
    {
        if(ending)return;
        notice.Message=text; notice.IsOpen=true;clearNotice.Stop();clearNotice.Start();
    }
    private ContentDialog Dialog(string title,object body,string close="关闭") => new()
    {
        Title=title,Content=body,CloseButtonText=close,XamlRoot=root.XamlRoot,RequestedTheme=root.RequestedTheme
    };
    private async Task<bool> Confirm(string title,string message,string yes="确定")
    {
        var dialog=Dialog(title,message,"取消");
        dialog.PrimaryButtonText=yes;
        dialog.DefaultButton=ContentDialogButton.Close;
        return await dialog.ShowAsync()==ContentDialogResult.Primary;
    }

    private Dictionary<string,JsonElement> tracks=new();
    private readonly Dictionary<(string Uri,int Pixels),Task<BitmapImage>> pictures=new();
    private readonly SemaphoreSlim decoding=new(5);
    private void SetCatalog(JsonElement next)
    {
        catalog=next;
        tracks=next.Arr("tracks").ToDictionary(t=>t.Str("id"));
        var current=tracks.Values.Select(t=>t.Str("cover")).ToHashSet();
        foreach(var key in pictures.Keys.Where(key=>!current.Contains(key.Uri)).ToArray()) pictures.Remove(key);
    }
    private Image Cover(string id,int size)
    {
        var image=new Image{Width=size,Height=size,Stretch=Stretch.UniformToFill};
        image.Loaded+=(_,_)=>DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low,()=>Run(async ()=>{
            if(!image.IsLoaded||image.Source!=null||!tracks.TryGetValue(id,out var t))return;
            int pixels=size>200?900:size>80?320:120;
            var resource=t.Str("cover");
            if(resource.Length==0)return;
            var key=(resource,pixels);
            bool first=!pictures.TryGetValue(key,out var loading);
            if(first)
            {
                pictures[key]=loading=ReadImage(id,pixels);
            }
            try
            {
                var bitmap=await loading!;
                if(image.IsLoaded)image.Source=bitmap;
                if(!first)return;
                // Don't let full-resolution artwork evict lists or retain hundreds of large bitmaps.
                var capacity=pixels==900?6:pixels==320?80:200;
                var cached=pictures.Where(p=>p.Key.Pixels==pixels&&p.Value.IsCompleted).Select(p=>p.Key).ToArray();
                foreach(var old in cached.Take(cached.Length-capacity))pictures.Remove(old);
            }
            catch { if(pictures.GetValueOrDefault(key)==loading)pictures.Remove(key); }
        }));
        return image;
    }
    private async Task<BitmapImage> ReadImage(string id,int pixels)
    {
        // A slow network response must not hold a slot needed by an on-disk thumbnail.
        var path=(await Call("music","coverFile",new {id})).ToString();
        if(string.IsNullOrEmpty(path))throw new FileNotFoundException();
        try { return await DecodeImage(path,pixels); }
        catch(Exception e) when(!ending && e is not FileNotFoundException)
        {
            // Windows installations without the optional WebP codec use a local Chromium conversion.
            var png=(await Call("music","coverPng",new {id})).ToString();
            return await DecodeImage(png,pixels);
        }
    }
    private async Task<BitmapImage> DecodeImage(string path,int pixels)
    {
        await decoding.WaitAsync();
        try
        {
            var file=await StorageFile.GetFileFromPathAsync(path);
            using var stream=await file.OpenReadAsync();
            var result=new BitmapImage {DecodePixelWidth=pixels};
            await result.SetSourceAsync(stream);return result;
        }
        finally{decoding.Release();}
    }
}
