using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Xianpu.Desktop.Services;

namespace Xianpu.Desktop;

public partial class MainWindow
{
    private bool _checkingUpdate;

    private async Task CheckForUpdatesSilentlyAsync()
    {
        if (!UpdateService.IsRepositoryConfigured && !UpdateService.HasCustomUpdateUrl)
            return;

        try
        {
            var result = await UpdateService.CheckForUpdatesAsync();
            if (!IsLoaded) return;
            if (result is { HasUpdate: true })
            {
                CheckUpdateButton.Content = $"发现新版 v{result.LatestVersion}";
                CheckUpdateButton.Style = (Style)FindResource("AccentOutlineButton");
                CheckUpdateButton.ToolTip = $"发现新版本 v{result.LatestVersion}（当前 v{UpdateService.CurrentVersion}），点击查看详情";
                SetStatus($"发现弦笺新版本 v{result.LatestVersion}，可点击右上角「发现新版」更新。");
            }
        }
        catch
        {
            // Background update checks must never interrupt editing.
        }
    }

    private async void CheckUpdate_Click(object sender, RoutedEventArgs e)
    {
        if (_checkingUpdate || !IsLoaded) return;
        if (!UpdateService.IsRepositoryConfigured && !UpdateService.HasCustomUpdateUrl)
        {
            ShowUnconfiguredUpdateDialog();
            return;
        }

        _checkingUpdate = true;
        CheckUpdateButton.IsEnabled = false;
        var previousContent = CheckUpdateButton.Content;
        CheckUpdateButton.Content = "检查中...";
        try
        {
            var result = await UpdateService.CheckForUpdatesAsync();
            if (!IsLoaded) return;
            if (result is { HasUpdate: true })
            {
                CheckUpdateButton.Content = $"发现新版 v{result.LatestVersion}";
                CheckUpdateButton.Style = (Style)FindResource("AccentOutlineButton");
            }
            else
            {
                CheckUpdateButton.Content = previousContent;
            }

            ShowUpdateDialog(result);
        }
        catch (Exception ex)
        {
            if (!IsLoaded) return;
            CheckUpdateButton.Content = previousContent;
            ShowUpdateDialog(null, ex.Message);
        }
        finally
        {
            _checkingUpdate = false;
            if (IsLoaded)
                CheckUpdateButton.IsEnabled = true;
        }
    }

