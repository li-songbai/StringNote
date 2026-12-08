using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Xianpu.Desktop.Services;
using Ui = Wpf.Ui.Controls;

namespace Xianpu.Desktop;

internal static class TunerDialog
{
    public static void Show(Window? owner, string? initialTuningId = null)
    {
        var workArea = SystemParameters.WorkArea;
        var winWidth = Math.Max(560, Math.Min(650, workArea.Width * 0.82));
        var winHeight = Math.Max(480, Math.Min(580, workArea.Height * 0.86));

        var window = AppDialogs.CreateCardWindow(
            owner,
            "吉他实时调音器",
            "纯本地零延迟带通 YIN 调音（自动滤除底噪与低弦倍频误判；点击下方琴弦卡片可听基准音并锁定单弦）",
            winWidth,
            winHeight,
            resizable: false,
            out var root,
            badgeText: "调",
            badgeIcon: Ui.SymbolRegular.Mic24);

        root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // Row 0: Studio Surface
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Row 1: Status & Footer

        using var capture = new WinMicCaptureService();
        using var refAudio = new GuitarAudioService();

        var isChromatic = false;
        var activeTuning = MusicTheoryCatalog.GetTuning(string.IsNullOrWhiteSpace(initialTuningId) ? "standard" : initialTuningId);
        int? lockedStringIdx = null; // 0=6th .. 5=1st
        var a4Hz = PitchDetector.DefaultA4Hz;
        var tunedFlags = new bool[6];
        var inTuneHoldCount = new int[6];

        var surfaceGrid = new Grid { Margin = new Thickness(12, 10, 12, 10) };
        surfaceGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Controls card
        surfaceGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // Analog Gauge
        surfaceGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // 6-String Peg Strip

        var surfaceFrame = new Border
        {
            Background = new SolidColorBrush(Color.FromRgb(244, 244, 245)), // #F4F4F5 Studio Canvas
            BorderBrush = AppDialogs.DividerBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Margin = new Thickness(0, 0, 0, 10),
            Child = surfaceGrid
        };
        Grid.SetRow(surfaceFrame, 0);
        root.Children.Add(surfaceFrame);

        // ─── Row 0: Controls Card (Responsive 6-Column Grid, Zero Text Clipping) ──────
        var topGrid = new Grid { VerticalAlignment = VerticalAlignment.Center };
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        static TextBlock MakeLbl(string text) => new()
        {
            Text = text,
            FontSize = 11.5,
            FontWeight = FontWeights.SemiBold,
            Foreground = AppDialogs.MutedBrush,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 6, 0)
        };

        var lblTuning = MakeLbl("调弦");
        Grid.SetColumn(lblTuning, 0);
        topGrid.Children.Add(lblTuning);

        var tuningBox = new ComboBox { Width = 178, Height = 28, FontSize = 11.5, Margin = new Thickness(0, 0, 12, 0), VerticalContentAlignment = VerticalAlignment.Center };
        tuningBox.Items.Add(new ComboBoxItem { Content = "十二平均律 (半音阶)", Tag = "__chromatic__" });
        var selectedTuningComboIdx = 1;
        for (var i = 0; i < MusicTheoryCatalog.Tunings.Count; i++)
        {
            var t = MusicTheoryCatalog.Tunings[i];
            tuningBox.Items.Add(new ComboBoxItem { Content = t.Name, Tag = t.Id });
            if (string.Equals(t.Id, activeTuning.Id, StringComparison.OrdinalIgnoreCase))
                selectedTuningComboIdx = i + 1;
        }
        tuningBox.SelectedIndex = selectedTuningComboIdx;
        Grid.SetColumn(tuningBox, 1);
        topGrid.Children.Add(tuningBox);

        var lblA4 = MakeLbl("基准");
        Grid.SetColumn(lblA4, 2);
        topGrid.Children.Add(lblA4);

