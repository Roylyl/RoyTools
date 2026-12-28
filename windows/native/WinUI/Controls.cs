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
    private readonly Dictionary<string,Task<BitmapImage>> pictures=new();
    private readonly SemaphoreSlim decoding=new(5);
    private void SetCatalog(JsonElement next)
    {
        catalog=next;
        tracks=next.Arr("tracks").ToDictionary(t=>t.Str("id"));
        pictures.Clear();
    }
    private Image Cover(string id,int size)
    {
        var image=new Image{Width=size,Height=size,Stretch=Stretch.UniformToFill};
        image.Loaded+=(_,_)=>Run(async ()=>{
            if(image.Source!=null||!tracks.TryGetValue(id,out var t))return;
            int pixels=size>200?900:size>80?320:120;
            var key=t.Str("cover",id)+":"+pixels;
            if(!pictures.TryGetValue(key,out var loading))
            {
                if(pictures.Count>=200) pictures.Remove(pictures.Keys.First());
                pictures[key]=loading=ReadImage(id,pixels);
            }
            try {image.Source=await loading;}
            catch { if(pictures.GetValueOrDefault(key)==loading)pictures.Remove(key); }
        });
        return image;
    }
    private async Task<BitmapImage> ReadImage(string id,int pixels)
    {
        await decoding.WaitAsync();
        try
        {
            var path=(await Call("music","coverFile",new {id})).ToString();
            var file=await StorageFile.GetFileFromPathAsync(path);
            using var stream=await file.OpenReadAsync();
            var result=new BitmapImage {DecodePixelWidth=pixels};
            await result.SetSourceAsync(stream);return result;
        }
        finally{decoding.Release();}
    }
}
