// Quantum Tunneling Lab: the desktop window.
//
// A plain Windows program that shows the lab (packed inside this file) in Microsoft's
// WebView2, and makes sure it runs on the fast graphics card. No installation, no
// network access, no server.
//
// Command line (used by the automated tests):
//   --debug-port=N   allow remote control on that port
//   --save-to=DIR    save files there without asking
//   --open=NAME      start with this experiment
//   --data=DIR       keep settings there instead of in the user's profile
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: AssemblyTitle("Quantum Tunneling Lab")]
[assembly: AssemblyProduct("Quantum Tunneling Lab")]
[assembly: AssemblyDescription("Interactive quantum tunneling simulator")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

static class Program
{
    internal static string Data = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "QuantumTunnelingLab");
    static string Parts { get { return Path.Combine(Data, "bin-1.0.0"); } }

    [STAThread]
    static void Main(string[] args)
    {
        foreach (string a in args) if (a.StartsWith("--data=")) Data = a.Substring(7);
        try
        {
            Unpack("Microsoft.Web.WebView2.Core.dll");
            Unpack("Microsoft.Web.WebView2.WinForms.dll");
            Unpack("WebView2Loader.dll");
        }
        catch (Exception e)
        {
            Say("The lab could not prepare its files in\n" + Data + "\n\n" + e.Message);
            return;
        }
        AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs e)
        {
            string file = Path.Combine(Parts, new AssemblyName(e.Name).Name + ".dll");
            return File.Exists(file) ? Assembly.LoadFrom(file) : null;
        };
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Start(args);
    }

    // Separate method: the WebView2 types load only after the resolver is in place.
    static void Start(string[] args)
    {
        Application.Run(new Window(args, Parts));
    }

    static void Unpack(string name)
    {
        Directory.CreateDirectory(Parts);
        string target = Path.Combine(Parts, name);
        using (Stream source = Open(name))
        {
            if (File.Exists(target) && new FileInfo(target).Length == source.Length) return;
            using (FileStream file = File.Create(target)) source.CopyTo(file);
        }
    }

    internal static Stream Open(string name)
    {
        Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        if (s == null) throw new FileNotFoundException("Missing part: " + name);
        return s;
    }

    internal static void Say(string text)
    {
        MessageBox.Show(text, "Quantum Tunneling Lab", MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }
}

sealed class Window : Form
{
    const string Home = "https://tunneling.lab/";
    static readonly Color Page = Color.FromArgb(7, 8, 11);

    readonly Microsoft.Web.WebView2.WinForms.WebView2 view = new Microsoft.Web.WebView2.WinForms.WebView2();
    readonly Dictionary<string, byte[]> files = new Dictionary<string, byte[]>();
    readonly string placeFile = Path.Combine(Program.Data, "window.txt");
    readonly string debugPort, saveTo, open;
    FormBorderStyle normalBorder;
    FormWindowState normalState;

    public Window(string[] args, string parts)
    {
        foreach (string a in args)
        {
            if (a.StartsWith("--debug-port=")) debugPort = a.Substring(13);
            if (a.StartsWith("--save-to=")) saveTo = a.Substring(10);
            if (a.StartsWith("--open=")) open = a.Substring(7);
        }
        Text = "Quantum Tunneling Lab";
        BackColor = Page;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        MinimumSize = new Size(1040, 660);
        AutoScaleMode = AutoScaleMode.Dpi;
        Place();
        using (ZipArchive zip = new ZipArchive(Program.Open("app.zip"), ZipArchiveMode.Read))
        {
            foreach (ZipArchiveEntry e in zip.Entries)
            {
                if (e.Name.Length == 0) continue;
                using (Stream s = e.Open())
                using (MemoryStream m = new MemoryStream())
                {
                    s.CopyTo(m);
                    files[e.FullName.Replace('\\', '/')] = m.ToArray();
                }
            }
        }
        view.Dock = DockStyle.Fill;
        view.DefaultBackgroundColor = Page;
        Controls.Add(view);
        Microsoft.Web.WebView2.Core.CoreWebView2Environment.SetLoaderDllFolderPath(parts);
        Shown += async delegate { await Load_(); };
        FormClosing += delegate { Remember(); };
    }

    // ------------------------------------------------------------ the page