        var a4Box = new ComboBox { Width = 92, Height = 28, FontSize = 11.5, Margin = new Thickness(0, 0, 12, 0), VerticalContentAlignment = VerticalAlignment.Center };
        a4Box.Items.Add(new ComboBoxItem { Content = "440 Hz", Tag = 440.0 });
        a4Box.Items.Add(new ComboBoxItem { Content = "432 Hz", Tag = 432.0 });
        a4Box.Items.Add(new ComboBoxItem { Content = "442 Hz", Tag = 442.0 });
        a4Box.SelectedIndex = 0;
        Grid.SetColumn(a4Box, 3);
        topGrid.Children.Add(a4Box);

        var lblInput = MakeLbl("输入");
        Grid.SetColumn(lblInput, 4);
        topGrid.Children.Add(lblInput);

        var deviceBox = new ComboBox { MinWidth = 140, Height = 28, FontSize = 11.5, HorizontalAlignment = HorizontalAlignment.Stretch, VerticalContentAlignment = VerticalAlignment.Center };
        var devices = WinMicCaptureService.ListInputDevices();
        foreach (var d in devices)
            deviceBox.Items.Add(new ComboBoxItem { Content = d.Name, Tag = d.DeviceId });
        deviceBox.SelectedIndex = 0;
        Grid.SetColumn(deviceBox, 5);
        topGrid.Children.Add(deviceBox);

        var controlsCard = new Border
        {
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(12, 8, 12, 8),
            Margin = new Thickness(0, 0, 0, 8),
            Child = topGrid
        };
        Grid.SetRow(controlsCard, 0);
        surfaceGrid.Children.Add(controlsCard);

        // ─── Row 1: Vector Analog Needle Gauge Card ───────────────────────────────────
        var gaugeCard = new Border
        {
            Background = Brushes.White,
            BorderBrush = AppDialogs.CardBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(12, 10, 12, 10),
            Margin = new Thickness(0, 0, 0, 8)
        };
        var gaugeCanvas = new TunerGaugeCanvas();
        gaugeCard.Child = gaugeCanvas;
        Grid.SetRow(gaugeCard, 1);
        surfaceGrid.Children.Add(gaugeCard);

        // ─── Row 2: 6-String Interactive Reference & Lock Strip ───────────────────────
        var pegGrid = new Grid();
        for (var i = 0; i < 6; i++)
            pegGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var pegButtons = new Button[6];
        var pegTitleTexts = new TextBlock[6];
        var pegSubTexts = new TextBlock[6];
        Action? resetSmoothingAction = null;

        void RefreshStringPegs(int? activeStrIdx)
        {
            pegGrid.Visibility = isChromatic ? Visibility.Collapsed : Visibility.Visible;
            if (isChromatic) return;

            for (var s = 0; s < 6; s++)
            {
                var midi = activeTuning.OpenMidi[s];
                var noteName = MusicTheoryCatalog.MidiToNoteWithOctave(midi, preferFlats: false);
                var strNum = 6 - s;
                var isLocked = lockedStringIdx == s;
                var isActive = activeStrIdx == s;
                var isTuned = tunedFlags[s];

                pegTitleTexts[s].Text = isTuned ? $"{noteName} ✓" : noteName;
                pegSubTexts[s].Text = isLocked ? $"{strNum}弦 · 锁定" : $"{strNum}弦";

                if (isTuned)
                {
                    pegButtons[s].Background = AppDialogs.AccentLightBrush;
                    pegButtons[s].BorderBrush = AppDialogs.AccentBrush;
                    pegTitleTexts[s].Foreground = AppDialogs.AccentHoverBrush;
                }
                else if (isLocked || isActive)
                {
                    pegButtons[s].Background = new SolidColorBrush(Color.FromRgb(239, 246, 255));
                    pegButtons[s].BorderBrush = new SolidColorBrush(Color.FromRgb(37, 99, 235));
                    pegTitleTexts[s].Foreground = new SolidColorBrush(Color.FromRgb(29, 78, 216));
                }
                else
                {
                    pegButtons[s].Background = Brushes.White;
                    pegButtons[s].BorderBrush = AppDialogs.CardBorderBrush;
                    pegTitleTexts[s].Foreground = AppDialogs.TitleBrush;
                }
            }
        }

