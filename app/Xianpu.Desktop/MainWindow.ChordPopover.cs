using Microsoft.Win32;
using System.Globalization;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace Xianpu.Desktop;

public partial class MainWindow
{
    private void RefreshQuickChordBar()
    {
        if (QuickChordPanel is null) return;
        QuickChordPanel.Children.Clear();

        var key = string.IsNullOrWhiteSpace(_selectedSong?.SelectedKey)
            ? (string.IsNullOrWhiteSpace(_selectedSong?.OriginalKey) ? "C" : _selectedSong!.OriginalKey)
            : _selectedSong!.SelectedKey;

        PaletteKeyLabel.Text = $"{key} 调常用和弦：";
        var chords = ChordCatalog.GetCommonChordsForKey(key);
        var activeBrush = ScoreSurface?.ActiveChordBrush;

        foreach (var chordName in chords)
        {
            var isSelected = ScoreSurface?.ContinuousPaintMode == true &&
                             string.Equals(activeBrush, chordName, StringComparison.OrdinalIgnoreCase);
            var isCustom = ChordCatalog.IsCustomChordInKey(key, chordName);

            var btn = new Button
            {
                Content = chordName,
                Tag = chordName,
                Style = (Style)FindResource("ChordChipButton"),
                ToolTip = ScoreSurface?.ContinuousPaintMode == true
                    ? $"选中 {chordName} 后，可连续点击歌词字位放置（右键可自定义指法）"
                    : $"将 {chordName} 填入当前光标字位（右键可自定义指法{(isCustom ? "或移除" : "")}）"
            };
            if (isSelected)
            {
                btn.Background = new SolidColorBrush(Color.FromRgb(47, 107, 72));
                btn.Foreground = Brushes.White;
                btn.BorderBrush = new SolidColorBrush(Color.FromRgb(47, 107, 72));
            }

            var menu = new ContextMenu();
            var editShapeItem = new MenuItem { Header = $"自定义「{chordName}」左手按法..." };
            editShapeItem.Click += (_, _) => EditCustomChordShape(key, chordName);
            menu.Items.Add(editShapeItem);
            if (isCustom)
            {
                var removeItem = new MenuItem { Header = $"从 {ChordCatalog.NormalizeKeyBucket(key)} 调移除「{chordName}」" };
                removeItem.Click += (_, _) => RemoveCustomChordFromKey(key, chordName);
                menu.Items.Add(removeItem);
            }
            btn.ContextMenu = menu;

            btn.Click += QuickChordChip_Click;
            QuickChordPanel.Children.Add(btn);
        }

        var addBtn = new Button
        {
            Content = "+ 加和弦",
            Style = (Style)FindResource("ChordChipButton"),
            Background = new SolidColorBrush(Color.FromRgb(234, 243, 237)),
            Foreground = new SolidColorBrush(Color.FromRgb(36, 85, 56)),
            BorderBrush = new SolidColorBrush(Color.FromRgb(148, 191, 164)),
            ToolTip = $"在 {ChordCatalog.NormalizeKeyBucket(key)} 调下新增左手和弦（支持自定义名称与指法图）"
        };
        addBtn.Click += (_, _) => AddCustomChordForKey(key);
        QuickChordPanel.Children.Add(addBtn);
    }

    private void AddCustomChordForKey(string key, ChordAnchor? applyToPopoverAnchor = null)
    {
        var result = CustomChordDialog.Show(this, key, KeyNames);
        if (!result.Saved || string.IsNullOrWhiteSpace(result.ChordName))
            return;

        ApplyCustomChordResult(result);

        if (applyToPopoverAnchor is { } anchor)
        {
            ScoreSurface.SetChordAt(anchor, result.ChordName);
            ChordPopover.IsOpen = false;
            SetStatus($"已在 {result.TargetKey} 调新增左手和弦「{result.ChordName}」并填入当前字位。");
            ScoreSurface.Focus();
        }
        else
        {
            SetStatus($"已在 {result.TargetKey} 调新增左手和弦「{result.ChordName}」。");
        }
    }

    private void EditCustomChordShape(string key, string chordName)
    {
        var result = CustomChordDialog.Show(this, key, KeyNames, chordName, lockChordName: true);
        if (!result.Saved || string.IsNullOrWhiteSpace(result.ChordName))
            return;

        ApplyCustomChordResult(result, addToKeyPalette: false);
        SetStatus($"已更新和弦「{result.ChordName}」的左手按法。");
    }