    async Task Load_()
    {
        try
        {
            // On laptops with two graphics cards the browser engine would take the slow one.
            string flags = "--force_high_performance_gpu";
            if (debugPort != null) flags += " --remote-debugging-port=" + debugPort + " --remote-allow-origins=*";
            Microsoft.Web.WebView2.Core.CoreWebView2EnvironmentOptions options =
                new Microsoft.Web.WebView2.Core.CoreWebView2EnvironmentOptions(flags);
            Microsoft.Web.WebView2.Core.CoreWebView2Environment environment =
                await Microsoft.Web.WebView2.Core.CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.Data, "browser"), options);
            await view.EnsureCoreWebView2Async(environment);
        }
        catch (Microsoft.Web.WebView2.Core.WebView2RuntimeNotFoundException)
        {
            Program.Say("This program needs Microsoft Edge WebView2, which is part of Windows 11.\nIt can be installed from microsoft.com/edge/webview2.");
            Close();
            return;
        }
        catch (Exception e)
        {
            Program.Say("The lab could not start.\n\n" + e.Message);
            Close();
            return;
        }
        Microsoft.Web.WebView2.Core.CoreWebView2 core = view.CoreWebView2;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.AreDevToolsEnabled = debugPort != null;
        core.AddWebResourceRequestedFilter("*", Microsoft.Web.WebView2.Core.CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += Serve;
        core.DownloadStarting += SaveFile;
        core.PermissionRequested += delegate(object s, Microsoft.Web.WebView2.Core.CoreWebView2PermissionRequestedEventArgs e)
        {
            // Saving several files in a row must not bring up the browser's own question about it.
            if (e.PermissionKind == Microsoft.Web.WebView2.Core.CoreWebView2PermissionKind.MultipleAutomaticDownloads)
                e.State = Microsoft.Web.WebView2.Core.CoreWebView2PermissionState.Allow;
        };
        core.ContainsFullScreenElementChanged += delegate { FullScreen(core.ContainsFullScreenElement); };
        core.NewWindowRequested += delegate(object s, Microsoft.Web.WebView2.Core.CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; };
        core.ProcessFailed += Failed;
        await core.AddScriptToExecuteOnDocumentCreatedAsync("window.HOST = { gpus: [" + GraphicsCards() + "] };");
        core.Navigate(Home + "index.html" + (open == null ? "" : "?open=" + Uri.EscapeDataString(open)));
        view.Focus();
    }

    /// Every request is answered from the files packed in this program; nothing reaches the network.
    void Serve(object sender, Microsoft.Web.WebView2.Core.CoreWebView2WebResourceRequestedEventArgs e)
    {
        Microsoft.Web.WebView2.Core.CoreWebView2Environment env = view.CoreWebView2.Environment;
        Uri uri = new Uri(e.Request.Uri);
        if (uri.Scheme == "blob" || uri.Scheme == "data") return;
        byte[] body;
        string path = uri.AbsolutePath.TrimStart('/');
        if (uri.Host == "tunneling.lab" && files.TryGetValue(path, out body))
        {
            e.Response = env.CreateWebResourceResponse(new MemoryStream(body), 200, "OK",
                "Content-Type: " + TypeOf(path) + "\r\nCache-Control: no-store\r\nCross-Origin-Opener-Policy: same-origin\r\nCross-Origin-Embedder-Policy: require-corp\r\n"
                + "Content-Security-Policy: default-src 'self' blob: data: 'unsafe-inline'");
        }
        else e.Response = env.CreateWebResourceResponse(null, 404, "Not found", "");
    }

    static string TypeOf(string path)
    {
        switch (Path.GetExtension(path).ToLowerInvariant())
        {
            case ".html": return "text/html; charset=utf-8";
            case ".js": return "text/javascript; charset=utf-8";
            case ".css": return "text/css; charset=utf-8";
            case ".svg": return "image/svg+xml";
            default: return "application/octet-stream";
        }
    }

    void SaveFile(object sender, Microsoft.Web.WebView2.Core.CoreWebView2DownloadStartingEventArgs e)
    {
        string name = Path.GetFileName(e.ResultFilePath), ext = Path.GetExtension(name).ToLowerInvariant();
        e.Handled = true;                                    // no browser-style download bar
        if (saveTo != null)
        {
            Directory.CreateDirectory(saveTo);
            e.ResultFilePath = Path.Combine(saveTo, name);
            return;
        }
        Environment.SpecialFolder folder = ext == ".png" ? Environment.SpecialFolder.MyPictures
            : ext == ".mp4" || ext == ".webm" ? Environment.SpecialFolder.MyVideos : Environment.SpecialFolder.MyDocuments;
        Microsoft.Web.WebView2.Core.CoreWebView2Deferral deferral = e.GetDeferral();
        BeginInvoke(new Action(delegate
        {
            using (deferral)
            using (SaveFileDialog d = new SaveFileDialog())
            {
                d.FileName = name;
                d.InitialDirectory = Environment.GetFolderPath(folder);
                d.Filter = ext.TrimStart('.').ToUpperInvariant() + " file|*" + ext;
                d.OverwritePrompt = true;
                if (d.ShowDialog(this) == DialogResult.OK) e.ResultFilePath = d.FileName;
                else e.Cancel = true;
            }
        }));
    }

    int failures;
    void Failed(object sender, Microsoft.Web.WebView2.Core.CoreWebView2ProcessFailedEventArgs e)
    {
        // The page notices a lost graphics device by itself; only a dead page needs reloading.
        if (e.ProcessFailedKind == Microsoft.Web.WebView2.Core.CoreWebView2ProcessFailedKind.RenderProcessExited && ++failures < 4)
            BeginInvoke(new Action(delegate { view.CoreWebView2.Reload(); }));
        else if (e.ProcessFailedKind == Microsoft.Web.WebView2.Core.CoreWebView2ProcessFailedKind.BrowserProcessExited)
            BeginInvoke(new Action(delegate { Program.Say("The display engine stopped. Please start the lab again."); Close(); }));
    }

    // ---------------------------------------------------------- the window

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int on = 1, caption = 0x130E0C, line = 0x201A17;      // title bar in the lab's own colours (BGR)
        DwmSetWindowAttribute(Handle, 20, ref on, 4);
        DwmSetWindowAttribute(Handle, 35, ref caption, 4);
        DwmSetWindowAttribute(Handle, 34, ref line, 4);
    }

    void FullScreen(bool on)
    {
        if (on)
        {
            normalBorder = FormBorderStyle;
            normalState = WindowState;
            WindowState = FormWindowState.Normal;
            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Maximized;
        }
        else
        {
            WindowState = FormWindowState.Normal;
            FormBorderStyle = normalBorder == FormBorderStyle.None ? FormBorderStyle.Sizable : normalBorder;
            WindowState = normalState;
        }
    }

    void Place()
    {
        Rectangle area = Screen.PrimaryScreen.WorkingArea;
        Size size = new Size((int)(area.Width * 0.92), (int)(area.Height * 0.94));
        Bounds = new Rectangle(area.X + (area.Width - size.Width) / 2, area.Y + (area.Height - size.Height) / 2, size.Width, size.Height);
        StartPosition = FormStartPosition.Manual;
        try
        {
            string[] p = File.ReadAllText(placeFile).Split(',');
            Rectangle r = new Rectangle(int.Parse(p[0]), int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3]));
            foreach (Screen s in Screen.AllScreens)
                if (Rectangle.Intersect(s.WorkingArea, r).Width > 300 && r.Width >= 1000 && r.Height >= 600) { Bounds = r; break; }
            if (p[4] == "1") WindowState = FormWindowState.Maximized;
        }
        catch (Exception) { }                                 // first start, or an unreadable note: use the default
    }

    void Remember()
    {
        if (FormBorderStyle == FormBorderStyle.None) return;
        Rectangle r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        try { File.WriteAllText(placeFile, string.Join(",", r.X, r.Y, r.Width, r.Height, WindowState == FormWindowState.Maximized ? 1 : 0)); }
        catch (IOException) { }
    }

    /// Names of the installed graphics cards, as JavaScript strings.
    static string GraphicsCards()
    {
        List<string> names = new List<string>();
        DISPLAY_DEVICE d = new DISPLAY_DEVICE();
        for (uint i = 0; ; i++)
        {
            d.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICE));
            if (!EnumDisplayDevices(null, i, ref d, 0)) break;
            string js = "'" + d.DeviceString.Replace("\\", "").Replace("'", "") + "'";
            if (!names.Contains(js)) names.Add(js);
        }
        return string.Join(",", names.ToArray());
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DISPLAY_DEVICE
    {
        public int cb;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
        public int StateFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
    }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool EnumDisplayDevices(string device, uint number, ref DISPLAY_DEVICE info, uint flags);
    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
}
