using Drawing = System.Drawing;
using WinForms = System.Windows.Forms;

namespace Xianpu.Desktop;

public sealed record TrayMenuState(
    bool MetronomeRunning,
    int MetronomeBpm,
    GuitarToneKind ActiveTone,
    bool AutoMetronomeOnTabPreview,
    bool MinimizeToTrayOnClose,
    bool IsAudioMuted);

public sealed record TrayMenuCallbacks(
    Action OnShowRequested,
    Action OnOpenTunerRequested,
    Action OnToggleMetronomeRequested,
    Action<int> OnSetMetronomeBpmRequested,
    Action<string> OnSwitchWorkspaceRequested,
    Action<GuitarToneKind> OnSelectToneRequested,
    Action<bool> OnToggleAutoMetronomeOnTabPreview,
    Action<bool> OnToggleMinimizeToTrayOnClose,
    Action OnToggleMuteAllRequested,
    Action OnOpenSettingsRequested,
    Action OnOpenDataDirRequested,
    Action OnCheckUpdateRequested,
    Action OnExitRequested);

/// <summary>
/// Manages the Windows system tray icon, rich musician-first context menu, dynamic status tooltip, and balloon notifications.
/// </summary>
public sealed class TrayService : IDisposable
{
    private const string IconResourceName = "Xianpu.Desktop.Assets.StringNote.ico";
    private static readonly int[] QuickMetronomeBpms = [60, 70, 75, 80, 90, 100, 110, 120];

    private readonly WinForms.NotifyIcon _notifyIcon;
    private readonly WinForms.ContextMenuStrip _contextMenu;
    private readonly Drawing.Icon _trayIcon;
    private readonly bool _ownsIcon;

    private readonly WinForms.ToolStripMenuItem _metronomeToggleItem;
    private readonly Dictionary<int, WinForms.ToolStripMenuItem> _bpmItems = [];
    private readonly Dictionary<GuitarToneKind, WinForms.ToolStripMenuItem> _toneItems = [];
    private readonly WinForms.ToolStripMenuItem _autoMetroOnTabItem;
    private readonly WinForms.ToolStripMenuItem _minimizeToTrayItem;
    private readonly WinForms.ToolStripMenuItem _muteAllItem;

    private bool _minimizedTipShown;
    private bool _syncingMenu;
    private bool _disposed;

    public TrayService(TrayMenuCallbacks callbacks, TrayMenuState initialState)
    {
        ArgumentNullException.ThrowIfNull(callbacks);
        ArgumentNullException.ThrowIfNull(initialState);

        (_trayIcon, _ownsIcon) = LoadTrayIcon();

        _contextMenu = new WinForms.ContextMenuStrip
        {
            ShowImageMargin = true,
            ShowCheckMargin = true
        };

        var openItem = new WinForms.ToolStripMenuItem("打开弦笺", null, (_, _) => callbacks.OnShowRequested())
        {
            Font = new Drawing.Font(_contextMenu.Font, Drawing.FontStyle.Bold)
        };
        _contextMenu.Items.Add(openItem);
        _contextMenu.Items.Add(new WinForms.ToolStripSeparator());

        // Quick Musician Tools
        _contextMenu.Items.Add("实时调音器", null, (_, _) => callbacks.OnOpenTunerRequested());

        _metronomeToggleItem = new WinForms.ToolStripMenuItem("开启节拍器", null, (_, _) => callbacks.OnToggleMetronomeRequested());
        _contextMenu.Items.Add(_metronomeToggleItem);

        var bpmMenu = new WinForms.ToolStripMenuItem("节拍器速度");
        foreach (var bpm in QuickMetronomeBpms)
        {
            var targetBpm = bpm;
            var item = new WinForms.ToolStripMenuItem($"{targetBpm} BPM", null, (_, _) => callbacks.OnSetMetronomeBpmRequested(targetBpm));
            _bpmItems[targetBpm] = item;
            bpmMenu.DropDownItems.Add(item);
        }
        _contextMenu.Items.Add(bpmMenu);

        var quickNavMenu = new WinForms.ToolStripMenuItem("快速进入");
        quickNavMenu.DropDownItems.Add("上琴练曲", null, (_, _) => callbacks.OnSwitchWorkspaceRequested("practice"));
        quickNavMenu.DropDownItems.Add("每日练功（指板 & 练耳）", null, (_, _) => callbacks.OnSwitchWorkspaceRequested("daily_gym"));
        quickNavMenu.DropDownItems.Add("扒谱与指板", null, (_, _) => callbacks.OnSwitchWorkspaceRequested("transcribe"));
        quickNavMenu.DropDownItems.Add("写谱编曲", null, (_, _) => callbacks.OnSwitchWorkspaceRequested("edit"));
        _contextMenu.Items.Add(quickNavMenu);

        var toneMenu = new WinForms.ToolStripMenuItem("默认吉他音色");
        foreach (var (kind, label) in GuitarAudioService.AllTones)
        {
            var targetTone = kind;
            var item = new WinForms.ToolStripMenuItem(label, null, (_, _) => callbacks.OnSelectToneRequested(targetTone));
            _toneItems[targetTone] = item;
            toneMenu.DropDownItems.Add(item);
        }
        _contextMenu.Items.Add(toneMenu);

        _contextMenu.Items.Add(new WinForms.ToolStripSeparator());

        // Quick Preferences
        _autoMetroOnTabItem = new WinForms.ToolStripMenuItem("试听六线谱时自动开节拍器")
        {
            CheckOnClick = true
        };
        _autoMetroOnTabItem.CheckedChanged += (_, _) =>
        {
            if (!_syncingMenu)
                callbacks.OnToggleAutoMetronomeOnTabPreview(_autoMetroOnTabItem.Checked);
        };
        _contextMenu.Items.Add(_autoMetroOnTabItem);

        _minimizeToTrayItem = new WinForms.ToolStripMenuItem("点关闭时隐藏到托盘")
        {
            CheckOnClick = true
        };
        _minimizeToTrayItem.CheckedChanged += (_, _) =>
        {
            if (!_syncingMenu)
                callbacks.OnToggleMinimizeToTrayOnClose(_minimizeToTrayItem.Checked);
        };
        _contextMenu.Items.Add(_minimizeToTrayItem);

        _muteAllItem = new WinForms.ToolStripMenuItem("静音全部音频", null, (_, _) => callbacks.OnToggleMuteAllRequested());
        _contextMenu.Items.Add(_muteAllItem);

        _contextMenu.Items.Add(new WinForms.ToolStripSeparator());

        // App & Data
        _contextMenu.Items.Add("设置与曲库备份...", null, (_, _) => callbacks.OnOpenSettingsRequested());
        _contextMenu.Items.Add("打开曲库数据目录", null, (_, _) => callbacks.OnOpenDataDirRequested());
        _contextMenu.Items.Add("检查更新", null, (_, _) => callbacks.OnCheckUpdateRequested());
        _contextMenu.Items.Add(new WinForms.ToolStripSeparator());
        _contextMenu.Items.Add("退出弦笺", null, (_, _) => callbacks.OnExitRequested());

        _notifyIcon = new WinForms.NotifyIcon
        {
            Icon = _trayIcon,
            Text = BuildTooltipText(initialState),
            ContextMenuStrip = _contextMenu,
            Visible = true
        };

        _notifyIcon.MouseClick += (_, e) =>
        {
            if (e.Button == WinForms.MouseButtons.Left)
                callbacks.OnShowRequested();
        };

        UpdateState(initialState);
    }

