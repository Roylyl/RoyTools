// SPDX-License-Identifier: GPL-3.0-or-later
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Windows.ApplicationModel.DataTransfer;

[ComImport, Guid("3A3DCD6C-3EAB-43DC-BCDE-45671CE800C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDataTransferManagerInterop
{
    [return: MarshalAs(UnmanagedType.IInspectable)]
    object GetForWindow(IntPtr window, ref Guid iid);
    void ShowShareUIForWindow(IntPtr window);
}

sealed class ShareHost : Form
{
    sealed class WindowOwner : IWin32Window
    {
        public IntPtr Handle { get; private set; }
        public WindowOwner(IntPtr handle) { Handle = handle; }
    }

    const string TrackId = @"(?:[a-zA-Z0-9._~-]|%[0-9A-F]{2})+";
    const string ShareUrl = @"\Ahttps://roylyl\.top/music/(?:share/" + TrackId + @"|\?track=" + TrackId + @"&full=1)\z";
    readonly string link;
    DataTransferManager manager;

    ShareHost(string link, IntPtr appWindow)
    {
        this.link = link;
        Text = "RoyTools";
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        var area = Screen.FromHandle(appWindow).WorkingArea;
        Bounds = new Rectangle(area.Left + area.Width / 2, area.Top + area.Height / 2, 1, 1);
        Opacity = 0;
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        BeginInvoke(new Action(delegate {
            try {
                // WinRT requires an HWND owned by the calling process and a running STA message loop.
                var factory = (IDataTransferManagerInterop)WindowsRuntimeMarshal.GetActivationFactory(typeof(DataTransferManager));
                var iid = new Guid("A5CAEE9B-8708-49D1-8D36-67D25A8DA00C");
                manager = (DataTransferManager)factory.GetForWindow(Handle, ref iid);
                manager.DataRequested += SetContent;
                factory.ShowShareUIForWindow(Handle);
            } catch (Exception error) {
                Console.Error.WriteLine(error.Message);
                Environment.ExitCode = 1;
                Close();
            }
        }));
    }

    void SetContent(DataTransferManager sender, DataRequestedEventArgs args)
    {
        var data = args.Request.Data;
        data.Properties.Title = "RoyTools";
        // Pass the exact ASCII URL. URI formatting can unescape non-ASCII track IDs.
        data.SetText(link);
        data.ShareCompleted += delegate { Finish(); };
        data.ShareCanceled += delegate { Finish(); };
        data.Destroyed += delegate { Finish(); };
    }

    void Finish()
    {
        if (IsHandleCreated && !IsDisposed) BeginInvoke(new Action(Close));
    }

    [STAThread]
    static int Main(string[] args)
    {
        try {
            long handle;
            if (args.Length != 2 || !long.TryParse(args[0], out handle) || handle == 0 ||
                !Regex.IsMatch(args[1], ShareUrl)) return 1;
            var parent = new WindowOwner(new IntPtr(handle));
            using (var host = new ShareHost(args[1], parent.Handle)) {
                host.Show(parent);
                Application.Run(new ApplicationContext(host));
            }
            return Environment.ExitCode;
        } catch (Exception error) {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