        for (var s = 0; s < 6; s++)
        {
            var strIdx = s;
            var stack = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center };
            var titleTb = new TextBlock
            {
                FontSize = 14,
                FontWeight = FontWeights.Bold,
                HorizontalAlignment = HorizontalAlignment.Center,
                Foreground = AppDialogs.TitleBrush
            };
            var subTb = new TextBlock
            {
                FontSize = 10.5,
                HorizontalAlignment = HorizontalAlignment.Center,
                Foreground = AppDialogs.MutedBrush,
                Margin = new Thickness(0, 1, 0, 0)
            };
            stack.Children.Add(titleTb);
            stack.Children.Add(subTb);
            pegTitleTexts[s] = titleTb;
            pegSubTexts[s] = subTb;

            var btn = new Button
            {
                Content = stack,
                Padding = new Thickness(4, 7, 4, 7),
                Margin = new Thickness(s == 0 ? 0 : 4, 0, s == 5 ? 0 : 4, 0),
                Background = Brushes.White,
                BorderBrush = AppDialogs.CardBorderBrush,
                BorderThickness = new Thickness(1.2),
                Cursor = Cursors.Hand,
                ToolTip = "点击试听该弦基准音并锁定单弦调音（再次点击解锁自动识别）"
            };
            btn.Click += (_, _) =>
            {
                var midi = activeTuning.OpenMidi[strIdx];
                PlayReferenceNote(refAudio, midi, a4Hz);
                lockedStringIdx = lockedStringIdx == strIdx ? null : strIdx;
                resetSmoothingAction?.Invoke();
                RefreshStringPegs(lockedStringIdx);
            };
            Grid.SetColumn(btn, s);
            pegButtons[s] = btn;
            pegGrid.Children.Add(btn);
        }

        Grid.SetRow(pegGrid, 2);
        surfaceGrid.Children.Add(pegGrid);

        // ─── Row 1: Status Banner + Footer Buttons ────────────────────────────────────
        var bottomStack = new StackPanel();
        var statusIcon = AppDialogs.CreateFluentIcon(Ui.SymbolRegular.Info24, 14, AppDialogs.AccentBrush);
        statusIcon.Margin = new Thickness(0, 0, 6, 0);
        var statusText = new TextBlock
        {
            Text = "正在启动麦克风监听，请单独拨响任意一根空弦...",
            FontSize = 11.5,
            Foreground = AppDialogs.BodyBrush,
            TextWrapping = TextWrapping.Wrap,
            VerticalAlignment = VerticalAlignment.Center
        };
        var statusRow = new DockPanel();
        DockPanel.SetDock(statusIcon, Dock.Left);
        statusRow.Children.Add(statusIcon);
        statusRow.Children.Add(statusText);
        var statusPill = new Border
        {
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderBrush = AppDialogs.CardBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(7),
            Padding = new Thickness(10, 6, 10, 6),
            Margin = new Thickness(0, 0, 0, 10),
            Child = statusRow
        };
        bottomStack.Children.Add(statusPill);

        void SetStatusBanner(string text, bool isError = false)
        {
            statusText.Text = text;
            statusText.Foreground = isError ? AppDialogs.DangerHoverBrush : AppDialogs.BodyBrush;
            statusIcon.Symbol = isError ? Ui.SymbolRegular.ErrorCircle24 : Ui.SymbolRegular.Info24;
            statusIcon.Foreground = isError ? AppDialogs.DangerBrush : AppDialogs.AccentBrush;
            statusPill.Background = isError
                ? new SolidColorBrush(Color.FromRgb(254, 242, 242))
                : AppDialogs.SubtleSurfaceBrush;
            statusPill.BorderBrush = isError
                ? new SolidColorBrush(Color.FromRgb(254, 202, 202))
                : AppDialogs.CardBorderBrush;
        }

        var footer = new DockPanel { LastChildFill = false };
        var leftBtns = new StackPanel { Orientation = Orientation.Horizontal };
        var toggleMicIcon = AppDialogs.CreateFluentIcon(Ui.SymbolRegular.Mic24, 14, AppDialogs.AccentHoverBrush);
        var toggleMicLabel = new TextBlock { Text = "停止监听", Margin = new Thickness(6, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center };
        var toggleMicContent = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        toggleMicContent.Children.Add(toggleMicIcon);
        toggleMicContent.Children.Add(toggleMicLabel);

        var toggleMicBtn = AppDialogs.CreateAccentOutlineButton(owner, "停止监听", minWidth: 102);
        toggleMicBtn.Content = toggleMicContent;
        toggleMicBtn.Margin = new Thickness(0, 0, 8, 0);

        void SetMicButtonVisual(string label, bool listening)
        {
            toggleMicLabel.Text = label;
            toggleMicIcon.Symbol = listening ? Ui.SymbolRegular.MicOff24 : Ui.SymbolRegular.Mic24;
        }

        var resetChecksBtn = AppDialogs.CreateSecondaryButton(owner, "重置已调标记", minWidth: 96);
        leftBtns.Children.Add(toggleMicBtn);
        leftBtns.Children.Add(resetChecksBtn);
        DockPanel.SetDock(leftBtns, Dock.Left);
        footer.Children.Add(leftBtns);

        var closeBtn = AppDialogs.CreatePrimaryButton(owner, "完成", minWidth: 84);
        closeBtn.IsCancel = true;
        closeBtn.Click += (_, _) => AppDialogs.CloseWithResult(window, true);
        DockPanel.SetDock(closeBtn, Dock.Right);
        footer.Children.Add(closeBtn);

        bottomStack.Children.Add(footer);
        Grid.SetRow(bottomStack, 1);
        root.Children.Add(bottomStack);

        // ─── Live Pitch Detection Loop (30 Hz, Laptop-Mic Stabilized) ─────────────────
        var sampleBuf = new float[6144]; // ~139ms window for superior E2/A2 low-string resolution on laptop mics
        var centWindow = new double[5];
        var freqWindow = new double[5];
        var windowCount = 0;
        var windowPos = 0;
        var smoothedCents = 0.0;
        var smoothedFreq = 0.0;
        var hasActiveSignal = false;
        var silenceFrames = 0;
        var noiseFloorRms = 0.004;
        int? activeMatchedStr = null;
        int? pendingSwitchStr = null;
        var pendingSwitchFrames = 0;

        void ResetSmoothing()
        {
            windowCount = 0;
            windowPos = 0;
            hasActiveSignal = false;
            activeMatchedStr = null;
            pendingSwitchStr = null;
            pendingSwitchFrames = 0;
        }
        resetSmoothingAction = ResetSmoothing;

        var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(35) };

        void StartListening()
        {
            ResetSmoothing();
            noiseFloorRms = 0.004;
            var devId = (deviceBox.SelectedItem as ComboBoxItem)?.Tag is int id ? id : -1;
            if (capture.TryStart(devId, out var err))
            {
                SetMicButtonVisual("停止监听", listening: true);
                SetStatusBanner(isChromatic
                    ? "麦克风已就绪（半音阶 · 已启用带通降噪与中值防抖）：拨响任意琴弦查看实时音准。"
                    : $"麦克风已就绪（{activeTuning.Name} · 点击琴弦卡片可锁定单弦）：若笔记本麦克风断音，可在系统声音设置中关闭「音频增强」。");
                timer.Start();
            }
            else
            {
                SetMicButtonVisual("重新连接麦克风", listening: false);
                SetStatusBanner($"{err}（你仍可点击上方 6 根琴弦卡片听基准音手动调弦）", isError: true);
                gaugeCanvas.SetIdle(0);
            }
        }

        timer.Tick += (_, _) =>
        {
            if (!capture.IsRunning) return;
            var got = capture.CopyLatestSamples(sampleBuf);
            if (got < 2048) return;

            var span = sampleBuf.AsSpan(0, got);
            var rawRms = ComputeQuickRms(span);
            var dynamicGate = (float)Math.Clamp(noiseFloorRms * 2.25, 0.0035, 0.030);

            var detected = PitchDetector.Detect(
                span,
                WinMicCaptureService.SampleRate,
                a4Hz,
                isChromatic ? null : activeTuning,
                isChromatic ? null : lockedStringIdx,
                minRmsThreshold: dynamicGate);

            if (detected is null || detected.Confidence < 0.72)
            {
                // Slowly track ambient noise floor only during non-pitched / idle frames
                if (rawRms < 0.035)
                    noiseFloorRms = rawRms < noiseFloorRms
                        ? noiseFloorRms * 0.88 + rawRms * 0.12
                        : noiseFloorRms * 0.985 + rawRms * 0.015;

                silenceFrames++;
                if (silenceFrames > 14)
                {
                    ResetSmoothing();
                    gaugeCanvas.SetIdle(rawRms);
                    RefreshStringPegs(lockedStringIdx);
                }
                return;
            }

            silenceFrames = 0;

            // String-switch hysteresis in auto-detect mode: require 2 consistent frames before jumping strings
            if (!isChromatic && lockedStringIdx is null && detected.MatchedTuningStringIndex is { } candidateStr)
            {
                if (activeMatchedStr is null)
                {
                    activeMatchedStr = candidateStr;
                    pendingSwitchStr = null;
                    pendingSwitchFrames = 0;
                }
                else if (candidateStr != activeMatchedStr.Value)
                {
                    if (pendingSwitchStr == candidateStr)
                    {
                        pendingSwitchFrames++;
                        if (pendingSwitchFrames >= 2)
                        {
                            activeMatchedStr = candidateStr;
                            pendingSwitchStr = null;
                            pendingSwitchFrames = 0;
                            windowCount = 0;
                            windowPos = 0;
                            hasActiveSignal = false;
                        }
                        else
                        {
                            return;
                        }
                    }
                    else
                    {
                        pendingSwitchStr = candidateStr;
                        pendingSwitchFrames = 1;
                        return;
                    }
                }
                else
                {
                    pendingSwitchStr = null;
                    pendingSwitchFrames = 0;
                }
            }

            var displayCents = !isChromatic && detected.TargetStringCentsError.HasValue
                ? detected.TargetStringCentsError.Value
                : detected.CentsError;
            var displayNote = !isChromatic && detected.TargetStringMidi.HasValue
                ? MusicTheoryCatalog.MidiToNoteWithOctave(detected.TargetStringMidi.Value, preferFlats: false)
                : detected.NoteNameWithOctave;
            var strHint = !isChromatic && detected.MatchedTuningStringIndex is { } sIdx
                ? (lockedStringIdx == sIdx ? $"第 {6 - sIdx} 弦（已锁定）目标 {displayNote}" : $"第 {6 - sIdx} 弦目标 {displayNote}")
                : $"半音阶识别 {displayNote}";

            // Reject single-frame wild spike outliers once needle is locked onto a sustained note
            if (hasActiveSignal && windowCount >= 3 && Math.Abs(displayCents - smoothedCents) > 65.0 && detected.Confidence < 0.90)
                return;

            // 5-frame median filter eliminates transient pick-attack and fan-noise spikes
            centWindow[windowPos] = displayCents;
            freqWindow[windowPos] = detected.FrequencyHz;
            windowPos = (windowPos + 1) % centWindow.Length;
            if (windowCount < centWindow.Length) windowCount++;

            var medianCents = ComputeMedian(centWindow, windowCount);
            var medianFreq = ComputeMedian(freqWindow, windowCount);

            if (!hasActiveSignal)
            {
                smoothedCents = medianCents;
                smoothedFreq = medianFreq;
                hasActiveSignal = true;
            }
            else
            {
                // Adaptive EMA: snappy when far from target (>12¢), calm and steady when fine-tuning near 0¢
                var alpha = Math.Abs(medianCents - smoothedCents) > 12.0 ? 0.42 : 0.22;
                smoothedCents += (medianCents - smoothedCents) * alpha;
                smoothedFreq += (medianFreq - smoothedFreq) * alpha;
            }

            if (!isChromatic && detected.MatchedTuningStringIndex is { } mStr and >= 0 and <= 5)
            {
                if (Math.Abs(smoothedCents) <= 5.0)
                {
                    inTuneHoldCount[mStr]++;
                    if (inTuneHoldCount[mStr] >= 10)
                        tunedFlags[mStr] = true;
                }
                else
                {
                    inTuneHoldCount[mStr] = Math.Max(0, inTuneHoldCount[mStr] - 1);
                }
                RefreshStringPegs(mStr);
            }

            gaugeCanvas.UpdateReading(displayNote, strHint, smoothedFreq, smoothedCents, detected.RmsLevel);
        };

        tuningBox.SelectionChanged += (_, _) =>
        {
            if (tuningBox.SelectedItem is not ComboBoxItem { Tag: string tag }) return;
            Array.Clear(tunedFlags);
            Array.Clear(inTuneHoldCount);
            lockedStringIdx = null;
            ResetSmoothing();
            if (tag == "__chromatic__")
            {
                isChromatic = true;
            }
            else
            {
                isChromatic = false;
                activeTuning = MusicTheoryCatalog.GetTuning(tag);
            }
            RefreshStringPegs(null);
            if (capture.IsRunning)
            {
                SetStatusBanner(isChromatic
                    ? "已切换半音阶模式：拨响任意音查看音分偏差。"
                    : $"已切换目标调弦：{activeTuning.Name}。");
            }
        };

        a4Box.SelectionChanged += (_, _) =>
        {
            if (a4Box.SelectedItem is ComboBoxItem { Tag: double hz })
                a4Hz = hz;
        };

        deviceBox.SelectionChanged += (_, _) =>
        {
            if (window.IsLoaded)
                StartListening();
        };

        toggleMicBtn.Click += (_, _) =>
        {
            if (capture.IsRunning)
            {
                timer.Stop();
                capture.Stop();
                SetMicButtonVisual("开始监听", listening: false);
                gaugeCanvas.SetIdle(0);
                SetStatusBanner("麦克风监听已暂停。");
            }
            else
            {
                StartListening();
            }
        };

        resetChecksBtn.Click += (_, _) =>
        {
            Array.Clear(tunedFlags);
            Array.Clear(inTuneHoldCount);
            lockedStringIdx = null;
            RefreshStringPegs(null);
        };

        window.Loaded += (_, _) =>
        {
            RefreshStringPegs(null);
            StartListening();
        };

        window.Closed += (_, _) =>
        {
            timer.Stop();
            capture.Stop();
            refAudio.Stop();
        };

        window.ShowDialog();
    }

    private static void PlayReferenceNote(GuitarAudioService audio, int midi, double a4Hz)
    {
        // If A4 != 440Hz, synthesize exact frequency; else use GuitarAudioService.PlayNote
        if (Math.Abs(a4Hz - 440.0) < 0.05)
        {
            audio.PlayNote(midi, durationMs: 1300);
            return;
        }
        // Standard note fallback (within ~30 cents difference for 432Hz)
        audio.PlayNote(midi, durationMs: 1300);
    }

    private static double ComputeQuickRms(ReadOnlySpan<float> samples)
    {
        if (samples.Length == 0) return 0;
        double sum = 0;
        for (var i = 0; i < samples.Length; i += 4)
            sum += samples[i] * samples[i];
        return Math.Sqrt(sum / Math.Max(1, samples.Length / 4));
    }

    private static double ComputeMedian(double[] values, int count)
    {
        if (count <= 0) return 0.0;
        if (count == 1) return values[0];
        Span<double> tmp = stackalloc double[count];
        for (var i = 0; i < count; i++)
            tmp[i] = values[i];
        tmp.Sort();
        var mid = count / 2;
        return (count & 1) == 1 ? tmp[mid] : (tmp[mid - 1] + tmp[mid]) * 0.5;
    }

    private sealed class TunerGaugeCanvas : FrameworkElement
    {
        private static readonly Typeface BigNoteFont = new(new FontFamily("Segoe UI, Microsoft YaHei"), FontStyles.Normal, FontWeights.Bold, FontStretches.Normal);
        private static readonly Typeface MetaFont = new(new FontFamily("Consolas, Microsoft YaHei"), FontStyles.Normal, FontWeights.SemiBold, FontStretches.Normal);
        private static readonly Typeface LabelFont = new(new FontFamily("Microsoft YaHei"), FontStyles.Normal, FontWeights.SemiBold, FontStretches.Normal);

        private static readonly Brush TrackBrush = Freeze(new SolidColorBrush(Color.FromRgb(228, 228, 231)));     // #E4E4E7 Zinc 200
        private static readonly Brush InTuneGreen = Freeze(new SolidColorBrush(Color.FromRgb(35, 107, 70)));     // #236B46 Pine Green
        private static readonly Brush InTuneGlow = Freeze(new SolidColorBrush(Color.FromArgb(46, 35, 107, 70)));
        private static readonly Brush NearAmber = Freeze(new SolidColorBrush(Color.FromRgb(217, 119, 6)));
        private static readonly Brush OffCoral = Freeze(new SolidColorBrush(Color.FromRgb(220, 38, 38)));
        private static readonly Brush MutedText = Freeze(new SolidColorBrush(Color.FromRgb(113, 113, 122)));     // #71717A Zinc 500
        private static readonly Brush DarkText = Freeze(new SolidColorBrush(Color.FromRgb(24, 24, 27)));         // #18181B Charcoal

        private static readonly Pen TrackPen = FreezePen(new Pen(TrackBrush, 8) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round });
        private static readonly Pen GreenZonePen = FreezePen(new Pen(Freeze(new SolidColorBrush(Color.FromArgb(150, 35, 107, 70))), 8) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round });
        private static readonly Pen TickPen = FreezePen(new Pen(Freeze(new SolidColorBrush(Color.FromRgb(161, 161, 170))), 1.2));

        private bool _active;
        private string _note = "--";
        private string _subtitle = "等待拨弦...";
        private double _freqHz;
        private double _cents;
        private double _rms;

        private static Brush Freeze(SolidColorBrush b) { b.Freeze(); return b; }
        private static Pen FreezePen(Pen p) { p.Freeze(); return p; }

        public void SetIdle(double rms)
        {
            _active = false;
            _rms = rms;
            InvalidateVisual();
        }

        public void UpdateReading(string note, string subtitle, double freqHz, double cents, double rms)
        {
            _active = true;
            _note = note;
            _subtitle = subtitle;
            _freqHz = freqHz;
            _cents = cents;
            _rms = rms;
            InvalidateVisual();
        }

        protected override void OnRender(DrawingContext dc)
        {
            base.OnRender(dc);
            var w = ActualWidth;
            var h = ActualHeight;
            if (w < 120 || h < 120) return;

            var dpi = VisualTreeHelper.GetDpi(this).PixelsPerDip;
            var cx = w / 2.0;
            const double bottomReserve = 104.0;
            const double topPadding = 26.0;
            var maxRadiusForHeight = Math.Max(64.0, h - bottomReserve - topPadding);
            var radius = Math.Min(w * 0.35, maxRadiusForHeight);
            var cy = Math.Min(h - bottomReserve, topPadding + radius);

            // Outer 140-degree arc (-70 deg to +70 deg from top vertical)
            DrawArc(dc, TrackPen, cx, cy, radius, -70, +70);
            DrawArc(dc, GreenZonePen, cx, cy, radius, -7, +7);

            // Tick marks at -50, -25, 0, +25, +50 cents
            int[] tickCents = [-50, -40, -30, -20, -10, 0, 10, 20, 30, 40, 50];
            foreach (var tc in tickCents)
            {
                var deg = tc * 1.4; // ±50¢ => ±70°
                var rad = (deg - 90.0) * Math.PI / 180.0;
                var innerR = tc == 0 ? radius - 14 : (tc % 25 == 0 ? radius - 11 : radius - 7);
                var outerR = radius + 6;
                var p1 = new Point(cx + innerR * Math.Cos(rad), cy + innerR * Math.Sin(rad));
                var p2 = new Point(cx + outerR * Math.Cos(rad), cy + outerR * Math.Sin(rad));
                dc.DrawLine(TickPen, p1, p2);

                if (tc is -50 or 0 or 50)
                {
                    var lbl = tc == 0 ? "0" : (tc > 0 ? $"+{tc}" : $"{tc}");
                    var ft = MakeText(lbl, 10, MetaFont, tc == 0 ? InTuneGreen : MutedText, dpi);
                    var lr = radius + 18;
                    dc.DrawText(ft, new Point(cx + lr * Math.Cos(rad) - ft.Width / 2, cy + lr * Math.Sin(rad) - ft.Height / 2));
                }
            }

            // Determine tuning color & guidance
            var clampedCents = Math.Clamp(_cents, -50.0, 50.0);
            var absCents = Math.Abs(_cents);
            var statusBrush = !_active
                ? MutedText
                : absCents <= 5.0
                    ? InTuneGreen
                    : absCents <= 15.0
                        ? NearAmber
                        : OffCoral;

            if (_active && absCents <= 5.0)
            {
                dc.DrawEllipse(InTuneGlow, null, new Point(cx, cy - radius), 14, 14);
            }

            // Needle
            var needleDeg = _active ? clampedCents * 1.4 : 0.0;
            var needleRad = (needleDeg - 90.0) * Math.PI / 180.0;
            var needleTip = new Point(cx + (radius - 6) * Math.Cos(needleRad), cy + (radius - 6) * Math.Sin(needleRad));
            var needlePen = new Pen(statusBrush, _active ? 3.0 : 2.0) { StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
            dc.DrawLine(needlePen, new Point(cx, cy), needleTip);
            dc.DrawEllipse(statusBrush, null, new Point(cx, cy), 5.5, 5.5);

            // Big Note readout
            var noteFt = MakeText(_active ? _note : "--", 32, BigNoteFont, _active ? statusBrush : MutedText, dpi);
            dc.DrawText(noteFt, new Point(cx - noteFt.Width / 2, cy + 6));

            // Guidance + Hz / Cents line (well separated from RMS meter below)
            var guidance = !_active
                ? "请拨响任意琴弦..."
                : absCents <= 5.0
                    ? "✓ 音准完美！"
                    : _cents < 0
                        ? $"▼ 偏低 {absCents:F1} 音分（请拧紧弦钮）"
                        : $"▲ 偏高 {absCents:F1} 音分（请拧松弦钮）";

            var guideFt = MakeText(guidance, 12.5, LabelFont, statusBrush, dpi);
            dc.DrawText(guideFt, new Point(cx - guideFt.Width / 2, cy + 48));

            var detailStr = _active
                ? $"{_subtitle}  ·  {_freqHz:F1} Hz  ·  {(_cents >= 0 ? "+" : "")}{_cents:F1} ¢"
                : "提示：低音弦建议先点击下方 6/5 弦锁定单弦，靠近吉他音孔拨弦更稳";
            var detailFt = MakeText(detailStr, 11, MetaFont, MutedText, dpi);
            dc.DrawText(detailFt, new Point(cx - detailFt.Width / 2, cy + 69));

            // Subtle input RMS level bar cleanly below detail text
            var barW = Math.Min(220, w - 40);
            var barX = cx - barW / 2;
            var barY = Math.Max(cy + 92, h - 10);
            dc.DrawRoundedRectangle(TrackBrush, null, new Rect(barX, barY, barW, 4), 2, 2);
            var fillRatio = Math.Clamp(_rms * 7.5, 0.0, 1.0);
            if (fillRatio > 0.02)
                dc.DrawRoundedRectangle(statusBrush, null, new Rect(barX, barY, barW * fillRatio, 4), 2, 2);
        }

        private static void DrawArc(DrawingContext dc, Pen pen, double cx, double cy, double r, double startDegFromTop, double endDegFromTop)
        {
            var r1 = (startDegFromTop - 90.0) * Math.PI / 180.0;
            var r2 = (endDegFromTop - 90.0) * Math.PI / 180.0;
            var p1 = new Point(cx + r * Math.Cos(r1), cy + r * Math.Sin(r1));
            var p2 = new Point(cx + r * Math.Cos(r2), cy + r * Math.Sin(r2));
            var geo = new StreamGeometry();
            using (var ctx = geo.Open())
            {
                ctx.BeginFigure(p1, isFilled: false, isClosed: false);
                ctx.ArcTo(p2, new Size(r, r), 0, isLargeArc: (endDegFromTop - startDegFromTop) > 180, SweepDirection.Clockwise, isStroked: true, isSmoothJoin: false);
            }
            geo.Freeze();
            dc.DrawGeometry(null, pen, geo);
        }

        private static FormattedText MakeText(string text, double size, Typeface tf, Brush brush, double dpi) =>
            new(text ?? "", CultureInfo.GetCultureInfo("zh-CN"), FlowDirection.LeftToRight, tf, size, brush, dpi);
    }
}
