using Microsoft.Win32;
using System.Diagnostics;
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
    private void Window_PreviewDragOver(object sender, DragEventArgs e)
    {
        if (e.Data.GetDataPresent(DataFormats.FileDrop))
        {
            e.Effects = DragDropEffects.Copy;
            e.Handled = true;
        }
    }

    private void Window_Drop(object sender, DragEventArgs e)
    {
        if (e.Data.GetData(DataFormats.FileDrop) is string[] { Length: > 0 } files && File.Exists(files[0]))
        {
            var loaded = LoadFromFilePath(files[0]);
            if (loaded && (_vm.IsTheoryMode || _vm.IsPracticeMode))
                _vm.EnterEditModeCommand.Execute(null);
            e.Handled = true;
        }
    }

    private async void SaveProject_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is not { } song) return;
        CommitFields();
        var dialog = new SaveFileDialog
        {
            Filter = "可编辑弦谱文件 (*.xianpu.json)|*.xianpu.json|JSON 文件 (*.json)|*.json",
            FileName = SafeFileName(song.Title) + ".xianpu.json",
            DefaultExt = ".json",
            AddExtension = false,
            Title = "导出可编辑曲谱文件"
        };
        if (dialog.ShowDialog(this) != true) return;
        var targetPath = dialog.FileName.EndsWith(".json", StringComparison.OrdinalIgnoreCase)
            ? dialog.FileName
            : dialog.FileName + ".xianpu.json";
        try
        {
            var snapshot = LibraryStore.SerializeSongSnapshot(song);
            var updatedAt = song.UpdatedAt;
            await AppDialogs.RunWorkAsync(this, "正在导出可编辑曲谱", token =>
                WriteExportFile(targetPath, token, stagingPath =>
                {
                    var exportSong = LibraryStore.DeserializeSongSnapshot(snapshot)!;
                    exportSong.UpdatedAt = updatedAt;
                    LibraryStore.SaveSongProject(exportSong, stagingPath);
                }));
            SetStatus($"可编辑曲谱已导出：{Path.GetFileName(targetPath)}（发给好友可导入继续编辑）");
            AppDialogs.ShowInfo(
                this,
                "导出完成",
                $"可编辑曲谱已导出：\n{targetPath}\n\n将此文件发给使用同款软件的好友，对方点「导入谱子」或直接拖入窗口即可继续编辑。",
                "打开所在文件夹",
                () => Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{targetPath}\"") { UseShellExecute = true }));
        }
        catch (OperationCanceledException)
        {
            SetStatus("已取消导出可编辑曲谱。");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            AppDialogs.ShowError(this, "导出失败", ex.Message);
        }
    }

    private async Task ExportPracticePackForSongAsync(SongModel song)
    {
        if (ReferenceEquals(song, _selectedSong))
            CommitFields();

        var bound = Services.PracticePackService.TryResolveBoundBacking(_store, song.Id);
        if (bound is null)
        {
            AppDialogs.ShowInfo(this, "当前曲谱尚未绑定伴奏", "请先在「上琴练曲」模式为该曲谱绑定本地伴奏音频，再导出伴奏练琴包。");
            return;
        }

        var (track, audioPath, sizeBytes) = bound.Value;
        if (sizeBytes > Services.PracticePackService.MaxArchiveBytes)
        {
            AppDialogs.ShowError(this, "伴奏文件过大", $"伴奏音频大小为 {Services.PracticePackService.FormatSizeLabel(sizeBytes)}，超过 64 MB 分享包上限，建议先转为 MP3 后再绑定导出。");
            return;
        }

        var dialog = new SaveFileDialog
        {
            Filter = "弦笺伴奏练琴包 (*.xianpu.zip)|*.xianpu.zip",
            FileName = SafeFileName(song.Title) + Services.PracticePackService.FileExtension,
            DefaultExt = ".zip",
            AddExtension = false,
            Title = $"导出伴奏练琴包（含曲谱 + 伴奏 · 约 {Services.PracticePackService.FormatSizeLabel(sizeBytes)}）"
        };
        if (dialog.ShowDialog(this) != true)
            return;

        var targetPath = dialog.FileName.EndsWith(Services.PracticePackService.FileExtension, StringComparison.OrdinalIgnoreCase)
            ? dialog.FileName
            : dialog.FileName.EndsWith(".zip", StringComparison.OrdinalIgnoreCase)
                ? dialog.FileName[..^4] + Services.PracticePackService.FileExtension
                : dialog.FileName + Services.PracticePackService.FileExtension;

        try
        {
            var snapshot = LibraryStore.SerializeSongSnapshot(song);
            var updatedAt = song.UpdatedAt;
            await AppDialogs.RunWorkAsync(this, "正在打包伴奏练琴包", token =>
            {
                var exportSong = LibraryStore.DeserializeSongSnapshot(snapshot)!;
                exportSong.UpdatedAt = updatedAt;
                Services.PracticePackService.ExportPack(exportSong, track, audioPath, targetPath, token);
                return true;
            });

            var finalSize = new FileInfo(targetPath).Length;
            var fileName = Path.GetFileName(targetPath);
            SetStatus($"伴奏练琴包已导出：{fileName}（{Services.PracticePackService.FormatSizeLabel(finalSize)}，含曲谱、伴奏与同步对齐参数）。");
            ShowToast("伴奏练琴包已导出", $"{fileName}（{Services.PracticePackService.FormatSizeLabel(finalSize)}）可直接发给琴友拖入弦笺开弹。");
            AppDialogs.ShowInfo(
                this,
                "伴奏练琴包导出完成",
                $"已打包曲谱《{song.Title}》、伴奏「{track.Title}」以及原速（{track.BaseBpm} BPM）与对齐起点（{track.SyncOffsetSec:0.0}s）：\n{targetPath}\n\n发给琴友后，对方直接拖入弦笺窗口即可原样还原曲谱与伴奏联动。",
                "打开所在文件夹",
                () => Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{targetPath}\"") { UseShellExecute = true }));
        }
        catch (OperationCanceledException)
        {
            SetStatus("已取消导出伴奏练琴包。");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            AppDialogs.ShowError(this, "导出伴奏练琴包失败", ex.Message);
        }
    }

    private async Task ImportPracticePackAsync(string zipPath)
    {
        try
        {
            SetStatus($"正在导入伴奏练琴包「{Path.GetFileName(zipPath)}」…");
            var result = await AppDialogs.RunWorkAsync(this, "正在导入伴奏练琴包", token =>
                Services.PracticePackService.ImportPackIntoLibrary(_store, zipPath, token));

            _library.Songs.Insert(0, result.Song);
            if (!string.IsNullOrWhiteSpace(result.Song.Category) &&
                !_library.Categories.Any(c => string.Equals(c, result.Song.Category, StringComparison.OrdinalIgnoreCase)))
            {
                _library.Categories.Add(result.Song.Category);
            }

            RefreshCategoryOptions();
            RefreshLibraryList();
            SelectSong(result.Song);

            if (result.HasBackingAudio && result.BoundTrack is { } trk)
            {
                var dedupNote = result.AudioDeduplicated ? "（已复用本地去重音频）" : "";
                SetStatus($"已导入《{result.Song.Title}》及绑定伴奏「{trk.Title}」（{trk.BaseBpm} BPM · 对齐 {trk.SyncOffsetSec:0.0}s）{dedupNote}，切到「上琴练曲」即可直接跟弹！");
                ShowToast("已导入伴奏练琴包", $"《{result.Song.Title}》+ 伴奏已自动绑定（{trk.BaseBpm} BPM · 对齐 {trk.SyncOffsetSec:0.0}s）。");
            }
            else
            {
                SetStatus($"已从练琴包导入曲谱《{result.Song.Title}》（包内未包含伴奏音频）。");
                ShowToast("已导入曲谱", $"已导入《{result.Song.Title}》。");
            }
        }
        catch (OperationCanceledException)
        {
            SetStatus("已取消导入伴奏练琴包。");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException or System.Text.Json.JsonException)
        {
            SetStatus("伴奏练琴包导入失败。");
            AppDialogs.ShowError(this, "导入伴奏练琴包失败", ex.Message);
        }
    }

    private void CopyShareToken_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        CommitFields();
        CopyShareTokenForSong(_selectedSong);
    }

    private void CopyVisibleShareToken_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        CommitFields();
        CopyVisibleShareTokenForSong(_selectedSong);
    }

    private void ShowShareCardDialog_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        CommitFields();
        ShowShareCardDialogForSong(_selectedSong);
    }

    private void CopyShareTokenForSong(SongModel song)
    {
        try
        {
            var shareMsg = Services.ScoreShareCodec.FormatStealthShareMessage(song);
            if (Services.ScoreShareCodec.TryExtractToken(shareMsg, out var token))
                _lastHandledShareToken = token; // Prevent prompting ourselves when window re-activates
            Clipboard.SetText(shareMsg);
            var payloadBytes = Services.ScoreShareCodec.EncodeSongPayloadV2(song).Length;
            SetStatus($"已复制《{song.Title}》的隐形弦笺口令（视觉仅 2 行无乱码 · 载荷 {payloadBytes} B），直接发微信/QQ，好友复制整条消息打开弦笺即可导入！");
            ShowToast("已复制隐形弦笺口令", $"《{song.Title}》发到微信仅显示 2 行干净文字（无乱码刷屏）。");
        }
        catch (Exception ex) when (ex is System.Runtime.InteropServices.ExternalException or InvalidOperationException)
        {
            AppDialogs.ShowError(this, "复制失败", $"无法写入剪贴板：{ex.Message}");
        }
    }

    private void CopyVisibleShareTokenForSong(SongModel song)
    {
        try
        {
            var shareMsg = Services.ScoreShareCodec.FormatVisibleShareMessage(song);
            if (Services.ScoreShareCodec.TryExtractToken(shareMsg, out var token))
                _lastHandledShareToken = token;
            Clipboard.SetText(shareMsg);
            SetStatus($"已复制《{song.Title}》的纯文本 v2 极简口令（共 {shareMsg.Length} 字），适合贴吧/论坛等不支持隐形字符的平台。");
            ShowToast("已复制纯文本备用口令", $"《{song.Title}》v2 极简码（共 {shareMsg.Length} 字）。");
        }
        catch (Exception ex) when (ex is System.Runtime.InteropServices.ExternalException or InvalidOperationException)
        {
            AppDialogs.ShowError(this, "复制失败", $"无法写入剪贴板：{ex.Message}");
        }
    }

    private void ShowShareCardDialogForSong(SongModel song)
    {
        if (!Services.ScoreShareCardService.TryRenderShareCard(
                song,
                out var pngBytes,
                out var previewBitmap,
                out var payloadBytes,
                out var error) ||
            previewBitmap is null)
        {
            AppDialogs.ShowError(this, "无法生成曲谱名片卡", error ?? "生成曲谱二维码失败。");
            return;
        }

        var dialog = AppDialogs.CreateCardWindow(
            this,
            "弦笺曲谱名片卡（微信免原图）",
            $"《{song.Title}》· v2 极简压缩 {payloadBytes} 字节 · 发微信无需勾选原图，好友复制图片回弦笺 Ctrl+V 或拖入窗口即可导入",
            660,
            null,
            false,
            out var root,
            badgeIcon: Wpf.Ui.Controls.SymbolRegular.Share24);

        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var previewFrame = new Border
        {
            Background = AppDialogs.SubtleSurfaceBrush,
            BorderBrush = AppDialogs.SubtleBorderBrush,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12),
            Padding = new Thickness(8),
            Margin = new Thickness(0, 0, 0, 14),
            Child = new Image
            {
                Source = previewBitmap,
                Stretch = Stretch.Uniform,
                MaxHeight = 320,
                SnapsToDevicePixels = true
            }
        };
        RenderOptions.SetBitmapScalingMode(previewFrame.Child, BitmapScalingMode.HighQuality);
        Grid.SetRow(previewFrame, 0);
        root.Children.Add(previewFrame);

        var footer = new DockPanel();
        var fallbackBtn = AppDialogs.CreateSecondaryButton(this, "复制纯文本口令 (v2)");
        fallbackBtn.Content = AppDialogs.CreateIconLabel(Wpf.Ui.Controls.SymbolRegular.Document24, "复制纯文本口令 (v2)");
        fallbackBtn.ToolTip = "若目标平台无法发图或过滤隐形字符，可复制纯文本 v2 极简口令";
        fallbackBtn.Click += (_, _) =>
        {
            CopyVisibleShareTokenForSong(song);
            AppDialogs.CloseWithResult(dialog, true);
        };
        DockPanel.SetDock(fallbackBtn, Dock.Left);
        footer.Children.Add(fallbackBtn);

        var rightBtns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
        var savePngBtn = AppDialogs.CreateSecondaryButton(this, "保存名片 PNG…");
        savePngBtn.Content = AppDialogs.CreateIconLabel(Wpf.Ui.Controls.SymbolRegular.ArrowDownload24, "保存名片 PNG…");
        savePngBtn.Margin = new Thickness(0, 0, 8, 0);
        savePngBtn.Click += (_, _) =>
        {
            var saveDlg = new SaveFileDialog
            {
                Filter = "PNG 名片图片 (*.png)|*.png",
                FileName = SafeFileName(song.Title) + "_弦笺名片.png",
                DefaultExt = ".png",
                AddExtension = true,
                Title = "保存弦笺曲谱名片卡"
            };
            if (saveDlg.ShowDialog(dialog) != true) return;
            try
            {
                File.WriteAllBytes(saveDlg.FileName, pngBytes);
                SetStatus($"曲谱名片卡已保存：{Path.GetFileName(saveDlg.FileName)}（内置二维码与 PNG 隐形数据）");
                ShowToast("曲谱名片卡已保存", Path.GetFileName(saveDlg.FileName));
                AppDialogs.CloseWithResult(dialog, true);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                AppDialogs.ShowError(dialog, "保存失败", ex.Message);
            }
        };

        var copyImgBtn = AppDialogs.CreatePrimaryButton(this, "复制名片图片发微信", minWidth: 152);
        copyImgBtn.Content = AppDialogs.CreateIconLabel(Wpf.Ui.Controls.SymbolRegular.Copy24, "复制名片图片发微信");
        copyImgBtn.Click += (_, _) =>
        {
            try
            {
                Clipboard.SetImage(previewBitmap);
                SetStatus($"已复制《{song.Title}》的曲谱名片卡图片，在微信/QQ 直接 Ctrl+V 发送即可（无需勾选原图）！");
                ShowToast("已复制曲谱名片卡", "直接去微信/QQ Ctrl+V 发送即可（免原图）。");
                AppDialogs.CloseWithResult(dialog, true);
            }
            catch (Exception ex) when (ex is System.Runtime.InteropServices.ExternalException or InvalidOperationException)
            {
                AppDialogs.ShowError(dialog, "复制失败", $"无法写入图片到剪贴板：{ex.Message}");
            }
        };

        rightBtns.Children.Add(savePngBtn);
        rightBtns.Children.Add(copyImgBtn);
        footer.Children.Add(rightBtns);
        Grid.SetRow(footer, 1);
        root.Children.Add(footer);

        dialog.ShowDialog();
    }

    private void ImportShareToken_Click(object sender, RoutedEventArgs e)
    {
        // 1. If clipboard already contains a QR share card image, decode immediately!
        try
        {
            if (Clipboard.ContainsImage() && Clipboard.GetImage() is { } clipImg &&
                Services.ScoreShareCardService.TryDecodeSongFromBitmapSource(clipImg, out var imgSong, out _) &&
                imgSong is not null)
            {
                if (PromptConfirmImportSharedSong(imgSong, "检测到剪贴板中的弦笺曲谱名片卡"))
                {
                    ImportDecodedSharedSong(imgSong, "曲谱名片二维码");
                    return;
                }
            }
        }
        catch
        {
            // Ignore clipboard image lock
        }

        // 2. If clipboard already contains a valid token (stealth VS / v2 / v1), decode directly
        try
        {
            if (Clipboard.ContainsText())
            {
                var clip = Clipboard.GetText();
                if (Services.ScoreShareCodec.TryExtractToken(clip, out var clipToken) &&
                    Services.ScoreShareCodec.TryDecodeSongFromText(clip, out var clipSong, out _) &&
                    clipSong is not null)
                {
                    _lastHandledShareToken = clipToken;
                    if (PromptConfirmImportSharedSong(clipSong, "检测到剪贴板中的弦笺口令"))
                    {
                        ImportDecodedSharedSong(clipSong, "弦笺口令");
                        return;
                    }
                }
            }
        }
        catch
        {
            // Ignore clipboard lock and fall through to manual paste dialog
        }

        var dialog = AppDialogs.CreateCardWindow(
            this,
            "粘贴弦笺口令 / 扫码导入",
            "把好友发来的【弦笺曲谱】隐形消息或 XIANPU://v2/... 口令粘贴到下方；也可直接读取剪贴板中的曲谱名片图",
            540,
            null,
            false,
            out var root,
            badgeIcon: Wpf.Ui.Controls.SymbolRegular.ClipboardPaste24);

        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var inputBox = new TextBox
        {
            AcceptsReturn = true,
            TextWrapping = TextWrapping.Wrap,
            Height = 132,
            Padding = new Thickness(10, 8, 10, 8),
            FontSize = 12,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            BorderBrush = AppDialogs.InputBorderBrush,
            BorderThickness = new Thickness(1),
            Margin = new Thickness(0, 0, 0, 12)
        };
        Grid.SetRow(inputBox, 0);
        root.Children.Add(inputBox);

        SongModel? decodedSong = null;
        var decodedSource = "弦笺口令";

        var footer = new DockPanel();
        var pasteImgBtn = AppDialogs.CreateSecondaryButton(this, "读取剪贴板二维码图");
        pasteImgBtn.Content = AppDialogs.CreateIconLabel(Wpf.Ui.Controls.SymbolRegular.Image24, "读取剪贴板二维码图");
        pasteImgBtn.Click += (_, _) =>
        {
            try
            {
                if (!Clipboard.ContainsImage() || Clipboard.GetImage() is not { } img)
                {
                    AppDialogs.ShowInfo(dialog, "剪贴板中没有图片", "请先在微信/QQ 右键「复制图片」或截图曲谱名片卡，再点此按钮（也可在主界面直接按 Ctrl+V）。");
                    return;
                }
                if (!Services.ScoreShareCardService.TryDecodeSongFromBitmapSource(img, out var parsed, out var err) || parsed is null)
                {
                    AppDialogs.ShowError(dialog, "未识别到曲谱二维码", err ?? "这张图片里未找到有效的弦笺曲谱二维码。");
                    return;
                }
                decodedSong = parsed;
                decodedSource = "曲谱名片二维码";
                AppDialogs.CloseWithResult(dialog, true);
            }
            catch (Exception ex) when (ex is System.Runtime.InteropServices.ExternalException or InvalidOperationException)
            {
                AppDialogs.ShowError(dialog, "读取失败", $"无法读取剪贴板图片：{ex.Message}");
            }
        };
        DockPanel.SetDock(pasteImgBtn, Dock.Left);
        footer.Children.Add(pasteImgBtn);

        var rightBtns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
        var cancelBtn = AppDialogs.CreateSecondaryButton(this, "取消");
        cancelBtn.Margin = new Thickness(0, 0, 8, 0);
        cancelBtn.Click += (_, _) => AppDialogs.CloseWithResult(dialog, false);

        var okBtn = AppDialogs.CreatePrimaryButton(this, "解析并导入", minWidth: 100);
        okBtn.Click += (_, _) =>
        {
            if (!Services.ScoreShareCodec.TryDecodeSongFromText(inputBox.Text, out var parsed, out var err) || parsed is null)
            {
                AppDialogs.ShowError(dialog, "口令无效", err ?? "未能识别有效的弦笺口令，请检查是否复制完整。");
                return;
            }
            if (Services.ScoreShareCodec.TryExtractToken(inputBox.Text, out var tok))
                _lastHandledShareToken = tok;
            decodedSong = parsed;
            decodedSource = "弦笺口令";
            AppDialogs.CloseWithResult(dialog, true);
        };
        rightBtns.Children.Add(cancelBtn);
        rightBtns.Children.Add(okBtn);
        footer.Children.Add(rightBtns);
        Grid.SetRow(footer, 1);
        root.Children.Add(footer);

        dialog.Loaded += (_, _) => inputBox.Focus();
        if (dialog.ShowDialog() == true && decodedSong is not null)
            ImportDecodedSharedSong(decodedSong, decodedSource);
    }

    private bool TryHandleGlobalPasteImport()
    {
        if (_isPromptingShareToken || !IsLoaded || !IsVisible)
            return false;

        try
        {
            if (Clipboard.ContainsImage() && Clipboard.GetImage() is { } clipImg)
            {
                if (Services.ScoreShareCardService.TryDecodeSongFromBitmapSource(clipImg, out var imgSong, out _) && imgSong is not null)
                {
                    _isPromptingShareToken = true;
                    try
                    {
                        if (PromptConfirmImportSharedSong(imgSong, "识别到剪贴板曲谱名片卡"))
                            ImportDecodedSharedSong(imgSong, "曲谱名片二维码");
                        return true;
                    }
                    finally
                    {
                        _isPromptingShareToken = false;
                    }
                }
            }

            if (Clipboard.ContainsText())
            {
                var clipText = Clipboard.GetText();
                if (Services.ScoreShareCodec.TryExtractToken(clipText, out var token) &&
                    Services.ScoreShareCodec.TryDecodeSongFromText(clipText, out var song, out _) &&
                    song is not null)
                {
                    _lastHandledShareToken = token;
                    _isPromptingShareToken = true;
                    try
                    {
                        if (PromptConfirmImportSharedSong(song, "识别到剪贴板弦笺口令"))
                            ImportDecodedSharedSong(song, "弦笺口令");
                        return true;
                    }
                    finally
                    {
                        _isPromptingShareToken = false;
                    }
                }
            }
        }
        catch
        {
            // Ignore clipboard busy state
        }

        return false;
    }

    private void CheckClipboardForShareToken()
    {
        if (_isPromptingShareToken || !IsLoaded || !IsVisible)
            return;

        string? clipText = null;
        try
        {
            if (Clipboard.ContainsText())
                clipText = Clipboard.GetText();
        }
        catch
        {
            return;
        }

        if (!Services.ScoreShareCodec.TryExtractToken(clipText, out var token))
            return;
        if (string.Equals(token, _lastHandledShareToken, StringComparison.Ordinal))
            return;

        _lastHandledShareToken = token;
        if (!Services.ScoreShareCodec.TryDecodeSongFromText(clipText, out var song, out _) || song is null)
            return;

        _isPromptingShareToken = true;
        try
        {
            if (PromptConfirmImportSharedSong(song, "发现好友分享的弦笺曲谱"))
                ImportDecodedSharedSong(song, "弦笺口令");
        }
        finally
        {
            _isPromptingShareToken = false;
        }
    }

    private bool PromptConfirmImportSharedSong(SongModel song, string title)
    {
        var artistText = string.IsNullOrWhiteSpace(song.Artist) ? "" : $" — {song.Artist.Trim()}";
        var keyText = string.IsNullOrWhiteSpace(song.SelectedKey) ? "C" : song.SelectedKey.Trim();
        var catText = string.IsNullOrWhiteSpace(song.Category) ? LibraryData.CategoryVocal : song.Category.Trim();
        var tabBarCount = song.TabSections.Sum(t => t.Bars.Count);
        var contentParts = new List<string>();
        if (song.Lines.Count > 0)
            contentParts.Add($"{song.Lines.Count} 句歌词");
        if (tabBarCount > 0)
            contentParts.Add($"{tabBarCount} 个六线谱小节");
        var summary = contentParts.Count > 0 ? string.Join("、", contentParts) : "空白曲谱";

        return AppDialogs.Confirm(
            this,
            title,
            $"《{song.Title}》{artistText}\n调号：{keyText} 调 · 分类：{catText}\n内容：{summary}\n\n是否立即导入并保存到本地曲库？",
            "立即导入",
            isDanger: false);
    }

    private void ImportDecodedSharedSong(SongModel song, string sourceLabel)
    {
        song.Id = Guid.NewGuid().ToString("N");
        song.UpdatedAt = DateTime.Now;
        LibraryStore.NormalizeSong(song);

        if (string.IsNullOrWhiteSpace(song.Category) ||
            string.Equals(song.Category.Trim(), UncategorizedLabel, StringComparison.Ordinal))
        {
            song.Category = song.TabSections.Count > 0 && song.Lines.Count == 0
                ? LibraryData.CategoryElectricSolo
                : LibraryData.CategoryVocal;
        }

        _library.Songs.Insert(0, song);
        SaveLibraryQuietly();
        RefreshCategoryOptions();
        RefreshLibraryList();
        SelectSong(song);
        if (_vm.IsTheoryMode || _vm.IsPracticeMode)
            _vm.EnterEditModeCommand.Execute(null);
        SetStatus($"已通过{sourceLabel}导入《{song.Title}》并保存到本地曲库！");
    }

    private async void ExportPng_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is not { } song) return;
        CommitFields();
        var dialog = new SaveFileDialog
        {
            Filter = "PNG 图片 (*.png)|*.png",
            FileName = SafeFileName(song.Title) + ".png",
            DefaultExt = ".png",
            AddExtension = true,
            Title = "导出曲谱图片"
        };
        if (dialog.ShowDialog(this) != true) return;

        try
        {
            var bitmap = ScoreSurface.RenderPng();
            bitmap.Freeze();
            var snapshot = LibraryStore.SerializeSongSnapshot(song);
            var targetPath = dialog.FileName;
            await AppDialogs.RunWorkAsync(this, "正在导出曲谱图片", token =>
                WriteExportFile(targetPath, token, stagingPath =>
                {
                    var encoder = new PngBitmapEncoder();
                    encoder.Frames.Add(BitmapFrame.Create(bitmap));
                    using var raw = new MemoryStream();
                    encoder.Save(raw);
                    token.ThrowIfCancellationRequested();
                    var exportSong = LibraryStore.DeserializeSongSnapshot(snapshot)!;
                    var embeddedPng = Services.ScoreShareCodec.EmbedSongIntoPngBytes(raw.ToArray(), exportSong);
                    token.ThrowIfCancellationRequested();
                    File.WriteAllBytes(stagingPath, embeddedPng);
                }));
            SetStatus($"PNG 图片已导出（{bitmap.PixelWidth} × {bitmap.PixelHeight}，已内嵌可还原曲谱数据）：{Path.GetFileName(dialog.FileName)}");
            AppDialogs.ShowInfo(
                this,
                "导出完成",
                $"曲谱图片已导出：\n{dialog.FileName}\n尺寸：{bitmap.PixelWidth} × {bitmap.PixelHeight} px\n\n提示：图片内已隐形嵌入完整曲谱数据，将原图发给好友后，对方把图片拖入弦笺即可直接还原为可编辑、可试听的曲谱。",
                "打开所在文件夹",
                () => Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{dialog.FileName}\"") { UseShellExecute = true }));
        }
        catch (OperationCanceledException)
        {
            SetStatus("已取消导出曲谱图片。");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidOperationException or ArgumentException)
        {
            AppDialogs.ShowError(this, "导出失败", ex.Message);
        }
    }

    private static string WriteExportFile(string path, CancellationToken token, Action<string> write)
    {
        var stagingPath = Path.Combine(Path.GetDirectoryName(path)!, $".xianpu-{Guid.NewGuid():N}.tmp");
        try
        {
            token.ThrowIfCancellationRequested();
            write(stagingPath);
            token.ThrowIfCancellationRequested();
            File.Move(stagingPath, path, overwrite: true);
            return path;
        }
        finally
        {
            try { File.Delete(stagingPath); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    private void TransposeDown_Click(object sender, RoutedEventArgs e) => TransposeBySemitones(-1);

    private void TransposeUp_Click(object sender, RoutedEventArgs e) => TransposeBySemitones(1);

    private void TransposeBySemitones(int semitones)
    {
        if (_selectedSong is null) return;
        CommitFields();
        ChordTranspose.TransposeSongInPlace(_selectedSong, semitones, updateSelectedKey: true);
        _initializing = true;
        SyncKeyAndCapoBoxesFromSong(_selectedSong);
        _initializing = false;
        RefreshQuickChordBar();
        ScoreSurface.Rebuild();
        SaveLibraryQuietly();
        ScoreSurface.Focus();
        SetStatus($"全谱和弦已{(semitones > 0 ? "升" : "降")}半音，当前选调：{_selectedSong.SelectedKey}。");
    }

    private void TransposeDialog_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is not { } song) return;
        CommitFields();

        var dialog = AppDialogs.CreateCardWindow(
            this,
            "批量移调",
            "指定原和弦调与目标选调，一键转换全谱和弦",
            390,
            null,
            false,
            out var root);

        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var row1 = new DockPanel { Margin = new Thickness(0, 0, 0, 12) };
        row1.Children.Add(new TextBlock
        {
            Text = "当前谱面和弦调：",
            Width = 122,
            FontSize = 12.5,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center
        });
        var fromBox = new ComboBox
        {
            ItemsSource = KeyNames,
            IsEditable = false,
            SelectedItem = ResolveKeyOption(string.IsNullOrWhiteSpace(song.SelectedKey) ? "C" : song.SelectedKey)
        };
        row1.Children.Add(fromBox);
        Grid.SetRow(row1, 0);

        var row2 = new DockPanel { Margin = new Thickness(0, 0, 0, 18) };
        row2.Children.Add(new TextBlock
        {
            Text = "转换到目标选调：",
            Width = 122,
            FontSize = 12.5,
            Foreground = AppDialogs.BodyBrush,
            VerticalAlignment = VerticalAlignment.Center
        });
        var toBox = new ComboBox
        {
            ItemsSource = KeyNames,
            IsEditable = false,
            SelectedItem = ResolveKeyOption(string.IsNullOrWhiteSpace(song.SelectedKey) ? "G" : song.SelectedKey)
        };
        row2.Children.Add(toBox);
        Grid.SetRow(row2, 1);

        var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
        var cancelBtn = AppDialogs.CreateSecondaryButton(this, "取消", minWidth: 74);
        cancelBtn.IsCancel = true;
        cancelBtn.Margin = new Thickness(0, 0, 8, 0);
        cancelBtn.Click += (_, _) => AppDialogs.CloseWithResult(dialog, false);

        var okBtn = AppDialogs.CreatePrimaryButton(this, "确定移调", minWidth: 88);
        okBtn.IsDefault = true;
        okBtn.Click += (_, _) => AppDialogs.CloseWithResult(dialog, true);

        buttons.Children.Add(cancelBtn);
        buttons.Children.Add(okBtn);
        Grid.SetRow(buttons, 2);

        root.Children.Add(row1);
        root.Children.Add(row2);
        root.Children.Add(buttons);

        if (dialog.ShowDialog() != true) return;
        var fromKey = (fromBox.SelectedItem as string ?? fromBox.Text).Trim();
        var toKey = (toBox.SelectedItem as string ?? toBox.Text).Trim();
        if (!ChordTranspose.TransposeSongKeys(song, fromKey, toKey))
        {
            AppDialogs.ShowInfo(this, "移调提示", "请输入有效的调名（例如 C → G 或 Am → Em）。");
            return;
        }

        _initializing = true;
        SyncKeyAndCapoBoxesFromSong(song);
        _initializing = false;
        RefreshQuickChordBar();
        ScoreSurface.Rebuild();
        SaveLibraryQuietly();
        SetStatus($"已将全谱和弦从 {fromKey} 调移至 {song.SelectedKey} 调。");
    }

    private void SmartHarmony_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is not { } song) return;
        CommitFields();

        var result = HarmonyAssistantDialog.Show(this, song);
        if (result.AppliedCapoPlan && !string.IsNullOrWhiteSpace(result.TargetKey))
        {
            var prevSheetKey = !string.IsNullOrWhiteSpace(song.SelectedKey)
                ? song.SelectedKey
                : (!string.IsNullOrWhiteSpace(song.OriginalKey) ? song.OriginalKey : "C");
            var prevCapo = GuitarAudioService.ParseCapoFret(song.Capo);

            // Preserve true concert OriginalKey if it was blank before applying Capo
            if (string.IsNullOrWhiteSpace(song.OriginalKey) && ChordTranspose.ReadKey(prevSheetKey) is { } parsedPrev)
            {
                song.OriginalKey = ChordTranspose.ShiftKey(prevSheetKey, prevCapo);
                _ = parsedPrev;
            }

            ChordTranspose.TransposeSongKeys(song, prevSheetKey, result.TargetKey);
            song.Capo = result.CapoText ?? "";

            _initializing = true;
            SyncKeyAndCapoBoxesFromSong(song);
            _initializing = false;

            RefreshQuickChordBar();
            ScoreSurface.Rebuild();
            UpdateViewportScale();
            SaveLibraryQuietly();
            RefreshLibraryList();
            UpdateActionStates();
            ScoreSurface.Focus();

            var capoMsg = string.IsNullOrWhiteSpace(song.Capo) ? "不夹变调夹" : $"变调夹 {song.Capo}";
            SetStatus($"已应用智能省力方案：选 {song.SelectedKey} 调 · {capoMsg}（实际音高保持不变，可按 Ctrl+Z 撤销）。");
            return;
        }

        if (!string.IsNullOrWhiteSpace(result.OpenChordInTheorySymbol))
        {
            if (!_vm.IsTheoryMode)
                _vm.ToggleTheoryModeCommand.Execute(null);
            TheoryStudio.OpenChordInAnatomy(result.OpenChordInTheorySymbol);
        }
    }

    private void EditAllLyrics_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        var currentText = FormatLyricsForBatchEdit(_selectedSong);
        var updatedText = PromptLyrics("编辑或粘贴全文歌词", "每行对应一句歌词（支持空行、[主歌]/[副歌] 分段及带 [mm:ss] 时间戳的 LRC 内容；未改动的歌词行会自动保留已填和弦和叠行）：", currentText, height: 480);
        if (updatedText is null) return;

        ApplyFullLyricsEdit(_selectedSong, updatedText);
        ScoreSurface.SetSong(_selectedSong);
        UpdateViewportScale();
        SaveLibraryQuietly();
        UpdatePartArrangeButtonCue();

        var summary = PartAnalyzer.SummarizeCandidates(_selectedSong);
        if (summary.DuplicateGroups > 0 || summary.StackableGroups > 0)
            SetStatus($"已更新歌词（共 {_selectedSong.Lines.Count} 行，检测到 {summary.DuplicateGroups} 组同词、{summary.StackableGroups} 组可叠行段落，可点「段落编排」整理）。");
        else
            SetStatus($"已更新歌词（共 {_selectedSong.Lines.Count} 行）。");
    }

    private void CompactSongLyrics_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        CommitFields();

        var compactedSpaces = LyricLineEditHelper.CompactSpacedCjkLyrics(_selectedSong);
        var mergedPhrases = ScoreSurface.CompactExistingVocalSong(_selectedSong);
        if (compactedSpaces == 0 && mergedPhrases == 0)
        {
            SetStatus($"《{_selectedSong.Title}》的排版已足够紧凑，未发现可合并短句或冗余空格。");
            return;
        }

        LibraryStore.NormalizeSong(_selectedSong);
        _selectedSong.UpdatedAt = DateTime.Now;
        ScoreSurface.SetSong(_selectedSong);
        UpdateViewportScale();
        RecordUndoSnapshotIfChanged();
        SaveLibraryQuietly();
        RefreshLibraryList();

        var summaryParts = new List<string>(2);
        if (compactedSpaces > 0) summaryParts.Add($"清理 {compactedSpaces} 句冗余空格");
        if (mergedPhrases > 0) summaryParts.Add($"智能合并 {mergedPhrases} 处短句");
        SetStatus($"已一键紧凑排版：{string.Join("、", summaryParts)}，和弦字位已同步对齐（可按 Ctrl+Z 撤销）。");
        ShowToast("已完成一键紧凑排版", $"{string.Join("、", summaryParts)}（可按 Ctrl+Z 撤销）。");
    }

    private void PartArrange_Click(object sender, RoutedEventArgs e) => OpenPartArrangeDialog();

    private void OpenPartArrangeDialog()
    {
        if (_selectedSong is null) return;
        var updatedLines = PartArrangeDialog.Show(this, _selectedSong);
        if (updatedLines is null) return;

        var oldLines = _selectedSong.Lines.ToList();
        _selectedSong.Lines.Clear();
        foreach (var line in updatedLines)
            _selectedSong.Lines.Add(line);

        PartAnalyzer.RemapTabSections(_selectedSong, oldLines, _selectedSong.Lines);
        LibraryStore.NormalizeSong(_selectedSong);
        ScoreSurface.SetSong(_selectedSong);
        UpdateViewportScale();
        SaveLibraryQuietly();
        UpdatePartArrangeButtonCue();

        var stackedCount = _selectedSong.Lines.Count(l => l.HasStackedLyrics);
        var refCount = _selectedSong.Lines.Count(l => l.IsReferenceLine);
        SetStatus($"已应用段落编排（当前 {_selectedSong.Lines.Count} 行，含 {stackedCount} 句多段叠行、{refCount} 处反复引用）。");
    }

    private void OpenInsertPartDialog(int afterLineIndex)
    {
        if (_selectedSong is null) return;
        var result = InsertPartDialog.Show(this, _selectedSong, afterLineIndex);
        if (result is null) return;

        var oldLines = _selectedSong.Lines.ToList();
        switch (result.Mode)
        {
            case InsertPartMode.CloneExisting:
                PartAnalyzer.InsertClonedPartAfterLine(
                    _selectedSong.Lines,
                    afterLineIndex,
                    result.SourcePartIndex,
                    result.IncludeChords,
                    asReferenceLine: false,
                    customTitle: result.PartTitle);
                break;
            case InsertPartMode.ReferenceExisting:
                PartAnalyzer.InsertClonedPartAfterLine(
                    _selectedSong.Lines,
                    afterLineIndex,
                    result.SourcePartIndex,
                    includeChords: false,
                    asReferenceLine: true);
                break;
            case InsertPartMode.NewBlank:
                PartAnalyzer.InsertNewPartAfterLine(
                    _selectedSong.Lines,
                    afterLineIndex,
                    result.PartTitle,
                    result.NewLyrics);
                break;
        }

        PartAnalyzer.RemapTabSections(_selectedSong, oldLines, _selectedSong.Lines);
        LibraryStore.NormalizeSong(_selectedSong);
        ScoreSurface.SetSong(_selectedSong);
        UpdateViewportScale();
        SaveLibraryQuietly();
        UpdatePartArrangeButtonCue();

        var modeDesc = result.Mode switch
        {
            InsertPartMode.CloneExisting => result.IncludeChords ? "复用段落（含和弦）" : "复用段落歌词",
            InsertPartMode.ReferenceExisting => "反复引用行",
            _ => "新段落"
        };
        SetStatus($"已在第 {Math.Max(1, afterLineIndex + 1)} 句后插入{modeDesc}。");
    }

    private void OpenStackedLyricEditor(int index, bool addNewRow)
    {
        if (_selectedSong is null || index < 0 || index >= _selectedSong.Lines.Count) return;
        var line = _selectedSong.Lines[index];
        if (line.IsReferenceLine)
        {
            OpenPartArrangeDialog();
            return;
        }

        var result = StackedLyricDialog.Show(this, line, addNewRow);
        if (result is null) return;

        line.Text = result.PrimaryText;
        line.AltLyrics = result.AltLyrics;
        foreach (var chord in line.Chords)
            chord.Position = Math.Clamp(chord.Position, 0, line.Text.Length);

        LibraryStore.NormalizeSong(_selectedSong);
        ScoreSurface.SetSong(_selectedSong);
        UpdateViewportScale();
        SaveLibraryQuietly();
        UpdatePartArrangeButtonCue();
        SetStatus(line.HasStackedLyrics
            ? $"已保存多段叠行歌词（共 {1 + line.AltLyrics.Count} 遍）。"
            : "已更新该行歌词。");
    }

    private void UpdatePartArrangeButtonCue()
    {
        if (PartArrangeButton is null || _selectedSong is null) return;

        var hasStructuredParts = _selectedSong.Lines.Any(l =>
            !string.IsNullOrWhiteSpace(l.PartTitle) || l.HasStackedLyrics || l.IsReferenceLine);

        var highlight = false;
        if (!hasStructuredParts && _selectedSong.Lines.Count >= 4)
        {
            var summary = PartAnalyzer.SummarizeCandidates(_selectedSong);
            highlight = summary.DuplicateGroups > 0 || summary.StackableGroups > 0;
        }

        PartArrangeButton.Style = highlight
            ? TryFindResource("AccentOutlineButton") as Style
            : TryFindResource("TopBarGhostButton") as Style;
    }

    private static string FormatLyricsForBatchEdit(SongModel song)
    {
        var sb = new System.Text.StringBuilder();
        for (var i = 0; i < song.Lines.Count; i++)
        {
            var line = song.Lines[i];
            if (!string.IsNullOrWhiteSpace(line.PartTitle))
            {
                if (sb.Length > 0) sb.AppendLine();
                sb.AppendLine($"--- {line.PartTitle} ---");
            }
            sb.AppendLine(line.Text);
        }
        return sb.ToString().TrimEnd();
    }

    private static void ApplyFullLyricsEdit(SongModel song, string rawText)
    {
        if (string.IsNullOrWhiteSpace(rawText))
        {
            song.Lines.Clear();
            return;
        }

        try
        {
            var imported = LrcImporter.ImportText(rawText, song.Title);
            if (imported.Lines.Count > 0)
            {
                MergeLyricLinesPreservingChords(song, imported.Lines.ToList());
                if (!string.IsNullOrWhiteSpace(imported.OriginalKey) && string.IsNullOrWhiteSpace(song.OriginalKey))
                    song.OriginalKey = imported.OriginalKey;
                if (!string.IsNullOrWhiteSpace(imported.SelectedKey) && string.IsNullOrWhiteSpace(song.SelectedKey))
                    song.SelectedKey = imported.SelectedKey;
                if (!string.IsNullOrWhiteSpace(imported.Capo) && string.IsNullOrWhiteSpace(song.Capo))
                    song.Capo = imported.Capo;
                return;
            }
        }
        catch (InvalidDataException)
        {
            // Fall back to line splitting if the text only contained filtered headers/tags
        }

        var fallbackLines = rawText
            .Replace("\r\n", "\n", StringComparison.Ordinal)
            .Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(x => x.Trim())
            .Where(x => x.Length > 0)
            .Select(x => new LyricLine { Text = x })
            .ToList();

        MergeLyricLinesPreservingChords(song, fallbackLines);
    }

    private static void MergeLyricLinesPreservingChords(SongModel song, List<LyricLine> incomingLines)
    {
        var oldLines = song.Lines.ToList();
        var usedOldIndices = new HashSet<int>();
        var result = new List<LyricLine>(incomingLines.Count);
        var hasIncomingPartTitles = incomingLines.Any(x => !string.IsNullOrWhiteSpace(x.PartTitle));

        for (var i = 0; i < incomingLines.Count; i++)
        {
            var incoming = incomingLines[i];
            var text = incoming.Text;
            LyricLine? matched = null;

            if (i < oldLines.Count && !usedOldIndices.Contains(i) && oldLines[i].Text == text)
            {
                matched = oldLines[i];
                usedOldIndices.Add(i);
            }
            else
            {
                // Skip already-used indices so repeated chorus lines preserve their own chords & AltLyrics
                var foundIdx = -1;
                for (var j = 0; j < oldLines.Count; j++)
                {
                    if (!usedOldIndices.Contains(j) && oldLines[j].Text == text)
                    {
                        foundIdx = j;
                        break;
                    }
                }

                if (foundIdx >= 0)
                {
                    matched = oldLines[foundIdx];
                    usedOldIndices.Add(foundIdx);
                }
                else if (i < oldLines.Count && !usedOldIndices.Contains(i) && oldLines.Count == incomingLines.Count)
                {
                    matched = oldLines[i];
                    LyricLineEditHelper.ApplyMainLyricEdit(matched, text);
                    usedOldIndices.Add(i);
                }
            }

            if (matched is not null)
            {
                if (hasIncomingPartTitles)
                    matched.PartTitle = incoming.PartTitle;
                result.Add(matched);
            }
            else
            {
                result.Add(incoming);
            }
        }

        song.Lines.Clear();
        foreach (var line in result)
            song.Lines.Add(line);
        PartAnalyzer.RemapTabSections(song, oldLines, song.Lines);
        LibraryStore.NormalizeSong(song);
    }

    private void EditLyricLine(int index)
    {
        if (_selectedSong is null || index < 0 || index >= _selectedSong.Lines.Count) return;
        var oldLine = _selectedSong.Lines[index];
        if (oldLine.IsReferenceLine)
        {
            OpenPartArrangeDialog();
            return;
        }
        if (oldLine.HasStackedLyrics)
        {
            OpenStackedLyricEditor(index, addNewRow: false);
            return;
        }

        var text = PromptLyrics("编辑单行歌词", "修改当前行歌词（留空确定可删除该行；输入多行可拆分为多句）：", oldLine.Text, height: 260);
        if (text is null) return;

        var newLines = text
            .Replace("\r\n", "\n", StringComparison.Ordinal)
            .Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(x => x.Trim())
            .Where(x => x.Length > 0)
            .ToList();

        var oldLinesSnapshot = _selectedSong.Lines.ToList();
        if (newLines.Count == 0)
        {
            var carryPartTitle = oldLine.PartTitle;
            var carryRepeat = oldLine.RepeatCount;
            _selectedSong.Lines.RemoveAt(index);
            if (index < _selectedSong.Lines.Count &&
                string.IsNullOrWhiteSpace(_selectedSong.Lines[index].PartTitle) &&
                !string.IsNullOrWhiteSpace(carryPartTitle))
            {
                _selectedSong.Lines[index].PartTitle = carryPartTitle;
                _selectedSong.Lines[index].RepeatCount = carryRepeat;
            }
        }
        else
        {
            LyricLineEditHelper.ApplyMainLyricEdit(oldLine, newLines[0]);
            for (var i = 1; i < newLines.Count; i++)
                _selectedSong.Lines.Insert(index + i, new LyricLine { Text = newLines[i] });
        }

        PartAnalyzer.RemapTabSections(_selectedSong, oldLinesSnapshot, _selectedSong.Lines);
        LibraryStore.NormalizeSong(_selectedSong);
        ScoreSurface.SetSong(_selectedSong);
        UpdateViewportScale();
        SaveLibraryQuietly();
    }

    private void CopyLineChords_Click(object sender, RoutedEventArgs e)
    {
        if (ScoreSurface.ActiveLineIndex is { } lineIdx)
            ScoreSurface.CopyLineChords(lineIdx);
        ScoreSurface.Focus();
    }

    private void PasteLineChords_Click(object sender, RoutedEventArgs e)
    {
        if (ScoreSurface.ActiveLineIndex is { } lineIdx)
            ScoreSurface.PasteLineChords(lineIdx);
        ScoreSurface.Focus();
    }

    private void RemoveChord_Click(object sender, RoutedEventArgs e)
    {
        ScoreSurface.RemoveSelectedChord();
        SetStatus("已删除选中的和弦。");
    }

    private void ResetChordVoicings_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        var result = ChordVoicingOptimizer.OptimizeSong(_selectedSong);
        if (result.TotalChords == 0)
            return;

        if (result.ChangedCount == 0)
        {
            var msg = $"全曲 {result.TotalChords} 处和弦已是最优把位（相邻平均换把 {result.AfterAvgFretShift:F1} 品）。";
            SetStatus(msg);
            ShowToast("把位已是最优", msg, Wpf.Ui.Controls.ControlAppearance.Info, Wpf.Ui.Controls.SymbolRegular.Info24);
            return;
        }

        ScoreSurface.Rebuild();
        UpdateActionStates();
        RecordUndoSnapshotIfChanged();
        SaveLibraryQuietly();
        var optimizedMsg = $"已智能编配全曲 {result.ChangedCount}/{result.TotalChords} 处和弦把位，相邻平均换把位移：{result.BeforeAvgFretShift:F1} 品 → {result.AfterAvgFretShift:F1} 品。";
        SetStatus(optimizedMsg);
        ShowToast("顺畅把位优化完成", $"已优化 {result.ChangedCount} 处和弦，平均换把 {result.BeforeAvgFretShift:F1} → {result.AfterAvgFretShift:F1} 品。");
    }

    private void ClearAllChords_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null) return;
        var total = _selectedSong.Lines.Sum(x => x.Chords.Count);
        if (total == 0) return;
        if (!AppDialogs.Confirm(this, "清空和弦", $"确定清除当前曲谱上的全部 {total} 个和弦标记吗？（歌词内容会保留，前奏/间奏六线谱不受影响）", "确定清空", isDanger: true))
            return;

        foreach (var line in _selectedSong.Lines)
            line.Chords.Clear();

        ScoreSurface.Rebuild();
        UpdateActionStates();
        SaveLibraryQuietly();
        SetStatus("已清空整首歌词上的所有和弦标记（六线谱段落已保留）。");
    }

    private void UpdateActionStates()
    {
        UpdateUndoRedoButtons();

        if (CopyLineChordsButton is not null)
            CopyLineChordsButton.IsEnabled = ScoreSurface.SelectedLineHasChords;

        if (PasteLineChordsButton is not null)
        {
            var canPaste = ScoreSurface.HasCopiedLineChords &&
                           ScoreSurface.ActiveLineIndex is { } lineIdx &&
                           _selectedSong is not null &&
                           lineIdx >= 0 &&
                           lineIdx < _selectedSong.Lines.Count &&
                           !_selectedSong.Lines[lineIdx].IsReferenceLine;
            PasteLineChordsButton.IsEnabled = canPaste;
            PasteLineChordsButton.ToolTip = ScoreSurface.HasCopiedLineChords
                ? $"将已复制的和弦走向（{ScoreSurface.CopiedLineChordsSummary}）粘贴到当前选中句（Ctrl+V）"
                : "将已复制的和弦走向粘贴到当前选中句（Ctrl+V）";
        }

        if (RemoveChordButton is not null)
            RemoveChordButton.IsEnabled = ScoreSurface.HasSelectedChord;

        if (OptimizeVoicingsQuickButton is not null)
            OptimizeVoicingsQuickButton.IsEnabled = _selectedSong?.Lines.Any(l => l.Chords.Count > 0) == true;

        if (TabSectionButton is not null && _selectedSong is not null)
        {
            var count = _selectedSong.TabSections.Count;
            if (count == 0)
                TabSectionButton.Content = "+ 六线谱";
            else if (!_selectedSong.ShowTabSections)
                TabSectionButton.Content = $"六线谱 ({count} · 已隐藏)";
            else
                TabSectionButton.Content = $"六线谱 ({count})";
        }
    }

    private void TabSectionMenu_Click(object sender, RoutedEventArgs e)
    {
        if (_selectedSong is null || TabSectionButton is null) return;

        var menu = new ContextMenu { PlacementTarget = TabSectionButton, Placement = PlacementMode.Bottom };

        var addIntro = new MenuItem { Header = "+ 添加前奏六线谱（歌曲开头）..." };
        addIntro.Click += (_, _) => InsertNewTabSection(TabSectionKind.Intro, -1);
        menu.Items.Add(addIntro);

        var defaultLine = ScoreSurface.SelectedLineIndex is { } sel && sel >= 0 && sel < _selectedSong.Lines.Count
            ? sel
            : Math.Max(0, _selectedSong.Lines.Count / 2 - 1);
        var addInterlude = new MenuItem { Header = "+ 添加间奏六线谱（歌词句间）..." };
        addInterlude.Click += (_, _) => InsertNewTabSection(TabSectionKind.Interlude, defaultLine);
        menu.Items.Add(addInterlude);

        var addOutro = new MenuItem { Header = "+ 添加尾奏六线谱（歌曲结尾）..." };
        addOutro.Click += (_, _) => InsertNewTabSection(TabSectionKind.Outro, Math.Max(0, _selectedSong.Lines.Count - 1));
        menu.Items.Add(addOutro);

        menu.Items.Add(new Separator());

        var hasSongChords = _selectedSong.Lines.Any(l => l.Chords.Count > 0);
        var genGrooveItem = new MenuItem
        {
            Header = "用本曲和弦生成伴奏六线谱（16 套律动）...",
            IsEnabled = hasSongChords
        };
        genGrooveItem.Click += (_, _) =>
        {
            _vm.EnterTranscribeModeCommand.Execute(null);
            TheoryStudio.OpenGrooveWorkshopForCurrentSong();
        };
        menu.Items.Add(genGrooveItem);

        var genSoloItem = new MenuItem
        {
            Header = "AI 按本曲和弦编间奏 Solo（免传图）..."
        };
        genSoloItem.Click += (_, _) => OpenAiImportDialog(AiImportMode.ElectricSolo, null);
        menu.Items.Add(genSoloItem);

        if (_selectedSong.TabSections.Count > 0)
        {
            menu.Items.Add(new Separator());

            var toggleVisible = new MenuItem
            {
                Header = "在谱面上显示六线谱组件",
                IsCheckable = true,
                IsChecked = _selectedSong.ShowTabSections
            };
            toggleVisible.Click += (_, _) =>
            {
                _selectedSong.ShowTabSections = !_selectedSong.ShowTabSections;
                ScoreSurface.Rebuild();
                UpdateViewportScale();
                UpdateActionStates();
                SaveLibraryQuietly();
            };
            menu.Items.Add(toggleVisible);
            menu.Items.Add(new Separator());

            foreach (var section in _selectedSong.TabSections.ToList())
            {
                var posDesc = section.Kind switch
                {
                    TabSectionKind.Intro => "开头",
                    TabSectionKind.Outro => "结尾",
                    _ => section.InsertAfterLineIndex >= 0 ? $"第 {section.InsertAfterLineIndex + 1} 句后" : "句间"
                };
                var isPlayingThis = _playingTabSection?.Id == section.Id;
                var previewItem = new MenuItem
                {
                    Header = isPlayingThis ? $"■ 停止试听「{section.Title}」" : $"▶ 试听「{section.Title}」"
                };
                previewItem.Click += (_, _) => ToggleMainScoreTabPreview(section);
                menu.Items.Add(previewItem);

                var item = new MenuItem { Header = $"✎ 编辑「{section.Title}」（{posDesc} · {section.Bars.Count} 小节）" };
                item.Click += (_, _) => EditTabSection(section);
                menu.Items.Add(item);
            }

            menu.Items.Add(new Separator());
            var clearTabs = new MenuItem { Header = "删除全部六线谱段落..." };
            clearTabs.Click += (_, _) =>
            {
                if (!AppDialogs.Confirm(this, "删除六线谱", $"确定移除当前歌曲的全部 {_selectedSong.TabSections.Count} 个六线谱段落吗？", "确定删除", isDanger: true))
                    return;
                StopMainScoreTabPreview();
                _selectedSong.TabSections.Clear();
                ScoreSurface.Rebuild();
                UpdateViewportScale();
                UpdateActionStates();
                SaveLibraryQuietly();
                SetStatus("已移除所有六线谱段落。");
            };
            menu.Items.Add(clearTabs);
        }

        menu.IsOpen = true;
    }

    private void InsertNewTabSection(TabSectionKind kind, int insertAfterLineIndex)
    {
        if (_selectedSong is null) return;
        StopMainScoreTabPreview();
        var bpm = _selectedSong.Bpm > 0 ? _selectedSong.Bpm : 92;
        var capo = GuitarAudioService.ParseCapoFret(_selectedSong.Capo);
        var result = TabEditorWindow.Show(this, null, _selectedSong.Lines, kind, insertAfterLineIndex, bpm, capo);
        if (!result.Saved || result.Section is null) return;

        _selectedSong.ShowTabSections = true;
        _selectedSong.TabSections.Add(result.Section);
        LibraryStore.NormalizeSong(_selectedSong);
        ScoreSurface.Rebuild();
        UpdateViewportScale();
        UpdateActionStates();
        SaveLibraryQuietly();
        SetStatus($"已添加六线谱段落「{result.Section.Title}」（不受全谱变调影响）。");
    }

    private void EditTabSection(TabSection section)
    {
        if (_selectedSong is null) return;
        StopMainScoreTabPreview();
        var idx = _selectedSong.TabSections.IndexOf(section);
        if (idx < 0) return;

        var bpm = _selectedSong.Bpm > 0 ? _selectedSong.Bpm : 92;
        var capo = GuitarAudioService.ParseCapoFret(_selectedSong.Capo);
        var result = TabEditorWindow.Show(this, section, _selectedSong.Lines, initialBpm: bpm, capoFret: capo);
        if (result.Deleted)
        {
            _selectedSong.TabSections.RemoveAt(idx);
            ScoreSurface.Rebuild();
            UpdateViewportScale();
            UpdateActionStates();
            SaveLibraryQuietly();
            SetStatus($"已删除六线谱段落「{section.Title}」。");
            return;
        }
        if (!result.Saved || result.Section is null) return;

        result.Section.Id = section.Id;
        _selectedSong.TabSections[idx] = result.Section;
        LibraryStore.NormalizeSong(_selectedSong);
        ScoreSurface.Rebuild();
        UpdateViewportScale();
        UpdateActionStates();
        SaveLibraryQuietly();
        SetStatus($"已更新六线谱段落「{result.Section.Title}」（不受全谱变调影响）。");
    }

    private void DuplicateTabSection(TabSection section)
    {
        if (_selectedSong is null) return;
        var copy = section.Clone();
        copy.Title = string.IsNullOrWhiteSpace(section.Title) ? "六线谱 (副本)" : section.Title + " (副本)";
        _selectedSong.TabSections.Add(copy);
        LibraryStore.NormalizeSong(_selectedSong);
        ScoreSurface.Rebuild();
        UpdateViewportScale();
        UpdateActionStates();
        SaveLibraryQuietly();
        SetStatus($"已复制六线谱段落「{copy.Title}」。");
    }

    private void DeleteTabSection(TabSection section)
    {
        if (_selectedSong is null) return;
        if (!AppDialogs.Confirm(this, "删除六线谱", $"确定删除六线谱段落「{section.Title}」吗？", "确定删除", isDanger: true))
            return;
        if (_playingTabSection?.Id == section.Id)
            StopMainScoreTabPreview();
        _selectedSong.TabSections.Remove(section);
        ScoreSurface.Rebuild();
        UpdateViewportScale();
        UpdateActionStates();
        SaveLibraryQuietly();
        SetStatus($"已删除六线谱段落「{section.Title}」。");
    }

    private CancellationTokenSource? _lineAuditionCts;

    private void StopLineProgressionAudition()
    {
        if (_lineAuditionCts is null) return;
        try { _lineAuditionCts.Cancel(); } catch { }
        _lineAuditionCts.Dispose();
        _lineAuditionCts = null;
    }

    private async void AuditionLineProgression(int lineIndex)
    {
        if (_selectedSong is null || lineIndex < 0 || lineIndex >= _selectedSong.Lines.Count)
            return;

        var line = _selectedSong.Lines[lineIndex];
        var ordered = line.Chords
            .Select((c, idx) => (Chord: c, Index: idx))
            .OrderBy(x => x.Chord.Position)
            .ThenBy(x => x.Chord.BeforeChar ? 0 : 1)
            .ToList();

        if (ordered.Count == 0)
            return;

        StopLineProgressionAudition();
        var cts = new CancellationTokenSource();
        _lineAuditionCts = cts;
        var token = cts.Token;

        var bpm = _selectedSong.Bpm > 0 ? _selectedSong.Bpm : 85;
        var stepMs = Math.Clamp((int)Math.Round(120000.0 / bpm), 650, 1500);
        var summary = string.Join(" → ", ordered.Select(x => x.Chord.Name));
        SetStatus($"正在试听本句和弦进行：{summary}");

        try
        {
            for (var i = 0; i < ordered.Count; i++)
            {
                if (token.IsCancellationRequested) break;
                var (chord, chordIdx) = ordered[i];
                var shape = ChordCatalog.ByShapeId(chord.ShapeId) ?? ChordCatalog.ByName(chord.Name);
                if (shape is not null)
                {
                    ScoreSurface.HighlightPlayingChord(lineIndex, chordIdx);
                    AuditionChordShape(shape);
                }

                if (i + 1 < ordered.Count)
                    await Task.Delay(stepMs, token);
            }
        }
        catch (TaskCanceledException)
        {
            // Cancelled by a newer audition or song switch
        }
        finally
        {
            if (ReferenceEquals(_lineAuditionCts, cts))
            {
                _lineAuditionCts = null;
                cts.Dispose();
            }
        }
    }

    private void AuditionChordShape(ChordShape? shape)
    {
        if (shape is null) return;
        var capo = GuitarAudioService.ParseCapoFret(_selectedSong?.Capo);
        _scoreAudio.PlayChordShape(shape, capo);
    }

    private void AuditionChordByName(string? chordName)
    {
        if (string.IsNullOrWhiteSpace(chordName)) return;
        var normalized = ChordCatalog.NormalizeChordName(chordName);
        var shape = ChordCatalog.ByName(normalized);
        AuditionChordShape(shape);
    }

    private void StopMainScoreTabPreview()
    {
        _tabPreviewRenderToken++;
        _tabPreviewTimer?.Stop();
        _tabPreviewCancellation?.Cancel();
        _tabPreviewCancellation?.Dispose();
        _tabPreviewCancellation = null;
        _tabPreviewAudio?.Dispose();
        _tabPreviewAudio = null;
        _tabPreviewTimeline = [];
        _tabPreviewDurationMs = 0;
        _tabPreviewLastTimelineIdx = -1;
        _tabPreviewLastMetronomeBeat = -1;
        _tabPreviewBeatClock = null;
        _playingTabSection = null;
        if (_metronomeAutoStartedForTab)
        {
            _metronomeAutoStartedForTab = false;
            _metronome.Stop();
            _vm.Practice.SetMetronomeStopped();
            SetMetronomeToggleCheckedQuietly(false);
            UpdatePracticeDockMetronomeVisual(active: false);
            SyncTrayMenuState();
        }
        else
        {
            _metronome.SetExternalSyncMode(false);
        }
        _scoreAudio.Stop();
        if (ScoreSurface is not null)
            ScoreSurface.PreviewVisibleBand = null;
        ScoreSurface?.SetTabSectionPlayhead(null, null);
        ResetTabPlayheadAutoScroll();
    }

    private async void ToggleMainScoreTabPreview(TabSection section)
    {
        if (_playingTabSection?.Id == section.Id)
        {
            StopMainScoreTabPreview();
            SetStatus($"已停止试听六线谱「{section.Title}」。");
            return;
        }

        StopMainScoreTabPreview();
        StopPracticeBackingAudio(closeMedia: false);
        _vm.CommitBpmText();
        var capo = GuitarAudioService.ParseCapoFret(_selectedSong?.Capo);
        var sectionSnapshot = section.Clone();
        var barStartSteps = new List<int>();
        var steps = TabPainter.BuildPlaybackSteps(sectionSnapshot, MusicTheoryCatalog.Tunings[0], capo, barStartSteps);
        if (steps.Count == 0)
        {
            SetStatus($"六线谱「{section.Title}」暂无可播放音符。");
            return;
        }

        var token = ++_tabPreviewRenderToken;
        var bpm = _selectedSong is { Bpm: > 0 } s ? Math.Clamp(s.Bpm, 24, 240) : 92;
        var tone = _scoreAudio.Tone;

        _playingTabSection = section;
        SetStatus($"正在准备试听「{section.Title}」…");
        _tabPreviewCancellation = new System.Threading.CancellationTokenSource();
        var cancellation = _tabPreviewCancellation.Token;
        try
        {
            var (timeline, total, _, _) = GuitarAudioService.BuildTabPlayheadTimeline(sectionSnapshot, steps, bpm);
            if (total > Services.SoundFontGuitarEngine.MaxRenderDurationMs)
                throw new InvalidDataException("此段六线谱超过十分钟的单次试听容量，请在六线谱编辑器中选定小节区间后再试听。");
            var visits = PracticeBarLoop.BuildVisits(barStartSteps, timeline, total);
            var prefixCount = steps.Count;
            if (total > 12000)
            {
                // Longer pieces need more headroom for the background render to finish.
                var bufferedMs = Math.Clamp(total * 0.07, 4000, 42000);
                var boundary = barStartSteps.FindIndex(index => timeline[index].OffsetMs >= bufferedMs);
                if (boundary >= 0)
                    prefixCount = barStartSteps[boundary];
            }

            var openingSteps = prefixCount == steps.Count ? steps : steps.GetRange(0, prefixCount);
            var opening = await Task.Run(() => GuitarAudioService.SynthesizeTabSectionPlayback(
                sectionSnapshot, openingSteps, bpm, 1, tone, cancellation), cancellation);
            if (token != _tabPreviewRenderToken || cancellation.IsCancellationRequested)
                return;

            Task<TabRenderedPlayback>? full = null;
            if (prefixCount < steps.Count)
            {
                full = Task.Run(() => GuitarAudioService.SynthesizeTabSectionPlayback(
                    sectionSnapshot, steps, bpm, 1, tone, cancellation), cancellation);
                _ = full.ContinueWith(task => _ = task.Exception,
                    TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously);
            }

            _tabPreviewTimeline = timeline;
            _tabPreviewDurationMs = total;
            _tabPreviewBeatClock = visits.Length > 0 ? new TabBeatClock(sectionSnapshot, visits) : null;
            _tabPreviewAudio = new Services.TabPreviewAudio(opening, full, _scoreAudio.Volume);
            _tabPreviewAudio.Play();
        }
        catch (Exception ex)
        {
            if (token == _tabPreviewRenderToken)
            {
                StopMainScoreTabPreview();
                SetStatus($"无法试听「{section.Title}」：{ex.Message}");
            }
            return;
        }

        _tabPreviewLastTimelineIdx = -1;
        _tabPreviewBpm = bpm;
        _tabPreviewBeatsPerBar = _vm.Practice.CurrentBeatsPerBar;
        _tabPreviewBeatDen = 4;
        if (TabPainter.TryParseTimeSignature(TabPainter.GetBarTimeSignature(section, steps[0].BarIndex), out var tsTop, out var tsBot) &&
            int.TryParse(tsTop, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedTop) &&
            int.TryParse(tsBot, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedBot) &&
            parsedTop > 0 && parsedBot > 0)
        {
            _tabPreviewBeatsPerBar = parsedTop;
            _tabPreviewBeatDen = parsedBot;
        }
        _tabPreviewLastMetronomeBeat = -1;

        if (_tabPreviewTimer is null)
        {
            _tabPreviewTimer = new System.Windows.Threading.DispatcherTimer(System.Windows.Threading.DispatcherPriority.Render)
            {
                Interval = TimeSpan.FromMilliseconds(33)
            };
            _tabPreviewTimer.Tick += (_, _) => UpdateMainScoreTabPreviewPlayhead();
        }

        if (_metronome.IsRunning)
        {
            _metronomeAutoStartedForTab = false;
            _metronome.SetExternalSyncMode(true);
        }
        else if (_store.AutoMetronomeOnTabPreview)
        {
            _metronomeAutoStartedForTab = true;
            _metronome.Start(_tabPreviewBpm, _tabPreviewBeatsPerBar, externalSync: true);
            _vm.Practice.SetMetronomeRunning(_tabPreviewBpm);
            SetMetronomeToggleCheckedQuietly(true);
            UpdatePracticeDockMetronomeVisual(active: true, beat: 1, beatsPerBar: _tabPreviewBeatsPerBar, bpm: _tabPreviewBpm);
            SyncTrayMenuState();
        }
        SetStatus($"正在试听六线谱「{section.Title}」（{bpm} BPM · 跟着绿色光标练节奏，右键可随时停止）...");
        UpdateMainScoreTabPreviewPlayhead();
        _tabPreviewTimer.Start();
    }

    private void UpdateMainScoreTabPreviewPlayhead()
    {
        if (_playingTabSection is not { } section || _tabPreviewAudio is not { } audio)
            return;
        if (!audio.IsPlaying)
        {
            var error = audio.Error;
            StopMainScoreTabPreview();
            SetStatus(error is null ? $"六线谱「{section.Title}」试听完毕。" : $"试听中断：{error.GetBaseException().Message}");
            return;
        }

        var elapsedMs = audio.PositionMs;
        if (_metronome.IsRunning && elapsedMs < _tabPreviewDurationMs)
        {
            var beatMs = (60000.0 / Math.Max(24, _tabPreviewBpm)) * (4.0 / Math.Max(1, _tabPreviewBeatDen));
            var beat = _tabPreviewBeatClock?.At(elapsedMs + 8);
            var totalBeat = beat?.Index ?? (long)Math.Floor((elapsedMs + 8.0) / Math.Max(50.0, beatMs));
            if (totalBeat >= 0 && totalBeat != _tabPreviewLastMetronomeBeat)
            {
                _tabPreviewLastMetronomeBeat = totalBeat;
                var beatsPerBar = beat?.BeatsPerBar ?? Math.Max(1, _tabPreviewBeatsPerBar);
                _metronome.TriggerSyncedBeat(beat?.Beat ?? (int)(totalBeat % beatsPerBar) + 1, beatsPerBar, _tabPreviewBpm);
            }
        }

        var playhead = TabPainter.EvaluatePlayheadAt(_tabPreviewTimeline, elapsedMs, ref _tabPreviewLastTimelineIdx);
        if (playhead is not null)
        {
            if (ScoreScrollViewer is { IsVisible: true } viewport && ScoreSurface.IsVisible)
            {
                var top = viewport.TranslatePoint(new Point(0, 0), ScoreSurface).Y;
                var bottom = viewport.TranslatePoint(new Point(0, viewport.ActualHeight), ScoreSurface).Y;
                ScoreSurface.PreviewVisibleBand = (top - 400, bottom + 400);
            }
            ScoreSurface.SetTabSectionPlayhead(section.Id, playhead);
            FollowTabPlayheadInViewport(section.Id, playhead);
        }
    }



    private void SongField_TextChanged(object sender, TextChangedEventArgs e)
    {
        if (_initializing || _selectedSong is null) return;
        if (ReferenceEquals(sender, TitleBox))
            _selectedSong.Title = TitleBox.Text;
    }

    private void ArtistPill_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (ArtistBox is null) return;
        if (e.OriginalSource is DependencyObject src && IsInsideElement(src, ArtistBox))
            return;
        ArtistBox.Focus();
        ArtistBox.CaretIndex = ArtistBox.Text.Length;
        e.Handled = true;
    }

    private void BpmPill_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (BpmBox is null) return;
        if (e.OriginalSource is DependencyObject src && IsInsideElement(src, BpmBox))
            return;
        BpmBox.Focus();
        BpmBox.SelectAll();
        e.Handled = true;
    }

    private void OriginalKeyPill_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (OriginalKeyBox is null) return;
        if (e.OriginalSource is DependencyObject src && IsInsideElement(src, OriginalKeyBox))
            return;
        OriginalKeyBox.Focus();
        OriginalKeyBox.IsDropDownOpen = !OriginalKeyBox.IsDropDownOpen;
        e.Handled = true;
    }

    private void SelectedKeyLabel_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (SelectedKeyBox is null) return;
        SelectedKeyBox.Focus();
        SelectedKeyBox.IsDropDownOpen = !SelectedKeyBox.IsDropDownOpen;
        e.Handled = true;
    }

    private void OriginalKeyBox_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_initializing || _selectedSong is null) return;
        if (OriginalKeyBox.SelectedItem is string val)
        {
            var next = val.Trim();
            if (!string.Equals(_selectedSong.OriginalKey, next, StringComparison.Ordinal))
            {
                _selectedSong.OriginalKey = next;
                SaveLibraryQuietly();
            }
        }
    }

    private void SelectedKeyBox_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_initializing || _selectedSong is null) return;
        if (SelectedKeyBox.SelectedItem is string val)
        {
            var next = val.Trim();
            if (!string.Equals(_selectedSong.SelectedKey, next, StringComparison.Ordinal))
            {
                _selectedSong.SelectedKey = next;
                SaveLibraryQuietly();
            }
        }
    }

    private void CapoPill_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (CapoBox is null) return;
        // Clicking the label/padding outside the ComboBox itself opens the dropdown directly
        if (e.OriginalSource is DependencyObject src && IsInsideElement(src, CapoBox))
            return;
        CapoBox.Focus();
        CapoBox.IsDropDownOpen = !CapoBox.IsDropDownOpen;
        e.Handled = true;
    }

    private void CapoBox_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_initializing || _selectedSong is null) return;
        if (CapoBox.SelectedItem is string val)
        {
            var nextCapo = val == "不夹" ? "" : val.Trim();
            if (!string.Equals(_selectedSong.Capo, nextCapo, StringComparison.Ordinal))
            {
                _selectedSong.Capo = nextCapo;
                SaveLibraryQuietly();
                SetStatus(string.IsNullOrEmpty(nextCapo) ? "已取消变调夹（标准原把位）。" : $"已设置变调夹：{nextCapo}（和弦试听已同步移高）。");
            }
        }
    }

    private void InlineSheetHeader_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.ImeProcessed)
            return;

        if (e.Key is not (Key.Return or Key.Escape))
            return;

        if (e.OriginalSource is DependencyObject src)
        {
            var current = src;
            while (current is not null)
            {
                if (current is ComboBox { IsDropDownOpen: true })
                    return;
                current = GetVisualOrLogicalParent(current);
            }
        }

        if (_selectedSong is not null)
        {
            _vm.CommitBpmText();
            CommitFields();
        }
        ScoreSurface?.Focus();
        e.Handled = true;
    }

    private void KeyBox_LostFocus(object sender, RoutedEventArgs e)
    {
        if (_initializing || _selectedSong is null) return;
        CommitFields();
    }

    private void CommitFields()
    {
        if (_selectedSong is null) return;
        CommitInlineLyricEdit(refocusSurface: false);
        _headerSaveDebounceTimer.Stop();
        _selectedSong.Title = TitleBox.Text.Trim();
        if (ArtistBox is not null)
            _selectedSong.Artist = ArtistBox.Text.Trim();
        if (OriginalKeyBox.SelectedItem is string origKey)
            _selectedSong.OriginalKey = origKey.Trim();
        if (SelectedKeyBox.SelectedItem is string selKey)
            _selectedSong.SelectedKey = selKey.Trim();
        var capo = (CapoBox.SelectedItem as string ?? "").Trim();
        _selectedSong.Capo = capo == "不夹" ? "" : capo;
        if (BpmBox is not null)
        {
            var bpmText = BpmBox.Text.Trim();
            if (string.IsNullOrEmpty(bpmText))
                _selectedSong.Bpm = 0;
            else if (int.TryParse(bpmText, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedBpm))
                _selectedSong.Bpm = Math.Clamp(parsedBpm, 30, 240);
        }
        _selectedSong.UpdatedAt = DateTime.Now;
        SaveLibraryQuietly();
        RefreshLibraryList();
    }

    private void ColumnMode_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (_initializing || _selectedSong is null || ColumnModeBox.SelectedValue is not string raw) return;
        if (int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var mode))
        {
            _selectedSong.ColumnMode = mode;
            ScoreSurface.Rebuild();
            UpdateViewportScale();
            SaveLibraryQuietly();
            ScoreSurface.Focus();
        }
    }

    private void ChordDisplay_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (_initializing || _selectedSong is null || ChordDisplayBox.SelectedValue is not string mode) return;
        _selectedSong.ChordDisplayMode = mode;
        ScoreSurface.Rebuild();
        UpdateViewportScale();
        SaveLibraryQuietly();
        ScoreSurface.Focus();
    }

    private void ChordGuide_Changed(object sender, RoutedEventArgs e)
    {
        if (_initializing || _selectedSong is null || ChordGuideToggle is null) return;
        _selectedSong.ShowChordGuide = ChordGuideToggle.IsChecked == true;
        ScoreSurface.Rebuild();
        UpdateViewportScale();
        SaveLibraryQuietly();
        SetStatus(_selectedSong.ShowChordGuide
            ? "已开启「谱首和弦图」：本曲用到的全部和弦指法已在曲谱顶部汇总展示（单击任意指法图可试听）。"
            : "已隐藏曲谱顶部的和弦指法汇总栏。");
        ScoreSurface.Focus();
    }
}
