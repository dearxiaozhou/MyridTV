using System.Drawing;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MyridTV.Desktop;

/// <summary>
/// 设置面板的独立原生窗口。
/// 之前 window.open() 没有被壳接管，WebView2 会自己弹一个带地址栏的浏览器 popup
/// （顶部显示 127.0.0.1:端口/static/settings.html?... 内部地址），App 既控制不了它，
/// 它也没有 Windows 系统标题栏。现在由 MainWindow 在 NewWindowRequested 里把
/// args.NewWindow 指到这个 Form 内的 WebView2：标准 Windows 标题栏（系统菜单 /
/// 最小化 / 最大化 / 关闭）、无地址栏、可拖出主窗口与拖到副屏，且 opener 关系保留。
/// </summary>
internal sealed class SettingsWindow : Form
{
    private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;

    private readonly WebView2 view;
    private CoreWebView2? core;
    private bool darkTheme;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    public SettingsWindow(bool darkTheme)
    {
        this.darkTheme = darkTheme;
        Text = "设置";
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1180, 760);
        MinimumSize = new Size(1180, 700);
        FormBorderStyle = FormBorderStyle.Sizable;
        ShowInTaskbar = true;
        BackColor = ThemeBackColor(darkTheme);

        try
        {
            var dir = Path.GetDirectoryName(Application.ExecutablePath) ?? ".";
            var iconPath = Path.Combine(dir, "_internal", "static", "images", "myrid-icon.ico");
            if (File.Exists(iconPath)) Icon = new Icon(iconPath);
        }
        catch
        {
            // 图标只是装饰，取不到不影响窗口。
        }

        view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor };
        Controls.Add(view);

        Shown += (_, _) => ApplyTitleBarTheme();
    }

    private static Color ThemeBackColor(bool dark) =>
        dark ? Color.FromArgb(0x1B, 0x21, 0x25) : Color.FromArgb(0xEE, 0xF3, 0xF0);

    /// <summary>主窗口换主题时，顺带把设置窗口的系统标题栏一起换色。</summary>
    public void ApplyTheme(bool dark)
    {
        darkTheme = dark;
        BackColor = ThemeBackColor(dark);
        view.DefaultBackgroundColor = BackColor;
        ApplyTitleBarTheme();
    }

    private void ApplyTitleBarTheme()
    {
        if (!IsHandleCreated) return;
        try
        {
            var value = darkTheme ? 1 : 0;
            DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref value, Marshal.SizeOf<int>());
        }
        catch
        {
            // 老版本 Windows 不支持沉浸式深色标题栏，忽略即可。
        }
    }

    /// <summary>
    /// 创建与 opener 同一个 Environment / Profile 的 CoreWebView2。
    /// WebView2 约束：args.NewWindow 的目标不能已经导航过；影响新页面内容的脚本与
    /// 设置必须在设置 NewWindow 之前完成，所以这里不设 Source、不 Navigate。
    /// </summary>
    public async Task<CoreWebView2> EnsureCoreAsync(CoreWebView2Environment environment)
    {
        if (core is null)
        {
            await view.EnsureCoreWebView2Async(environment);
            core = view.CoreWebView2 ?? throw new InvalidOperationException("设置窗口 WebView2 初始化失败");

            try
            {
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.IsGeneralAutofillEnabled = false;
            }
            catch
            {
                // 个别设置项在旧 runtime 上可能不存在，其余设置仍然生效。
            }

            // 标记「已由壳接管」：settings.html 的 window.moveTo 居中兜底不再运行，
            // 避免用户把窗口拖到副屏后复用窗口时被拽回主屏。
            try
            {
                await core.AddScriptToExecuteOnDocumentCreatedAsync("window.__myridtvNativeSettingsWindow = true;");
            }
            catch
            {
                // 标记脚本失败不影响窗口打开。
            }

            // Esc / window.close()：WebView2 不会自己关窗口，必须由壳关。
            core.WindowCloseRequested += (_, _) => BeginInvoke(new Action(Close));
        }

        return core;
    }

    /// <summary>按 window.open() 传的 windowFeatures 定位与定尺寸（JS 已算好居中值）。</summary>
    public void ApplyFeatures(CoreWebView2WindowFeatures? features)
    {
        if (features is null) return;
        try
        {
            if (features.HasSize && features.Width > 0 && features.Height > 0)
            {
                Size = new Size(Clamp(features.Width, 1180, 2400), Clamp(features.Height, 700, 1600));
            }
            if (features.HasPosition)
            {
                StartPosition = FormStartPosition.Manual;
                Left = Clamp(features.Left, 0, 8000);
                Top = Clamp(features.Top, 0, 8000);
            }
        }
        catch
        {
            // features 异常时保留 CenterScreen 兜底。
        }
    }

    private static int Clamp(uint value, int min, int max)
    {
        var v = value > int.MaxValue ? int.MaxValue : (int)value;
        return Math.Max(min, Math.Min(max, v));
    }
}