    private void ApplyCustomChordResult(CustomChordDialogResult result, bool addToKeyPalette = true)
    {
        if (addToKeyPalette)
        {
            var bucket = ChordCatalog.NormalizeKeyBucket(result.TargetKey);
            if (!_library.CustomChordsByKey.TryGetValue(bucket, out var list))
            {
                list = [];
                _library.CustomChordsByKey[bucket] = list;
            }
            if (!list.Contains(result.ChordName, StringComparer.OrdinalIgnoreCase))
                list.Add(result.ChordName);
        }

        if (result.CustomShape is not null)
        {
            _library.CustomChordShapes.RemoveAll(s => string.Equals(s.Name, result.ChordName, StringComparison.OrdinalIgnoreCase));
            _library.CustomChordShapes.Add(result.CustomShape);

            // Sync existing matching chords in the current song that still use default/old-custom ShapeId
            if (_selectedSong is not null)
            {
                var customId = $"custom-{result.ChordName}";
                var defaultBuiltIn = ChordCatalog.GetCandidates(result.ChordName, 8)
                    .FirstOrDefault(s => !string.Equals(s.Type, "custom", StringComparison.OrdinalIgnoreCase));
                foreach (var line in _selectedSong.Lines)
                {
                    foreach (var cp in line.Chords)
                    {
                        if (!string.Equals(ChordCatalog.NormalizeChordName(cp.Name), result.ChordName, StringComparison.OrdinalIgnoreCase))
                            continue;
                        if (string.IsNullOrWhiteSpace(cp.ShapeId)
                            || cp.ShapeId.StartsWith("custom-", StringComparison.OrdinalIgnoreCase)
                            || string.Equals(cp.ShapeId, result.ChordName, StringComparison.OrdinalIgnoreCase)
                            || (defaultBuiltIn is not null && string.Equals(cp.ShapeId, defaultBuiltIn.Id, StringComparison.OrdinalIgnoreCase)))
                        {
                            cp.ShapeId = customId;
                        }
                    }
                }
            }
        }

        ChordCatalog.LoadCustomData(_library.CustomChordsByKey, _library.CustomChordShapes);
        SaveLibraryQuietly();
        RefreshQuickChordBar();
        ScoreSurface.Rebuild();
    }

    private void RemoveCustomChordFromKey(string key, string chordName)
    {
        var bucket = ChordCatalog.NormalizeKeyBucket(key);
        if (_library.CustomChordsByKey.TryGetValue(bucket, out var list))
        {
            list.RemoveAll(c => string.Equals(c, chordName, StringComparison.OrdinalIgnoreCase));
            if (list.Count == 0)
                _library.CustomChordsByKey.Remove(bucket);
        }

        ChordCatalog.LoadCustomData(_library.CustomChordsByKey, _library.CustomChordShapes);
        SaveLibraryQuietly();
        RefreshQuickChordBar();
        SetStatus($"已从 {bucket} 调移除自定义和弦「{chordName}」。");
    }

