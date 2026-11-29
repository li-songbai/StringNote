using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace Xianpu.Desktop;

public enum EarTrainerMode
{
    ScaleDegreeHunt = 0,
    ChordQualityQuiz = 1,
    ProgressionTranscriber = 2,
    NonDiatonicRadar = 3
}

public enum EarDifficulty
{
    Beginner = 0,
    Intermediate = 1,
    Master = 2
}

/// <summary>
/// Interactive Acoustic Guitar Ear-Training &amp; Song-Transcribing Stage ("👂 练耳扒谱室"):
/// - Mode 0: Scale Degree &amp; Fretboard Note Hunt (answer via degree buttons OR clicking directly on the 2D fretboard!)
/// - Mode 1: Chord Quality Blind Ear Quiz (Major / Minor / 7 / maj7 / m7 / sus4 / add9 / m7-5 with Strum/Arpeggio replay &amp; diagram reveal)
/// - Mode 2: 4-Bar Chord Progression Roman-Numeral Transcriber (single-bar replay, 4-slot builder, 1-click export to Progression tab)
/// - Mode 3: Secondary Dominant &amp; Modal Interchange Color Radar (spot V7/vi, iv, bVI-bVII, V7/ii, V7/IV vs pure diatonic)
/// </summary>
public sealed class EarTrainerStageView : UserControl, IDisposable
{
    private static readonly Brush SoftSurface = Freeze(new SolidColorBrush(Color.FromRgb(246, 248, 246)));
    private static readonly Brush CardBorder = Freeze(new SolidColorBrush(Color.FromRgb(220, 228, 223)));
    private static readonly Brush SegTrackBg = Freeze(new SolidColorBrush(Color.FromRgb(236, 240, 238)));
    private static readonly Brush WarmPaperBg = Freeze(new SolidColorBrush(Color.FromRgb(253, 251, 246)));
    private static readonly Brush WarmPaperBorder = Freeze(new SolidColorBrush(Color.FromRgb(232, 226, 211)));

    private readonly FretboardCanvas _fretboard;
    private readonly GuitarAudioService _audio;
    private readonly Func<LibraryData?> _getLibrary;
    private readonly Action _onLibraryMutated;
    private readonly Action<List<ProgressionStep>> _exportToProgressionTab;
    private readonly Action<string> _setStatus;
    private readonly Random _rng = new();
    private readonly DispatcherTimer _seqTimer = new();

    private EarTrainerMode _mode = EarTrainerMode.ScaleDegreeHunt;
    private EarDifficulty _difficulty = EarDifficulty.Beginner;
    private bool _fixedKeyRoot = true;
    private int _currentStreak;
    private bool _questionSolved;

    // UI Controls
    private readonly Dictionary<EarTrainerMode, Button> _modeBtns = [];
    private readonly Dictionary<EarDifficulty, Button> _diffBtns = [];
    private Button _fixedRootToggleBtn = null!;
    private TextBlock _statsBadgeText = null!;
    private TextBlock _questionTitleText = null!;
    private TextBlock _questionSubText = null!;
    private WrapPanel _replayBarWrap = null!;
    private StackPanel _workspacePanel = null!;
    private Border _feedbackBanner = null!;
    private TextBlock _feedbackTitleText = null!;
    private TextBlock _feedbackBodyText = null!;
    private ChordDiagramView _revealDiagram = null!;
    private Border _revealDiagramBox = null!;
    private Button _nextQuestionBtn = null!;

    // Mode 0 State (Scale Degree & Fretboard Hunt)
    private int _targetMidi = 60;
    private int _targetStringIdx = 2;
    private int _targetFret = 5;
    private string _targetDegreeLabel = "1";
    private int _anchorTonicMidi = 48;

    // Mode 1 State (Chord Quality Quiz)
    private int _quizChordRootPc;
    private string _quizChordSuffix = "";
    private string _quizChordSymbol = "C";
    private string _quizChordCue = "";
    private ChordShape? _quizChordShape;

    // Mode 2 State (4-Bar Progression Transcriber)
    private List<(string Roman, string ChordSymbol, ChordShape Shape)> _progQuizBars = [];
    private readonly string[] _progUserGuesses = new string[4];
    private int _progSelectedSlot;
    private int _progPlayingBarIdx = -1;
    private WrapPanel _progSlotsWrap = null!;

    // Mode 3 State (Non-Diatonic Color Radar)
    private string _radarCorrectTag = "";
    private string _radarExplanation = "";
    private List<(string Roman, string ChordSymbol, ChordShape Shape)> _radarBars = [];

    // Async playback queue for multi-chord or anchor->target sequences
    private readonly Queue<Action> _playbackSteps = new();
    private bool _disposed;

    public EarTrainerStageView(
        FretboardCanvas fretboard,
        GuitarAudioService audio,
        Func<LibraryData?> getLibrary,
        Action onLibraryMutated,
        Action<List<ProgressionStep>> exportToProgressionTab,
        Action<string> setStatus)
    {
        _fretboard = fretboard;
        _audio = audio;
        _getLibrary = getLibrary;
        _onLibraryMutated = onLibraryMutated;
        _exportToProgressionTab = exportToProgressionTab;
        _setStatus = setStatus;

        _seqTimer.Tick += OnSequenceTimerTick;
        Content = BuildLayout();
        UpdateModeAndDifficultyStyles();
        RefreshStatsBadge();
        GenerateNewQuestion(playAudio: false);
    }

    public void OnTabActivated()
    {
        _fretboard.HighlightedChord = null;
        _fretboard.JamTargetColorMode = false;
        _fretboard.Refresh();
        RefreshStatsBadge();
        if (_progQuizBars.Count == 0 && _mode == EarTrainerMode.ProgressionTranscriber)
            GenerateNewQuestion(playAudio: false);
    }

    public void StopPlayback()
    {
        _seqTimer.Stop();
        _playbackSteps.Clear();
        _progPlayingBarIdx = -1;
        if (_mode == EarTrainerMode.ProgressionTranscriber && _progSlotsWrap is not null)
            RebuildProgressionSlotsVisual();
    }

