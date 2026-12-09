using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Wpf.Ui.Controls;
using Wpf.Ui.Tray;
using MenuItem = System.Windows.Controls.MenuItem;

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
/// Pure-WPF Fluent system tray service powered by WPF-UI.Tray (zero WinForms / System.Drawing dependency).
/// Manages the Windows tray icon, musician-first Fluent context menu, and dynamic status tooltip.
/// </summary>
public sealed class TrayService : IDisposable
{
    private const string IconResourceName = "Xianpu.Desktop.Assets.StringNote.ico";
    private static readonly int[] QuickMetronomeBpms = [60, 70, 75, 80, 90, 100, 110, 120];

    private readonly Window _owner;
    private readonly AppNotifyIconService _notifyIcon;
    private readonly MenuItem _metronomeToggleItem;
    private readonly SymbolIcon _metronomeToggleIcon;
    private readonly Dictionary<int, MenuItem> _bpmItems = [];
    private readonly Dictionary<GuitarToneKind, MenuItem> _toneItems = [];
    private readonly MenuItem _autoMetroOnTabItem;
    private readonly MenuItem _minimizeToTrayItem;
    private readonly MenuItem _muteAllItem;
    private readonly SymbolIcon _muteAllIcon;

    private bool _minimizedTipShown;
    private bool _syncingMenu;
    private bool _disposed;

    internal bool IsRegistered => _notifyIcon.IsRegistered;

    public TrayService(Window owner, TrayMenuCallbacks callbacks, TrayMenuState initialState)
    {
        ArgumentNullException.ThrowIfNull(owner);
        ArgumentNullException.ThrowIfNull(callbacks);
        ArgumentNullException.ThrowIfNull(initialState);
        _owner = owner;

        var menu = new ContextMenu();

        var openItem = CreateItem("打开弦笺", SymbolRegular.Window24, () => callbacks.OnShowRequested(), bold: true);
        menu.Items.Add(openItem);
        menu.Items.Add(new Separator());

        // Quick Musician Tools
        menu.Items.Add(CreateItem("实时调音器", SymbolRegular.Options24, () => callbacks.OnOpenTunerRequested()));

        _metronomeToggleIcon = new SymbolIcon(SymbolRegular.MusicNote224) { FontSize = 14 };
        _metronomeToggleItem = new MenuItem { Header = "开启节拍器", Icon = _metronomeToggleIcon };
        _metronomeToggleItem.Click += (_, _) => callbacks.OnToggleMetronomeRequested();
        menu.Items.Add(_metronomeToggleItem);

        var bpmMenu = CreateSubMenu("节拍器速度", SymbolRegular.TopSpeed24);
        foreach (var bpm in QuickMetronomeBpms)
        {
            var targetBpm = bpm;
            var item = new MenuItem { Header = $"{targetBpm} BPM" };
            item.Click += (_, _) => callbacks.OnSetMetronomeBpmRequested(targetBpm);
            _bpmItems[targetBpm] = item;
            bpmMenu.Items.Add(item);
        }
        menu.Items.Add(bpmMenu);

        var quickNavMenu = CreateSubMenu("快速进入", SymbolRegular.Navigation24);
        quickNavMenu.Items.Add(CreateItem("上琴练曲", SymbolRegular.Play24, () => callbacks.OnSwitchWorkspaceRequested("practice")));
        quickNavMenu.Items.Add(CreateItem("每日练功（指板 & 练耳）", SymbolRegular.Flash24, () => callbacks.OnSwitchWorkspaceRequested("daily_gym")));
        quickNavMenu.Items.Add(CreateItem("扒谱与指板", SymbolRegular.CompassNorthwest24, () => callbacks.OnSwitchWorkspaceRequested("transcribe")));
        quickNavMenu.Items.Add(CreateItem("写谱编曲", SymbolRegular.Edit24, () => callbacks.OnSwitchWorkspaceRequested("edit")));
        menu.Items.Add(quickNavMenu);

        var toneMenu = CreateSubMenu("默认吉他音色", SymbolRegular.Speaker224);
        foreach (var (kind, label) in GuitarAudioService.AllTones)
        {
            var targetTone = kind;
            var item = new MenuItem { Header = label };
            item.Click += (_, _) => callbacks.OnSelectToneRequested(targetTone);
            _toneItems[targetTone] = item;
            toneMenu.Items.Add(item);
        }
        menu.Items.Add(toneMenu);

        menu.Items.Add(new Separator());

        // Quick Preferences
        _autoMetroOnTabItem = new MenuItem
        {
            Header = "试听六线谱时自动开节拍器",
            IsCheckable = true
        };
        _autoMetroOnTabItem.Click += (_, _) =>
        {
            if (!_syncingMenu)
                callbacks.OnToggleAutoMetronomeOnTabPreview(_autoMetroOnTabItem.IsChecked);
        };
        menu.Items.Add(_autoMetroOnTabItem);

        _minimizeToTrayItem = new MenuItem
        {
            Header = "点关闭时隐藏到托盘",
            IsCheckable = true
        };
        _minimizeToTrayItem.Click += (_, _) =>
        {
            if (!_syncingMenu)
                callbacks.OnToggleMinimizeToTrayOnClose(_minimizeToTrayItem.IsChecked);
        };
        menu.Items.Add(_minimizeToTrayItem);

        _muteAllIcon = new SymbolIcon(SymbolRegular.SpeakerMute24) { FontSize = 14 };
        _muteAllItem = new MenuItem { Header = "静音全部音频", Icon = _muteAllIcon };
        _muteAllItem.Click += (_, _) => callbacks.OnToggleMuteAllRequested();
        menu.Items.Add(_muteAllItem);

        menu.Items.Add(new Separator());

        // App & Data
        menu.Items.Add(CreateItem("设置与曲库备份...", SymbolRegular.Settings24, () => callbacks.OnOpenSettingsRequested()));
        menu.Items.Add(CreateItem("打开曲库数据目录", SymbolRegular.FolderOpen24, () => callbacks.OnOpenDataDirRequested()));
        menu.Items.Add(CreateItem("检查更新", SymbolRegular.ArrowSync24, () => callbacks.OnCheckUpdateRequested()));
        menu.Items.Add(new Separator());
        menu.Items.Add(CreateItem("退出弦笺", SymbolRegular.DismissCircle24, () => callbacks.OnExitRequested()));

        _notifyIcon = new AppNotifyIconService(callbacks.OnShowRequested)
        {
            TooltipText = BuildTooltipText(initialState),
            ContextMenu = menu
        };
        if (LoadTrayIconSource() is { } trayIcon)
            _notifyIcon.Icon = trayIcon;

        _notifyIcon.SetParentWindow(_owner);
        if (PresentationSource.FromVisual(_owner) is not null)
            _notifyIcon.Register();
        else
            _owner.SourceInitialized += OnOwnerSourceInitialized;

        UpdateState(initialState);
    }

