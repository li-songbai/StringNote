using System.Collections.ObjectModel;
using System.IO;
using System.Reflection;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Xianpu.Desktop.Services;
using Xianpu.Desktop.ViewModels;
using Xunit;

namespace Xianpu.Desktop.Tests;

/// <summary>
/// Opt-in automated WPF screenshot capture harness for docs/USER_GUIDE.md.
/// Skipped during normal CI test runs; activated only when STRINGNOTE_CAPTURE_DOCS_DIR is set.
/// </summary>
public sealed class DocScreenshotGenerator
{
    [Fact]
    public void CaptureManualScreenshots()
    {
        var outDir = Environment.GetEnvironmentVariable("STRINGNOTE_CAPTURE_DOCS_DIR");
        if (string.IsNullOrWhiteSpace(outDir))
            return;

        Directory.CreateDirectory(outDir);

        var tempDataDir = Path.Combine(Path.GetTempPath(), $"stringnote_doccap_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDataDir);
        var prevDataDir = Environment.GetEnvironmentVariable("XIANPU_DATA_DIR");
        Environment.SetEnvironmentVariable("XIANPU_DATA_DIR", tempDataDir);

        Exception? staException = null;
        var thread = new Thread(() =>
        {
            MainWindow? mainWin = null;
            try
            {
                EnsureWpfAppInitialized();

                var (demoLib, vocalSong, soloSong) = BuildCuratedDemoLibrary();
                var store = new LibraryStore(tempDataDir);
                store.Save(demoLib);

                mainWin = new MainWindow
                {
                    WindowStartupLocation = WindowStartupLocation.Manual,
                    Left = 0,
                    Top = 0,
                    Width = 1320,
                    Height = 820,
                    ShowActivated = false
                };
                mainWin.Show();
                // Override headless 1024x768 adaptive clamp so top bar shows all 4 workspaces cleanly
                mainWin.Width = 1320;
                mainWin.Height = 820;
                PumpDispatcher(450);

                var vm = GetPrivateField<MainViewModel>(mainWin, "_vm");
                var theoryStudio = GetPrivateField<TheoryStudioView>(mainWin, "TheoryStudio");
                var activeStore = GetPrivateField<LibraryStore>(mainWin, "_store");
                var activeLib = vm.Library;
                var richSong = activeLib.Songs.FirstOrDefault(s => s.Title == "晴天路口") ?? vm.SelectedSong ?? vocalSong;
                InvokePrivateMethod(mainWin, "SelectSong", richSong);
                PumpDispatcher(350);

                // ── 01. 写谱编曲主界面（曲库 + 首现指法图 + 谱首和弦总览 + 前奏六线谱）──
                vm.EnterEditModeCommand.Execute(null);
                PumpDispatcher(350);
                CaptureWindowContent(mainWin, Path.Combine(outDir, "01-editor-workspace.png"));

                // ── 02. 可视化把位选择器弹窗 ──
                CaptureModalDialog(mainWin, Path.Combine(outDir, "02-chord-voicing-picker.png"), () =>
                {
                    var prevShape = ChordCatalog.ByName("C");
                    var nextShape = ChordCatalog.ByName("Am7");
                    ChordVoicingPickerDialog.Show(
                        mainWin,
                        "G",
                        null,
                        prevShape,
                        nextShape,
                        onAudition: null,
                        occurrenceCount: 6,
                        defaultApplyToAll: true);
                });

                // ── 03. 智能选调 / 变调夹与全曲和声透视 ──
                CaptureModalDialog(mainWin, Path.Combine(outDir, "03-harmony-assistant.png"), () =>
                {
                    HarmonyAssistantDialog.Show(mainWin, richSong);
                });

                // ── 04. 独立六线谱 (TAB) 编辑器（16 列电吉他 Solo 含三连音/推弦/滑音/闷音/反复）──
                CaptureModalDialog(mainWin, Path.Combine(outDir, "04-tab-editor.png"), () =>
                {
                    TabEditorWindow.Show(
                        mainWin,
                        soloSong.TabSections[0],
                        [],
                        TabSectionKind.Intro,
                        defaultInsertAfterLine: -1,
                        initialBpm: 96,
                        capoFret: 0);
                });

                // ── 05. AI 识谱导入弹窗（识谱导入区）──
                CaptureModalDialog(mainWin, Path.Combine(outDir, "05-ai-import-score.png"), () =>
                {
                    AiImportDialog.Show(
                        mainWin,
                        hasCurrentSong: true,
                        initialMode: AiImportMode.Vocal);
                });

                // ── 06. AI 电吉他编排弹窗（乐手参考区 + 当前曲谱和弦上下文）──
                CaptureModalDialog(mainWin, Path.Combine(outDir, "06-ai-arrange-solo.png"), () =>
                {
                    var songCtx = new CurrentSongSoloSource(
                        Title: vocalSong.Title,
                        Artist: vocalSong.Artist,
                        ConcertKey: "D",
                        Bpm: vocalSong.Bpm,
                        ConcertChordProgression: ["D", "A", "Bm7", "F#m7", "Gmaj7", "Em7", "A7", "D"],
                        OriginalPlayKeySummary: "C 调指法 · Capo 2品（实音 D 调）");
                    var fbCtx = new ElectricSoloFretboardContext(
                        TonicPitch: 2,
                        KeyLabel: "D",
                        IsMinor: false,
                        ScaleName: "大调五声音阶 (Major Pentatonic)",
                        TuningId: "standard",
                        TuningName: "标准调弦 (E A D G B e)",
                        PositionLabel: "CAGED G 形把位 (7–10 品)",
                        MinFret: 7,
                        MaxFret: 10,
                        SourceSongTitle: vocalSong.Title,
                        ProgressionChords: ["D", "A", "Bm7", "Gmaj7"]);
                    AiImportDialog.Show(
                        mainWin,
                        hasCurrentSong: true,
                        initialMode: AiImportMode.ElectricSolo,
                        fretboardContext: fbCtx,
                        currentSongSource: songCtx);
                });

                // ── 07a. 弦笺曲谱名片卡预览弹窗（微信免原图二维码）──
                CaptureModalDialog(mainWin, Path.Combine(outDir, "07-share-card-dialog.png"), () =>
                {
                    InvokePrivateMethod(mainWin, "ShowShareCardDialogForSong", richSong);
                });

                // ── 07b. 直接输出 1080x540 弦笺曲谱名片卡原图 ──
                if (ScoreShareCardService.TryRenderShareCard(richSong, out var cardPng, out _, out _, out _))
                {
                    File.WriteAllBytes(Path.Combine(outDir, "07b-share-card-raw.png"), cardPng);
                }

                // ── 08. 上琴练曲模式（全屏大谱面 + 底部练曲悬浮控制条）──
                vm.EnterPracticeModeCommand.Execute(null);
                PumpDispatcher(350);
                CaptureWindowContent(mainWin, Path.Combine(outDir, "08-practice-mode.png"));

                // ── 09. 每日练功 · 指板练功房 ──
                vm.EnterDailyGymModeCommand.Execute(null);
                PumpDispatcher(400);
                InvokePrivateMethod(theoryStudio, "SwitchTab", 3, false); // TabDrills
                PumpDispatcher(350);
                CaptureWindowContent(mainWin, Path.Combine(outDir, "09-daily-gym-drill.png"));

                // ── 10. 每日练功 · 五阶盲听练耳室 ──
                InvokePrivateMethod(theoryStudio, "SwitchTab", 4, false); // TabEarTrainer
                PumpDispatcher(350);
                CaptureWindowContent(mainWin, Path.Combine(outDir, "10-daily-gym-ear.png"));

                // ── 11. 扒谱与指板 · 真歌扒谱定调台 ──
                vm.EnterTranscribeModeCommand.Execute(null);
                PumpDispatcher(350);
                InvokePrivateMethod(theoryStudio, "SwitchTab", 6, false); // TabRealSongDeck
                PumpDispatcher(350);
                CaptureWindowContent(mainWin, Path.Combine(outDir, "11-transcribe-audio-deck.png"));

                // ── 12. 扒谱与指板 · CAGED 五色指板与四阶 28 节乐理课 ──
                InvokePrivateMethod(theoryStudio, "SwitchTab", 0, false); // TabLessons
                InvokePrivateMethod(theoryStudio, "LoadLesson", 12, 0, true, true); // CAGED 课程展示五色拼图
                PumpDispatcher(350);
                CaptureWindowContent(mainWin, Path.Combine(outDir, "12-theory-caged-lessons.png"));

                // ── 13. 扒谱与指板 · 和弦解剖与点弦识和弦 ──
                InvokePrivateMethod(theoryStudio, "SwitchTab", 1, false); // TabChordAnatomy
                PumpDispatcher(350);
                CaptureWindowContent(mainWin, Path.Combine(outDir, "13-theory-chord-anatomy.png"));

                // ── 14. 扒谱与指板 · 和弦进行、离调 2-5-1 与 16 套右手律动工坊 ──
                InvokePrivateMethod(theoryStudio, "SwitchTab", 2, false); // TabProgression
                PumpDispatcher(350);
                theoryStudio.OpenGrooveWorkshopForCurrentSong();
                PumpDispatcher(350);
                CaptureWindowContent(mainWin, Path.Combine(outDir, "14-theory-progression-groove.png"));

                // ── 15. 多调弦实时麦克风调音器弹窗 ──
                CaptureModalDialog(mainWin, Path.Combine(outDir, "15-tuner-dialog.png"), () =>
                {
                    TunerDialog.Show(mainWin, "standard");
                });

                // ── 16. 设置、四音色 SoundFont 与 SQLite 曲库备份中心 ──
                Environment.SetEnvironmentVariable("XIANPU_DATA_DIR", null);
                CaptureModalDialog(mainWin, Path.Combine(outDir, "16-settings-dialog.png"), () =>
                {
                    SettingsDialog.Show(mainWin, activeStore, () => activeLib, (_, _) => { });
                });
                Environment.SetEnvironmentVariable("XIANPU_DATA_DIR", tempDataDir);
            }
            catch (Exception ex)
            {
                staException = ex;
            }
            finally
            {
                try { mainWin?.Close(); } catch { }
                PumpDispatcher(100);
                try { Dispatcher.CurrentDispatcher.InvokeShutdown(); } catch { }
            }
        });

        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();

        Environment.SetEnvironmentVariable("XIANPU_DATA_DIR", prevDataDir);
        try { Directory.Delete(tempDataDir, recursive: true); } catch { }

        if (staException is not null)
            throw new Exception("Automated documentation screenshot capture failed.", staException);

        // Verify all expected screenshots were generated and non-empty
        string[] expectedFiles =
        [
            "01-editor-workspace.png",
            "02-chord-voicing-picker.png",
            "03-harmony-assistant.png",
            "04-tab-editor.png",
            "05-ai-import-score.png",
            "06-ai-arrange-solo.png",
            "07-share-card-dialog.png",
            "07b-share-card-raw.png",
            "08-practice-mode.png",
            "09-daily-gym-drill.png",
            "10-daily-gym-ear.png",
            "11-transcribe-audio-deck.png",
            "12-theory-caged-lessons.png",
            "13-theory-chord-anatomy.png",
            "14-theory-progression-groove.png",
            "15-tuner-dialog.png",
            "16-settings-dialog.png"
        ];
        foreach (var file in expectedFiles)
        {
            var full = Path.Combine(outDir, file);
            Assert.True(File.Exists(full), $"Missing screenshot: {file}");
            Assert.True(new FileInfo(full).Length > 8_000, $"Screenshot unexpectedly tiny/blank: {file}");
        }
    }

    private static void EnsureWpfAppInitialized()
    {
        if (Application.Current is null)
        {
            var app = new App
            {
                ShutdownMode = ShutdownMode.OnExplicitShutdown
            };
            app.InitializeComponent();
        }
        else
        {
            Application.Current.ShutdownMode = ShutdownMode.OnExplicitShutdown;
        }

        try
        {
            Wpf.Ui.Appearance.ApplicationThemeManager.Apply(Wpf.Ui.Appearance.ApplicationTheme.Light);
            Wpf.Ui.Appearance.ApplicationAccentColorManager.Apply(
                Color.FromRgb(0x23, 0x6B, 0x46),
                Wpf.Ui.Appearance.ApplicationTheme.Light);
        }
        catch
        {
            // Safe fallback on headless runner
        }
    }

    private static void CaptureModalDialog(Window owner, string outPath, Action openModal)
    {
        var captured = false;
        var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(380) };
        timer.Tick += (_, _) =>
        {
            timer.Stop();
            try
            {
                var modal = Application.Current?.Windows
                    .OfType<Window>()
                    .LastOrDefault(w => !ReferenceEquals(w, owner) && w.IsVisible);

                if (modal is not null)
                {
                    PumpDispatcher(120);
                    CaptureWindowContent(modal, outPath, preserveTransparency: modal.AllowsTransparency);
                    captured = true;
                    modal.Close();
                }
            }
            catch
            {
                // Ensure modal closes even if capture threw
                var modal = Application.Current?.Windows
                    .OfType<Window>()
                    .LastOrDefault(w => !ReferenceEquals(w, owner));
                try { modal?.Close(); } catch { }
            }
        };
        timer.Start();
        openModal();
        timer.Stop();
        PumpDispatcher(120);

        if (!captured)
            throw new InvalidOperationException($"Failed to capture modal screenshot: {Path.GetFileName(outPath)}");
    }