    public void OnFretboardClicked(int stringIdx, int fret, int midi)
    {
        if (_mode != EarTrainerMode.ScaleDegreeHunt || _questionSolved)
            return;

        var clickedPc = ((midi % 12) + 12) % 12;
        var targetPc = ((_targetMidi % 12) + 12) % 12;
        var deg = MusicTheoryCatalog.GetDegreeLabel(clickedPc, _fretboard.TonicPitch);
        SubmitDegreeGuess(deg, clickedPc == targetPc, fromFretboard: true, clickedMidi: midi);
    }

    private UIElement BuildLayout()
    {
        var scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        var root = new StackPanel();

        // ─── Top Bar: 4 Modes + Difficulty + Stats Badge ─────────────────────────
        var topBar = new Border
        {
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(12, 8, 12, 8),
            Margin = new Thickness(0, 0, 0, 12)
        };
        var topDock = new DockPanel();

        var statsPill = new Border
        {
            Background = AppDialogs.AccentLightBrush,
            BorderBrush = new SolidColorBrush(Color.FromRgb(148, 191, 164)),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12),
            Padding = new Thickness(10, 4, 10, 4),
            VerticalAlignment = VerticalAlignment.Center
        };
        _statsBadgeText = new TextBlock
        {
            FontSize = 11.5,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.AccentHoverBrush
        };
        statsPill.Child = _statsBadgeText;
        DockPanel.SetDock(statsPill, Dock.Right);
        topDock.Children.Add(statsPill);

        var leftControls = new WrapPanel { VerticalAlignment = VerticalAlignment.Center };

        var modeSeg = CreateSegContainer();
        modeSeg.Margin = new Thickness(0, 2, 10, 2);
        var modeStack = (StackPanel)modeSeg.Child;
        (EarTrainerMode Mode, string Label)[] modes =
        [
            (EarTrainerMode.ScaleDegreeHunt, "🎯 单音/音级寻音"),
            (EarTrainerMode.ChordQualityQuiz, "🎸 和弦色彩盲听"),
            (EarTrainerMode.ProgressionTranscriber, "🎼 四小节级数扒谱"),
            (EarTrainerMode.NonDiatonicRadar, "⚡ 离调借用雷达")
        ];
        foreach (var (m, lb) in modes)
        {
            var targetM = m;
            var btn = CreateSegBtn(lb);
            btn.Click += (_, _) =>
            {
                _mode = targetM;
                UpdateModeAndDifficultyStyles();
                GenerateNewQuestion(playAudio: true);
            };
            _modeBtns[m] = btn;
            modeStack.Children.Add(btn);
        }
        leftControls.Children.Add(modeSeg);

        var diffSeg = CreateSegContainer();
        diffSeg.Margin = new Thickness(0, 2, 10, 2);
        var diffStack = (StackPanel)diffSeg.Child;
        (EarDifficulty Diff, string Label)[] diffs =
        [
            (EarDifficulty.Beginner, "入门"),
            (EarDifficulty.Intermediate, "进阶"),
            (EarDifficulty.Master, "大师")
        ];
        foreach (var (d, lb) in diffs)
        {
            var targetD = d;
            var btn = CreateSegBtn(lb);
            btn.Click += (_, _) =>
            {
                _difficulty = targetD;
                UpdateModeAndDifficultyStyles();
                GenerateNewQuestion(playAudio: true);
            };
            _diffBtns[d] = btn;
            diffStack.Children.Add(btn);
        }
        leftControls.Children.Add(diffSeg);

        _fixedRootToggleBtn = CreatePillBtn("⚓ 锚定当前调号", isPrimary: false,
            toolTip: "开启时围绕上方指板当前调号出题（适合建立首调相对音感）；关闭时随机 12 音根音盲测");
        _fixedRootToggleBtn.Margin = new Thickness(0, 2, 0, 2);
        _fixedRootToggleBtn.Click += (_, _) =>
        {
            _fixedKeyRoot = !_fixedKeyRoot;
            UpdateModeAndDifficultyStyles();
            GenerateNewQuestion(playAudio: true);
        };
        leftControls.Children.Add(_fixedRootToggleBtn);

        topDock.Children.Add(leftControls);
        topBar.Child = topDock;
        root.Children.Add(topBar);