    public void UpdateState(TrayMenuState state)
    {
        if (_disposed || state is null) return;
        _syncingMenu = true;
        try
        {
            var effBpm = Math.Clamp(state.MetronomeBpm <= 0 ? 80 : state.MetronomeBpm, 30, 240);
            _metronomeToggleItem.Text = state.MetronomeRunning
                ? $"停止节拍器 ({effBpm} BPM)"
                : $"开启节拍器 ({effBpm} BPM)";
            _metronomeToggleItem.Checked = state.MetronomeRunning;

            foreach (var (bpm, item) in _bpmItems)
                item.Checked = bpm == effBpm;

            foreach (var (tone, item) in _toneItems)
                item.Checked = tone == state.ActiveTone;

            _autoMetroOnTabItem.Checked = state.AutoMetronomeOnTabPreview;
            _minimizeToTrayItem.Checked = state.MinimizeToTrayOnClose;
            _muteAllItem.Checked = state.IsAudioMuted;
            _muteAllItem.Text = state.IsAudioMuted ? "取消静音（已静音）" : "静音全部音频";

            _notifyIcon.Text = BuildTooltipText(state);
        }
        finally
        {
            _syncingMenu = false;
        }
    }

    internal static string BuildTooltipText(TrayMenuState state)
    {
        string text;
        if (state.IsAudioMuted)
            text = "弦笺 · StringNote（已静音）";
        else if (state.MetronomeRunning)
            text = $"弦笺 · 节拍器运行中 ({Math.Clamp(state.MetronomeBpm, 30, 240)} BPM)";
        else
            text = "弦笺 · StringNote";

        return text.Length <= 63 ? text : text[..63];
    }

    public void ShowMinimizedTipOnce()
    {
        if (_disposed || _minimizedTipShown)
            return;

        _minimizedTipShown = true;
        _notifyIcon.ShowBalloonTip(
            2600,
            "弦笺 · StringNote",
            "已最小化到系统托盘，右键图标可随时调音、开启节拍器或彻底退出。",
            WinForms.ToolTipIcon.Info);
    }

    public void Dispose()
    {
        if (_disposed)
            return;

        _disposed = true;
        _notifyIcon.Visible = false;
        _notifyIcon.Dispose();
        _contextMenu.Dispose();

        if (_ownsIcon)
            _trayIcon.Dispose();
    }

    private static (Drawing.Icon Icon, bool OwnsIcon) LoadTrayIcon()
    {
        try
        {
            using var stream = typeof(TrayService).Assembly.GetManifestResourceStream(IconResourceName);
            if (stream is not null)
                return (new Drawing.Icon(stream), true);
        }
        catch
        {
            // Fall back to system application icon if embedded resource fails to load.
        }

        return (Drawing.SystemIcons.Application, false);
    }
}