    private void ShowUnconfiguredUpdateDialog()
    {
        var dialog = AppDialogs.CreateCardWindow(
            this,
            "检查更新",
            "弦笺 StringNote · 版本信息",
            450,
            null,
            false,
            out var layout,
            badgeIcon: Wpf.Ui.Controls.SymbolRegular.ArrowSync24);

        layout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        layout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        layout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var versionPill = new Border
        {
            CornerRadius = new CornerRadius(6),
            Background = AppDialogs.AccentLightBrush,
            Padding = new Thickness(10, 5, 10, 5),
            HorizontalAlignment = HorizontalAlignment.Left,
            Margin = new Thickness(0, 0, 0, 12),
            Child = new TextBlock
            {
                Text = $"当前版本：v{UpdateService.CurrentVersion}",
                FontSize = 12.5,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.AccentBrush
            }
        };
        Grid.SetRow(versionPill, 0);
        layout.Children.Add(versionPill);

        var bodyBox = new Border
        {
            CornerRadius = new CornerRadius(8),
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderBrush = AppDialogs.SubtleBorderBrush,
            BorderThickness = new Thickness(1),
            Padding = new Thickness(12, 10, 12, 10),
            Child = new TextBlock
            {
                Text = "GitHub 自动更新仓库尚未绑定。\n在公开仓库创建后，只需将 UpdateService.cs 中的 DefaultOwner / DefaultRepo 配置为对应的 GitHub 用户名与仓库名，即可启用一键检查更新与自动安装。",
                FontSize = 12.5,
                TextWrapping = TextWrapping.Wrap,
                Foreground = AppDialogs.BodyBrush,
                LineHeight = 20
            }
        };
        Grid.SetRow(bodyBox, 1);
        layout.Children.Add(bodyBox);

        var footer = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 16, 0, 0)
        };
        var ok = AppDialogs.CreatePrimaryButton(this, "知道了", minWidth: 88);
        ok.IsDefault = true;
        ok.IsCancel = true;
        ok.Click += (_, _) => AppDialogs.CloseWithResult(dialog, true);
        footer.Children.Add(ok);
        Grid.SetRow(footer, 2);
        layout.Children.Add(footer);

        dialog.ShowDialog();
    }

    private void ShowUpdateDialog(UpdateCheckResult? result, string? errorMessage = null)
    {
        var cts = new CancellationTokenSource();
        var titleText = result switch
        {
            { HasUpdate: true } => $"发现新版本 v{result.LatestVersion}",
            { HasUpdate: false } => "当前已是最新版本",
            _ => "暂时无法获取更新信息"
        };
        var dialog = AppDialogs.CreateCardWindow(
            this,
            titleText,
            "软件更新 · 弦笺 StringNote",
            510,
            420,
            false,
            out var layout,
            badgeIcon: Wpf.Ui.Controls.SymbolRegular.ArrowSync24);
        var dialogClosed = false;
        dialog.Closed += (_, _) =>
        {
            dialogClosed = true;
            try { cts.Cancel(); } catch (ObjectDisposedException) { }
            cts.Dispose();
        };

        layout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        layout.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        layout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        layout.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var versionRow = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            Margin = new Thickness(0, 0, 0, 10)
        };
        versionRow.Children.Add(new Border
        {
            CornerRadius = new CornerRadius(6),
            Background = new SolidColorBrush(Color.FromRgb(241, 245, 249)),
            Padding = new Thickness(9, 4, 9, 4),
            Child = new TextBlock
            {
                Text = $"当前 v{UpdateService.CurrentVersion}",
                FontSize = 12,
                FontWeight = FontWeights.SemiBold,
                Foreground = AppDialogs.BodyBrush
            }
        });

        if (result is not null)
        {
            versionRow.Children.Add(new TextBlock
            {
                Text = "→",
                FontSize = 12,
                Foreground = AppDialogs.MutedBrush,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(8, 0, 8, 0)
            });
            versionRow.Children.Add(new Border
            {
                CornerRadius = new CornerRadius(6),
                Background = AppDialogs.AccentLightBrush,
                Padding = new Thickness(9, 4, 9, 4),
                Child = new TextBlock
                {
                    Text = $"最新 v{result.LatestVersion}",
                    FontSize = 12,
                    FontWeight = FontWeights.SemiBold,
                    Foreground = AppDialogs.AccentBrush
                }
            });
        }
        else if (!string.IsNullOrWhiteSpace(errorMessage))
        {
            versionRow.Children.Add(new TextBlock
            {
                Text = errorMessage,
                FontSize = 12,
                Foreground = AppDialogs.MutedBrush,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(10, 0, 0, 0),
                TextTrimming = TextTrimming.CharacterEllipsis
            });
        }

        Grid.SetRow(versionRow, 0);
        layout.Children.Add(versionRow);

        var notesText = result switch
        {
            not null when !string.IsNullOrWhiteSpace(result.ReleaseNotes) => result.ReleaseNotes,
            { HasUpdate: true } => "本次更新包含功能优化与稳定性改进。",
            { HasUpdate: false } => "您正在使用最新发布的弦笺版本。",
            _ => "请检查网络连接，或点击下方「问题反馈 (GitHub)」前往项目页面查看。"
        };
        var notesContainer = new Border
        {
            CornerRadius = new CornerRadius(8),
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderBrush = AppDialogs.SubtleBorderBrush,
            BorderThickness = new Thickness(1),
            Padding = new Thickness(4),
            Margin = new Thickness(0, 0, 0, 12),
            Child = new TextBox
            {
                Text = notesText,
                IsReadOnly = true,
                TextWrapping = TextWrapping.Wrap,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                VerticalContentAlignment = VerticalAlignment.Top,
                Padding = new Thickness(10, 8, 10, 8),
                FontSize = 12.5,
                Foreground = AppDialogs.BodyBrush,
                Background = Brushes.Transparent,
                BorderThickness = new Thickness(0)
            }
        };
        Grid.SetRow(notesContainer, 1);
        layout.Children.Add(notesContainer);

        var progressPanel = new StackPanel { Margin = new Thickness(0, 0, 0, 12), Visibility = Visibility.Collapsed };
        var progressStatus = new TextBlock
        {
            Text = "准备下载...",
            FontSize = 12,
            Foreground = AppDialogs.BodyBrush,
            Margin = new Thickness(0, 0, 0, 6)
        };
        var progressBar = new ProgressBar
        {
            Height = 8,
            Minimum = 0,
            Maximum = 1,
            Value = 0,
            Foreground = AppDialogs.AccentBrush,
            Background = Brushes.Transparent,
            BorderThickness = new Thickness(0)
        };
        var progressTrack = new Border
        {
            CornerRadius = new CornerRadius(4),
            Background = AppDialogs.SubtleBorderBrush,
            ClipToBounds = true,
            Child = progressBar
        };
        progressPanel.Children.Add(progressStatus);
        progressPanel.Children.Add(progressTrack);
        Grid.SetRow(progressPanel, 2);
        layout.Children.Add(progressPanel);

        var footer = new DockPanel { LastChildFill = false };
        var feedbackBtn = AppDialogs.CreateSecondaryButton(this, "问题反馈 (GitHub)", minWidth: 120);
        feedbackBtn.Click += (_, _) => OpenExternalUrl(UpdateService.IssuesPageUrl);
        DockPanel.SetDock(feedbackBtn, Dock.Left);
        footer.Children.Add(feedbackBtn);

        var rightButtons = new StackPanel { Orientation = Orientation.Horizontal };
        DockPanel.SetDock(rightButtons, Dock.Right);

        var closeBtn = AppDialogs.CreateSecondaryButton(this, "关闭", minWidth: 74);
        closeBtn.IsCancel = true;
        closeBtn.Click += (_, _) => AppDialogs.CloseWithResult(dialog, false);

        if (result is { HasUpdate: true })
        {
            var installBtn = AppDialogs.CreatePrimaryButton(this, "下载并安装更新", minWidth: 128);
            installBtn.Margin = new Thickness(0, 0, 8, 0);
            installBtn.Click += async (_, _) =>
            {
                if (result.VelopackUpdate is null && string.IsNullOrWhiteSpace(result.DownloadUrl))
                {
                    OpenExternalUrl(string.IsNullOrWhiteSpace(result.HtmlUrl) ? UpdateService.ReleasesPageUrl : result.HtmlUrl);
                    return;
                }

                installBtn.IsEnabled = false;
                progressPanel.Visibility = Visibility.Visible;
                progressBar.Value = 0;
                progressStatus.Text = $"正在下载 {result.AssetName}...";

                try
                {
                    var progress = new Progress<double>(p =>
                    {
                        if (dialogClosed) return;
                        progressBar.Value = p;
                        progressStatus.Text = $"正在下载 {result.AssetName}... {p * 100:0}%";
                    });
                    if (result.VelopackUpdate is { } update)
                    {
                        await UpdateService.DownloadVelopackUpdateAsync(update, progress, cts.Token);
                        if (dialogClosed) return;
                        UpdateService.ScheduleVelopackUpdate(update);
                        dialog.Close();
                        ExitApplication();
                        return;
                    }

                    var filePath = await UpdateService.DownloadAssetAsync(result.DownloadUrl, result.AssetName, progress, cts.Token,
                        expectedSizeBytes: result.AssetSizeBytes, expectedDigest: result.AssetDigest);
                    if (dialogClosed) return;
                    progressStatus.Text = "下载校验完成，正在打开更新包...";
                    UpdateService.LaunchInstallerAndExit(filePath);
                    dialog.Close();
                }
                catch (OperationCanceledException) when (dialogClosed)
                {
                    // Dialog closed by user.
                }
                catch (Exception ex)
                {
                    if (!dialogClosed)
                    {
                        progressStatus.Text = $"下载失败：{ex.Message}";
                        installBtn.IsEnabled = true;
                    }
                }
            };
            rightButtons.Children.Add(installBtn);
        }

        rightButtons.Children.Add(closeBtn);
        footer.Children.Add(rightButtons);
        Grid.SetRow(footer, 3);
        layout.Children.Add(footer);

        dialog.ShowDialog();
    }

    private void LoadWindowIcon()
    {
        try
        {
            using var iconStream = typeof(MainWindow).Assembly.GetManifestResourceStream("Xianpu.Desktop.Assets.StringNote.ico");
            if (iconStream is not null)
            {
                Icon = BitmapFrame.Create(iconStream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
            }
        }
        catch
        {
            // Ignore icon load failures; Win32 ApplicationIcon remains active.
        }
    }

    private void RestoreFromTray()
    {
        if (!IsVisible)
            Show();
        if (WindowState == WindowState.Minimized)
            WindowState = WindowState.Normal;
        Activate();
        Topmost = true;
        Topmost = false;
        Focus();
    }

    private void MinimizeWindow_Click(object sender, RoutedEventArgs e) =>
        WindowState = WindowState.Minimized;

    private void ToggleMaximize_Click(object sender, RoutedEventArgs e) =>
        WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;

    private void ExitWindow_Click(object sender, RoutedEventArgs e)
    {
        if (_store.MinimizeToTrayOnClose)
        {
            HideToTray();
            return;
        }
        ExitApplication();
    }

    private void HideToTray()
    {
        CommitPendingEditsBeforeExit();
        Hide();
        _trayService?.ShowMinimizedTipOnce();
    }

    private TrayMenuState BuildCurrentTrayState()
    {
        var effBpm = _metronome.IsRunning
            ? _metronome.Bpm
            : (_selectedSong is { Bpm: >= 30 and <= 240 } ? _selectedSong.Bpm : _trayPreferredBpm);
        var muted = _scoreAudio.Volume <= 0.005 && _backingVolume <= 0.005 && _metronome.Volume <= 0.005;
        return new TrayMenuState(
            MetronomeRunning: _metronome.IsRunning,
            MetronomeBpm: effBpm,
            ActiveTone: _scoreAudio.Tone,
            AutoMetronomeOnTabPreview: _store.AutoMetronomeOnTabPreview,
            MinimizeToTrayOnClose: _store.MinimizeToTrayOnClose,
            IsAudioMuted: muted);
    }

    private void SyncTrayMenuState()
    {
        _trayService?.UpdateState(BuildCurrentTrayState());
    }

    private void SyncTrayAndPreferenceUi()
    {
        SyncAudioVolumeControls(_scoreAudio.Volume, _backingVolume, _metronome.Volume);
        SyncTrayMenuState();
    }

    private TrayMenuCallbacks CreateTrayMenuCallbacks() => new(
        OnShowRequested: RestoreFromTray,
        OnOpenTunerRequested: () => Dispatcher.BeginInvoke(new Action(() =>
        {
            RestoreFromTray();
            OpenTunerDialog(null);
        })),
        OnToggleMetronomeRequested: () => Dispatcher.BeginInvoke(new Action(ToggleMetronomeFromTray)),
        OnSetMetronomeBpmRequested: bpm => Dispatcher.BeginInvoke(new Action(() => SetMetronomeBpmFromTray(bpm))),
        OnSwitchWorkspaceRequested: mode => Dispatcher.BeginInvoke(new Action(() =>
        {
            RestoreFromTray();
            switch (mode)
            {
                case "practice":
                    _vm.EnterPracticeModeCommand.Execute(null);
                    break;
                case "daily_gym":
                    _vm.EnterDailyGymModeCommand.Execute(null);
                    break;
                case "transcribe":
                    _vm.EnterTranscribeModeCommand.Execute(null);
                    break;
                default:
                    _vm.EnterEditModeCommand.Execute(null);
                    break;
            }
        })),
        OnSelectToneRequested: tone => Dispatcher.BeginInvoke(new Action(() =>
        {
            ApplySharedGuitarToneFromStudio(tone);
            SoundFontGuitarEngine.PrewarmToneAsync(tone);
            TheoryStudio?.SetTone(tone, notifyHost: false);
            SetStatus($"已从系统托盘切换默认吉他音色：{GuitarAudioService.GetToneDisplayName(tone)}。");
        })),
        OnToggleAutoMetronomeOnTabPreview: enabled => Dispatcher.BeginInvoke(new Action(() =>
        {
            _store.SetAutoMetronomeOnTabPreview(enabled);
            SyncTrayAndPreferenceUi();
            SetStatus(enabled
                ? "已开启：试听六线谱时自动拉起锁拍节拍器。"
                : "已关闭：试听六线谱时不再自动开启节拍器。");
        })),
        OnToggleMinimizeToTrayOnClose: enabled => Dispatcher.BeginInvoke(new Action(() =>
        {
            _store.SetMinimizeToTrayOnClose(enabled);
            SyncTrayMenuState();
            SetStatus(enabled
                ? "已开启：点击主窗口关闭按钮时隐藏到右下角托盘。"
                : "已关闭：点击主窗口关闭按钮时直接退出程序。");
        })),
        OnToggleMuteAllRequested: () => Dispatcher.BeginInvoke(new Action(ToggleMuteAllFromTray)),
        OnOpenSettingsRequested: () => Dispatcher.BeginInvoke(new Action(() =>
        {
            RestoreFromTray();
            Settings_Click(this, new RoutedEventArgs());
        })),
        OnOpenDataDirRequested: () => Dispatcher.BeginInvoke(new Action(OpenDataDirectoryFromTray)),
        OnCheckUpdateRequested: () => Dispatcher.BeginInvoke(new Action(() =>
        {
            RestoreFromTray();
            CheckUpdate_Click(this, new RoutedEventArgs());
        })),
        OnExitRequested: () => Dispatcher.BeginInvoke(new Action(ExitApplication)));

    private void ToggleMetronomeFromTray()
    {
        if (_practiceMixEngaged)
        {
            SetMetronomeToggleCheckedQuietly(!_metronome.IsRunning);
            MetronomeToggle_Changed(this, new RoutedEventArgs());
            return;
        }

        if (_metronome.IsRunning)
        {
            _metronomeAutoStartedForTab = false;
            _metronome.Stop();
            _vm.Practice.SetMetronomeStopped();
            SetMetronomeToggleCheckedQuietly(false);
            UpdatePracticeDockMetronomeVisual(active: false);
            SyncTrayMenuState();
            SetStatus("已从系统托盘停止节拍器。");
            return;
        }

        var bpm = _selectedSong is { Bpm: >= 30 and <= 240 } ? _selectedSong.Bpm : _trayPreferredBpm;
        var beats = _vm.Practice.CurrentBeatsPerBar;
        _metronomeAutoStartedForTab = false;
        _metronome.Start(bpm, beats, externalSync: false);
        _trayPreferredBpm = bpm;
        _vm.Practice.SetMetronomeRunning(bpm);
        SetMetronomeToggleCheckedQuietly(true);
        UpdatePracticeDockMetronomeVisual(active: true, beat: 1, beatsPerBar: beats, bpm: bpm);
        SyncTrayMenuState();
        SetStatus($"已从系统托盘开启后台节拍器：{bpm} BPM（{_vm.Practice.MetronomeMeterLabel} 拍）。");
    }

    private void SetMetronomeBpmFromTray(int bpm)
    {
        var clamped = Math.Clamp(bpm, 30, 240);
        if (_practiceMixEngaged && _practiceBaseBpm > 0)
        {
            var (speed, _) = ComputeCoupledBackingSpeed(_practiceBaseBpm, clamped);
            ApplyPracticeBackingSpeed(speed, updateDisplayedBpm: true, showStatus: true);
            if (!_metronome.IsRunning)
                ToggleMetronomeFromTray();
            return;
        }

        _trayPreferredBpm = clamped;
        _metronomeAutoStartedForTab = false;
        var beats = _vm.Practice.CurrentBeatsPerBar;
        if (_metronome.IsRunning)
            _metronome.Bpm = clamped;
        else
            _metronome.Start(clamped, beats, externalSync: false);
        _vm.Practice.SetMetronomeRunning(clamped);
        SetMetronomeToggleCheckedQuietly(true);
        UpdatePracticeDockMetronomeVisual(active: true, beat: 1, beatsPerBar: beats, bpm: clamped);
        SyncTrayMenuState();
        SetStatus($"已从系统托盘设置并开启节拍器：{clamped} BPM。");
    }

    private void ToggleMuteAllFromTray()
    {
        var currentlyMuted = _scoreAudio.Volume <= 0.005 && _backingVolume <= 0.005 && _metronome.Volume <= 0.005;
        if (currentlyMuted)
        {
            ApplyAudioVolumes(
                Math.Clamp(_lastNonZeroAuditionVolume, 0.25, 1.0),
                Math.Clamp(_lastNonZeroBackingVolume, 0.25, 1.0),
                Math.Clamp(_lastNonZeroMetronomeVolume, 0.25, 1.0),
                persist: true);
            SetStatus("已从系统托盘恢复三轨音频音量。");
        }
        else
        {
            ApplyAudioVolumes(0.0, 0.0, 0.0, persist: true);
            SetStatus("已从系统托盘一键静音全部音频。");
        }
    }

    private void OpenDataDirectoryFromTray()
    {
        try
        {
            var dir = _store.DataDirectory;
            if (!Directory.Exists(dir))
                Directory.CreateDirectory(dir);
            Process.Start(new ProcessStartInfo("explorer.exe", dir) { UseShellExecute = true });
        }
        catch (Exception ex)
        {
            SetStatus($"打开曲库数据目录失败：{ex.Message}");
        }
    }

    protected override void SetWindowChrome()
    {
        try
        {
            System.Windows.Shell.WindowChrome.SetWindowChrome(
                this,
                new System.Windows.Shell.WindowChrome
                {
                    CaptionHeight = 46,
                    CornerRadius = default,
                    GlassFrameThickness = new Thickness(0),
                    ResizeBorderThickness = new Thickness(6),
                    UseAeroCaptionButtons = false
                });
        }
        catch (COMException)
        {
            // Ignore COM interop exceptions during early handle initialization.
        }
    }

    private void UpdateMaximizeVisual()
    {
        var isMaximized = WindowState == WindowState.Maximized;
        if (MaximizeIconPath is not null)
        {
            MaximizeIconPath.Data = Geometry.Parse(isMaximized
                ? "M 0,3 L 7,3 L 7,10 L 0,10 Z M 3,3 L 3,0 L 10,0 L 10,7 L 7,7"
                : "M 0,0 L 10,0 L 10,10 L 0,10 Z");
        }
        if (MaximizeButton is not null)
            MaximizeButton.ToolTip = isMaximized ? "还原窗口" : "全屏 / 最大化";
        if (WindowOuterBorder is not null)
            WindowOuterBorder.BorderThickness = isMaximized ? new Thickness(0) : new Thickness(1);
        UpdateViewportScale();
    }

    private bool _closingCommitted;

    private void CommitPendingEditsBeforeExit()
    {
        if (_closingCommitted) return;
        _closingCommitted = true;
        if (_startupLoadFailed && !_hasUserEdits)
        {
            _headerSaveDebounceTimer.Stop();
            return;
        }
        CommitInlineLyricEdit(refocusSurface: false);
        CommitFields();
        FlushPendingHeaderSave();
    }

    private void ExitApplication()
    {
        _isExplicitExit = true;
        CommitPendingEditsBeforeExit();
        StopAutoScroll(clearSession: true);
        StopMainScoreTabPreview();
        StopLineProgressionAudition();
        DisposePracticeBackingAudio();
        TheoryStudio?.Dispose();
        _metronome.Dispose();
        _scoreAudio.Dispose();
        _trayService?.Dispose();
        _trayService = null;
        Application.Current.Shutdown();
    }

    protected override void OnClosing(CancelEventArgs e)
    {
        if (!_isExplicitExit && _store.MinimizeToTrayOnClose)
        {
            e.Cancel = true;
            HideToTray();
            return;
        }
        CommitPendingEditsBeforeExit();
        StopAutoScroll(clearSession: true);
        StopMainScoreTabPreview();
        StopLineProgressionAudition();
        DisposePracticeBackingAudio();
        TheoryStudio?.Dispose();
        _metronome.Dispose();
        _scoreAudio.Dispose();
        _trayService?.Dispose();
        _trayService = null;
        base.OnClosing(e);
    }

    protected override void OnClosed(EventArgs e)
    {
        StopAutoScroll(clearSession: true);
        StopMainScoreTabPreview();
        StopLineProgressionAudition();
        DisposePracticeBackingAudio();
        TheoryStudio?.Dispose();
        _metronome.Dispose();
        _scoreAudio.Dispose();
        _trayService?.Dispose();
        _trayService = null;
        base.OnClosed(e);
    }

    private static IntPtr WindowProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        const int WM_GETMINMAXINFO = 0x0024;
        if (msg == WM_GETMINMAXINFO)
        {
            WmGetMinMaxInfo(hwnd, lParam);
            handled = true;
        }
        return IntPtr.Zero;
    }

    private static void WmGetMinMaxInfo(IntPtr hwnd, IntPtr lParam)
    {
        var mmi = Marshal.PtrToStructure<MINMAXINFO>(lParam);
        const uint MONITOR_DEFAULTTONEAREST = 0x00000002;
        var monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if (monitor != IntPtr.Zero)
        {
            var monitorInfo = new MONITORINFO { cbSize = Marshal.SizeOf<MONITORINFO>() };
            if (GetMonitorInfo(monitor, ref monitorInfo))
            {
                var rcWorkArea = monitorInfo.rcWork;
                var rcMonitorArea = monitorInfo.rcMonitor;
                mmi.ptMaxPosition.x = Math.Abs(rcWorkArea.left - rcMonitorArea.left);
                mmi.ptMaxPosition.y = Math.Abs(rcWorkArea.top - rcMonitorArea.top);
                mmi.ptMaxSize.x = Math.Abs(rcWorkArea.right - rcWorkArea.left);
                mmi.ptMaxSize.y = Math.Abs(rcWorkArea.bottom - rcWorkArea.top);
            }
        }
        Marshal.StructureToPtr(mmi, lParam, true);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int x; public int y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MINMAXINFO
    {
        public POINT ptReserved;
        public POINT ptMaxSize;
        public POINT ptMaxPosition;
        public POINT ptMinTrackSize;
        public POINT ptMaxTrackSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int left; public int top; public int right; public int bottom; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    private struct MONITORINFO
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public int dwFlags;
    }

    [DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint dwFlags);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);

    private static void OpenExternalUrl(string url)
    {
        try
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }
        catch
        {
            // Ignore browser launch failures.
        }
    }
}