        // ─── Main Interactive Challenge Card ─────────────────────────────────────
        var mainCard = new Border
        {
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12),
            Padding = new Thickness(18, 16, 18, 16)
        };
        var mainStack = new StackPanel();

        var headerDock = new DockPanel { Margin = new Thickness(0, 0, 0, 12) };
        _nextQuestionBtn = CreatePillBtn("下一题 →", isPrimary: true);
        _nextQuestionBtn.Padding = new Thickness(14, 6, 14, 6);
        _nextQuestionBtn.Click += (_, _) => GenerateNewQuestion(playAudio: true);
        DockPanel.SetDock(_nextQuestionBtn, Dock.Right);
        headerDock.Children.Add(_nextQuestionBtn);

        var titleStack = new StackPanel { Margin = new Thickness(0, 0, 12, 0) };
        _questionTitleText = new TextBlock
        {
            FontSize = 16,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush
        };
        _questionSubText = new TextBlock
        {
            FontSize = 12,
            Foreground = AppDialogs.MutedBrush,
            Margin = new Thickness(0, 4, 0, 0),
            TextWrapping = TextWrapping.Wrap
        };
        titleStack.Children.Add(_questionTitleText);
        titleStack.Children.Add(_questionSubText);
        headerDock.Children.Add(titleStack);
        mainStack.Children.Add(headerDock);

        // Audio Replay Strip
        _replayBarWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 14) };
        mainStack.Children.Add(_replayBarWrap);

        // Dynamic Answer Workspace
        _workspacePanel = new StackPanel { Margin = new Thickness(0, 0, 0, 12) };
        mainStack.Children.Add(_workspacePanel);

        // Feedback + Chord Reveal Banner
        _feedbackBanner = new Border
        {
            Visibility = Visibility.Collapsed,
            Background = WarmPaperBg,
            BorderBrush = WarmPaperBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(14, 10, 14, 10)
        };
        var fbDock = new DockPanel();
        _revealDiagram = new ChordDiagramView { Width = 92, Height = 110 };
        _revealDiagramBox = new Border
        {
            Visibility = Visibility.Collapsed,
            Background = Brushes.White,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(6, 4, 6, 4),
            Margin = new Thickness(0, 0, 14, 0),
            Child = _revealDiagram
        };
        DockPanel.SetDock(_revealDiagramBox, Dock.Left);
        fbDock.Children.Add(_revealDiagramBox);

        var fbTextStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        _feedbackTitleText = new TextBlock { FontSize = 13.5, FontWeight = FontWeights.Bold, Margin = new Thickness(0, 0, 0, 4) };
        _feedbackBodyText = new TextBlock { FontSize = 12, Foreground = AppDialogs.BodyBrush, TextWrapping = TextWrapping.Wrap, LineHeight = 19 };
        fbTextStack.Children.Add(_feedbackTitleText);
        fbTextStack.Children.Add(_feedbackBodyText);
        fbDock.Children.Add(fbTextStack);
        _feedbackBanner.Child = fbDock;
        mainStack.Children.Add(_feedbackBanner);

        mainCard.Child = mainStack;
        root.Children.Add(mainCard);

        scroll.Content = root;
        return scroll;
    }

    // ─── Question Generation & Audio Playback ────────────────────────────────────

    private void GenerateNewQuestion(bool playAudio)
    {
        StopPlayback();
        _questionSolved = false;
        _feedbackBanner.Visibility = Visibility.Collapsed;
        _revealDiagramBox.Visibility = Visibility.Collapsed;
        _fretboard.HighlightedChord = null;
        _fretboard.Refresh();

        switch (_mode)
        {
            case EarTrainerMode.ScaleDegreeHunt:
                SetupScaleDegreeQuestion();
                break;
            case EarTrainerMode.ChordQualityQuiz:
                SetupChordQualityQuestion();
                break;
            case EarTrainerMode.ProgressionTranscriber:
                SetupProgressionQuestion();
                break;
            case EarTrainerMode.NonDiatonicRadar:
                SetupNonDiatonicRadarQuestion();
                break;
        }

        if (playAudio)
            PlayCurrentQuestionAudio();
    }

    private void PlayCurrentQuestionAudio()
    {
        StopPlayback();

        switch (_mode)
        {
            case EarTrainerMode.ScaleDegreeHunt:
                // Play Tonic Anchor -> 520ms -> Mystery Note
                _audio.PlayNote(_anchorTonicMidi, 620);
                _playbackSteps.Enqueue(() => _audio.PlayNote(_targetMidi, 1050));
                _seqTimer.Interval = TimeSpan.FromMilliseconds(560);
                _seqTimer.Start();
                break;

            case EarTrainerMode.ChordQualityQuiz:
                if (_quizChordShape is not null)
                    _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(_quizChordShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);
                break;

            case EarTrainerMode.ProgressionTranscriber:
                PlayChordBarSequence(_progQuizBars, updateSlotsVisual: true);
                break;

            case EarTrainerMode.NonDiatonicRadar:
                PlayChordBarSequence(_radarBars, updateSlotsVisual: false);
                break;
        }
    }

    private void PlayChordBarSequence(List<(string Roman, string ChordSymbol, ChordShape Shape)> bars, bool updateSlotsVisual)
    {
        if (bars.Count == 0) return;

        void TriggerBar(int bIdx)
        {
            _progPlayingBarIdx = bIdx;
            if (updateSlotsVisual)
                RebuildProgressionSlotsVisual();
            var notes = MusicTheoryCatalog.GetChordMidiNotes(bars[bIdx].Shape, _fretboard.Tuning, _fretboard.Capo);
            _audio.PlayChord(notes, arpeggio: false);
        }

        TriggerBar(0);
        for (var i = 1; i < bars.Count; i++)
        {
            var idx = i;
            _playbackSteps.Enqueue(() => TriggerBar(idx));
        }
        _playbackSteps.Enqueue(() =>
        {
            _progPlayingBarIdx = -1;
            if (updateSlotsVisual)
                RebuildProgressionSlotsVisual();
        });

        _seqTimer.Interval = TimeSpan.FromMilliseconds(1050);
        _seqTimer.Start();
    }

    private void OnSequenceTimerTick(object? sender, EventArgs e)
    {
        if (_playbackSteps.Count == 0)
        {
            _seqTimer.Stop();
            return;
        }
        var next = _playbackSteps.Dequeue();
        next();
        if (_playbackSteps.Count == 0)
            _seqTimer.Stop();
    }

    // ─── Mode 0: Scale Degree & Fretboard Note Hunt ──────────────────────────────

    private void SetupScaleDegreeQuestion()
    {
        var tonic = _fretboard.TonicPitch;
        var pf = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
        var keyName = $"{MusicTheoryCatalog.NoteName(tonic, pf)} {(_fretboard.Scale.IsMinorFamily ? "小调" : "大调")}";

        int[] allowedSemis = _difficulty switch
        {
            EarDifficulty.Beginner => _fretboard.Scale.IsMinorFamily ? [0, 3, 5, 7, 10] : [0, 2, 4, 7, 9],
            EarDifficulty.Intermediate => _fretboard.Scale.IsMinorFamily ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11],
            _ => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
        };

        var candidates = new List<(int Str, int Fret, int Midi, int Semi)>();
        var minF = Math.Max(_fretboard.Capo, 2);
        var maxF = Math.Min(FretboardCanvas.TotalFrets, minF + 5);
        for (var s = 1; s <= 5; s++)
        {
            for (var f = minF; f <= maxF; f++)
            {
                var midi = _fretboard.Tuning.OpenMidi[s] + f;
                var semi = ((midi - tonic) % 12 + 12) % 12;
                if (allowedSemis.Contains(semi))
                    candidates.Add((s, f, midi, semi));
            }
        }

        if (candidates.Count == 0)
            candidates.Add((2, _fretboard.Capo + 2, _fretboard.Tuning.OpenMidi[2] + _fretboard.Capo + 2, 0));

        var pick = candidates[_rng.Next(candidates.Count)];
        _targetStringIdx = pick.Str;
        _targetFret = pick.Fret;
        _targetMidi = pick.Midi;
        _targetDegreeLabel = MusicTheoryCatalog.GetDegreeLabel(_targetMidi % 12, tonic);

        // Choose a comfortable mid-low tonic anchor near C3..B3 (MIDI 48..59)
        _anchorTonicMidi = 48 + tonic;
        if (_anchorTonicMidi > _targetMidi - 2)
            _anchorTonicMidi -= 12;

        _questionTitleText.Text = $"🎯 听音辨级（当前锚定：{keyName}）";
        _questionSubText.Text = "系统会先弹响本调主音「1 级」作为参照，随后弹响目标音。你可以点选下方音级按钮，或直接在上方吉他指板点击对应音作答！";

        _replayBarWrap.Children.Clear();
        var replayBothBtn = CreatePillBtn("🔊 重听（1级参照 → 目标音）", isPrimary: true);
        replayBothBtn.Margin = new Thickness(0, 0, 8, 4);
        replayBothBtn.Click += (_, _) => PlayCurrentQuestionAudio();

        var replayTargetBtn = CreatePillBtn("▶ 只听目标音", isPrimary: false);
        replayTargetBtn.Margin = new Thickness(0, 0, 8, 4);
        replayTargetBtn.Click += (_, _) => _audio.PlayNote(_targetMidi, 1050);

        var replayRootBtn = CreatePillBtn("⚓ 只听 1 级主音", isPrimary: false);
        replayRootBtn.Margin = new Thickness(0, 0, 0, 4);
        replayRootBtn.Click += (_, _) => _audio.PlayNote(_anchorTonicMidi, 900);

        _replayBarWrap.Children.Add(replayBothBtn);
        _replayBarWrap.Children.Add(replayTargetBtn);
        _replayBarWrap.Children.Add(replayRootBtn);

        _workspacePanel.Children.Clear();
        var btnWrap = new WrapPanel();
        foreach (var semi in allowedSemis)
        {
            var deg = MusicTheoryCatalog.GetDegreeLabel((tonic + semi) % 12, tonic);
            var noteName = MusicTheoryCatalog.NoteName((tonic + semi) % 12, pf);
            var isTarget = semi == pick.Semi;
            var btn = CreateAnswerCardButton($"{deg} 级", $"({noteName})", minWidth: 74);
            btn.Click += (_, _) => SubmitDegreeGuess(deg, isTarget, fromFretboard: false, clickedMidi: _anchorTonicMidi + semi);
            btnWrap.Children.Add(btn);
        }
        _workspacePanel.Children.Add(btnWrap);
    }

    private void SubmitDegreeGuess(string guessedDeg, bool isCorrect, bool fromFretboard, int clickedMidi)
    {
        if (_questionSolved) return;

        var pf = MusicTheoryCatalog.PreferFlatsForTonic(_fretboard.TonicPitch);
        var targetNote = MusicTheoryCatalog.MidiToNoteWithOctave(_targetMidi, pf);

        if (isCorrect)
        {
            _questionSolved = true;
            RecordAttempt(correct: true);
            _fretboard.FlashNote(_targetStringIdx, _targetFret, 900);
            _audio.PlayNote(_targetMidi, 950);
            ShowFeedback(
                success: true,
                $"✓ 回答精准！正是 {_targetDegreeLabel} 级（{targetNote} · {6 - _targetStringIdx}弦{_targetFret}品）",
                DescribeDegreeEarCue(_targetDegreeLabel));
        }
        else
        {
            RecordAttempt(correct: false);
            if (!fromFretboard)
                _audio.PlayNote(clickedMidi, 600);
            ShowFeedback(
                success: false,
                $"× 刚才点选的是 {guessedDeg} 级，再对比听一次目标音！",
                "小技巧：在心里把目标音顺着音阶往下哼回到 1 级主音（例如 3→2→1 走了三步就是 3 级），立刻就能锁定级数。");
        }
    }

    private static string DescribeDegreeEarCue(string deg) => deg switch
    {
        "1" => "【听感特征】1 级主音：完全静止、落叶归根的终点稳定感。",
        "2" => "【听感特征】2 级上主音：悬在半空的过渡感，天然想落回 1 级或推向 3 级。",
        "b3" => "【听感特征】b3 小三度：瞬间赋予音乐深沉、叙事或蓝调忧郁色彩。",
        "3" => "【听感特征】3 级大三度：温暖明亮的阳光色彩，决定大调性格的灵魂音。",
        "4" => "【听感特征】4 级纯四度：开阔且带轻微紧绷感，极易半音下行解决到 3 级。",
        "5" => "【听感特征】5 级纯五度：仅次于根音的英雄式空灵支撑音，明亮有力。",
        "b6" or "6" => "【听感特征】6 级音：温柔抒情的田园/叙事感（五声音阶高频落点）。",
        "b7" => "【听感特征】b7 降七级：摇滚、民谣与属七和弦最具律动冲劲的特征音。",
        "7" => "【听感特征】7 级导音：距离高八度主音仅差半音，带着强烈的向上吸附张力！",
        _ => "【听感特征】变化半音色彩音：自带爵士/布鲁斯擦音张力，常向邻近顺阶音半音解决。"
    };

    // ─── Mode 1: Chord Quality Blind Ear Quiz ────────────────────────────────────

    private void SetupChordQualityQuestion()
    {
        (string Suffix, string Label, string Cue)[] pool = _difficulty switch
        {
            EarDifficulty.Beginner =>
            [
                ("", "大三和弦 (Major)", "明亮、开阔、圆满正气（1–3–5）。"),
                ("m", "小三和弦 (Minor)", "柔和、伤感、内敛叙事（b3 音是识别关键）。"),
                ("7", "属七和弦 (Dom 7)", "大三和弦里混入 b7，产生明显的蓝调感与想回主和弦的推力。")
            ],
            EarDifficulty.Intermediate =>
            [
                ("", "大三和弦 (Major)", "纯净明亮，不带七音与挂留摩擦。"),
                ("m", "小三和弦 (Minor)", "纯净柔和的暗色三和弦。"),
                ("7", "属七和弦 (Dom 7)", "内含 3 与 b7 的三全音张力，蓝调/副属味十足。"),
                ("maj7", "大七和弦 (Maj7)", "都市梦幻、慵懒漂浮的高级温柔感（1–3–5–7）。"),
                ("m7", "小七和弦 (m7)", "比小三和弦更松弛圆润，R&B 与流行最常用小和弦。"),
                ("sus4", "挂四和弦 (sus4)", "4 音取代 3 音，失去大小调倾向，像悬在空中等待落回 3 音。")
            ],
            _ =>
            [
                ("", "大三 (Major)", "纯净明亮三和弦。"),
                ("m", "小三 (Minor)", "柔和暗色三和弦。"),
                ("7", "属七 (Dom 7)", "三全音张力，强烈推进感。"),
                ("maj7", "大七 (Maj7)", "梦幻温暖大七度色彩。"),
                ("m7", "小七 (m7)", "温润松弛的都市小七色彩。"),
                ("sus4", "挂四 (sus4)", "4 音悬停感，渴望解决到 3 音。"),
                ("add9", "加九 (add9)", "在大三和弦高音点缀清脆 9 音，现代民谣指弹水晶质感。"),
                ("m7-5", "半减七 (m7-5)", "小三+减五度，带着浓郁电影悬疑与爵士 iiø7 深情感。")
            ]
        };

        _quizChordRootPc = _fixedKeyRoot ? _fretboard.TonicPitch : _rng.Next(12);
        var chosen = pool[_rng.Next(pool.Length)];
        _quizChordSuffix = chosen.Suffix;
        _quizChordCue = chosen.Cue;
        var pf = MusicTheoryCatalog.PreferFlatsForTonic(_quizChordRootPc);
        _quizChordSymbol = MusicTheoryCatalog.NoteName(_quizChordRootPc, pf) + chosen.Suffix;
        _quizChordShape = ChordCatalog.ByName(_quizChordSymbol)
            ?? ChordVoicingEngine.DeriveCandidatesForTuning(_quizChordSymbol, _fretboard.Tuning, _fretboard.Capo, 1).FirstOrDefault();

        _questionTitleText.Text = _fixedKeyRoot
            ? $"🎸 和弦色彩盲听（固定根音：{MusicTheoryCatalog.NoteName(_quizChordRootPc, pf)}）"
            : "🎸 和弦色彩盲听（随机根音）";
        _questionSubText.Text = "仔细分辨和弦内部的明暗（大三 vs 小三）、悬停感（sus4）或高音延伸色彩（7 / maj7 / add9）：";

        _replayBarWrap.Children.Clear();
        var strumBtn = CreatePillBtn("🔊 扫弦重听", isPrimary: true);
        strumBtn.Margin = new Thickness(0, 0, 8, 4);
        strumBtn.Click += (_, _) =>
        {
            if (_quizChordShape is not null)
                _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(_quizChordShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);
        };

        var arpBtn = CreatePillBtn("▶ 分解逐弦听（听清内音！）", isPrimary: false);
        arpBtn.Margin = new Thickness(0, 0, 0, 4);
        arpBtn.Click += (_, _) =>
        {
            if (_quizChordShape is not null)
                _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(_quizChordShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: true);
        };

        _replayBarWrap.Children.Add(strumBtn);
        _replayBarWrap.Children.Add(arpBtn);

        _workspacePanel.Children.Clear();
        var wrap = new WrapPanel();
        foreach (var opt in pool)
        {
            var isMatch = string.Equals(opt.Suffix, _quizChordSuffix, StringComparison.Ordinal);
            var btn = CreateAnswerCardButton(opt.Label, string.IsNullOrEmpty(opt.Suffix) ? "R-3-5" : $"后缀 {opt.Suffix}", minWidth: 132);
            btn.Click += (_, _) =>
            {
                if (_questionSolved) return;
                if (isMatch)
                {
                    _questionSolved = true;
                    RecordAttempt(true);
                    if (_quizChordShape is not null)
                    {
                        _fretboard.HighlightedChord = _quizChordShape;
                        _fretboard.Refresh();
                        _revealDiagram.Shape = _quizChordShape;
                        _revealDiagramBox.Visibility = Visibility.Visible;
                        _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(_quizChordShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);
                    }
                    ShowFeedback(true, $"✓ 听感敏锐！正是「{_quizChordSymbol}」（{opt.Label}）", _quizChordCue);
                }
                else
                {
                    RecordAttempt(false);
                    var wrongSym = MusicTheoryCatalog.NoteName(_quizChordRootPc, pf) + opt.Suffix;
                    if (ChordCatalog.ByName(wrongSym) is { } wShape)
                        _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(wShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);
                    ShowFeedback(false, $"× 刚才点击并播放的是「{wrongSym}」，点上方「分解逐弦听」再抓一次色彩差异！",
                        "对比窍门：先判断是明亮（大）还是柔和（小），再听最高音有没有梦幻大七（maj7）、蓝调降七（7）或悬停感（sus4）。");
                }
            };
            wrap.Children.Add(btn);
        }
        _workspacePanel.Children.Add(wrap);
    }

    // ─── Mode 2: 4-Bar Progression Roman-Numeral Transcriber ─────────────────────

    private void SetupProgressionQuestion()
    {
        var tonic = _fretboard.TonicPitch;
        var isMinor = _fretboard.Scale.IsMinorFamily;
        var pf = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
        var keyName = $"{MusicTheoryCatalog.NoteName(tonic, pf)} {(isMinor ? "小调" : "大调")}";

        string[][] templates = _difficulty switch
        {
            EarDifficulty.Beginner =>
            [
                ["I", "V", "vi", "IV"],
                ["I", "vi", "IV", "V"],
                ["I", "IV", "V", "I"],
                ["vi", "IV", "I", "V"],
                ["IV", "V", "I", "vi"]
            ],
            EarDifficulty.Intermediate =>
            [
                ["IV", "V", "iii", "vi"],
                ["I", "iii", "IV", "V"],
                ["ii", "V", "I", "vi"],
                ["vi", "ii", "V", "I"],
                ["I", "V", "vi", "iii"]
            ],
            _ =>
            [
                ["I", "V7/vi", "vi", "IV"],
                ["I", "IV", "iv", "I"],
                ["I", "V", "bVII", "IV"],
                ["IV", "iv", "iii", "vi"],
                ["I", "V7/ii", "ii", "V"]
            ]
        };

        var chosen = templates[_rng.Next(templates.Length)];
        _progQuizBars = chosen.Select(r =>
        {
            var sym = RomanTokenToChordSymbol(r, tonic, pf);
            var sh = ChordCatalog.ByName(sym) ?? new ChordShape { Id = sym, Name = sym, Frets = [null, 3, 2, 0, 1, 0] };
            return (Roman: r, ChordSymbol: sym, Shape: sh);
        }).ToList();

        for (var i = 0; i < 4; i++) _progUserGuesses[i] = "";
        _progSelectedSlot = 0;

        _questionTitleText.Text = $"🎼 四小节和弦级数听写（当前调号：{keyName}）";
        _questionSubText.Text = "像真实扒歌一样：先听完整 4 小节低音走向与明暗起伏（也可点任意小节单独重听），用下方罗马级数填满 4 个小节！";

        _replayBarWrap.Children.Clear();
        var playAllBtn = CreatePillBtn("🔊 连播完整 4 小节", isPrimary: true);
        playAllBtn.Margin = new Thickness(0, 0, 8, 4);
        playAllBtn.Click += (_, _) => PlayCurrentQuestionAudio();

        var playTonicBtn = CreatePillBtn($"⚓ 听 I 级主和弦 ({RomanTokenToChordSymbol("I", tonic, pf)})", isPrimary: false);
        playTonicBtn.Margin = new Thickness(0, 0, 8, 4);
        playTonicBtn.Click += (_, _) =>
        {
            var iShape = ChordCatalog.ByName(RomanTokenToChordSymbol("I", tonic, pf));
            if (iShape is not null)
                _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(iShape, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);
        };

        var checkBtn = CreatePillBtn("✓ 核对答案", isPrimary: false);
        checkBtn.Margin = new Thickness(0, 0, 0, 4);
        checkBtn.Click += (_, _) => CheckProgressionAnswer();

        _replayBarWrap.Children.Add(playAllBtn);
        _replayBarWrap.Children.Add(playTonicBtn);
        _replayBarWrap.Children.Add(checkBtn);

        _workspacePanel.Children.Clear();
        _progSlotsWrap = new WrapPanel { Margin = new Thickness(0, 0, 0, 10) };
        _workspacePanel.Children.Add(_progSlotsWrap);
        RebuildProgressionSlotsVisual();

        string[] choiceTokens = _difficulty switch
        {
            EarDifficulty.Beginner => ["I", "IV", "V", "vi"],
            EarDifficulty.Intermediate => ["I", "ii", "iii", "IV", "V", "vi"],
            _ => ["I", "ii", "iii", "IV", "V", "vi", "iv", "V7/vi", "V7/ii", "bVII"]
        };

        var chipsWrap = new WrapPanel();
        foreach (var tok in choiceTokens)
        {
            var token = tok;
            var symHint = RomanTokenToChordSymbol(token, tonic, pf);
            var btn = CreateAnswerCardButton(token, symHint, minWidth: 80);
            btn.Click += (_, _) =>
            {
                if (_questionSolved) return;
                _progUserGuesses[_progSelectedSlot] = token;
                if (_progSelectedSlot < 3) _progSelectedSlot++;
                RebuildProgressionSlotsVisual();

                if (_progUserGuesses.All(g => !string.IsNullOrEmpty(g)))
                    CheckProgressionAnswer();
            };
            chipsWrap.Children.Add(btn);
        }
        _workspacePanel.Children.Add(chipsWrap);
    }

    private void RebuildProgressionSlotsVisual()
    {
        if (_progSlotsWrap is null) return;
        _progSlotsWrap.Children.Clear();

        for (var i = 0; i < 4; i++)
        {
            var slotIdx = i;
            var isSel = !_questionSolved && slotIdx == _progSelectedSlot;
            var isPlaying = slotIdx == _progPlayingBarIdx;
            var guess = _progUserGuesses[i];
            var isRight = _questionSolved && string.Equals(guess, _progQuizBars[i].Roman, StringComparison.Ordinal);

            var borderBrush = _questionSolved
                ? (isRight ? AppDialogs.AccentBrush : AppDialogs.DangerBrush)
                : (isPlaying ? new SolidColorBrush(Color.FromRgb(217, 119, 6)) : (isSel ? AppDialogs.AccentBrush : CardBorder));

            var slotCard = new Border
            {
                Width = 128,
                Background = isSel || isPlaying ? AppDialogs.AccentLightBrush : SoftSurface,
                BorderBrush = borderBrush,
                BorderThickness = new Thickness(isSel || isPlaying || _questionSolved ? 2.0 : 1.0),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(10, 8, 10, 8),
                Margin = new Thickness(0, 0, 10, 6),
                Cursor = Cursors.Hand
            };

            var st = new StackPanel();
            var topRow = new DockPanel();
            var soloBtn = new Button
            {
                Content = "▶ 单听",
                FontSize = 10,
                Padding = new Thickness(5, 1, 5, 1),
                Background = Brushes.White,
                BorderBrush = CardBorder,
                BorderThickness = new Thickness(1),
                Cursor = Cursors.Hand
            };
            soloBtn.Click += (_, e) =>
            {
                e.Handled = true;
                if (slotIdx < _progQuizBars.Count)
                {
                    var sh = _progQuizBars[slotIdx].Shape;
                    _audio.PlayChord(MusicTheoryCatalog.GetChordMidiNotes(sh, _fretboard.Tuning, _fretboard.Capo), arpeggio: false);
                }
            };
            DockPanel.SetDock(soloBtn, Dock.Right);
            topRow.Children.Add(soloBtn);
            topRow.Children.Add(new TextBlock { Text = $"第 {i + 1} 小节", FontSize = 10.5, Foreground = AppDialogs.MutedBrush, VerticalAlignment = VerticalAlignment.Center });
            st.Children.Add(topRow);

            var mainLabel = _questionSolved
                ? $"{_progQuizBars[i].Roman} ({_progQuizBars[i].ChordSymbol})"
                : (string.IsNullOrEmpty(guess) ? "？ 待填" : guess);

            st.Children.Add(new TextBlock
            {
                Text = mainLabel,
                FontSize = 16,
                FontWeight = FontWeights.Bold,
                Foreground = string.IsNullOrEmpty(guess) && !_questionSolved ? AppDialogs.MutedBrush : AppDialogs.TitleBrush,
                Margin = new Thickness(0, 6, 0, 2)
            });

            slotCard.Child = st;
            slotCard.MouseLeftButtonDown += (_, _) =>
            {
                if (_questionSolved) return;
                _progSelectedSlot = slotIdx;
                RebuildProgressionSlotsVisual();
            };
            _progSlotsWrap.Children.Add(slotCard);
        }
    }

    private void CheckProgressionAnswer()
    {
        if (_questionSolved || _progQuizBars.Count < 4) return;
        if (_progUserGuesses.Any(string.IsNullOrEmpty))
        {
            _setStatus("请先填满全部 4 个小节再核对！");
            return;
        }

        var allCorrect = true;
        for (var i = 0; i < 4; i++)
        {
            if (!string.Equals(_progUserGuesses[i], _progQuizBars[i].Roman, StringComparison.Ordinal))
                allCorrect = false;
        }

        if (allCorrect)
        {
            _questionSolved = true;
            RecordAttempt(true);
            RebuildProgressionSlotsVisual();
            var summary = string.Join("  →  ", _progQuizBars.Select(b => $"{b.Roman}({b.ChordSymbol})"));
            ShowFeedback(true, $"✓ 四小节全中！真实走向：{summary}", "你已经掌握了流行扒歌最核心的首调级数听辨力！可点击右上角「下一题」继续强化，或导入进行台练即兴。");

            var sendBtn = CreatePillBtn("📥 送入「和弦进行台」练即兴", isPrimary: false);
            sendBtn.Margin = new Thickness(8, 0, 0, 4);
            sendBtn.Click += (_, _) =>
            {
                var steps = _progQuizBars.Select(b => new ProgressionStep(b.ChordSymbol, b.Roman, 4)).ToList();
                _exportToProgressionTab(steps);
            };
            _replayBarWrap.Children.Add(sendBtn);
        }
        else
        {
            RecordAttempt(false);
            var correctCount = Enumerable.Range(0, 4).Count(i => string.Equals(_progUserGuesses[i], _progQuizBars[i].Roman, StringComparison.Ordinal));
            var firstWrong = Enumerable.Range(0, 4).First(i => !string.Equals(_progUserGuesses[i], _progQuizBars[i].Roman, StringComparison.Ordinal));
            _progSelectedSlot = firstWrong;
            RebuildProgressionSlotsVisual();
            ShowFeedback(false,
                $"已命中 {correctCount} / 4 小节（第 {firstWrong + 1} 小节有误，已为你定位到该小节）",
                "扒谱实战技巧：点小节右上角「▶ 单听」重点听最低音和明暗——明亮开阔多为 I / IV / V，柔和内敛多为 vi / ii / iii！");
        }
    }

    // ─── Mode 3: Non-Diatonic Color Radar ────────────────────────────────────────

    private void SetupNonDiatonicRadarQuestion()
    {
        var tonic = _fretboard.TonicPitch;
        var pf = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
        var keyName = $"{MusicTheoryCatalog.NoteName(tonic, pf)} 大调";

        (string Tag, string[] Romans, string Explain)[] pool =
        [
            ("全顺阶调内自然进行", ["I", "V", "vi", "IV"], "四个和弦全部由本调自然七声音阶构成，平稳顺畅，没有任何调外变音刺激。"),
            ("V7/vi 副属离调（推向六级）", ["I", "V7/vi", "vi", "IV"], "第 2 小节把温和的 iii 级换成了大三属七 V7/vi（含 #5 导音），产生强烈的戏剧性吸力落入 vi 级小调！"),
            ("iv 平行小调催泪借用", ["I", "iii", "IV", "iv"], "第 4 小节将明亮的 IV 级瞬间变暗为同主音小调借用的 iv 级（6 → b6 → 5 半音叹息线），流行情歌第一催泪手法！"),
            ("bVI → bVII → I 史诗借用", ["I", "vi", "bVI", "bVII"], "后两小节借用同主音自然小调的 bVI 与 bVII 级大三和弦全音阶上扬，营造电影感与摇滚史诗高潮！"),
            ("V7/IV 副歌推进离调 (I7)", ["I", "V7/IV", "IV", "V"], "第 2 小节在 I 级主和弦上加入 b7 音变成属七 V7/IV，瞬间打开通往下属 IV 级（副歌入口）的张力大门！")
        ];

        var chosen = pool[_rng.Next(pool.Length)];
        _radarCorrectTag = chosen.Tag;
        _radarExplanation = chosen.Explain;
        _radarBars = chosen.Romans.Select(r =>
        {
            var sym = RomanTokenToChordSymbol(r, tonic, pf);
            var sh = ChordCatalog.ByName(sym) ?? new ChordShape { Id = sym, Name = sym, Frets = [null, 3, 2, 0, 1, 0] };
            return (Roman: r, ChordSymbol: sym, Shape: sh);
        }).ToList();

        _questionTitleText.Text = $"⚡ 离调与借用色彩雷达（基准调：{keyName}）";
        _questionSubText.Text = "聆听这段 4 小节和弦连接，捕捉其中是否出现了『突然揪心、戏剧转折或史诗抬升』的调外和声手法：";

        _replayBarWrap.Children.Clear();
        var playBtn = CreatePillBtn("🔊 播放 4 小节和声片段", isPrimary: true);
        playBtn.Margin = new Thickness(0, 0, 0, 4);
        playBtn.Click += (_, _) => PlayCurrentQuestionAudio();
        _replayBarWrap.Children.Add(playBtn);

        _workspacePanel.Children.Clear();
        var wrap = new WrapPanel();
        foreach (var item in pool)
        {
            var opt = item;
            var btn = CreateAnswerCardButton(opt.Tag, string.Join(" → ", opt.Romans), minWidth: 185);
            btn.Click += (_, _) =>
            {
                if (_questionSolved) return;
                if (string.Equals(opt.Tag, _radarCorrectTag, StringComparison.Ordinal))
                {
                    _questionSolved = true;
                    RecordAttempt(true);
                    var revealChords = string.Join(" → ", _radarBars.Select(b => $"{b.ChordSymbol}({b.Roman})"));
                    ShowFeedback(true, $"✓ 雷达锁定成功！实际和弦：{revealChords}", _radarExplanation);
                }
                else
                {
                    RecordAttempt(false);
                    ShowFeedback(false, "× 还差一点！再重听一次第 2～4 小节的色彩转折点：",
                        "提示：如果第 2 小节突然变亮并强烈吸向伤感小和弦，多半是 V7/vi；如果结尾大四级突然变暗叹息，多半是 iv 小调借用！");
                }
            };
            wrap.Children.Add(btn);
        }
        _workspacePanel.Children.Add(wrap);
    }

    private static string RomanTokenToChordSymbol(string token, int tonicPitch, bool preferFlats)
    {
        string N(int semi) => MusicTheoryCatalog.NoteName((tonicPitch + semi) % 12, preferFlats);
        return token switch
        {
            "I" => N(0),
            "ii" => N(2) + "m",
            "iii" => N(4) + "m",
            "IV" => N(5),
            "iv" => N(5) + "m",
            "V" => N(7),
            "vi" => N(9) + "m",
            "bVI" => N(8),
            "bVII" => N(10),
            "V7/vi" => N(4) + "7",
            "V7/ii" => N(9) + "7",
            "V7/IV" => N(0) + "7",
            _ => N(0)
        };
    }

    // ─── Feedback & Stats Persistence ────────────────────────────────────────────

    private void ShowFeedback(bool success, string title, string body)
    {
        _feedbackBanner.Visibility = Visibility.Visible;
        _feedbackBanner.Background = success
            ? new SolidColorBrush(Color.FromRgb(236, 245, 238))
            : new SolidColorBrush(Color.FromRgb(254, 242, 242));
        _feedbackBanner.BorderBrush = success
            ? new SolidColorBrush(Color.FromRgb(148, 191, 164))
            : new SolidColorBrush(Color.FromRgb(252, 165, 165));
        _feedbackTitleText.Foreground = success ? AppDialogs.AccentHoverBrush : AppDialogs.DangerBrush;
        _feedbackTitleText.Text = title;
        _feedbackBodyText.Text = body;
    }

    private void RecordAttempt(bool correct)
    {
        if (correct)
            _currentStreak++;
        else
            _currentStreak = 0;

        var lib = _getLibrary?.Invoke();
        if (lib is not null)
        {
            lib.EarTotalAttempts++;
            if (correct)
                lib.EarTotalCorrect++;
            if (_currentStreak > lib.EarBestStreak)
                lib.EarBestStreak = _currentStreak;
            _onLibraryMutated();
        }
        RefreshStatsBadge();
    }

    private void RefreshStatsBadge()
    {
        if (_statsBadgeText is null) return;
        var lib = _getLibrary?.Invoke();
        var total = lib?.EarTotalAttempts ?? 0;
        var ok = lib?.EarTotalCorrect ?? 0;
        var best = Math.Max(_currentStreak, lib?.EarBestStreak ?? 0);
        var rate = total > 0 ? (int)Math.Round(100.0 * ok / total) : 0;
        _statsBadgeText.Text = $"🔥 连对 {_currentStreak}（最高 {best}） · 累计正确率 {rate}% ({ok}/{total})";
    }

    private void UpdateModeAndDifficultyStyles()
    {
        foreach (var (m, b) in _modeBtns) StyleSegBtn(b, m == _mode);
        foreach (var (d, b) in _diffBtns) StyleSegBtn(b, d == _difficulty);
        if (_fixedRootToggleBtn is not null)
        {
            _fixedRootToggleBtn.Background = _fixedKeyRoot ? AppDialogs.AccentLightBrush : Brushes.White;
            _fixedRootToggleBtn.BorderBrush = _fixedKeyRoot ? AppDialogs.AccentBrush : CardBorder;
            _fixedRootToggleBtn.Foreground = _fixedKeyRoot ? AppDialogs.AccentHoverBrush : AppDialogs.BodyBrush;
            _fixedRootToggleBtn.FontWeight = _fixedKeyRoot ? FontWeights.Bold : FontWeights.Normal;
        }
    }

    private static Border CreateSegContainer() => new()
    {
        Background = SegTrackBg,
        CornerRadius = new CornerRadius(8),
        Padding = new Thickness(2),
        Child = new StackPanel { Orientation = Orientation.Horizontal }
    };

    private static Button CreateSegBtn(string text) => new()
    {
        Content = text,
        FontSize = 11.5,
        Padding = new Thickness(9, 4, 9, 4),
        BorderThickness = new Thickness(0),
        Background = Brushes.Transparent,
        Foreground = AppDialogs.MutedBrush,
        Cursor = Cursors.Hand
    };

    private static void StyleSegBtn(Button btn, bool active)
    {
        btn.Background = active ? Brushes.White : Brushes.Transparent;
        btn.Foreground = active ? AppDialogs.AccentHoverBrush : AppDialogs.MutedBrush;
        btn.FontWeight = active ? FontWeights.Bold : FontWeights.Normal;
    }

    private static Button CreatePillBtn(string text, bool isPrimary, string? toolTip = null) => new()
    {
        Content = text,
        FontSize = 12,
        FontWeight = isPrimary ? FontWeights.Bold : FontWeights.SemiBold,
        Padding = new Thickness(12, 5, 12, 5),
        Background = isPrimary ? AppDialogs.AccentBrush : Brushes.White,
        Foreground = isPrimary ? Brushes.White : AppDialogs.BodyBrush,
        BorderBrush = isPrimary ? AppDialogs.AccentBrush : CardBorder,
        BorderThickness = new Thickness(1),
        Cursor = Cursors.Hand,
        ToolTip = toolTip
    };

    private static Button CreateAnswerCardButton(string mainText, string subText, double minWidth)
    {
        var st = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center };
        st.Children.Add(new TextBlock
        {
            Text = mainText,
            FontSize = 13.5,
            FontWeight = FontWeights.Bold,
            Foreground = AppDialogs.TitleBrush,
            HorizontalAlignment = HorizontalAlignment.Center
        });
        st.Children.Add(new TextBlock
        {
            Text = subText,
            FontSize = 10.5,
            Foreground = AppDialogs.MutedBrush,
            HorizontalAlignment = HorizontalAlignment.Center,
            Margin = new Thickness(0, 2, 0, 0)
        });

        var btn = new Button
        {
            Content = st,
            MinWidth = minWidth,
            Padding = new Thickness(12, 8, 12, 8),
            Margin = new Thickness(0, 0, 8, 8),
            Background = SoftSurface,
            BorderBrush = CardBorder,
            BorderThickness = new Thickness(1.2),
            Cursor = Cursors.Hand
        };
        return btn;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _seqTimer.Stop();
    }

    private static T Freeze<T>(T freezable) where T : Freezable
    {
        freezable.Freeze();
        return freezable;
    }
}