    private void OnOwnerSourceInitialized(object? sender, EventArgs e)
    {
        _owner.SourceInitialized -= OnOwnerSourceInitialized;
        if (_disposed || _notifyIcon.IsRegistered)
            return;
        _notifyIcon.SetParentWindow(_owner);
        _notifyIcon.Register();
    }

    private sealed class AppNotifyIconService(Action onActivate) : NotifyIconService
    {
        protected override void OnLeftClick() => onActivate();
        protected override void OnLeftDoubleClick() => onActivate();
    }

    private static MenuItem CreateItem(string header, SymbolRegular symbol, Action onClick, bool bold = false)
    {
        var item = new MenuItem
        {
            Header = header,
            Icon = new SymbolIcon(symbol) { FontSize = 14 },
            FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal
        };
        item.Click += (_, _) => onClick();
        return item;
    }

    private static MenuItem CreateSubMenu(string header, SymbolRegular symbol) =>
        new()
        {
            Header = header,
            Icon = new SymbolIcon(symbol) { FontSize = 14 }
        };

    public void UpdateState(TrayMenuState state)
    {
        if (_disposed || state is null) return;
        _syncingMenu = true;
        try
        {
            var effBpm = Math.Clamp(state.MetronomeBpm <= 0 ? 80 : state.MetronomeBpm, 30, 240);
            _metronomeToggleItem.Header = state.MetronomeRunning
                ? $"停止节拍器 ({effBpm} BPM)"
                : $"开启节拍器 ({effBpm} BPM)";
            _metronomeToggleItem.FontWeight = state.MetronomeRunning ? FontWeights.SemiBold : FontWeights.Normal;
            _metronomeToggleIcon.Filled = state.MetronomeRunning;
            _metronomeToggleIcon.Foreground = state.MetronomeRunning ? AppDialogs.AccentBrush : AppDialogs.BodyBrush;

            foreach (var (bpm, item) in _bpmItems)
                item.IsChecked = bpm == effBpm;

            foreach (var (tone, item) in _toneItems)
                item.IsChecked = tone == state.ActiveTone;

            _autoMetroOnTabItem.IsChecked = state.AutoMetronomeOnTabPreview;
            _minimizeToTrayItem.IsChecked = state.MinimizeToTrayOnClose;
            _muteAllItem.Header = state.IsAudioMuted ? "取消静音（已静音）" : "静音全部音频";
            _muteAllItem.FontWeight = state.IsAudioMuted ? FontWeights.SemiBold : FontWeights.Normal;
            _muteAllIcon.Symbol = state.IsAudioMuted ? SymbolRegular.SpeakerMute24 : SymbolRegular.Speaker224;
            _muteAllIcon.Foreground = state.IsAudioMuted ? AppDialogs.DangerBrush : AppDialogs.BodyBrush;

            _notifyIcon.TooltipText = BuildTooltipText(state);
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
        _notifyIcon.TooltipText = "弦笺 · 已最小化到托盘（右键可调音、开节拍器或退出）";
    }

    public void Dispose()
    {
        if (_disposed)
            return;

        _disposed = true;
        _owner.SourceInitialized -= OnOwnerSourceInitialized;
        try
        {
            if (_notifyIcon.IsRegistered)
                _notifyIcon.Unregister();
        }
        catch
        {
            // Ignore tray cleanup failures on shutdown.
        }
    }

    private static ImageSource? LoadTrayIconSource()
    {
        try
        {
            using var stream = typeof(TrayService).Assembly.GetManifestResourceStream(IconResourceName);
            if (stream is not null)
            {
                var frame = BitmapFrame.Create(stream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
                if (frame.CanFreeze)
                    frame.Freeze();
                return frame;
            }
        }
        catch
        {
            // Fall back to WPF Resource logo if embedded ico fails to decode.
        }

        try
        {
            var fallback = new BitmapImage(new Uri("pack://application:,,,/Assets/logo64.png", UriKind.Absolute));
            if (fallback.CanFreeze)
                fallback.Freeze();
            return fallback;
        }
        catch
        {
            return null;
        }
    }
}