    private void QuickChordChip_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { Tag: string chordName } || _selectedSong is null) return;

        CommitInlineLyricEdit(refocusSurface: false);
        if (LyricEditModeToggle?.IsChecked == true)
            LyricEditModeToggle.IsChecked = false;

        if (ScoreSurface.ContinuousPaintMode)
        {
            if (string.Equals(ScoreSurface.ActiveChordBrush, chordName, StringComparison.OrdinalIgnoreCase))
            {
                ScoreSurface.ActiveChordBrush = null;
                SetStatus("已取消连点画笔。");
            }
            else
            {
                ScoreSurface.ActiveChordBrush = chordName;
                SetStatus($"连点填谱：已选【{chordName}】，直接依次点击歌词上的进唱字位即可放置。");
            }
            RefreshQuickChordBar();
            ScoreSurface.Focus();
            return;
        }

        if (ScoreSurface.Caret is { } caret)
        {
            ScoreSurface.SetChordAt(caret, chordName);
            AuditionChordByName(chordName);
            SetStatus($"已在当前字位填入和弦 {chordName}（可按左右方向键移动到下一进唱字位）。");
            ScoreSurface.Focus();
        }
        else
        {
            ScoreSurface.ActiveChordBrush = chordName;
            AuditionChordByName(chordName);
            SetStatus($"已选和弦【{chordName}】，请点击歌词上的进唱字位放置。");
            ScoreSurface.Focus();
        }
    }

    private void ContinuousPaint_Changed(object sender, RoutedEventArgs e)
    {
        if (ScoreSurface is null) return;
        var enabled = ContinuousPaintToggle.IsChecked == true;
        if (enabled && LyricEditModeToggle?.IsChecked == true)
            LyricEditModeToggle.IsChecked = false;
        ScoreSurface.ContinuousPaintMode = enabled;

        if (!enabled)
        {
            ScoreSurface.ActiveChordBrush = null;
            SetStatus("已关闭连点填谱：点击任意歌词字位可直接输入或点选和弦。");
        }
        else
        {
            var firstChord = ChordCatalog.GetCommonChordsForKey(_selectedSong?.SelectedKey).FirstOrDefault() ?? "C";
            ScoreSurface.ActiveChordBrush ??= firstChord;
            SetStatus($"已开启连点填谱：当前画笔【{ScoreSurface.ActiveChordBrush}】，点击歌词字位可连续放置，点上方和弦按钮可切换。");
        }
        RefreshQuickChordBar();
    }

    private void OnCharacterSlotClicked(ChordAnchor anchor, Rect anchorRect, string? existingChord)
    {
        OpenChordPopover(anchor, anchorRect, existingChord ?? "", selectAll: true);
    }

    private void OnQuickTypeStarted(ChordAnchor anchor, Rect anchorRect, string initialText)
    {
        OpenChordPopover(anchor, anchorRect, initialText, selectAll: false);
    }

    private void OpenChordPopover(ChordAnchor anchor, Rect anchorRect, string initialText, bool selectAll)
    {
        if (_selectedSong is null || anchor.LineIndex < 0 || anchor.LineIndex >= _selectedSong.Lines.Count)
            return;

        PopulatePopoverContent(anchor, initialText, selectAll);

        ChordPopover.PlacementRectangle = new Rect(
            anchorRect.X,
            anchorRect.Y,
            Math.Max(22, anchorRect.Width),
            Math.Max(28, anchorRect.Height));
        ChordPopover.IsOpen = true;
    }

    private void PopulatePopoverContent(ChordAnchor anchor, string initialText, bool selectAll)
    {
        if (_selectedSong is null || anchor.LineIndex < 0 || anchor.LineIndex >= _selectedSong.Lines.Count)
            return;

        _popoverAnchor = anchor;
        var currentChord = ScoreSurface.GetChordAt(anchor);
        _popoverInitialChord = currentChord ?? "";

        _syncingPopoverPosition = true;
        try
        {
            PosOnCharRadio.IsChecked = !anchor.BeforeChar;
            PosBeforeCharRadio.IsChecked = anchor.BeforeChar;
        }
        finally
        {
            _syncingPopoverPosition = false;
        }

        var lineText = _selectedSong.Lines[anchor.LineIndex].Text;
        var charLabel = GetCharacterLabelAt(lineText, anchor.Position);
        PopoverTargetLabel.Text = anchor.BeforeChar
            ? $"进唱字位：「{charLabel}」字前"
            : $"进唱字位：「{charLabel}」上方";

        DeleteInlineChordButton.Visibility = !string.IsNullOrWhiteSpace(currentChord)
            ? Visibility.Visible
            : Visibility.Collapsed;

        BuildPopoverCharStrip(anchor);

        PopoverChordWrap.Children.Clear();
        var key = string.IsNullOrWhiteSpace(_selectedSong.SelectedKey)
            ? (string.IsNullOrWhiteSpace(_selectedSong.OriginalKey) ? "C" : _selectedSong.OriginalKey)
            : _selectedSong.SelectedKey;

        foreach (var chord in ChordCatalog.GetCommonChordsForKey(key))
        {
            var isCurrent = string.Equals(currentChord, chord, StringComparison.OrdinalIgnoreCase);
            var chip = new Button
            {
                Content = chord,
                Tag = chord,
                Padding = new Thickness(8, 3, 8, 3),
                Margin = new Thickness(0, 0, 4, 4),
                FontSize = 12,
                FontWeight = FontWeights.Bold,
                Background = isCurrent ? new SolidColorBrush(Color.FromRgb(47, 107, 72)) : new SolidColorBrush(Color.FromRgb(248, 250, 252)),
                Foreground = isCurrent ? Brushes.White : new SolidColorBrush(Color.FromRgb(36, 85, 56)),
                BorderBrush = isCurrent ? new SolidColorBrush(Color.FromRgb(47, 107, 72)) : new SolidColorBrush(Color.FromRgb(203, 213, 225))
            };
            chip.Click += PopoverChordChip_Click;
            PopoverChordWrap.Children.Add(chip);
        }

        var addPopoverChordBtn = new Button
        {
            Content = "+ 加和弦",
            Padding = new Thickness(8, 3, 8, 3),
            Margin = new Thickness(0, 0, 4, 4),
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Background = new SolidColorBrush(Color.FromRgb(234, 243, 237)),
            Foreground = new SolidColorBrush(Color.FromRgb(36, 85, 56)),
            BorderBrush = new SolidColorBrush(Color.FromRgb(148, 191, 164)),
            ToolTip = $"在 {ChordCatalog.NormalizeKeyBucket(key)} 调下新增左手和弦并填入"
        };
        addPopoverChordBtn.Click += (_, _) => AddCustomChordForKey(key, _popoverAnchor ?? anchor);
        PopoverChordWrap.Children.Add(addPopoverChordBtn);

        InlineChordBox.Text = initialText;
        Dispatcher.BeginInvoke(DispatcherPriority.Input, () =>
        {
            InlineChordBox.Focus();
            Keyboard.Focus(InlineChordBox);
            if (selectAll)
                InlineChordBox.SelectAll();
            else
                InlineChordBox.CaretIndex = InlineChordBox.Text.Length;
        });
    }

    private void PopoverPosition_Changed(object sender, RoutedEventArgs e)
    {
        if (_syncingPopoverPosition || _selectedSong is null) return;
        var beforeChar = PosBeforeCharRadio.IsChecked == true;
        if (_popoverAnchor is not { } oldAnchor || oldAnchor.BeforeChar == beforeChar)
            return;

        var newAnchor = oldAnchor with { BeforeChar = beforeChar };
        _popoverAnchor = newAnchor;

        var existingAtOld = ScoreSurface.GetChordAt(oldAnchor);
        var typed = InlineChordBox.Text.Trim();
        var chordToPlace = !string.IsNullOrWhiteSpace(typed)
            ? ChordCatalog.NormalizeChordName(typed)
            : existingAtOld;

        if (!string.IsNullOrWhiteSpace(chordToPlace))
        {
            ScoreSurface.SetChordPlacement(oldAnchor, newAnchor, chordToPlace);
            _popoverInitialChord = chordToPlace;
            DeleteInlineChordButton.Visibility = Visibility.Visible;
        }
        else
        {
            var existingAtNew = ScoreSurface.GetChordAt(newAnchor);
            _popoverInitialChord = existingAtNew ?? "";
            if (!string.IsNullOrWhiteSpace(existingAtNew))
                InlineChordBox.Text = existingAtNew;
            DeleteInlineChordButton.Visibility = !string.IsNullOrWhiteSpace(existingAtNew)
                ? Visibility.Visible
                : Visibility.Collapsed;
        }

        ScoreSurface.SelectAnchor(newAnchor);

        var lineText = newAnchor.LineIndex >= 0 && newAnchor.LineIndex < _selectedSong.Lines.Count
            ? _selectedSong.Lines[newAnchor.LineIndex].Text
            : "";
        var charLabel = GetCharacterLabelAt(lineText, newAnchor.Position);
        PopoverTargetLabel.Text = newAnchor.BeforeChar
            ? $"进唱字位：「{charLabel}」字前"
            : $"进唱字位：「{charLabel}」上方";

        BuildPopoverCharStrip(newAnchor);
    }

    private void BuildPopoverCharStrip(ChordAnchor activeAnchor)
    {
        PopoverCharStrip.Children.Clear();
        if (_selectedSong is null || activeAnchor.LineIndex < 0 || activeAnchor.LineIndex >= _selectedSong.Lines.Count)
            return;

        var line = _selectedSong.Lines[activeAnchor.LineIndex];
        var elements = new List<(int Start, string Text)>();
        var enumerator = StringInfo.GetTextElementEnumerator(line.Text);
        while (enumerator.MoveNext())
        {
            elements.Add((enumerator.ElementIndex, enumerator.GetTextElement()));
        }

        if (line.Chords.Any(c => c.Position >= line.Text.Length) || activeAnchor.Position >= line.Text.Length)
        {
            elements.Add((line.Text.Length, "尾"));
        }

        var chordsByPos = line.Chords
            .GroupBy(c => c.Position)
            .ToDictionary(g => g.Key, g => g.ToList());

        Button? activeButton = null;
        foreach (var (start, text) in elements)
        {
            chordsByPos.TryGetValue(start, out var chordsAtPos);
            var hasChord = chordsAtPos is { Count: > 0 };
            var chordDisplay = hasChord
                ? string.Join(" ", chordsAtPos!.Select(c => c.BeforeChar ? $"↗{c.Name}" : c.Name))
                : "·";
            var isActive = start == activeAnchor.Position;

            var stack = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center };
            stack.Children.Add(new TextBlock
            {
                Text = chordDisplay,
                FontSize = 11,
                FontWeight = hasChord ? FontWeights.Bold : FontWeights.Normal,
                Foreground = hasChord
                    ? new SolidColorBrush(Color.FromRgb(47, 107, 72))
                    : new SolidColorBrush(Color.FromRgb(203, 213, 225)),
                HorizontalAlignment = HorizontalAlignment.Center
            });
            stack.Children.Add(new TextBlock
            {
                Text = string.IsNullOrWhiteSpace(text) ? "␣" : text,
                FontSize = 13,
                FontWeight = (isActive || hasChord) ? FontWeights.Bold : FontWeights.Normal,
                Foreground = isActive
                    ? new SolidColorBrush(Color.FromRgb(15, 23, 42))
                    : (hasChord ? new SolidColorBrush(Color.FromRgb(30, 41, 59)) : new SolidColorBrush(Color.FromRgb(71, 85, 105))),
                HorizontalAlignment = HorizontalAlignment.Center
            });

            var cell = new Button
            {
                Content = stack,
                Margin = new Thickness(0, 0, 3, 0),
                Padding = new Thickness(5, 3, 5, 3),
                MinWidth = 28,
                Cursor = Cursors.Hand,
                Background = isActive
                    ? new SolidColorBrush(Color.FromRgb(234, 243, 237))
                    : (hasChord ? new SolidColorBrush(Color.FromRgb(248, 250, 252)) : Brushes.White),
                BorderBrush = isActive
                    ? new SolidColorBrush(Color.FromRgb(47, 107, 72))
                    : (hasChord ? new SolidColorBrush(Color.FromRgb(148, 191, 164)) : new SolidColorBrush(Color.FromRgb(226, 232, 240))),
                BorderThickness = isActive ? new Thickness(1.5) : new Thickness(1),
                ToolTip = hasChord ? $"字位「{text}」当前和弦：{chordDisplay}（点击切换）" : $"点击切换到字位「{text}」"
            };

            var targetBeforeChar = chordsAtPos is { Count: > 0 }
                ? (chordsAtPos.Any(c => c.BeforeChar == activeAnchor.BeforeChar)
                    ? activeAnchor.BeforeChar
                    : chordsAtPos[0].BeforeChar)
                : false;
            var targetAnchor = new ChordAnchor(activeAnchor.LineIndex, start, targetBeforeChar);
            cell.Click += (_, _) =>
            {
                ScoreSurface.SelectAnchor(targetAnchor);
                var nextChord = ScoreSurface.GetChordAt(targetAnchor) ?? "";
                PopulatePopoverContent(targetAnchor, nextChord, selectAll: true);
            };

            PopoverCharStrip.Children.Add(cell);
            if (isActive)
                activeButton = cell;
        }

        if (activeButton is not null)
        {
            Dispatcher.BeginInvoke(DispatcherPriority.Loaded, () => activeButton.BringIntoView());
        }
    }

    private static string GetCharacterLabelAt(string text, int position)
    {
        if (string.IsNullOrEmpty(text) || position >= text.Length)
            return "句尾";
        if (position < 0)
            position = 0;
        var info = StringInfo.GetNextTextElement(text, position);
        return string.IsNullOrWhiteSpace(info) ? "空格" : info;
    }

    private void PopoverChordChip_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { Tag: string chordName } || _popoverAnchor is not { } anchor)
            return;

        ScoreSurface.SetChordAt(anchor, chordName);
        AuditionChordByName(chordName);
        ChordPopover.IsOpen = false;
        SetStatus($"已填入和弦 {chordName}。");
        ScoreSurface.Focus();
    }

    private void AuditionPopoverChord_Click(object sender, RoutedEventArgs e)
    {
        var raw = InlineChordBox.Text.Trim();
        var target = !string.IsNullOrWhiteSpace(raw) ? raw : _popoverInitialChord;
        if (string.IsNullOrWhiteSpace(target))
        {
            SetStatus("请先输入或点选一个和弦名称再试听。");
            InlineChordBox.Focus();
            return;
        }
        AuditionChordByName(target);
        InlineChordBox.Focus();
    }

    private void CommitInlineChord_Click(object sender, RoutedEventArgs e)
    {
        CommitInlineChordAndClose();
    }

    private void DeleteInlineChord_Click(object sender, RoutedEventArgs e)
    {
        if (_popoverAnchor is { } anchor)
        {
            ScoreSurface.SetChordAt(anchor, null);
            SetStatus("已删除该字位上的和弦。");
        }
        ChordPopover.IsOpen = false;
        ScoreSurface.Focus();
    }

    private void CommitInlineChordAndClose()
    {
        if (_popoverAnchor is { } anchor)
        {
            var raw = InlineChordBox.Text.Trim();
            if (string.IsNullOrWhiteSpace(raw))
            {
                if (!string.IsNullOrWhiteSpace(_popoverInitialChord))
                {
                    ScoreSurface.SetChordAt(anchor, null);
                    SetStatus("已清除该字位上的和弦。");
                }
            }
            else
            {
                var normalized = ChordCatalog.NormalizeChordName(raw);
                ScoreSurface.SetChordAt(anchor, normalized);
                if (!string.Equals(normalized, _popoverInitialChord, StringComparison.OrdinalIgnoreCase))
                    AuditionChordByName(normalized);
                SetStatus($"已在进唱字位填入和弦 {normalized}。");
            }
        }
        ChordPopover.IsOpen = false;
        ScoreSurface.Focus();
    }

    private void InlineChordBox_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.F2 && Keyboard.Modifiers == ModifierKeys.None)
        {
            if (TriggerInlineLyricEditForCurrentSelection())
                e.Handled = true;
            return;
        }

        if (e.Key == Key.F5 && Keyboard.Modifiers == ModifierKeys.None)
        {
            ChordPopover.IsOpen = false;
            _vm.TogglePracticeModeCommand.Execute(null);
            e.Handled = true;
            return;
        }

        if (e.Key == Key.Enter)
        {
            CommitInlineChordAndClose();
            e.Handled = true;
        }
        else if (e.Key == Key.Escape)
        {
            ChordPopover.IsOpen = false;
            ScoreSurface.Focus();
            e.Handled = true;
        }
        else if (e.Key == Key.Tab)
        {
            if (_popoverAnchor is { } anchor)
            {
                var raw = InlineChordBox.Text.Trim();
                if (!string.IsNullOrWhiteSpace(raw))
                {
                    var normalized = ChordCatalog.NormalizeChordName(raw);
                    ScoreSurface.SetChordAt(anchor, normalized);
                    if (!string.Equals(normalized, _popoverInitialChord, StringComparison.OrdinalIgnoreCase))
                        AuditionChordByName(normalized);
                }
                else if (!string.IsNullOrWhiteSpace(_popoverInitialChord))
                {
                    ScoreSurface.SetChordAt(anchor, null);
                }
            }

            var shift = (Keyboard.Modifiers & ModifierKeys.Shift) == ModifierKeys.Shift;
            if (ScoreSurface.MoveCaret(shift ? -1 : 1, 0, skipWhitespace: true) && ScoreSurface.Caret is { } nextCaret)
            {
                var nextChord = ScoreSurface.GetChordAt(nextCaret) ?? "";
                OpenChordPopover(nextCaret, ScoreSurface.GetAnchorRect(nextCaret), nextChord, selectAll: true);
            }
            else
            {
                ChordPopover.IsOpen = false;
                ScoreSurface.Focus();
            }
            e.Handled = true;
        }
    }

    private void ChordPopover_Closed(object sender, EventArgs e)
    {
        _popoverAnchor = null;
    }

    private void OpenChordVoicingPicker(int lineIndex, int chordIndex)
    {
        if (_selectedSong is null || lineIndex < 0 || lineIndex >= _selectedSong.Lines.Count)
            return;
        var line = _selectedSong.Lines[lineIndex];
        if (chordIndex < 0 || chordIndex >= line.Chords.Count)
            return;

        var targetChord = line.Chords[chordIndex];
        var orderedLine = line.Chords
            .Select((c, idx) => (Chord: c, Index: idx))
            .OrderBy(x => x.Chord.Position)
            .ThenBy(x => x.Chord.BeforeChar ? 0 : 1)
            .ToList();
        var posInLine = orderedLine.FindIndex(x => x.Index == chordIndex);

        ChordShape? prevShape = null;
        if (posInLine > 0)
        {
            var prev = orderedLine[posInLine - 1].Chord;
            prevShape = ChordCatalog.ByShapeId(prev.ShapeId) ?? ChordCatalog.ByName(prev.Name);
        }
        else if (lineIndex > 0)
        {
            var prevLine = _selectedSong.Lines[lineIndex - 1];
            var prev = prevLine.Chords.OrderBy(c => c.Position).LastOrDefault();
            if (prev is not null)
                prevShape = ChordCatalog.ByShapeId(prev.ShapeId) ?? ChordCatalog.ByName(prev.Name);
        }

        ChordShape? nextShape = null;
        if (posInLine >= 0 && posInLine + 1 < orderedLine.Count)
        {
            var next = orderedLine[posInLine + 1].Chord;
            nextShape = ChordCatalog.ByShapeId(next.ShapeId) ?? ChordCatalog.ByName(next.Name);
        }
        else if (lineIndex + 1 < _selectedSong.Lines.Count)
        {
            var nextLine = _selectedSong.Lines[lineIndex + 1];
            var next = nextLine.Chords.OrderBy(c => c.Position).FirstOrDefault();
            if (next is not null)
                nextShape = ChordCatalog.ByShapeId(next.ShapeId) ?? ChordCatalog.ByName(next.Name);
        }

        var normalizedTarget = ChordCatalog.NormalizeChordName(targetChord.Name);
        var occurrenceCount = _selectedSong.Lines
            .SelectMany(l => l.Chords)
            .Count(c => string.Equals(ChordCatalog.NormalizeChordName(c.Name), normalizedTarget, StringComparison.OrdinalIgnoreCase));

        var picked = ChordVoicingPickerDialog.Show(
            this,
            targetChord.Name,
            targetChord.ShapeId,
            prevShape,
            nextShape,
            AuditionChordShape,
            occurrenceCount: occurrenceCount,
            defaultApplyToAll: true);

        if (picked is null)
            return;

        var changed = 0;
        if (picked.ApplyToAllOccurrences)
        {
            foreach (var l in _selectedSong.Lines)
            {
                foreach (var c in l.Chords)
                {
                    if (string.Equals(ChordCatalog.NormalizeChordName(c.Name), normalizedTarget, StringComparison.OrdinalIgnoreCase))
                    {
                        c.ShapeId = picked.SelectedShape.Id;
                        changed++;
                    }
                }
            }
        }
        else
        {
            targetChord.ShapeId = picked.SelectedShape.Id;
            changed = 1;
        }

        ScoreSurface.Rebuild();
        UpdateActionStates();
        RecordUndoSnapshotIfChanged();
        SaveLibraryQuietly();
        AuditionChordShape(picked.SelectedShape);
        SetStatus(picked.ApplyToAllOccurrences
            ? $"已将全曲 {changed} 处「{targetChord.Name}」切换至「{picked.SelectedShape.Label}」。"
            : $"已将「{targetChord.Name}」切换至「{picked.SelectedShape.Label}」。");
    }

    private void OpenChordGuideVoicingPicker(ChordShape guideShape)
    {
        if (_selectedSong is null)
            return;

        var normalizedTarget = ChordCatalog.NormalizeChordName(guideShape.Name);
        var matchingChords = _selectedSong.Lines
            .SelectMany(l => l.Chords)
            .Where(c => string.Equals(ChordCatalog.NormalizeChordName(c.Name), normalizedTarget, StringComparison.OrdinalIgnoreCase))
            .ToList();

        var picked = ChordVoicingPickerDialog.Show(
            this,
            guideShape.Name,
            guideShape.Id,
            prevNeighbor: null,
            nextNeighbor: null,
            AuditionChordShape,
            occurrenceCount: matchingChords.Count,
            defaultApplyToAll: true);

        if (picked is null)
            return;

        var changed = 0;
        foreach (var c in matchingChords)
        {
            if (picked.ApplyToAllOccurrences || string.Equals(c.ShapeId, guideShape.Id, StringComparison.OrdinalIgnoreCase))
            {
                c.ShapeId = picked.SelectedShape.Id;
                changed++;
            }
        }

        if (changed == 0 && matchingChords.Count > 0)
        {
            foreach (var c in matchingChords)
            {
                c.ShapeId = picked.SelectedShape.Id;
                changed++;
            }
        }

        ScoreSurface.Rebuild();
        UpdateActionStates();
        RecordUndoSnapshotIfChanged();
        SaveLibraryQuietly();
        AuditionChordShape(picked.SelectedShape);
        SetStatus($"已将全曲 {changed} 处「{guideShape.Name}」把位更新为「{picked.SelectedShape.Label}」。");
    }

    private void BatchReplaceChordInSong(string sourceChordName)
    {
        if (_selectedSong is null || string.IsNullOrWhiteSpace(sourceChordName))
            return;

        var normalizedSource = ChordCatalog.NormalizeChordName(sourceChordName);
        var matching = _selectedSong.Lines
            .SelectMany(l => l.Chords)
            .Where(c => string.Equals(ChordCatalog.NormalizeChordName(c.Name), normalizedSource, StringComparison.OrdinalIgnoreCase))
            .ToList();

        if (matching.Count == 0)
            return;

        var input = PromptSingleLine(
            "批量替换全曲和弦",
            $"将全曲全部 {matching.Count} 处「{normalizedSource}」统一替换为（例如 F#7、G#m7）：",
            normalizedSource);

        if (string.IsNullOrWhiteSpace(input))
            return;

        var normalizedTarget = ChordCatalog.NormalizeChordName(input);
        if (string.IsNullOrWhiteSpace(normalizedTarget) ||
            string.Equals(normalizedTarget, normalizedSource, StringComparison.OrdinalIgnoreCase))
            return;

        var targetShape = ChordCatalog.ByName(normalizedTarget);
        var targetShapeId = targetShape?.Id ?? "";
        foreach (var chord in matching)
        {
            chord.Name = normalizedTarget;
            chord.ShapeId = targetShapeId;
        }

        ScoreSurface.Rebuild();
        UpdateActionStates();
        RecordUndoSnapshotIfChanged();
        SaveLibraryQuietly();
        if (targetShape is not null)
            AuditionChordShape(targetShape);
        SetStatus($"已将全曲 {matching.Count} 处「{normalizedSource}」批量替换为「{normalizedTarget}」（可 Ctrl+Z 撤销）。");
    }

    private void NewSong_Click(object sender, RoutedEventArgs e)
    {
        var activeFilter = _vm.SelectedCategoryFilter;
        var initialCategory = !string.IsNullOrWhiteSpace(activeFilter) &&
                              !string.Equals(activeFilter, AllCategoriesLabel, StringComparison.Ordinal) &&
                              !string.Equals(activeFilter, "未分类", StringComparison.Ordinal)
            ? activeFilter.Trim()
            : LibraryData.CategoryVocal;

        var song = new SongModel
        {
            Title = "未命名歌曲",
            OriginalKey = "C",
            SelectedKey = "C",
            Capo = "",
            Category = initialCategory,
            ColumnMode = 0
        };
        SelectSong(song);
        RefreshCategoryOptions();
        RefreshLibraryList();
        TitleBox.Focus();
        TitleBox.SelectAll();
        SetStatus($"已创建空白曲谱（归入「{initialCategory}」分类）：可点「导入 LRC」或「编辑歌词」铺开歌词。");
    }

    private void ImportLrc_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new OpenFileDialog
        {
            Filter = "LRC 歌词与文本 (*.lrc;*.txt)|*.lrc;*.txt|所有文件 (*.*)|*.*",
            Title = "导入 LRC 歌词文件"
        };
        if (dialog.ShowDialog(this) != true) return;
        ImportLrcFile(dialog.FileName);
    }

    private void AiImport_Click(object sender, RoutedEventArgs e)
    {
        OpenAiImportDialog(AiImportMode.Vocal, null);
    }

    private void OpenAiImportDialog(AiImportMode initialMode, ElectricSoloFretboardContext? soloContext)
    {
        var currentSongSource = _selectedSong is not null
            ? AiScoreImporter.ExtractCurrentSongSoloSource(_selectedSong)
            : null;
        var result = AiImportDialog.Show(this, hasCurrentSong: _selectedSong is not null, initialMode, soloContext, currentSongSource);
        if (result is not { Accepted: true, Parsed: { } parsed })
            return;

        var mergedPhrases = result.CompactVocalPhrases
            ? global::Xianpu.Desktop.ScoreSurface.CompactImportedVocalPhrases(parsed, result.AppendToCurrent ? _selectedSong?.ColumnMode : null)
            : 0;
        if (mergedPhrases > 0)
            parsed = parsed with { LineCount = parsed.Song.Lines.Count };

        if (_vm.IsTheoryMode)
        {
            _vm.IsTheoryMode = false;
            _vm.IsPracticeMode = false;
        }

        var auditNotes = new List<string>();
        if (mergedPhrases > 0)
            auditNotes.Add($"已合并 {mergedPhrases} 处相邻短句");
        if (parsed.CompactedLineCount > 0)
            auditNotes.Add($"已清理 {parsed.CompactedLineCount} 句歌词的冗余空格");
        if (parsed.RefingeredCount > 0)
            auditNotes.Add($"已同音重排 {parsed.RefingeredCount} 处大跨把");
        if (parsed.Warnings is { Count: > 0 })
            auditNotes.AddRange(parsed.Warnings);
        var auditSuffix = auditNotes.Count > 0 ? $" | {string.Join("；", auditNotes)}" : "";

        if (result.AppendToCurrent && _selectedSong is not null)
        {
            CommitFields();
            AiScoreImporter.MergeIntoSong(_selectedSong, parsed.Song);
            ScoreSurface.SetSong(_selectedSong);
            UpdatePartArrangeButtonCue();
            RefreshQuickChordBar();
            UpdateViewportScale();
            UpdateActionStates();
            RecordUndoSnapshotIfChanged();
            SaveLibraryQuietly();
            RefreshLibraryList();
            SetStatus($"AI 追加导入成功（+{parsed.LineCount} 句歌词、+{parsed.ChordCount} 个和弦、+{parsed.TabBarCount} 个六线谱小节，支持 Ctrl+Z 撤销）{auditSuffix}");
        }
        else
        {
            SelectSong(parsed.Song);
            RefreshCategoryOptions();
            RefreshLibraryList();
            var catHint = string.IsNullOrWhiteSpace(parsed.Song.Category) ? "" : $" · 已归入「{parsed.Song.Category}」";
            SetStatus($"AI 导入成功：《{parsed.Song.Title}》（{parsed.DetectedKind}{catHint} · {parsed.LineCount} 句歌词、{parsed.ChordCount} 个和弦、{parsed.TabBarCount} 个六线谱小节），点击「保存」可加入本地曲库{auditSuffix}");
        }
    }

    private void ImportLrcFile(string filePath)
    {
        try
        {
            var song = LrcImporter.Import(LrcImporter.ReadFile(filePath), filePath);
            song.Category = LibraryData.CategoryVocal;
            if (string.IsNullOrWhiteSpace(song.SelectedKey) && !string.IsNullOrWhiteSpace(song.OriginalKey))
                song.SelectedKey = song.OriginalKey;
            if (string.IsNullOrWhiteSpace(song.SelectedKey))
                song.SelectedKey = "C";
            SelectSong(song);
            RefreshCategoryOptions();
            RefreshLibraryList();
            var summary = PartAnalyzer.SummarizeCandidates(song);
            if (summary.DuplicateGroups > 0 || summary.StackableGroups > 0)
            {
                SetStatus($"已导入《{song.Title}》（共 {song.Lines.Count} 行，预分 {summary.PartCount} 段，检测到 {summary.DuplicateGroups} 组同词、{summary.StackableGroups} 组可叠行段落，可点「段落编排」一键整理）。");
            }
            else if (summary.PartCount > 1)
            {
                SetStatus($"已导入《{song.Title}》（共 {song.Lines.Count} 行，已自动分为 {summary.PartCount} 段），点击进唱字位即可填入左手和弦。");
            }
            else
            {
                SetStatus($"已导入《{song.Title}》（共 {song.Lines.Count} 行歌词），点击歌词上的进唱字位即可添加左手和弦。");
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            AppDialogs.ShowError(this, "导入歌词失败", ex.Message);
        }
    }

    private void OpenProject_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new OpenFileDialog
        {
            Filter = "弦谱 / 伴奏练琴包 / 曲谱图片 (*.xianpu.json;*.xianpu.zip;*.json;*.png;*.jpg;*.jpeg;*.bmp;*.webp)|*.xianpu.json;*.xianpu.zip;*.json;*.png;*.jpg;*.jpeg;*.bmp;*.webp|弦笺伴奏练琴包 (*.xianpu.zip)|*.xianpu.zip|可编辑弦谱 (*.xianpu.json;*.json)|*.xianpu.json;*.json|所有文件 (*.*)|*.*",
            Title = "导入弦谱文件、伴奏练琴包或曲谱名片卡"
        };
        if (dialog.ShowDialog(this) != true) return;
        if (Services.PracticePackService.SupportsPath(dialog.FileName) ||
            SupportedScoreImageExtensions.Contains(Path.GetExtension(dialog.FileName)))
            LoadFromFilePath(dialog.FileName);
        else
            OpenProjectFile(dialog.FileName);
    }

    private void OpenProjectFile(string filePath)
    {
        try
        {
            var song = LibraryStore.LoadSongProject(filePath);
            song.Id = Guid.NewGuid().ToString("N");
            SelectSong(song);
            SetStatus($"已导入曲谱《{song.Title}》（完整保留歌词、和弦与六线谱），点击「保存」可加入本地曲库。");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException or System.Text.Json.JsonException)
        {
            AppDialogs.ShowError(this, "打开曲谱失败", ex.Message);
        }
    }

    private static readonly HashSet<string> SupportedScoreImageExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".png", ".jpg", ".jpeg", ".bmp", ".gif", ".webp"
    };

    private static readonly HashSet<string> SupportedLyricTextExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".lrc", ".txt", ".md"
    };

    private static readonly HashSet<string> AudioFileExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".mp3", ".wav", ".flac", ".m4a", ".aac", ".wma", ".ogg", ".ncm", ".qmc0", ".qmc3", ".qmcflac", ".kgm"
    };

    private bool LoadFromFilePath(string filePath)
    {
        if (Services.PracticePackService.SupportsPath(filePath))
        {
            _ = ImportPracticePackAsync(filePath);
            return false;
        }

        if (Services.GuitarProImporter.SupportsPath(filePath))
        {
            _ = ImportGuitarProAsync(filePath);
            // The import flow switches workspaces only after the user confirms the track.
            return false;
        }

        if (filePath.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
        {
            OpenProjectFile(filePath);
            return true;
        }

        var ext = Path.GetExtension(filePath);
        if (SupportedScoreImageExtensions.Contains(ext))
        {
            if (Services.ScoreShareCardService.TryDecodeSongFromImageFile(filePath, out var embeddedSong, out var sourceLabel, out _) &&
                embeddedSong is not null)
            {
                ImportDecodedSharedSong(embeddedSong, sourceLabel);
                return true;
            }

            AppDialogs.ShowInfo(
                this,
                "未检测到曲谱数据或二维码",
                "这张图片既不包含弦笺 PNG 隐形数据，也未识别到有效的「弦笺曲谱名片卡」二维码。\n\n你可以点击顶栏「+ 导入 → AI 识谱导入」来识别普通曲谱图片，或让好友发送「曲谱名片卡（免原图）」或「隐形口令」。");
            return false;
        }

        if (SupportedLyricTextExtensions.Contains(ext))
        {
            ImportLrcFile(filePath);
            return true;
        }

        if (AudioFileExtensions.Contains(ext))
        {
            SetStatus("音频文件不能作为歌词谱导入：请进入「扒谱与指板 → 真歌定调台」导入或拖入音频！");
            AppDialogs.ShowInfo(
                this,
                "音频文件请在真歌定调台导入",
                "检测到你拖入的是音频文件。主谱面支持弦笺曲谱、Guitar Pro、曲谱图片和歌词文件。\n\n如需听真歌定调与 A–B 副歌循环，请切到「扒谱与指板 → 真歌定调台」再拖入或点击导入歌曲。");
            return false;
        }

        AppDialogs.ShowError(
            this,
            "不支持的文件格式",
            $"主谱面支持弦笺曲谱、Guitar Pro、曲谱图片和歌词文件。当前文件：{Path.GetFileName(filePath)}。");
        return false;
    }
}
