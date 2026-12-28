using Microsoft.UI.Xaml;
using System.Text;
using System.Text.Json;

namespace RoyTools;

public partial class App : Application
{
    private MainWindow? window;
    public App() { InitializeComponent(); }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        try
        {
            // Windows can pin the visible child instead of the background host.
            // Redirect that shortcut to the installed single-instance launcher.
            if (!Environment.GetCommandLineArgs().Contains("--hosted"))
            {
                var dir = new DirectoryInfo(AppContext.BaseDirectory);
                if (dir.Name == "WinUI" && dir.Parent?.Parent?.Parent?.Parent is { Name: "resources" } resources
                    && resources.Parent is { } install)
                {
                    var launcher = Path.Join(install.FullName,"RoyTools.exe");
                    if (File.Exists(launcher)) System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(launcher){UseShellExecute=true});
                }
                Exit();
                return;
            }
            window = new MainWindow();
            window.Start();
        }
        catch(Exception ex)
        {
            Console.Error.WriteLine(ex);
            Exit();
        }
    }
}

internal static class Fields
{
    public static JsonElement Get(this JsonElement source, string name) =>
        source.ValueKind == JsonValueKind.Object && source.TryGetProperty(name, out var item) ? item : default;
    public static string Str(this JsonElement source, string name, string fallback = "") =>
        source.Get(name) is { ValueKind: JsonValueKind.String } value ? value.GetString() ?? fallback : fallback;
    public static bool Flag(this JsonElement source, string name) => source.Get(name).ValueKind == JsonValueKind.True;
    public static double Num(this JsonElement source, string name, double fallback = 0) =>
        source.Get(name) is { ValueKind: JsonValueKind.Number } value && value.TryGetDouble(out var n) ? n : fallback;
    public static JsonElement[] Arr(this JsonElement source, string name) =>
        source.Get(name) is { ValueKind: JsonValueKind.Array } value ? value.EnumerateArray().ToArray() : [];
}

public sealed partial class MainWindow : Window
{
    private readonly Dictionary<int, TaskCompletionSource<JsonElement>> calls = new();
    private readonly StreamWriter output = new(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush=true };
    private int serial;
    private bool ending, initialized;
    private JsonElement catalog, musicState, playback, queue, proxy;
    private string version="", appearance="system";
    private bool login, keepAwake=true;

    private async Task<JsonElement> Call(string channel, string action, object? payload=null)
    {
        if (ending) throw new OperationCanceledException();
        int id=++serial;
        var promise=new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        calls.Add(id,promise);
        try
        {
            output.WriteLine(JsonSerializer.Serialize(new {id,channel,action,payload}));
            return await promise.Task;
        }
        finally { calls.Remove(id); }
    }

    private async Task Read()
    {
        try
        {
            using var stream=new StreamReader(Console.OpenStandardInput(),Encoding.UTF8);
            while (await stream.ReadLineAsync() is string line)
            {
                var msg=JsonSerializer.Deserialize<JsonElement>(line);
                if(!DispatcherQueue.TryEnqueue(()=>Receive(msg)))return;
            }
        }
        catch (IOException) { }
        finally
        {
            DispatcherQueue.TryEnqueue(()=>{
                ending=true;
                foreach(var pending in calls.Values) pending.TrySetCanceled();
                Application.Current.Exit();
            });
        }
    }

    private readonly Queue<JsonElement> early = new();
    private void Receive(JsonElement msg)
    {
        if(calls.TryGetValue((int)msg.Num("id"),out var promise))
        {
            if (msg.Str("error") is { Length: >0 } error) promise.TrySetException(new InvalidOperationException(error));
            else promise.TrySetResult(msg.Get("value"));
            return;
        }
        if (!initialized) { early.Enqueue(msg); return; }
        var data=msg.Get("data");
        switch(msg.Str("event"))
        {
            case "show": Reveal(); break;
            case "speed": ShowSpeed(data); break;
            case "navigate":
                if(data.ToString()=="music")SelectTab("music");
                else Navigate(data.ToString(),true);
                break;
            case "notice": Notice(data.ToString()); break;
            case "icon": SetIcon(data.ToString()); break;
            case "proxy":
                var previous=proxy; proxy=data;
                if(route.StartsWith("proxy")) ProxyChanged(previous);
                if(route=="settings" && proxy.Str("service")!=previous.Str("service")) Redraw();
                break;
            case "music":
                musicState=data;
                if(route.StartsWith("music") && route!="music/now") MusicChanged();
                break;
            case "media":
                bool trackChanged=playback.Str("id")!=data.Str("id");
                bool changed=trackChanged || playback.Flag("playing")!=data.Flag("playing");
                playback=data;
                UpdatePlayer();
                if(changed && route.StartsWith("music") && route!="music/now") MusicChanged();
                break;
            case "queue":
                queue=data;
                RefreshQueue();
                UpdatePlayer();
                break;
        }
    }

    public async void Start()
    {
        _=Task.Run(Read);
        try
        {
            var snapshot=await Call("window","init",new {handle=WinRT.Interop.WindowNative.GetWindowHandle(this).ToString()});
            ShowSpeed(snapshot.Get("speed"));
            SetCatalog(snapshot.Get("catalog"));
            musicState=snapshot.Get("music");
            playback=snapshot.Get("media");
            queue=snapshot.Get("queue");
            proxy=snapshot.Get("proxy");
            version=snapshot.Str("version");
            login=snapshot.Flag("login");
            var prefs=snapshot.Get("prefs");
            musicRoute=prefs.Str("musicRoute","music");
            keepAwake=prefs.Flag("keepAwake");
            ApplyTheme(prefs.Str("theme","system"));
            SetIcon(proxy.Str("activeTakeover","off"));
            Navigate(prefs.Str("route","music"),true);
            initialized=true;
            if(snapshot.Flag("visible")) Reveal();
            while(early.TryDequeue(out var msg))Receive(msg);
        }
        catch(Exception e)
        {
            Console.Error.WriteLine(e);
            if(!ending) { Reveal(); Notice(e.Message); }
        }
    }
}