    private static void CaptureWindowContent(Window window, string outPath, bool preserveTransparency = false)
    {
        window.UpdateLayout();
        var target = window.Content as FrameworkElement ?? window;
        target.UpdateLayout();

        var w = Math.Max(1, Math.Ceiling(target.ActualWidth > 1 ? target.ActualWidth : window.Width));
        var h = Math.Max(1, Math.Ceiling(target.ActualHeight > 1 ? target.ActualHeight : window.Height));

        const double scale = 1.5; // Crisp 144 DPI HiDPI output
        var pw = (int)Math.Ceiling(w * scale);
        var ph = (int)Math.Ceiling(h * scale);

        var dv = new DrawingVisual();
        using (var dc = dv.RenderOpen())
        {
            if (!preserveTransparency)
                dc.DrawRectangle(Brushes.White, null, new Rect(0, 0, w, h));
            var vb = new VisualBrush(target)
            {
                Viewbox = new Rect(0, 0, w, h),
                ViewboxUnits = BrushMappingMode.Absolute,
                AlignmentX = AlignmentX.Left,
                AlignmentY = AlignmentY.Top,
                Stretch = Stretch.None
            };
            dc.DrawRectangle(vb, null, new Rect(0, 0, w, h));
        }

        var rtb = new RenderTargetBitmap(pw, ph, 96.0 * scale, 96.0 * scale, PixelFormats.Pbgra32);
        rtb.Render(dv);

        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(rtb));
        using var fs = File.Create(outPath);
        encoder.Save(fs);
    }

    private static void PumpDispatcher(int ms)
    {
        var frame = new DispatcherFrame();
        var timer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(ms)
        };
        timer.Tick += (_, _) =>
        {
            timer.Stop();
            frame.Continue = false;
        };
        timer.Start();
        Dispatcher.PushFrame(frame);
    }

    private static T GetPrivateField<T>(object target, string fieldName) where T : class
    {
        var fi = target.GetType().GetField(fieldName, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
        if (fi?.GetValue(target) is T val)
            return val;
        throw new InvalidOperationException($"Field '{fieldName}' of type '{typeof(T).Name}' not found on {target.GetType().Name}.");
    }

    private static void InvokePrivateMethod(object target, string methodName, params object?[] args)
    {
        var methods = target.GetType().GetMethods(BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)
            .Where(m => m.Name == methodName && m.GetParameters().Length == args.Length)
            .ToList();
        if (methods.Count == 0)
            throw new InvalidOperationException($"Method '{methodName}' with {args.Length} args not found on {target.GetType().Name}.");
        methods[0].Invoke(target, args);
    }

    private static (LibraryData Library, SongModel VocalSong, SongModel SoloSong) BuildCuratedDemoLibrary()
    {
        // 1. Rich showcase vocal song with chords, stacked lyrics, and fingerstyle intro TAB
        var vocalSong = new SongModel
        {
            Title = "晴天路口",
            Artist = "弦笺示范乐手",
            OriginalKey = "D",
            SelectedKey = "C",
            Capo = "夹2品",
            Bpm = 82,
            Category = LibraryData.CategoryVocal,
            Favorite = true,
            ChordDisplayMode = "first-diagram",
            ColumnMode = 2,
            ShowChordGuide = true,
            ShowTabSections = true,
            Lines =
            [
                new LyricLine
                {
                    PartTitle = "主歌 A",
                    Text = "风吹过旧街口 路灯把影子拉长",
                    AltLyrics = ["晚风吹过站台 车窗外灯火微凉"],
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "C" },
                        new ChordPlacement { Position = 7, Name = "G" }
                    ]
                },
                new LyricLine
                {
                    Text = "你说过有一天 会带我去看海洋",
                    AltLyrics = ["耳机里循环着 没唱完的那几行"],
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Am7" },
                        new ChordPlacement { Position = 7, Name = "Em7" }
                    ]
                },
                new LyricLine
                {
                    Text = "吉他弦轻轻响 把心事唱给月亮",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Fmaj7" },
                        new ChordPlacement { Position = 7, Name = "C" }
                    ]
                },
                new LyricLine
                {
                    Text = "那时候的我们 还不懂什么叫散场",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Dm7" },
                        new ChordPlacement { Position = 7, Name = "G7" }
                    ]
                },
                new LyricLine
                {
                    PartTitle = "副歌",
                    Text = "如果时间能倒流 回到相遇的路口",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Fmaj7" },
                        new ChordPlacement { Position = 8, Name = "G" }
                    ]
                },
                new LyricLine
                {
                    Text = "我一定会抱紧你 不让你一个人走",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Em7" },
                        new ChordPlacement { Position = 8, Name = "Am7" }
                    ]
                },
                new LyricLine
                {
                    Text = "哪怕未来的路 再多风雨和迷茫",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Dm7" },
                        new ChordPlacement { Position = 7, Name = "G7" }
                    ]
                },
                new LyricLine
                {
                    Text = "只要你在我身旁 就不怕黑夜太长",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "C" },
                        new ChordPlacement { Position = 8, Name = "C7" }
                    ]
                },
                new LyricLine
                {
                    PartTitle = "桥段",
                    Text = "弦音在指尖停留 像未曾寄出的信",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Fmaj7" },
                        new ChordPlacement { Position = 8, Name = "Fm" }
                    ]
                },
                new LyricLine
                {
                    Text = "当旋律再次响起 就让晚风替我说再见",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "C" },
                        new ChordPlacement { Position = 8, Name = "G7" }
                    ]
                },
                new LyricLine
                {
                    PartTitle = "尾声",
                    Text = "一声别来无恙 留在那个夏天",
                    Chords =
                    [
                        new ChordPlacement { Position = 0, Name = "Dm7" },
                        new ChordPlacement { Position = 7, Name = "G" },
                        new ChordPlacement { Position = 12, Name = "Cadd9" }
                    ]
                }
            ],
            TabSections =
            [
                new TabSection
                {
                    Kind = TabSectionKind.Intro,
                    Title = "前奏 · 分解指弹",
                    InsertAfterLineIndex = -1,
                    TimeSignature = "4/4",
                    ColumnsPerBar = 8,
                    ShowRhythmStems = true,
                    Bars =
                    [
                        new TabBar
                        {
                            ColumnCount = 8,
                            ChordMarks = [new TabChordMark { Column = 0, Text = "C" }],
                            Notes =
                            [
                                new TabNote { Column = 0, StringIndex = 4, Fret = "3" },
                                new TabNote { Column = 1, StringIndex = 3, Fret = "2" },
                                new TabNote { Column = 2, StringIndex = 2, Fret = "0" },
                                new TabNote { Column = 3, StringIndex = 1, Fret = "1", LinkToNext = TabLinkKind.HammerOn },
                                new TabNote { Column = 4, StringIndex = 1, Fret = "3" },
                                new TabNote { Column = 5, StringIndex = 2, Fret = "0" },
                                new TabNote { Column = 6, StringIndex = 1, Fret = "1" },
                                new TabNote { Column = 7, StringIndex = 3, Fret = "2" }
                            ]
                        },
                        new TabBar
                        {
                            ColumnCount = 8,
                            ChordMarks = [new TabChordMark { Column = 0, Text = "G" }],
                            Notes =
                            [
                                new TabNote { Column = 0, StringIndex = 5, Fret = "3" },
                                new TabNote { Column = 1, StringIndex = 3, Fret = "0" },
                                new TabNote { Column = 2, StringIndex = 2, Fret = "0" },
                                new TabNote { Column = 3, StringIndex = 1, Fret = "0" },
                                new TabNote { Column = 4, StringIndex = 0, Fret = "3" },
                                new TabNote { Column = 5, StringIndex = 1, Fret = "0" },
                                new TabNote { Column = 6, StringIndex = 2, Fret = "0" },
                                new TabNote { Column = 7, StringIndex = 3, Fret = "0" }
                            ]
                        },
                        new TabBar
                        {
                            ColumnCount = 8,
                            ChordMarks = [new TabChordMark { Column = 0, Text = "Am7" }],
                            Notes =
                            [
                                new TabNote { Column = 0, StringIndex = 4, Fret = "0" },
                                new TabNote { Column = 1, StringIndex = 3, Fret = "2" },
                                new TabNote { Column = 2, StringIndex = 2, Fret = "0" },
                                new TabNote { Column = 3, StringIndex = 1, Fret = "1" },
                                new TabNote { Column = 4, StringIndex = 0, Fret = "0" },
                                new TabNote { Column = 5, StringIndex = 1, Fret = "1" },
                                new TabNote { Column = 6, StringIndex = 2, Fret = "0" },
                                new TabNote { Column = 7, StringIndex = 3, Fret = "2" }
                            ]
                        },
                        new TabBar
                        {
                            ColumnCount = 8,
                            ChordMarks = [new TabChordMark { Column = 0, Text = "Fmaj7" }, new TabChordMark { Column = 4, Text = "G" }],
                            Notes =
                            [
                                new TabNote { Column = 0, StringIndex = 3, Fret = "3" },
                                new TabNote { Column = 1, StringIndex = 2, Fret = "2" },
                                new TabNote { Column = 2, StringIndex = 1, Fret = "1" },
                                new TabNote { Column = 3, StringIndex = 0, Fret = "0" },
                                new TabNote { Column = 4, StringIndex = 5, Fret = "3" },
                                new TabNote { Column = 5, StringIndex = 2, Fret = "0" },
                                new TabNote { Column = 6, StringIndex = 1, Fret = "0" },
                                new TabNote { Column = 7, StringIndex = 0, Fret = "3" }
                            ]
                        }
                    ]
                }
            ]
        };

        // 2. High-density 16-column Electric Guitar Solo showcase
        var soloSong = new SongModel
        {
            Title = "蓝调午夜 Solo",
            Artist = "电吉他示范",
            OriginalKey = "Am",
            SelectedKey = "Am",
            Bpm = 96,
            Category = LibraryData.CategoryElectricSolo,
            Favorite = true,
            ShowTabSections = true,
            Lines = [],
            TabSections =
            [
                new TabSection
                {
                    Kind = TabSectionKind.Intro,
                    Title = "主 Solo · A 小调蓝调",
                    InsertAfterLineIndex = -1,
                    TimeSignature = "4/4",
                    ColumnsPerBar = 16,
                    ShowRhythmStems = true,
                    Bars =
                    [
                        new TabBar
                        {
                            ColumnCount = 16,
                            RepeatStart = true,
                            ChordMarks = [new TabChordMark { Column = 0, Text = "Am7" }],
                            Notes =
                            [
                                new TabNote { Column = 0, StringIndex = 3, Fret = "5", LinkToNext = TabLinkKind.HammerOn },
                                new TabNote { Column = 1, StringIndex = 3, Fret = "7" },
                                new TabNote { Column = 2, StringIndex = 2, Fret = "5" },
                                new TabNote { Column = 4, StringIndex = 2, Fret = "7", Technique = TabNoteTechnique.BendFullVibrato },
                                new TabNote { Column = 8, StringIndex = 2, Fret = "7", LinkToNext = TabLinkKind.PullOff },
                                new TabNote { Column = 9, StringIndex = 2, Fret = "5" },
                                new TabNote { Column = 10, StringIndex = 3, Fret = "7" },
                                new TabNote { Column = 12, StringIndex = 2, Fret = "5", Technique = TabNoteTechnique.Vibrato }
                            ],
                            ColumnMetas =
                            [
                                new TabColumnMeta { Column = 0, Duration = TabDuration.Sixteenth, PalmMute = true },
                                new TabColumnMeta { Column = 1, Duration = TabDuration.Sixteenth },
                                new TabColumnMeta { Column = 2, Duration = TabDuration.Eighth },
                                new TabColumnMeta { Column = 4, Duration = TabDuration.Quarter, Accent = true },
                                new TabColumnMeta { Column = 8, Duration = TabDuration.Sixteenth, TupletGroup = 3 },
                                new TabColumnMeta { Column = 9, Duration = TabDuration.Sixteenth, TupletGroup = 3 },
                                new TabColumnMeta { Column = 10, Duration = TabDuration.Sixteenth, TupletGroup = 3 },
                                new TabColumnMeta { Column = 12, Duration = TabDuration.Quarter }
                            ]
                        },
                        new TabBar
                        {
                            ColumnCount = 16,
                            RepeatEnd = true,
                            RepeatCount = 2,
                            ChordMarks = [new TabChordMark { Column = 0, Text = "Dm7" }, new TabChordMark { Column = 8, Text = "E7#9" }],
                            Notes =
                            [
                                new TabNote { Column = 0, StringIndex = 1, Fret = "8", GraceFret = "6", GraceLink = TabLinkKind.Slide },
                                new TabNote { Column = 2, StringIndex = 1, Fret = "10", Technique = TabNoteTechnique.BendFull },
                                new TabNote { Column = 6, StringIndex = 0, Fret = "8" },
                                new TabNote { Column = 8, StringIndex = 0, Fret = "10", LinkToNext = TabLinkKind.Slide },
                                new TabNote { Column = 10, StringIndex = 0, Fret = "12", Technique = TabNoteTechnique.WideVibrato },
                                new TabNote { Column = 14, StringIndex = 1, Fret = "10" }
                            ],
                            ColumnMetas =
                            [
                                new TabColumnMeta { Column = 0, Duration = TabDuration.Eighth },
                                new TabColumnMeta { Column = 2, Duration = TabDuration.Quarter, Accent = true },
                                new TabColumnMeta { Column = 6, Duration = TabDuration.Eighth },
                                new TabColumnMeta { Column = 8, Duration = TabDuration.Eighth },
                                new TabColumnMeta { Column = 10, Duration = TabDuration.Quarter },
                                new TabColumnMeta { Column = 14, Duration = TabDuration.Eighth }
                            ]
                        }
                    ]
                }
            ]
        };

        var fingerstyleSong = new SongModel
        {
            Title = "秋日指弹小品",
            Artist = "指弹练习曲",
            OriginalKey = "D",
            SelectedKey = "D",
            Bpm = 76,
            Category = LibraryData.CategoryFingerstyle,
            Lines = [],
            TabSections = [vocalSong.TabSections[0].Clone()]
        };

        var folkCustomSong = new SongModel
        {
            Title = "风吹稻田",
            Artist = "民谣弹唱",
            OriginalKey = "G",
            SelectedKey = "G",
            Capo = "夹3品",
            Bpm = 88,
            Category = "民谣精选",
            Lines =
            [
                new LyricLine
                {
                    PartTitle = "主歌",
                    Text = "金色稻浪翻涌在夕阳下",
                    Chords = [new ChordPlacement { Position = 0, Name = "G" }, new ChordPlacement { Position = 6, Name = "D" }]
                }
            ]
        };

        var today = DateTime.Today;
        var lib = new LibraryData
        {
            Categories = new ObservableCollection<string>([.. LibraryData.DefaultCategories, "民谣精选"]),
            Songs = new ObservableCollection<SongModel>([vocalSong, soloSong, fingerstyleSong, folkCustomSong]),
            DrillBestBpms = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase)
            {
                ["spider_1234"] = 112,
                ["pentatonic_box1"] = 104,
                ["caged_shift_slide"] = 92
            },
            DrillBpmHistory = new Dictionary<string, List<DrillBpmHistoryEntry>>(StringComparer.OrdinalIgnoreCase)
            {
                ["spider_1234"] =
                [
                    new DrillBpmHistoryEntry { RecordedAt = today.AddDays(-6), Bpm = 82 },
                    new DrillBpmHistoryEntry { RecordedAt = today.AddDays(-4), Bpm = 90 },
                    new DrillBpmHistoryEntry { RecordedAt = today.AddDays(-2), Bpm = 102 },
                    new DrillBpmHistoryEntry { RecordedAt = today, Bpm = 112 }
                ]
            },
            WorkoutLogs =
            [
                new WorkoutLogEntry { DateKey = today.AddDays(-2).ToString("yyyy-MM-dd"), Minutes = 18, CompletedDrills = 3 },
                new WorkoutLogEntry { DateKey = today.AddDays(-1).ToString("yyyy-MM-dd"), Minutes = 25, CompletedDrills = 4 },
                new WorkoutLogEntry { DateKey = today.ToString("yyyy-MM-dd"), Minutes = 22, CompletedDrills = 3 }
            ],
            CompletedTheoryLessons = ["L01", "L02", "L03", "L04"],
            EarTotalCorrect = 46,
            EarTotalAttempts = 54,
            EarBestStreak = 11,
            TheoryNotes =
            [
                new TheoryNoteItem
                {
                    Title = "CAGED 五个把位顺滑衔接口诀",
                    Tag = "CAGED",
                    Content = "C-A-G-E-D 首尾相接覆盖全指板：E 形 8 品和 C 形 12 品共享同一组根音落点，即兴推弦时优先瞄准当前和弦 3 音与 5 音。",
                    TonicPitch = 0,
                    ScaleId = "major_pentatonic",
                    ShowCaged = true,
                    ActiveCagedFilter = "ALL"
                }
            ]
        };

        return (lib, vocalSong, soloSong);
    }
}
