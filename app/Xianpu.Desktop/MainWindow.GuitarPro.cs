using System.IO;
using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;
using Xianpu.Desktop.Services;

namespace Xianpu.Desktop;

public partial class MainWindow
{
    private async void ImportGuitarPro_Click(object sender, RoutedEventArgs e)
    {
        var picker = new OpenFileDialog
        {
            Filter = GuitarProImporter.FileFilter,
            Title = "导入 Guitar Pro 曲谱"
        };
        if (picker.ShowDialog(this) == true)
            await ImportGuitarProAsync(picker.FileName);
    }

    private async Task ImportGuitarProAsync(string path)
    {
        try
        {
            SetStatus($"正在读取 Guitar Pro 曲谱「{Path.GetFileName(path)}」…");
            var (score, tracks) = await AppDialogs.RunWorkAsync(this, "正在读取 Guitar Pro 曲谱", token =>
            {
                var loaded = GuitarProImporter.Load(path, token);
                var availableTracks = GuitarProImporter.GetGuitarTracks(loaded);
                token.ThrowIfCancellationRequested();
                return (loaded, availableTracks);
            });
            if (tracks.Count == 0)
            {
                AppDialogs.ShowInfo(this, "没有可导入的吉他轨",
                    "请选择包含 TAB 音符的六弦吉他轨，支持原谱的空弦调弦。");
                SetStatus("这份曲谱没有可导入的吉他轨。");
                return;
            }

            while (PickGuitarProTrack(score.Title, tracks) is { } track)
            {
                GuitarProImport imported;
                try
                {
                    imported = await AppDialogs.RunWorkAsync(this, "正在转换吉他轨", token =>
                        GuitarProImporter.ConvertTrack(score, track, Path.GetFileNameWithoutExtension(path), token));
                }
                catch (InvalidDataException ex) when (tracks.Count > 1)
                {
                    AppDialogs.ShowError(this, "此吉他轨无法导入", $"{ex.Message} 可以尝试选择另一条吉他轨。");
                    continue;
                }

                if (imported.Warnings.Count > 0 && !AppDialogs.Confirm(this, "部分记谱需要简化",
                    string.Join(Environment.NewLine, imported.Warnings), "继续导入"))
                    break;

                ImportDecodedSharedSong(imported.Song, "Guitar Pro");
                SetStatus($"已导入《{imported.Song.Title}》的「{track.Name}」轨 · {track.Staff.Bars.Count} 小节。");
                return;
            }

            SetStatus("已取消 Guitar Pro 导入。");
        }
        catch (OperationCanceledException)
        {
            SetStatus("已取消 Guitar Pro 导入。");
        }
        catch (Exception ex)
        {
            SetStatus("Guitar Pro 导入失败。");
            AppDialogs.ShowError(this, "Guitar Pro 导入失败", ex.Message);
        }
    }

    private GuitarProTrack? PickGuitarProTrack(string title, IReadOnlyList<GuitarProTrack> tracks)
    {
        var subtitle = string.IsNullOrWhiteSpace(title) ? "选择一条吉他轨" : $"《{title}》 · 选择一条吉他轨";
        var dialog = AppDialogs.CreateCardWindow(this, "导入 Guitar Pro", subtitle, 456, null, false,
            out var body, badgeIcon: Wpf.Ui.Controls.SymbolRegular.Document24);
        body.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        body.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var picker = new ComboBox
        {
            ItemsSource = tracks,
            SelectedIndex = 0,
            MaxDropDownHeight = Math.Min(260, SystemParameters.WorkArea.Height * 0.4)
        };
        body.Children.Add(picker);

        var actions = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 16, 0, 0)
        };
        var cancel = AppDialogs.CreateSecondaryButton(dialog, "取消");
        cancel.IsCancel = true;
        cancel.Margin = new Thickness(0, 0, 8, 0);
        cancel.Click += (_, _) => AppDialogs.CloseWithResult(dialog, false);
        var import = AppDialogs.CreatePrimaryButton(dialog, "导入吉他轨");
        import.IsDefault = true;
        import.Click += (_, _) => AppDialogs.CloseWithResult(dialog, true);
        actions.Children.Add(cancel);
        actions.Children.Add(import);
        Grid.SetRow(actions, 1);
        body.Children.Add(actions);
        dialog.Loaded += (_, _) => picker.Focus();
        return dialog.ShowDialog() == true ? picker.SelectedItem as GuitarProTrack : null;
    }
}
