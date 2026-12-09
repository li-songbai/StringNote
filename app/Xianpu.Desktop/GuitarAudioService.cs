using System.IO;
using System.Runtime.InteropServices;
using Xianpu.Desktop.Services;

namespace Xianpu.Desktop;

public enum GuitarToneKind
{
    Acoustic = 0,
    ElectricClean = 1,
    ElectricOverdrive = 2,
    ClassicalNylon = 3
}

public readonly record struct TabScheduledPlayhead(
    int BarIndex,
    int Column,
    int OffsetMs,
    int DurationMs);

public sealed record TabRenderedPlayback(
    byte[] WavBytes,
    IReadOnlyList<TabScheduledPlayhead> PlayheadTimeline,
    int TotalDurationMs);

public sealed record DrillAudioTracks(
    double[] GuitarLeft,
    double[] GuitarRight,
    int TotalSamples,
    int StepSamples,
    int NotesPerBeat,
    int Bpm,
    IReadOnlyList<DrillStepEvent> Events)
{
    public double StepDurationMs => StepSamples * 1000.0 / 44100.0;
    public double BeatDurationMs => StepSamples * NotesPerBeat * 1000.0 / 44100.0;
    public double CycleDurationMs => TotalSamples * 1000.0 / 44100.0;
}

/// <summary>
/// Zero-dependency guitar plucked-string synthesizer using Karplus-Strong physical modeling
/// (supporting steel acoustic, classical nylon, electric clean, light overdrive lead, and expressive pitch bend/vibrato)
/// played directly from pinned in-memory WAV buffers via winmm.dll PlaySound.
/// </summary>
public sealed class GuitarAudioService : IDisposable
{
    public static readonly (GuitarToneKind Kind, string Label)[] AllTones =
    [
        (GuitarToneKind.Acoustic, "木吉他"),
        (GuitarToneKind.ClassicalNylon, "古典吉他"),
        (GuitarToneKind.ElectricClean, "电吉他清音"),
        (GuitarToneKind.ElectricOverdrive, "电吉他过载")
    ];

    public static string GetToneDisplayName(GuitarToneKind tone) => tone switch
    {
        GuitarToneKind.ClassicalNylon => "古典吉他",
        GuitarToneKind.ElectricClean => "电吉他清音",
        GuitarToneKind.ElectricOverdrive => "电吉他过载",
        _ => "木吉他"
    };
    private const uint SndSync = 0x0000;
    private const uint SndAsync = 0x0001;
    private const uint SndNoDefault = 0x0002;
    private const uint SndMemory = 0x0004;
    private const int SampleRate = 44100;

    private static int MsToSamples(long ms) => (int)Math.Round(SampleRate * (ms / 1000.0));

    [DllImport("winmm.dll", SetLastError = false)]
    private static extern bool PlaySound(IntPtr pszSound, IntPtr hmod, uint fdwSound);

    private static readonly object PlaySoundGlobalLock = new();
    private readonly WinWaveOutPlayer _waveOut = new();
    private readonly object _lock = new();
    private byte[]? _currentWav;
    private GCHandle _currentHandle;
    private volatile bool _disposed;

    public static GuitarToneKind DefaultTone { get; set; } = GuitarToneKind.Acoustic;
    public static double DefaultVolume { get; set; } = 0.78;

    public bool IsMuted { get; set; }
    public GuitarToneKind Tone { get; set; } = DefaultTone;

    public void PlayCountInClick(bool isDownbeat)
    {
        if (_disposed || IsMuted) return;
        var clickVol = Math.Clamp(MetronomeService.DefaultVolume, 0.0, 1.0);
        if (clickVol <= 0.001) return;
        var wav = SynthesizeDrillStepWav(null, false, playClick: true, isDownbeatClick: isDownbeat, durationMs: 140, masterVolume: clickVol);
        PlayWavBytes(wav);
    }
    public double Volume { get; set; } = DefaultVolume;

    public void PlayNote(int midiNote, int durationMs = 1150)
    {
        if (_disposed || IsMuted) return;
        var wav = SynthesizeMixedNotes([(midiNote, 0, durationMs)], Volume, Tone);
        PlayWavBytes(wav);
    }

    public void PlayChord(IReadOnlyList<int> midiNotes, bool arpeggio = false)
    {
        if (_disposed || IsMuted || midiNotes.Count == 0) return;
        var stepMs = arpeggio ? 155 : 32;
        var tailMs = arpeggio ? 1100 : 1450;
        var events = new List<(int Midi, int OffsetMs, int DurationMs)>(midiNotes.Count);
        for (var i = 0; i < midiNotes.Count; i++)
            events.Add((midiNotes[i], i * stepMs, tailMs));

        var wav = SynthesizeMixedNotes(events, Volume, Tone);
        PlayWavBytes(wav);
    }

    public void PlayScaleSequence(IReadOnlyList<int> midiNotes, int stepMs = 200)
    {
        if (_disposed || IsMuted || midiNotes.Count == 0) return;
        var events = new List<(int Midi, int OffsetMs, int DurationMs)>(midiNotes.Count);
        for (var i = 0; i < midiNotes.Count; i++)
            events.Add((midiNotes[i], i * stepMs, 520));

        var wav = SynthesizeMixedNotes(events, Volume, Tone);
        PlayWavBytes(wav);
    }

    public void PlayNoteSequence(IReadOnlyList<int> midiNotes, int stepMs = 290, int noteDurationMs = 740)
    {
        if (_disposed || IsMuted || midiNotes.Count == 0) return;
        var events = new List<(int Midi, int OffsetMs, int DurationMs)>(midiNotes.Count);
        for (var i = 0; i < midiNotes.Count; i++)
            events.Add((midiNotes[i], i * stepMs, noteDurationMs));

        var wav = SynthesizeMixedNotes(events, Volume, Tone);
        PlayWavBytes(wav);
    }

    public void PlayChordWithBassMode(IReadOnlyList<int> midiNotes, BassFilterMode bassMode, bool arpeggio = false)
    {
        if (_disposed || IsMuted || midiNotes.Count == 0) return;
        var wav = SynthesizeChordWithBassModeWav(midiNotes, bassMode, arpeggio, Volume, Tone);
        PlayWavBytes(wav);
    }

    public static byte[] SynthesizeChordWithBassModeWav(
        IReadOnlyList<int> midiNotes,
        BassFilterMode bassMode,
        bool arpeggio = false,
        double masterVolume = 0.78,
        GuitarToneKind tone = GuitarToneKind.Acoustic)
    {
        if (midiNotes.Count == 0)
            return SynthesizeMixedNotes([(48, 0, 200)], masterVolume, tone);

        if (bassMode == BassFilterMode.Full)
        {
            var stepMs = arpeggio ? 155 : 32;
            var tailMs = arpeggio ? 1100 : 1450;
            var events = new List<(int Midi, int OffsetMs, int DurationMs)>(midiNotes.Count);
            for (var i = 0; i < midiNotes.Count; i++)
                events.Add((midiNotes[i], i * stepMs, tailMs));
            return SynthesizeMixedNotes(events, masterVolume, tone);
        }

        var sorted = midiNotes.OrderBy(m => m).ToList();
        var bassMidi = sorted[0];

        if (bassMode == BassFilterMode.BassOnly)
        {
            // Keep bass in warm low guitar register (E2..E3) so root movement stands out clearly
            var warmBass = bassMidi > 55 ? bassMidi - 12 : bassMidi;
            return SynthesizeMixedNotes([(warmBass, 0, 1280)], Math.Clamp(masterVolume * 1.05, 0.05, 1.0), tone);
        }

        // BassBoost: prominent bass root + gentle upper voices
        var step = arpeggio ? 145 : 28;
        var totalMs = Math.Clamp((sorted.Count - 1) * step + 1450, 300, 4000);
        var sfEvents = new List<SoundFontNoteEvent>(sorted.Count);
        for (var i = 0; i < sorted.Count; i++)
            sfEvents.Add(new SoundFontNoteEvent(sorted[i], i * step, 1320, Velocity: i == 0 ? 124 : 56));
        if (SoundFontGuitarEngine.TryRenderEventsStereo(sfEvents, tone, totalMs, out var sfL, out var sfR))
            return NormalizeAndEncodeStereoWav(sfL, sfR, masterVolume);

        var totalSamples = (int)(SampleRate * totalMs / 1000.0);
        var mix = new double[totalSamples];

        for (var i = 0; i < sorted.Count; i++)
        {
            var freq = 440.0 * Math.Pow(2.0, (sorted[i] - 69) / 12.0);
            if (freq is < 55.0 or > 2200.0) continue;

            var startSample = Math.Max(0, (int)(SampleRate * (i * step) / 1000.0));
            var lenSamples = Math.Min(totalSamples - startSample, (int)(SampleRate * 1.38));
            if (lenSamples <= 16) continue;

            var gain = i == 0 ? 0.88 : 0.24;
            RenderKarplusStrongPluck(mix, startSample, lenSamples, freq, gain, tone);
        }

        ApplyToneShaping(mix, tone);
        return NormalizeAndEncodeWav(mix, masterVolume);
    }

    /// <summary>
    /// Plays a warm sustained tonic drone (tonic + soft 5th harmonic pad) and overlays a clear plucked target note
    /// so the listener feels the exact scale-degree gravity and tension.
    /// </summary>
    public void PlayTonicDroneWithTarget(int tonicMidi, int targetMidi)
    {
        if (_disposed || IsMuted) return;
        var wav = SynthesizeTonicDroneWithTargetWav(tonicMidi, targetMidi, Volume, Tone);
        PlayWavBytes(wav);
    }

    public static byte[] SynthesizeTonicDroneWithTargetWav(
        int tonicMidi,
        int targetMidi,
        double masterVolume = 0.78,
        GuitarToneKind tone = GuitarToneKind.Acoustic)
    {
        const int totalMs = 2250;
        var totalSamples = (int)(SampleRate * totalMs / 1000.0);

        var droneRoot = tonicMidi > 55 ? tonicMidi - 12 : tonicMidi;
        var fRoot = 440.0 * Math.Pow(2.0, (droneRoot - 69) / 12.0);
        var fFifth = fRoot * 1.5;

        if (SoundFontGuitarEngine.TryRenderEventsStereo(
                [new SoundFontNoteEvent(targetMidi, 420, 1650, Velocity: 112)],
                tone,
                totalMs,
                out var sfL,
                out var sfR))
        {
            var len = Math.Min(totalSamples, sfL.Length);
            for (var i = 0; i < len; i++)
            {
                var t = (double)i / SampleRate;
                var attack = Math.Min(1.0, t / 0.14);
                var release = t > 1.75 ? Math.Max(0.0, (totalMs / 1000.0 - t) / 0.50) : 1.0;
                var env = attack * release;
                var pad = (Math.Sin(2.0 * Math.PI * fRoot * t) * 0.16
                         + Math.Sin(2.0 * Math.PI * fRoot * 2.0 * t) * 0.05
                         + Math.Sin(2.0 * Math.PI * fFifth * t) * 0.055) * env;
                sfL[i] += pad;
                sfR[i] += pad;
            }
            return NormalizeAndEncodeStereoWav(sfL, sfR, masterVolume);
        }

        var mix = new double[totalSamples];

        // Warm mellow organ/tanpura-like tonic pad envelope
        for (var i = 0; i < totalSamples; i++)
        {
            var t = (double)i / SampleRate;
            var attack = Math.Min(1.0, t / 0.14);
            var release = t > 1.75 ? Math.Max(0.0, (totalMs / 1000.0 - t) / 0.50) : 1.0;
            var env = attack * release;

            var pad = Math.Sin(2.0 * Math.PI * fRoot * t) * 0.26
                    + Math.Sin(2.0 * Math.PI * fRoot * 2.0 * t) * 0.08
                    + Math.Sin(2.0 * Math.PI * fFifth * t) * 0.09;
            mix[i] += pad * env;
        }

        // Overlay crisp acoustic guitar pluck for the target note at 420ms
        var targetFreq = 440.0 * Math.Pow(2.0, (targetMidi - 69) / 12.0);
        if (targetFreq is >= 55.0 and <= 2200.0)
        {
            var startSample = (int)(SampleRate * 0.42);
            var lenSamples = Math.Max(0, totalSamples - startSample);
            if (lenSamples > 16)
                RenderKarplusStrongPluck(mix, startSample, lenSamples, targetFreq, 0.72, tone);
        }

        return NormalizeAndEncodeWav(mix, masterVolume);
    }

    private static byte[] NormalizeAndEncodeWav(double[] mix, double masterVolume)
    {
        var totalSamples = mix.Length;
        var peak = 0.001;
        for (var i = 0; i < totalSamples; i++)
        {
            if (!double.IsFinite(mix[i]))
            {
                mix[i] = 0.0;
                continue;
            }
            var abs = Math.Abs(mix[i]);
            if (abs > peak) peak = abs;
        }
        var normGain = Math.Clamp(masterVolume, 0.0, 1.0) * (peak > 0.92 ? 0.92 / peak : 1.0);

        var fadeSamples = Math.Min(totalSamples, SampleRate * 16 / 1000);
        for (var i = 0; i < fadeSamples; i++)
            mix[totalSamples - fadeSamples + i] *= 1.0 - (double)i / fadeSamples;

        return EncodePcm16Wav(mix, normGain);
    }

    public static int ParseCapoFret(string? capoText)
    {
        if (string.IsNullOrWhiteSpace(capoText) || capoText.Contains("不夹", StringComparison.Ordinal))
            return 0;
        var digits = new string(capoText.Where(char.IsDigit).ToArray());
        if (int.TryParse(digits, out var fret))
            return Math.Clamp(fret, 0, 12);

        // Support Chinese numerals (e.g. "二品", "四品", "十二品")
        var cleaned = capoText.Trim().Replace("品", "", StringComparison.Ordinal).Replace("夹", "", StringComparison.Ordinal).Trim();
        return cleaned switch
        {
            "一" => 1,
            "二" or "两" => 2,
            "三" => 3,
            "四" => 4,
            "五" => 5,
            "六" => 6,
            "七" => 7,
            "八" => 8,
            "九" => 9,
            "十" => 10,
            "十一" => 11,
            "十二" => 12,
            _ => 0
        };
    }

    public void PlayChordShape(ChordShape? shape, int capo = 0, double volumeScale = 0.72)
    {
        if (_disposed || IsMuted || shape is null) return;
        var midis = MusicTheoryCatalog.GetChordMidiNotes(shape, MusicTheoryCatalog.Tunings[0], Math.Clamp(capo, 0, 12));
        if (midis.Count == 0) return;

        var events = new List<(int Midi, int OffsetMs, int DurationMs)>(midis.Count);
        for (var i = 0; i < midis.Count; i++)
            events.Add((midis[i], i * 28, 980));

        var wav = SynthesizeMixedNotes(events, Math.Clamp(Volume * volumeScale, 0.05, 1.0), Tone);
        PlayWavBytes(wav);
    }

    public void PlayTabStep(TabPlaybackStep step, int durationMs = 480, GuitarToneKind? tone = null)
    {
        if (_disposed || IsMuted || step.IsRest) return;
        if (step.MidiNotes.Count == 0 && !step.IsSlap) return;

        var wav = SynthesizeTabStepWav(step, durationMs, Volume, tone ?? Tone);
        PlayWavBytes(wav);
    }

    public void PlayPreRenderedWav(byte[]? wav, double gain = 1.0, double startOffsetMs = 0.0)
    {
        if (_disposed || IsMuted || wav is null || wav.Length <= 44) return;
        PlayWavBytes(wav, gain, startOffsetMs);
    }

    public bool PlayIntroThenLoopWav(byte[]? introWav, byte[]? loopWav, double startClockOffsetMs = 0.0)
    {
        if (_disposed || IsMuted || loopWav is null || loopWav.Length <= 44)
            return false;
        return _waveOut.TryPlayIntroThenLoopWav(introWav, loopWav, startClockOffsetMs);
    }

    public bool TryGetPlaybackPositionMs(out double positionMs) =>
        _waveOut.TryGetPlaybackPositionMs(out positionMs);

    private sealed class PendingTabAudioNote
    {
        public int Midi;
        public int StringIndex;
        public int OffsetMs;
        public int DurationMs;
        public int Velocity;
        public TabNoteTechnique Technique;
        public double SlideStartSemitones;
        public int SlideInMs;
        public double SlideEndSemitones;
        public int SlideOutMs;
        public int VibratoDelayMs;
        public int FastReleaseMs;
        public bool IsTiedToNext;
        public bool IsLeadSingleNote;
        public TabBendPoint[]? BendCurve;
        public int BendDurationMs;

        public void ContinueBend(int offsetMs, int durationMs, TabBendPoint[] curve)
        {
            var elapsed = Math.Max(0, offsetMs - OffsetMs);
            var total = elapsed + durationMs;
            var previous = BendCurve ?? [new TabBendPoint(0, 0)];
            var points = new List<TabBendPoint>(previous.Length + curve.Length + 2);
            foreach (var point in previous)
            {
                var time = point.Position * BendDurationMs;
                if (time < elapsed)
                    points.Add(new(time / total, point.Semitones));
            }
            var boundary = (double)elapsed / total;
            var pitchAtBoundary = SoundFontGuitarEngine.InterpolateBend(previous, (double)elapsed / Math.Max(1, BendDurationMs));
            if (curve[0].Position > 0 || pitchAtBoundary != curve[0].Semitones)
                points.Add(new(boundary, pitchAtBoundary));
            foreach (var point in curve)
                points.Add(new((elapsed + point.Position * durationMs) / total, point.Semitones));
            BendCurve = points.ToArray();
            BendDurationMs = total;
        }
    }

    /// <summary>
    /// Computes an exact millisecond playhead timeline for a TAB section without synthesizing audio,
    /// enabling instant master-clock synchronization between backing tracks, visual playhead cursors, and metronome clicks.
    /// </summary>
    public static (IReadOnlyList<TabScheduledPlayhead> Timeline, int TotalDurationMs, int BeatsPerBar, int BeatDen) BuildTabPlayheadTimeline(
        TabSection? section,
        IReadOnlyList<TabPlaybackStep>? steps,
        double bpm)
    {
        if (section is null || steps is null || steps.Count == 0)
            return ([], 0, 4, 4);

        var beatsPerBar = 4;
        var beatDen = 4;
        if (TabPainter.TryParseTimeSignature(TabPainter.GetBarTimeSignature(section, steps[0].BarIndex), out var topS, out var botS) &&
            int.TryParse(topS, System.Globalization.NumberStyles.Integer, System.Globalization.CultureInfo.InvariantCulture, out var num) &&
            int.TryParse(botS, System.Globalization.NumberStyles.Integer, System.Globalization.CultureInfo.InvariantCulture, out var den) &&
            num > 0 && den > 0)
        {
            beatsPerBar = num;
            beatDen = den;
        }

        var barLengths = GetTabBarLengthsMs(section, bpm);

        var timeline = new List<TabScheduledPlayhead>(steps.Count);
        var cursorMs = 0.0;
        for (var i = 0; i < steps.Count; i++)
        {
            var step = steps[i];
            var stepMsD = GetTabStepMs(section, step, barLengths);
            var stepStartMs = (int)Math.Round(cursorMs);
            var stepDurMs = Math.Max(1, (int)Math.Round(stepMsD));
            timeline.Add(new TabScheduledPlayhead(step.BarIndex, step.Column, stepStartMs, stepDurMs));
            cursorMs += stepMsD;
        }

        return (timeline, Math.Max(0, (int)Math.Round(cursorMs)), beatsPerBar, beatDen);
    }

    private static double[] GetTabBarLengthsMs(TabSection section, double bpm)
    {
        var quarterMs = 60000.0 / Math.Clamp(bpm > 0 ? bpm : 92.0, 24.0, 240.0);
        return Enumerable.Range(0, section.Bars.Count + 1)
            .Select(index => quarterMs * TabPainter.GetQuarterBeatsPerBar(TabPainter.GetBarTimeSignature(section, index)))
            .ToArray();
    }

    private static double GetTabStepMs(TabSection section, TabPlaybackStep step, double[] barLengths)
    {
        var bar = step.BarIndex >= 0 && step.BarIndex < section.Bars.Count ? step.BarIndex : section.Bars.Count;
        var columns = Math.Max(1, bar < section.Bars.Count ? section.Bars[bar].ColumnCount : section.ColumnsPerBar);
        return barLengths[bar] * step.StepColumns / columns;
    }

    /// <summary>
    /// Pre-renders a complete TAB section (or A-B loop slice) into a single jitter-free stereo WAV buffer
    /// plus an exact millisecond playhead timeline. Preserves exact triplet rhythms, same-string monophonic
    /// articulation, multi-string sustain, grace slides, note-to-note slides, hammer-on/pull-off legato,
    /// bends, vibrato, and continuous amplifier/reverb tails with zero per-step cutoffs.
    /// </summary>
    public static TabRenderedPlayback SynthesizeTabSectionPlayback(
        TabSection section,
        IReadOnlyList<TabPlaybackStep> steps,
        double bpm,
        double masterVolume = 0.78,
        GuitarToneKind tone = GuitarToneKind.Acoustic,
        System.Threading.CancellationToken cancellation = default)
    {
        if (section is null || steps is null || steps.Count == 0)
            return new TabRenderedPlayback([], [], 0);

        var barLengths = GetTabBarLengthsMs(section, bpm);
        var isElectric = tone is GuitarToneKind.ElectricClean or GuitarToneKind.ElectricOverdrive;

        var timeline = new List<TabScheduledPlayhead>(steps.Count);
        var pending = new List<PendingTabAudioNote>(steps.Count * 2);
        var slapOffsetsMs = new List<int>();
        var activeOnString = new PendingTabAudioNote?[6];

        var cursorMs = 0.0;
        for (var sIdx = 0; sIdx < steps.Count; sIdx++)
        {
            cancellation.ThrowIfCancellationRequested();
            var step = steps[sIdx];
            var stepMsD = GetTabStepMs(section, step, barLengths);
            var stepStartMs = (int)Math.Round(cursorMs);
            var stepDurMs = Math.Max(1, (int)Math.Round(stepMsD));

            timeline.Add(new TabScheduledPlayhead(step.BarIndex, step.Column, stepStartMs, stepDurMs));

            if (step.IsRest)
            {
                // Damp ringing strings cleanly at rest onset with smooth fast-release (zero buzz/bleed)
                for (var st = 0; st < 6; st++)
                {
                    if (activeOnString[st] is { } prev && prev.OffsetMs + prev.DurationMs > stepStartMs)
                    {
                        prev.DurationMs = Math.Max(36, stepStartMs - prev.OffsetMs);
                        prev.FastReleaseMs = 26;
                    }
                    activeOnString[st] = null;
                }
                cursorMs += stepMsD;
                continue;
            }

            if (step.IsSlap)
            {
                slapOffsetsMs.Add(stepStartMs);
                for (var st = 0; st < 6; st++)
                {
                    if (activeOnString[st] is { } prev && prev.OffsetMs + prev.DurationMs > stepStartMs)
                    {
                        prev.DurationMs = Math.Max(32, stepStartMs - prev.OffsetMs);
                        prev.FastReleaseMs = 18;
                    }
                    activeOnString[st] = null;
                }
            }

            // Extend any string currently sustaining via a Tie across this step
            var notesToPlay = step.DetailedNotes is { Count: > 0 }
                ? step.DetailedNotes
                : step.MidiNotes.Select((m, idx) => new TabPlaybackNote(
                    m,
                    Math.Clamp(5 - idx, 0, 5),
                    idx == step.MidiNotes.Count - 1 ? step.LeadTechnique : TabNoteTechnique.None)).ToList();

            var struckStringsThisStep = new HashSet<int>();
            foreach (var dn in notesToPlay)
                struckStringsThisStep.Add(Math.Clamp(dn.StringIndex, 0, 5));

            for (var st = 0; st < 6; st++)
            {
                if (!struckStringsThisStep.Contains(st) && activeOnString[st] is { IsTiedToNext: true } tiedPrev)
                {
                    var extendedEnd = stepStartMs + stepDurMs + (isElectric ? 180 : 120);
                    tiedPrev.DurationMs = Math.Max(tiedPrev.DurationMs, extendedEnd - tiedPrev.OffsetMs);
                    // Bloom vibrato right when the tied continuation step begins (keeping the initial attack dead steady)
                    if (step.LeadTechnique is TabNoteTechnique.Vibrato or TabNoteTechnique.WideVibrato &&
                        tiedPrev.Technique == TabNoteTechnique.None)
                    {
                        tiedPrev.Technique = step.LeadTechnique;
                        tiedPrev.VibratoDelayMs = Math.Max(0, stepStartMs - tiedPrev.OffsetMs);
                    }
                }
            }

            if (step.TiedBends is { } tiedBends)
                foreach (var (stringIndex, curve) in tiedBends)
                    activeOnString[stringIndex]?.ContinueBend(stepStartMs, stepDurMs, curve);

            var staggerMs = step.IsStrum ? 14 : (notesToPlay.Count > 1 ? 4 : 0);
            var baseVel = step.IsAccent ? 114 : 100;
            var isSingleNoteLeadStep = notesToPlay.Count == 1 && !step.IsStrum && !step.IsLetRing;

            // In fast/electric single-note solo runs, cleanly mute the previous single lead note even across adjacent strings
            // so chromatic triplet/16th runs never pile up into buzzy intermodulation distortion!
            if (isSingleNoteLeadStep && (isElectric || stepDurMs <= 260))
            {
                var curStr = Math.Clamp(notesToPlay[0].StringIndex, 0, 5);
                for (var otherStr = 0; otherStr < 6; otherStr++)
                {
                    if (otherStr == curStr) continue;
                    if (activeOnString[otherStr] is { IsLeadSingleNote: true, IsTiedToNext: false } prevLead &&
                        prevLead.OffsetMs < stepStartMs)
                    {
                        prevLead.DurationMs = Math.Max(36, stepStartMs - prevLead.OffsetMs);
                        prevLead.FastReleaseMs = isElectric ? 24 : 32;
                        activeOnString[otherStr] = null;
                    }
                }
            }

            for (var i = 0; i < notesToPlay.Count; i++)
            {
                var dn = notesToPlay[i];
                if (dn.Midi is < 24 or > 108) continue;

                var st = Math.Clamp(dn.StringIndex, 0, 5);
                var noteOffsetMs = stepStartMs + i * staggerMs;

                // Physical monophonic guitar string: cleanly release the previous note right at new onset with smooth fast-mute
                if (activeOnString[st] is { } prevSame && prevSame.OffsetMs < noteOffsetMs)
                {
                    prevSame.DurationMs = Math.Max(36, noteOffsetMs - prevSame.OffsetMs);
                    prevSame.FastReleaseMs = prevSame.SlideOutMs > 0 ? 22 : 20;
                    prevSame.IsTiedToNext = false;
                }

                var vel = baseVel;
                if (dn.IsSlideArrival)
                    vel = Math.Clamp((int)(baseVel * 0.88), 70, 104);
                else if (dn.IsLegatoArrival)
                    vel = Math.Clamp((int)(baseVel * 0.90), 72, 106);
                if (step.IsStrum && i > 0)
                    vel = Math.Clamp(vel - i * 2, 54, 118);

                var defaultDurMs = step.IsPalmMute
                    ? Math.Clamp((int)(stepDurMs * 0.56), 55, 195)
                    : dn.SlideTargetMidi is not null
                        ? Math.Max(60, stepDurMs)
                        : dn.IsTiedToNext
                            ? Math.Max(stepDurMs + 280, 680)
                            : Math.Max(stepDurMs + (isElectric ? 180 : 150), step.IsLetRing ? 1450 : 380);

                double slideStartSemis = 0.0;
                int slideInMs = 0;
                double slideEndSemis = 0.0;
                int slideOutMs = 0;
                var acousticAttackPad = tone == GuitarToneKind.Acoustic ? 14 : 0;

                if (dn.GraceFromMidi is { } gMidi && gMidi != dn.Midi)
                {
                    if (dn.GraceLink is TabLinkKind.HammerOn or TabLinkKind.PullOff)
                    {
                        var gDur = Math.Clamp((int)(stepDurMs * 0.18), 22, 44);
                        pending.Add(new PendingTabAudioNote
                        {
                            Midi = gMidi,
                            StringIndex = st,
                            OffsetMs = noteOffsetMs,
                            DurationMs = gDur,
                            FastReleaseMs = 16,
                            Velocity = Math.Clamp(baseVel - 2, 66, 110),
                            Technique = TabNoteTechnique.None
                        });
                        noteOffsetMs += gDur;
                        defaultDurMs = Math.Max(50, defaultDurMs - gDur);
                        vel = Math.Clamp((int)(vel * 0.90), 70, 106);
                    }
                    else
                    {
                        // Crisp, decisive grace slide (22..44ms on electric) so the target fret rings solidly & clearly
                        slideStartSemis = Math.Clamp(gMidi - dn.Midi, -12.0, 12.0);
                        var absDist = Math.Abs(slideStartSemis);
                        slideInMs = Math.Clamp((int)(stepDurMs * (absDist <= 2.5 ? 0.20 : 0.26)) + acousticAttackPad, 22 + acousticAttackPad, (absDist <= 2.5 ? 44 : 62) + acousticAttackPad);
                        vel = Math.Clamp(vel + 4, 76, 116);
                    }
                }
                else if (dn.Technique == TabNoteTechnique.SlideIn)
                {
                    slideStartSemis = -3.5;
                    slideInMs = Math.Clamp((int)(stepDurMs * 0.28) + acousticAttackPad, 38 + acousticAttackPad, 82 + acousticAttackPad);
                    vel = Math.Clamp(vel + 2, 74, 114);
                }

                if (dn.SlideTargetMidi is { } targetMidi && targetMidi != dn.Midi)
                {
                    slideEndSemis = Math.Clamp(targetMidi - dn.Midi, -12.0, 12.0);
                    slideOutMs = Math.Clamp((int)(stepDurMs * (Math.Abs(slideEndSemis) >= 4 ? 0.40 : 0.30)), 36, 175);
                }
                else if (dn.Technique == TabNoteTechnique.SlideOut)
                {
                    slideEndSemis = -4.0;
                    slideOutMs = Math.Clamp((int)(stepDurMs * 0.36), 48, 155);
                }

                // Always guarantee at least ~48% of a short note's duration is solidly locked on its main fretted pitch
                if (slideInMs + slideOutMs > stepDurMs * 0.52 && slideInMs + slideOutMs > 0)
                {
                    var shrink = (stepDurMs * 0.52) / (slideInMs + slideOutMs);
                    if (slideInMs > 0) slideInMs = Math.Max(20, (int)Math.Round(slideInMs * shrink));
                    if (slideOutMs > 0) slideOutMs = Math.Max(24, (int)Math.Round(slideOutMs * shrink));
                }

                var entry = new PendingTabAudioNote
                {
                    Midi = dn.Midi,
                    StringIndex = st,
                    OffsetMs = noteOffsetMs,
                    DurationMs = defaultDurMs,
                    Velocity = vel,
                    Technique = dn.Technique,
                    BendCurve = dn.BendCurve,
                    BendDurationMs = stepDurMs,
                    SlideStartSemitones = slideStartSemis,
                    SlideInMs = slideInMs,
                    SlideEndSemitones = slideEndSemis,
                    SlideOutMs = slideOutMs,
                    FastReleaseMs = step.IsPalmMute ? 22 : 0,
                    IsTiedToNext = dn.IsTiedToNext,
                    IsLeadSingleNote = isSingleNoteLeadStep
                };
                pending.Add(entry);
                activeOnString[st] = entry;
            }

            cursorMs += stepMsD;
        }

        var musicalEndMs = Math.Max(120, (int)Math.Round(cursorMs));
        var tailMs = isElectric ? 560 : 420;
        // A full stereo render keeps both sample arrays and the encoded WAV in memory.
        if (musicalEndMs > SoundFontGuitarEngine.MaxRenderDurationMs)
            throw new InvalidDataException("此段六线谱超过十分钟的单次试听容量，请在六线谱编辑器中选定小节区间后再试听。");
        var totalRenderMs = Math.Clamp(musicalEndMs + tailMs, 240, SoundFontGuitarEngine.MaxRenderDurationMs);

        if (pending.Count > 0)
        {
            var sfEvents = new List<SoundFontNoteEvent>(pending.Count);
            foreach (var p in pending)
            {
                if (p.OffsetMs >= totalRenderMs - 40) continue;
                var clampedDur = Math.Min(p.DurationMs, Math.Max(45, totalRenderMs - p.OffsetMs - 20));
                sfEvents.Add(new SoundFontNoteEvent(
                    Midi: p.Midi,
                    OffsetMs: p.OffsetMs,
                    DurationMs: clampedDur,
                    Velocity: p.Velocity,
                    LeadTechnique: p.Technique,
                    StringChannel: p.StringIndex,
                    SlideStartSemitones: p.SlideStartSemitones,
                    SlideInMs: p.SlideInMs,
                    SlideEndSemitones: p.SlideEndSemitones,
                    SlideOutMs: p.SlideOutMs,
                    VibratoDelayMs: p.VibratoDelayMs,
                    FastReleaseMs: p.FastReleaseMs,
                    BendCurve: p.BendCurve,
                    BendDurationMs: p.BendDurationMs));
            }

            if (sfEvents.Count > 0 && SoundFontGuitarEngine.TryRenderEventsStereo(sfEvents, tone, totalRenderMs, out var sfL, out var sfR, cancellation))
            {
                foreach (var slapMs in slapOffsetsMs)
                {
                    var offSamples = MsToSamples(slapMs);
                    MixPercussiveSlapStereo(sfL, sfR, offSamples, gainScale: 0.90);
                }
                return new TabRenderedPlayback(NormalizeAndEncodeStereoWav(sfL, sfR, masterVolume), timeline, musicalEndMs);
            }

            // Fallback to built-in Karplus-Strong mixer if no SoundFont is present
            var totalSamples = MsToSamples(totalRenderMs);
            var mix = new double[totalSamples];
            foreach (var p in pending)
            {
                cancellation.ThrowIfCancellationRequested();
                if (p.OffsetMs >= totalRenderMs - 40) continue;
                var freq = 440.0 * Math.Pow(2.0, (p.Midi - 69) / 12.0);
                if (freq is < 55.0 or > 2200.0) continue;
                var startSample = Math.Max(0, MsToSamples(p.OffsetMs));
                var lenSamples = Math.Min(totalSamples - startSample, Math.Max(64, MsToSamples(p.DurationMs)));
                if (lenSamples <= 32) continue;
                var gain = 0.62 * (p.Velocity / 100.0);
                if (p.BendCurve is { Length: > 0 } || p.Technique is TabNoteTechnique.BendFull or TabNoteTechnique.BendHalf or
                    TabNoteTechnique.BendRelease or TabNoteTechnique.BendHalfRelease or
                    TabNoteTechnique.BendFullVibrato or TabNoteTechnique.PreBend or
                    TabNoteTechnique.PreBendRelease or TabNoteTechnique.Vibrato or TabNoteTechnique.WideVibrato)
                {
                    RenderExpressiveLeadVoice(mix, startSample, lenSamples, freq, gain, p.Technique, tone,
                        p.BendCurve, MsToSamples(p.BendDurationMs));
                }
                else
                {
                    RenderKarplusStrongPluck(mix, startSample, lenSamples, freq, gain, tone);
                }
            }
            ApplyToneShaping(mix, tone);
            return new TabRenderedPlayback(NormalizeAndEncodeWav(mix, masterVolume), timeline, musicalEndMs);
        }

        // Pure slap / rest section
        var emptySamples = MsToSamples(totalRenderMs);
        var outL = new double[emptySamples];
        var outR = new double[emptySamples];
        foreach (var slapMs in slapOffsetsMs)
        {
            var offSamples = MsToSamples(slapMs);
            MixPercussiveSlapStereo(outL, outR, offSamples, gainScale: 0.90);
        }
        return new TabRenderedPlayback(NormalizeAndEncodeStereoWav(outL, outR, masterVolume), timeline, musicalEndMs);
    }

    /// <summary>
    /// Renders and plays one complete bar of a rhythmic guitar accompaniment pattern (strumming, fingerstyle,
    /// palm-mute chugs, percussive slaps, Bossa/R&amp;B syncopation) as a single jitter-free stereo WAV buffer,
    /// preserving true Let Ring sustain across beats and seamless Martin/Fender tone shaping.
    /// </summary>
    public void PlayGrooveBar(
        GroovePatternPreset preset,
        string chordSymbol,
        int beats,
        GuitarTuning tuning,
        int capo,
        int bpm,
        GuitarToneKind? tone = null)
    {
        if (_disposed || IsMuted || string.IsNullOrWhiteSpace(chordSymbol)) return;
        var wav = SynthesizeGrooveBarWav(preset, chordSymbol, beats, tuning, capo, bpm, Volume, tone ?? Tone);
        if (wav.Length > 44)
            PlayWavBytes(wav);
    }

    public static byte[] SynthesizeGrooveBarWav(
        GroovePatternPreset preset,
        string chordSymbol,
        int beats,
        GuitarTuning tuning,
        int capo,
        int bpm,
        double masterVolume = 0.78,
        GuitarToneKind tone = GuitarToneKind.Acoustic)
    {
        var clampedBpm = Math.Clamp(bpm, 45, 200);
        var clampedBeats = Math.Clamp(beats, 1, 8);
        var colsPerBeat = preset.ColumnsPerBar >= 16 ? 4.0 : 2.0;
        var colMs = 60000.0 / clampedBpm / colsPerBeat;
        var activeCols = Math.Max(1, Math.Min(preset.ColumnsPerBar, (int)Math.Round(clampedBeats * colsPerBeat)));
        var barMs = (int)Math.Round(clampedBeats * (60000.0 / clampedBpm));
        var totalMs = Math.Clamp(barMs + 180, 260, 8200);

        var sec = GroovePatternCatalog.GenerateTabSection(
            preset,
            [new ProgressionStep(chordSymbol, "", clampedBeats)],
            tuning,
            capo,
            TabSectionKind.Intro);
        if (sec.Bars.Count == 0)
            return [];

        var bar = sec.Bars[0];
        var sfEvents = new List<SoundFontNoteEvent>(48);
        var slapOffsetsMs = new List<int>();

        // Pre-resolve full chord voicing (StringIdx 0=6E..5=1e, Midi) for arrow-only strum columns (Down / Up)
        var chordPitched = new List<(int StringIdx, int Midi)>(6);
        var normChord = ChordCatalog.NormalizeChordName(chordSymbol);
        var chordShape = string.Equals(tuning.Id, "standard", StringComparison.OrdinalIgnoreCase)
            ? ChordCatalog.ByName(normChord)
            : ChordVoicingEngine.DeriveCandidatesForTuning(normChord, tuning, capo: 0, maxResults: 1).FirstOrDefault()
              ?? ChordCatalog.ByName(normChord);
        if (chordShape is not null)
        {
            for (var fbStr = 0; fbStr < Math.Min(6, chordShape.Frets.Length); fbStr++)
            {
                if (chordShape.Frets[fbStr] is { } fVal && fVal >= 0)
                {
                    var midi = tuning.OpenMidi[fbStr] + Math.Clamp(capo, 0, 12) + fVal;
                    if (midi is >= 24 and <= 108)
                        chordPitched.Add((fbStr, midi));
                }
            }
        }

        // Collect all active columns sorted chronologically so strums cleanly damp/replace previous strum on next stroke
        var activeColList = bar.Notes.Select(n => n.Column)
            .Concat(bar.ColumnMetas.Select(m => m.Column))
            .Where(c => c >= 0 && c < activeCols)
            .Distinct()
            .OrderBy(c => c)
            .ToList();

        for (var ci = 0; ci < activeColList.Count; ci++)
        {
            var col = activeColList[ci];
            var meta = bar.ColumnMetas.FirstOrDefault(m => m.Column == col);
            if (meta?.IsRest == true) continue;

            var colOffsetMs = (int)Math.Round(col * colMs);
            var nextColOffsetMs = ci + 1 < activeColList.Count
                ? (int)Math.Round(activeColList[ci + 1] * colMs)
                : barMs;
            var gapToNextMs = Math.Max(90, nextColOffsetMs - colOffsetMs);

            var strum = meta?.Strum ?? TabStrumKind.None;
            var colNotes = bar.Notes.Where(n => n.Column == col).ToList();
            var hasSlap = strum is TabStrumKind.Slap or TabStrumKind.Mute ||
                          colNotes.Any(n => string.Equals(n.Fret.Trim(), "X", StringComparison.OrdinalIgnoreCase));
            if (hasSlap)
                slapOffsetsMs.Add(colOffsetMs);

            var pitched = new List<(int StringIdx, int Midi)>(colNotes.Count);
            foreach (var n in colNotes)
            {
                if (int.TryParse(n.Fret.Trim(), out var fret) && fret >= 0)
                {
                    var fbStr = Math.Clamp(5 - n.StringIndex, 0, 5); // 0=6E .. 5=1e
                    var midi = tuning.OpenMidi[fbStr] + Math.Clamp(capo, 0, 12) + fret;
                    if (midi is >= 24 and <= 108)
                        pitched.Add((fbStr, midi));
                }
            }

            // Arrow-only strumming columns (Down / Up / Arpeggio) draw from the resolved chord shape
            if (pitched.Count == 0 && chordPitched.Count > 0 &&
                strum is TabStrumKind.Down or TabStrumKind.Up or TabStrumKind.Arpeggio)
            {
                if (strum == TabStrumKind.Up && chordPitched.Count > 4)
                    pitched.AddRange(chordPitched.Skip(chordPitched.Count - 4)); // Treble-focused natural upstroke
                else
                    pitched.AddRange(chordPitched);
            }

            if (pitched.Count == 0) continue;

            var isUp = strum == TabStrumKind.Up;
            var isStrum = strum is TabStrumKind.Down or TabStrumKind.Up or TabStrumKind.Arpeggio;
            var isPalmMute = meta?.PalmMute == true;
            var isLetRing = meta?.LetRing == true;
            var isAccent = meta?.Accent == true;

            // Downstroke/Arpeggio rakes low->high; Upstroke rakes high->low!
            pitched.Sort((a, b) => isUp ? b.StringIdx.CompareTo(a.StringIdx) : a.StringIdx.CompareTo(b.StringIdx));

            var staggerMs = strum switch
            {
                TabStrumKind.Arpeggio => 26,
                TabStrumKind.Down => 11,
                TabStrumKind.Up => 9,
                _ => pitched.Count > 1 ? 5 : 0
            };

            var baseVel = isPalmMute
                ? (isAccent ? 104 : 88)
                : isUp
                    ? (isAccent ? 100 : 86)
                    : (isAccent ? 114 : 96);

            // Compute natural musical sustain duration per note
            var noteDurMs = isPalmMute
                ? Math.Clamp((int)(colMs * 0.58), 95, 160)
                : (isLetRing || !isStrum)
                    ? Math.Clamp(barMs - colOffsetMs + 110, 220, 2100)
                    : Math.Clamp(gapToNextMs + 55, 130, 1500);

            for (var i = 0; i < pitched.Count; i++)
            {
                var off = colOffsetMs + i * staggerMs;
                if (off >= totalMs - 40) break;
                var dur = Math.Min(noteDurMs, Math.Max(80, totalMs - off - 25));
                // Subtle natural humanization across strings in a strum
                var vel = Math.Clamp(baseVel - (isStrum && i > 0 ? i * 2 : 0), 56, 118);
                sfEvents.Add(new SoundFontNoteEvent(pitched[i].Midi, off, dur, Velocity: vel));
            }
        }

        if (sfEvents.Count > 0 && SoundFontGuitarEngine.TryRenderEventsStereo(sfEvents, tone, totalMs, out var sfL, out var sfR))
        {
            foreach (var slapMs in slapOffsetsMs)
            {
                var offSamples = (int)(SampleRate * slapMs / 1000.0);
                MixPercussiveSlapStereo(sfL, sfR, offSamples, gainScale: 0.92);
            }
            return NormalizeAndEncodeStereoWav(sfL, sfR, masterVolume);
        }

        // Fallback to built-in Karplus-Strong mixer if no SoundFont is present
        var fallbackEvents = sfEvents.Select(e => (e.Midi, e.OffsetMs, e.DurationMs)).ToList();
        return fallbackEvents.Count > 0
            ? SynthesizeMixedNotes(fallbackEvents, masterVolume, tone)
            : [];
    }

    public static byte[] SynthesizeTabStepWav(
        TabPlaybackStep step,
        int durationMs = 480,
        double masterVolume = 0.78,
        GuitarToneKind tone = GuitarToneKind.Acoustic)
    {
        var clampedMs = Math.Clamp(durationMs, 110, 2400);
        var staggerMs = step.IsStrum ? 20 : 5;
        var tailMs = tone is GuitarToneKind.ElectricClean or GuitarToneKind.ElectricOverdrive ? 280 : 190;
        var totalMs = Math.Clamp(clampedMs + Math.Max(0, step.MidiNotes.Count - 1) * staggerMs + tailMs, 140, 3400);
        var totalSamples = (int)(SampleRate * totalMs / 1000.0);
        var hasLeadPitchMod = step.LeadTechnique is TabNoteTechnique.BendFull or TabNoteTechnique.BendHalf or
            TabNoteTechnique.BendRelease or TabNoteTechnique.BendHalfRelease or TabNoteTechnique.BendFullVibrato or
            TabNoteTechnique.PreBend or TabNoteTechnique.PreBendRelease or TabNoteTechnique.Vibrato or TabNoteTechnique.WideVibrato;

        if (step.MidiNotes.Count > 0)
        {
            var sfEvents = new List<SoundFontNoteEvent>(step.MidiNotes.Count);
            var vel = step.IsAccent ? 118 : 96;
            if (step.DetailedNotes is { Count: > 0 })
            {
                for (var i = 0; i < step.DetailedNotes.Count; i++)
                {
                    var dn = step.DetailedNotes[i];
                    var offset = i * staggerMs;
                    var dur = Math.Max(90, totalMs - offset - 45);
                    var noteVel = dn.IsSlideArrival ? (int)(vel * 0.74) : (dn.IsLegatoArrival ? (int)(vel * 0.82) : vel);
                    double slideStart = 0.0;
                    int slideInMs = 0;
                    double slideEnd = 0.0;
                    int slideOutMs = 0;

                    if (dn.GraceFromMidi is { } gMidi && gMidi != dn.Midi)
                    {
                        slideStart = Math.Clamp(gMidi - dn.Midi, -12.0, 12.0);
                        slideInMs = Math.Clamp((int)(clampedMs * 0.34), 38, 85);
                    }
                    else if (dn.Technique == TabNoteTechnique.SlideIn)
                    {
                        slideStart = -3.5;
                        slideInMs = Math.Clamp((int)(clampedMs * 0.36), 55, 115);
                    }
                    if (dn.SlideTargetMidi is { } targetMidi && targetMidi != dn.Midi)
                    {
                        slideEnd = Math.Clamp(targetMidi - dn.Midi, -12.0, 12.0);
                        slideOutMs = Math.Clamp((int)(clampedMs * 0.42), 55, 240);
                    }
                    else if (dn.Technique == TabNoteTechnique.SlideOut)
                    {
                        slideEnd = -4.0;
                        slideOutMs = Math.Clamp((int)(clampedMs * 0.42), 65, 190);
                    }

                    sfEvents.Add(new SoundFontNoteEvent(
                        dn.Midi,
                        offset,
                        dur,
                        Velocity: Math.Clamp(noteVel, 48, 124),
                        LeadTechnique: dn.Technique,
                        StringChannel: Math.Clamp(dn.StringIndex, 0, 5),
                        SlideStartSemitones: slideStart,
                        SlideInMs: slideInMs,
                        SlideEndSemitones: slideEnd,
                        SlideOutMs: slideOutMs,
                        BendCurve: dn.BendCurve,
                        BendDurationMs: clampedMs));
                }
            }
            else
            {
                for (var i = 0; i < step.MidiNotes.Count; i++)
                {
                    var isLeadVoice = hasLeadPitchMod && i == step.MidiNotes.Count - 1;
                    var offset = i * staggerMs;
                    var dur = Math.Max(120, totalMs - offset - 45);
                    sfEvents.Add(new SoundFontNoteEvent(
                        step.MidiNotes[i],
                        offset,
                        dur,
                        Velocity: vel,
                        LeadTechnique: isLeadVoice ? step.LeadTechnique : TabNoteTechnique.None));
                }
            }
            if (SoundFontGuitarEngine.TryRenderEventsStereo(sfEvents, tone, totalMs, out var sfL, out var sfR))
            {
                if (step.IsSlap)
                    MixPercussiveSlapStereo(sfL, sfR);
                return NormalizeAndEncodeStereoWav(sfL, sfR, masterVolume);
            }
        }
        else if (step.IsSlap)
        {
            var slapL = new double[totalSamples];
            var slapR = new double[totalSamples];
            MixPercussiveSlapStereo(slapL, slapR);
            return NormalizeAndEncodeStereoWav(slapL, slapR, masterVolume);
        }

        var mix = new double[totalSamples];

        if (step.MidiNotes.Count > 0)
        {
            var baseGain = step.MidiNotes.Count <= 1
                ? (step.IsAccent ? 0.95 : 0.74)
                : Math.Min(0.58, (step.IsAccent ? 1.45 : 1.22) / Math.Sqrt(step.MidiNotes.Count));

            for (var i = 0; i < step.MidiNotes.Count; i++)
            {
                var freq = 440.0 * Math.Pow(2.0, (step.MidiNotes[i] - 69) / 12.0);
                if (freq is < 55.0 or > 2200.0) continue;

                var startSample = Math.Max(0, (int)(SampleRate * (i * staggerMs) / 1000.0));
                var lenSamples = Math.Max(0, totalSamples - startSample);
                if (lenSamples <= 16) continue;

                // Apply expressive pitch bend / vibrato on lead voice (top note or single note)
                TabPlaybackNote? detailed = step.DetailedNotes is { } notes && i < notes.Count ? notes[i] : null;
                var curve = detailed?.BendCurve;
                if (curve is { Length: > 0 } || (hasLeadPitchMod && i == step.MidiNotes.Count - 1))
                {
                    RenderExpressiveLeadVoice(mix, startSample, lenSamples, freq, baseGain,
                        detailed?.Technique ?? step.LeadTechnique, tone, curve, MsToSamples(clampedMs));
                }
                else
                {
                    RenderKarplusStrongPluck(mix, startSample, lenSamples, freq, baseGain, tone);
                }

                if (step.IsAccent && i == 0)
                {
                    var transientLen = Math.Min(lenSamples, SampleRate * 10 / 1000);
                    for (var t = 0; t < transientLen; t++)
                    {
                        var env = Math.Exp(-t / (SampleRate * 0.0026));
                        mix[startSample + t] += Math.Sin(2.0 * Math.PI * freq * 2.0 * t / SampleRate) * 0.22 * env;
                    }
                }
            }
        }

        ApplyToneShaping(mix, tone);

        if (step.IsSlap)
        {
            // Acoustic guitar thumb/palm percussive string slap (wood thump + fret wire click)
            var slapSamples = Math.Min(totalSamples, (int)(SampleRate * 0.055));
            var rng = new Random(1741);
            var lp = 0.0;
            for (var i = 0; i < slapSamples; i++)
            {
                var t = (double)i / SampleRate;
                var noise = rng.NextDouble() * 2.0 - 1.0;
                lp = lp * 0.62 + noise * 0.38;
                var bodyThump = Math.Sin(2.0 * Math.PI * 138.0 * t) * Math.Exp(-t * 95.0) * 0.55;
                var wireSnap = lp * Math.Exp(-t * 170.0) * 0.72;
                mix[i] += bodyThump + wireSnap;
            }
        }

        var peak = 0.001;
        for (var i = 0; i < totalSamples; i++)
        {
            var abs = Math.Abs(mix[i]);
            if (abs > peak) peak = abs;
        }
        var normGain = Math.Clamp(masterVolume, 0.0, 1.0) * (peak > 0.93 ? 0.93 / peak : 1.0);

        var fadeSamples = Math.Min(totalSamples, SampleRate * 14 / 1000);
        for (var i = 0; i < fadeSamples; i++)
            mix[totalSamples - fadeSamples + i] *= 1.0 - (double)i / fadeSamples;

        return EncodePcm16Wav(mix, normGain);
    }

    /// <summary>
    /// Pre-renders an entire scale-drill loop's guitar demo track at unity gain (normalized once as a whole)
    /// so every string/fret has rock-solid dynamics and can be mixed independently with a sample-exact metronome click track.
    /// </summary>
    public static DrillAudioTracks RenderDrillGuitarTracks(
        IReadOnlyList<DrillStepEvent> events,
        int bpm,
        int notesPerBeat,
        GuitarToneKind tone = GuitarToneKind.Acoustic)
    {
        var clampedBpm = Math.Clamp(bpm <= 0 ? 76 : bpm, 30, 240);
        var clampedNpb = Math.Clamp(notesPerBeat, 1, 6);
        var stepSamples = Math.Max(2205, (int)Math.Round(SampleRate * (60.0 / clampedBpm / clampedNpb)));
        var stepMsExact = stepSamples * 1000.0 / SampleRate;
        var count = Math.Max(1, events.Count);
        var maxSamples = SampleRate * 180; // 3-minute safety ceiling
        var totalSamples = (int)Math.Min(maxSamples, (long)stepSamples * count);
        var totalMs = Math.Max(200, (int)Math.Ceiling(totalSamples * 1000.0 / SampleRate));

        var sfEvents = new List<SoundFontNoteEvent>(events.Count * 2);
        var pending = new List<(int Midi, int StringIdx, int OffsetMs, int DurationMs, int Velocity, int FastReleaseMs)>(events.Count * 2);
        var lastOnStringIdx = new int[6];
        Array.Fill(lastOnStringIdx, -1);

        for (var i = 0; i < events.Count; i++)
        {
            var ev = events[i];
            var startSamples = (long)i * stepSamples;
            if (startSamples >= totalSamples) break;
            var offsetMs = (int)Math.Round(i * stepMsExact);
            var noteDurMs = Math.Clamp((int)Math.Round(stepMsExact * 1.18), 85, 580);
            if (offsetMs + noteDurMs > totalMs - 10)
                noteDurMs = Math.Max(45, totalMs - offsetMs - 10);

            var str = Math.Clamp(ev.StringIdx, 0, 5);
            if (lastOnStringIdx[str] >= 0)
            {
                var prev = pending[lastOnStringIdx[str]];
                if (prev.OffsetMs < offsetMs && prev.OffsetMs + prev.DurationMs > offsetMs)
                {
                    pending[lastOnStringIdx[str]] = prev with
                    {
                        DurationMs = Math.Max(36, offsetMs - prev.OffsetMs),
                        FastReleaseMs = 18
                    };
                }
            }

            if (ev.Midi is >= 24 and <= 108)
            {
                lastOnStringIdx[str] = pending.Count;
                pending.Add((ev.Midi, str, offsetMs, noteDurMs, ev.IsAccent ? 118 : 88, 18));
            }

            if (ev.SecondaryMidi is { } m2 and >= 24 and <= 108)
            {
                var str2 = Math.Clamp(ev.SecondaryStringIdx ?? ((str + 1) % 6), 0, 5);
                if (lastOnStringIdx[str2] >= 0)
                {
                    var prev2 = pending[lastOnStringIdx[str2]];
                    if (prev2.OffsetMs < offsetMs && prev2.OffsetMs + prev2.DurationMs > offsetMs)
                    {
                        pending[lastOnStringIdx[str2]] = prev2 with
                        {
                            DurationMs = Math.Max(36, offsetMs - prev2.OffsetMs),
                            FastReleaseMs = 18
                        };
                    }
                }
                lastOnStringIdx[str2] = pending.Count;
                pending.Add((m2, str2, Math.Min(totalMs - 30, offsetMs + 10), Math.Max(45, noteDurMs - 10), ev.IsAccent ? 112 : 84, 18));
            }
        }

        foreach (var p in pending)
        {
            sfEvents.Add(new SoundFontNoteEvent(
                p.Midi,
                p.OffsetMs,
                p.DurationMs,
                Velocity: p.Velocity,
                StringChannel: p.StringIdx,
                FastReleaseMs: p.FastReleaseMs));
        }

        var left = new double[totalSamples];
        var right = new double[totalSamples];

        if (sfEvents.Count > 0 && SoundFontGuitarEngine.TryRenderEventsStereo(sfEvents, tone, totalMs + 40, out var sfL, out var sfR))
        {
            var copyLen = Math.Min(totalSamples, Math.Min(sfL.Length, sfR.Length));
            Array.Copy(sfL, left, copyLen);
            Array.Copy(sfR, right, copyLen);
        }
        else
        {
            var mono = new double[totalSamples];
            foreach (var p in pending)
            {
                var freq = 440.0 * Math.Pow(2.0, (p.Midi - 69) / 12.0);
                if (freq is < 55.0 or > 2200.0) continue;
                var startSample = Math.Clamp(MsToSamples(p.OffsetMs), 0, totalSamples - 1);
                var lenSamples = Math.Min(totalSamples - startSample, MsToSamples(p.DurationMs));
                if (lenSamples > 16)
                    RenderKarplusStrongPluck(mono, startSample, lenSamples, freq, p.Velocity >= 108 ? 0.86 : 0.58, tone);
            }
            ApplyToneShaping(mono, tone);
            Array.Copy(mono, left, totalSamples);
            Array.Copy(mono, right, totalSamples);
        }

        // Normalize guitar loop ONCE as a whole to clean unity level (0.80) so low & high strings stay completely even
        var peak = 0.0005;
        for (var i = 0; i < totalSamples; i++)
        {
            if (!double.IsFinite(left[i])) left[i] = 0.0;
            if (!double.IsFinite(right[i])) right[i] = 0.0;
            var a = Math.Max(Math.Abs(left[i]), Math.Abs(right[i]));
            if (a > peak) peak = a;
        }
        var gain = peak > 0.001 ? Math.Min(2.35, 0.80 / peak) : 1.0;
        for (var i = 0; i < totalSamples; i++)
        {
            left[i] *= gain;
            right[i] *= gain;
        }

        // Smooth 8ms loop-boundary tail fade to guarantee click-free hardware looping
        var fadeSamples = Math.Min(totalSamples / 8, SampleRate * 8 / 1000);
        for (var i = 0; i < fadeSamples; i++)
        {
            var factor = 1.0 - (double)i / fadeSamples;
            left[totalSamples - fadeSamples + i] *= factor;
            right[totalSamples - fadeSamples + i] *= factor;
        }

        return new DrillAudioTracks(left, right, totalSamples, stepSamples, clampedNpb, clampedBpm, events);
    }

    /// <summary>
    /// Mixes a pre-rendered drill guitar track with sample-exact studio woodblock metronome clicks using completely
    /// independent volumes (zero cross-ducking or per-note normalization pumping).
    /// Supports <paramref name="startSampleOffset"/> to build seamless mid-cycle live-remix remainder buffers.
    /// </summary>
    public static byte[] MixDrillLoopWav(
        DrillAudioTracks tracks,
        bool playGuitarDemo,
        double guitarVolume,
        int metronomeMode,
        double metronomeVolume,
        int startSampleOffset = 0)
    {
        var total = tracks.TotalSamples;
        var offset = Math.Clamp(startSampleOffset, 0, Math.Max(0, total - 1));
        var outSamples = total - offset;
        if (outSamples <= 0)
            return [];

        var gVol = playGuitarDemo ? Math.Clamp(guitarVolume, 0.0, 1.0) : 0.0;
        var mVol = metronomeMode is 1 or 2 ? Math.Clamp(metronomeVolume, 0.0, 1.0) : 0.0;

        var left = new double[outSamples];
        var right = new double[outSamples];

        if (gVol > 0.001)
        {
            for (var i = 0; i < outSamples; i++)
            {
                left[i] = tracks.GuitarLeft[offset + i] * gVol;
                right[i] = tracks.GuitarRight[offset + i] * gVol;
            }
        }

        if (mVol > 0.001)
        {
            var npb = Math.Max(1, tracks.NotesPerBeat);
            for (var i = 0; i < tracks.Events.Count; i++)
            {
                var ev = tracks.Events[i];
                if (!ev.IsBeatStart) continue;
                var beatInBar = ev.Column / npb;
                var shouldClick = false;
                var isDownbeat = false;
                if (metronomeMode == 1)
                {
                    shouldClick = true;
                    isDownbeat = beatInBar == 0;
                }
                else if (metronomeMode == 2 && beatInBar is 1 or 3)
                {
                    shouldClick = true;
                    isDownbeat = true;
                }
                if (!shouldClick) continue;

                var absSample = i * tracks.StepSamples;
                var localSample = absSample - offset;
                if (localSample >= outSamples) break;
                if (localSample + (int)(SampleRate * 0.048) <= 0) continue;

                MixStudioWoodblockClickStereo(
                    left,
                    right,
                    localSample,
                    frequencyHz: isDownbeat ? 1320.0 : 920.0,
                    amplitude: (isDownbeat ? 0.76 : 0.58) * mVol);
            }
        }

        // Tiny 4ms fade-in when resuming mid-cycle so live mute/unmute has zero pop
        if (offset > 0)
        {
            var fadeIn = Math.Min(outSamples, SampleRate * 4 / 1000);
            for (var i = 0; i < fadeIn; i++)
            {
                var f = (double)i / fadeIn;
                left[i] *= f;
                right[i] *= f;
            }
        }

        return EncodeStereoPcm16Wav(left, right);
    }

    /// <summary>
    /// Builds a sample-exact 4-beat metronome count-in WAV whose beat length matches <paramref name="stepSamples"/> * <paramref name="notesPerBeat"/>
    /// so Count-In Beat 4 transitions to Drill Bar 1 Beat 1 with 0.000ms phase drift.
    /// </summary>
    public static byte[] BuildDrillCountInWav(int stepSamples, int notesPerBeat, double metronomeVolume, int beats = 4)
    {
        var clampedBeats = Math.Clamp(beats, 1, 8);
        var beatSamples = Math.Max(4410, stepSamples * Math.Max(1, notesPerBeat));
        var totalSamples = beatSamples * clampedBeats;
        var mVol = Math.Clamp(metronomeVolume, 0.0, 1.0);
        var left = new double[totalSamples];
        var right = new double[totalSamples];

        if (mVol > 0.001)
        {
            for (var b = 0; b < clampedBeats; b++)
            {
                var isDownbeat = b == 0;
                MixStudioWoodblockClickStereo(
                    left,
                    right,
                    b * beatSamples,
                    frequencyHz: isDownbeat ? 1320.0 : 920.0,
                    amplitude: (isDownbeat ? 0.78 : 0.60) * mVol);
            }
        }

        return EncodeStereoPcm16Wav(left, right);
    }

    private static void MixStudioWoodblockClickStereo(double[] left, double[] right, int startSample, double frequencyHz, double amplitude)
    {
        var clickSamples = (int)(SampleRate * 0.048);
        var first = Math.Max(0, -startSample);
        var last = Math.Min(clickSamples, left.Length - startSample);
        for (var i = first; i < last; i++)
        {
            var t = i / (double)SampleRate;
            var attack = i < 24 ? i / 24.0 : 1.0;
            var bodyEnv = Math.Exp(-t * 92.0);
            var transientEnv = Math.Exp(-t * 420.0);
            var body = Math.Sin(2.0 * Math.PI * frequencyHz * t) * 0.72
                       + Math.Sin(2.0 * Math.PI * frequencyHz * 2.38 * t) * 0.28;
            var mallet = Math.Sin(2.0 * Math.PI * frequencyHz * 3.85 * t) * 0.35 * transientEnv;
            var val = (body * bodyEnv + mallet) * attack * amplitude;
            var idx = startSample + i;
            left[idx] += val;
            right[idx] += val;
        }
    }

    private static byte[] EncodeStereoPcm16Wav(double[] left, double[] right)
    {
        var totalSamples = Math.Min(left.Length, right.Length);
        var dataSize = totalSamples * 4;
        using var ms = new MemoryStream(44 + dataSize);
        using var writer = new BinaryWriter(ms);

        writer.Write("RIFF"u8);
        writer.Write(36 + dataSize);
        writer.Write("WAVE"u8);
        writer.Write("fmt "u8);
        writer.Write(16);
        writer.Write((short)1);
        writer.Write((short)2);
        writer.Write(SampleRate);
        writer.Write(SampleRate * 4);
        writer.Write((short)4);
        writer.Write((short)16);
        writer.Write("data"u8);
        writer.Write(dataSize);

        static double SoftLimit(double x)
        {
            const double knee = 0.92;
            var abs = Math.Abs(x);
            if (abs <= knee) return x;
            var limited = knee + (1.0 - knee) * Math.Tanh((abs - knee) / (1.0 - knee));
            return Math.CopySign(limited, x);
        }

        for (var i = 0; i < totalSamples; i++)
        {
            // Continuous C1 soft limiter prevents digital clipping when loud guitar + click coincide
            var l = SoftLimit(left[i]);
            var r = SoftLimit(right[i]);
            writer.Write((short)(Math.Clamp(l, -1.0, 1.0) * 32767.0));
            writer.Write((short)(Math.Clamp(r, -1.0, 1.0) * 32767.0));
        }

        return ms.ToArray();
    }

    /// <summary>
    /// Plays a single real-time drill step mixing optional guitar pluck (with accent punch)
    /// and optional woodblock metronome click into a single WAV buffer so winmm PlaySound never cuts off either layer.
    /// </summary>
    public void PlayDrillStep(
        int? midiNote,
        bool isNoteAccent,
        bool playClick,
        bool isDownbeatClick,
        int durationMs = 420,
        int? secondaryMidiNote = null)
    {
        if (_disposed || IsMuted) return;
        if (midiNote is null && secondaryMidiNote is null && !playClick) return;

        var wav = SynthesizeDrillStepWav(midiNote, isNoteAccent, playClick, isDownbeatClick, durationMs, Volume, secondaryMidiNote, Tone);
        PlayWavBytes(wav);
    }

    public static byte[] SynthesizeDrillStepWav(
        int? midiNote,
        bool isNoteAccent,
        bool playClick,
        bool isDownbeatClick,
        int durationMs = 420,
        double masterVolume = 0.78,
        int? secondaryMidiNote = null,
        GuitarToneKind tone = GuitarToneKind.Acoustic)
    {
        var clampedMs = Math.Clamp(durationMs, 90, 1800);
        var totalSamples = (int)(SampleRate * clampedMs / 1000.0);

        if (midiNote is not null || secondaryMidiNote is not null)
        {
            var sfEvents = new List<SoundFontNoteEvent>(2);
            if (midiNote is { } m1)
                sfEvents.Add(new SoundFontNoteEvent(m1, 0, Math.Max(80, clampedMs - 20), Velocity: isNoteAccent ? 120 : 92));
            if (secondaryMidiNote is { } m2)
                sfEvents.Add(new SoundFontNoteEvent(m2, 12, Math.Max(80, clampedMs - 32), Velocity: isNoteAccent ? 114 : 88));

            if (SoundFontGuitarEngine.TryRenderEventsStereo(sfEvents, tone, clampedMs, out var sfL, out var sfR))
            {
                if (playClick)
                    MixWoodblockClickStereo(sfL, sfR, isDownbeatClick);
                return NormalizeAndEncodeStereoWav(sfL, sfR, masterVolume);
            }
        }

        var mix = new double[totalSamples];

        if (midiNote is { } midi)
        {
            var freq = 440.0 * Math.Pow(2.0, (midi - 69) / 12.0);
            if (freq is >= 55.0 and <= 2200.0)
            {
                var gain = isNoteAccent ? 0.90 : 0.60;
                RenderKarplusStrongPluck(mix, 0, totalSamples, freq, gain, tone);
                if (isNoteAccent)
                {
                    // Crisp pick attack transient for accented notes (>)
                    var transientLen = Math.Min(totalSamples, SampleRate * 12 / 1000);
                    for (var i = 0; i < transientLen; i++)
                    {
                        var env = Math.Exp(-i / (SampleRate * 0.0028));
                        mix[i] += Math.Sin(2.0 * Math.PI * freq * 2.0 * i / SampleRate) * 0.22 * env;
                    }
                }
            }
        }

        if (secondaryMidiNote is { } midi2)
        {
            var freq2 = 440.0 * Math.Pow(2.0, (midi2 - 69) / 12.0);
            if (freq2 is >= 55.0 and <= 2200.0)
            {
                var offsetSamples = Math.Min(totalSamples / 4, SampleRate * 12 / 1000); // natural 12ms finger-pinch micro-offset
                if (totalSamples - offsetSamples > 64)
                    RenderKarplusStrongPluck(mix, offsetSamples, totalSamples - offsetSamples, freq2, isNoteAccent ? 0.84 : 0.56, tone);
            }
        }

        ApplyToneShaping(mix, tone);

        if (playClick)
        {
            // Clean woodblock click (1250 Hz accent beat 1, 880 Hz normal beat)
            var clickFreq = isDownbeatClick ? 1260.0 : 880.0;
            var clickGain = isDownbeatClick ? 0.56 : 0.36;
            var clickSamples = Math.Min(totalSamples, (int)(SampleRate * 0.032));
            for (var i = 0; i < clickSamples; i++)
            {
                var t = (double)i / SampleRate;
                var env = Math.Exp(-t * 145.0);
                var body = Math.Sin(2.0 * Math.PI * clickFreq * t) + 0.32 * Math.Sin(2.0 * Math.PI * clickFreq * 2.42 * t);
                mix[i] += body * clickGain * env;
            }
        }

        var peak = 0.001;
        for (var i = 0; i < totalSamples; i++)
        {
            var abs = Math.Abs(mix[i]);
            if (abs > peak) peak = abs;
        }
        var normGain = Math.Clamp(masterVolume, 0.0, 1.0) * (peak > 0.94 ? 0.94 / peak : 1.0);

        var fadeSamples = Math.Min(totalSamples, SampleRate * 12 / 1000);
        for (var i = 0; i < fadeSamples; i++)
            mix[totalSamples - fadeSamples + i] *= 1.0 - (double)i / fadeSamples;

        return EncodePcm16Wav(mix, normGain);
    }

    public void Stop()
    {
        _waveOut.Stop();
        lock (PlaySoundGlobalLock)
        {
            lock (_lock)
            {
                if (_currentHandle.IsAllocated)
                {
                    try { PlaySound(IntPtr.Zero, IntPtr.Zero, SndSync); } catch { }
                    ReleasePinned();
                }
            }
        }
    }

    private void PlayWavBytes(byte[] wav, double gain = 1.0, double startOffsetMs = 0.0)
    {
        if (_disposed || wav is null || wav.Length <= 44) return;

        // Primary path: dedicated persistent 44.1 kHz stereo waveOut stream (zero PlaySound session-teardown drops)
        if (_waveOut.TryPlayWav(wav, loop: false, gain: gain, startOffsetMs: startOffsetMs))
            return;

        // Fallback path if waveOut is unavailable on the host
        lock (PlaySoundGlobalLock)
        {
            lock (_lock)
            {
                if (_disposed) return;
                try
                {
                    PlaySound(IntPtr.Zero, IntPtr.Zero, SndSync);
                    ReleasePinned();
                    _currentWav = wav;
                    _currentHandle = GCHandle.Alloc(_currentWav, GCHandleType.Pinned);
                    PlaySound(_currentHandle.AddrOfPinnedObject(), IntPtr.Zero, SndMemory | SndAsync | SndNoDefault);
                }
                catch
                {
                    // Never crash UI on missing/busy audio devices
                }
            }
        }
    }

    private void ReleasePinned()
    {
        if (_currentHandle.IsAllocated)
            _currentHandle.Free();
        _currentWav = null;
    }

    public static byte[] SynthesizeMixedNotes(
        IReadOnlyList<(int Midi, int OffsetMs, int DurationMs)> events,
        double masterVolume = 0.78,
        GuitarToneKind tone = GuitarToneKind.Acoustic)
    {
        var totalMs = 0;
        foreach (var ev in events)
        {
            var end = ev.OffsetMs + ev.DurationMs;
            if (end > totalMs) totalMs = end;
        }
        totalMs = Math.Clamp(totalMs, 120, 8000);

        var sfEvents = new List<SoundFontNoteEvent>(events.Count);
        var baseVel = events.Count <= 1 ? 112 : 102;
        foreach (var ev in events)
        {
            if (ev.Midi is >= 24 and <= 108)
                sfEvents.Add(new SoundFontNoteEvent(ev.Midi, ev.OffsetMs, ev.DurationMs, Velocity: baseVel));
        }
        if (sfEvents.Count > 0 && SoundFontGuitarEngine.TryRenderEventsStereo(sfEvents, tone, totalMs + 140, out var sfL, out var sfR))
            return NormalizeAndEncodeStereoWav(sfL, sfR, masterVolume);

        var totalSamples = (int)(SampleRate * totalMs / 1000.0);
        var mix = new double[totalSamples];

        var perNoteGain = events.Count <= 1 ? 0.85 : Math.Min(0.55, 1.35 / Math.Sqrt(events.Count));

        foreach (var ev in events)
        {
            var freq = 440.0 * Math.Pow(2.0, (ev.Midi - 69) / 12.0);
            if (freq < 55.0 || freq > 2200.0) continue;

            var startSample = Math.Max(0, (int)(SampleRate * ev.OffsetMs / 1000.0));
            var lenSamples = Math.Min(totalSamples - startSample, (int)(SampleRate * ev.DurationMs / 1000.0));
            if (lenSamples <= 16) continue;

            RenderKarplusStrongPluck(mix, startSample, lenSamples, freq, perNoteGain, tone);
        }

        ApplyToneShaping(mix, tone);

        // Normalize softly to prevent clipping
        var peak = 0.001;
        for (var i = 0; i < totalSamples; i++)
        {
            var abs = Math.Abs(mix[i]);
            if (abs > peak) peak = abs;
        }
        var normGain = Math.Clamp(masterVolume, 0.0, 1.0) * (peak > 0.92 ? 0.92 / peak : 1.0);

        // Soft fade-out on final 15ms to guarantee zero click
        var fadeSamples = Math.Min(totalSamples, SampleRate * 15 / 1000);
        for (var i = 0; i < fadeSamples; i++)
        {
            var factor = 1.0 - (double)i / fadeSamples;
            mix[totalSamples - fadeSamples + i] *= factor;
        }

        return EncodePcm16Wav(mix, normGain);
    }

    private static void RenderExpressiveLeadVoice(
        double[] mix,
        int start,
        int length,
        double baseFreq,
        double gain,
        TabNoteTechnique tech,
        GuitarToneKind tone,
        TabBendPoint[]? bendCurve = null,
        int bendDurationSamples = 0)
    {
        var phase = 0.0;
        var decayRate = tone switch
        {
            GuitarToneKind.ElectricClean or GuitarToneKind.ElectricOverdrive => 1.45,
            GuitarToneKind.ClassicalNylon => 3.15,
            _ => 2.8
        };
        var rng = new Random(31337 + (int)baseFreq);
        var lpNoise = 0.0;

        for (var n = 0; n < length; n++)
        {
            var u = (double)n / Math.Max(1, length);
            var t = (double)n / SampleRate;
            var semitoneOffset = tech switch
            {
                TabNoteTechnique.BendFull => SmoothRamp(u, 0.08, 0.38) * 2.0
                                             + (u > 0.45 ? Math.Sin(2.0 * Math.PI * 5.2 * t) * 0.14 * Math.Min(1.0, (u - 0.45) / 0.2) : 0.0),
                TabNoteTechnique.BendFullVibrato => SmoothRamp(u, 0.06, 0.32) * 2.0
                                                    + Math.Sin(2.0 * Math.PI * 5.6 * t) * 0.30 * SmoothRamp(u, 0.32, 0.50),
                TabNoteTechnique.BendHalf => SmoothRamp(u, 0.08, 0.36) * 1.0
                                             + (u > 0.44 ? Math.Sin(2.0 * Math.PI * 5.2 * t) * 0.12 * Math.Min(1.0, (u - 0.44) / 0.2) : 0.0),
                TabNoteTechnique.BendRelease => (SmoothRamp(u, 0.06, 0.34) - SmoothRamp(u, 0.56, 0.84)) * 2.0,
                TabNoteTechnique.BendHalfRelease => (SmoothRamp(u, 0.06, 0.34) - SmoothRamp(u, 0.56, 0.84)) * 1.0,
                TabNoteTechnique.PreBend => 2.0 + Math.Sin(2.0 * Math.PI * 5.2 * t) * 0.14 * SmoothRamp(u, 0.20, 0.45),
                TabNoteTechnique.PreBendRelease => (1.0 - SmoothRamp(u, 0.28, 0.72)) * 2.0,
                TabNoteTechnique.Vibrato => Math.Sin(2.0 * Math.PI * 5.4 * t) * 0.24 * SmoothRamp(u, 0.18, 0.42),
                TabNoteTechnique.WideVibrato => Math.Sin(2.0 * Math.PI * 5.8 * t) * 0.48 * SmoothRamp(u, 0.12, 0.34),
                _ => 0.0
            };

            if (bendCurve is { Length: > 0 })
            {
                var position = (double)n / Math.Max(1, bendDurationSamples);
                semitoneOffset = SoundFontGuitarEngine.InterpolateBend(bendCurve, position);
                if (tech == TabNoteTechnique.BendFullVibrato)
                    semitoneOffset += Math.Sin(2.0 * Math.PI * 5.6 * t) * 0.30 * SmoothRamp(position, 0.32, 0.50);
            }
            var instFreq = baseFreq * Math.Pow(2.0, Math.Clamp(semitoneOffset, -12, 12) / 12.0);
            phase += 2.0 * Math.PI * instFreq / SampleRate;

            // Guitar string harmonic spectrum (rich odd/even harmonics with progressive high-harmonic decay)
            var env = Math.Exp(-t * decayRate);
            var h2Decay = Math.Exp(-t * (decayRate * 1.35));
            var h3Decay = Math.Exp(-t * (decayRate * 1.9));
            var h4Decay = Math.Exp(-t * (decayRate * 2.6));
            var sig = Math.Sin(phase) * env
                      + 0.46 * Math.Sin(2.0 * phase) * h2Decay
                      + 0.24 * Math.Sin(3.0 * phase) * h3Decay
                      + 0.13 * Math.Sin(4.0 * phase) * h4Decay
                      + 0.07 * Math.Sin(5.0 * phase) * h4Decay;

            // Subtle pick transient in first 16ms
            if (n < SampleRate * 16 / 1000)
            {
                var noise = rng.NextDouble() * 2.0 - 1.0;
                lpNoise = lpNoise * 0.58 + noise * 0.42;
                sig += lpNoise * Math.Exp(-t * 210.0) * 0.38;
            }

            var attack = n < 45 ? n / 45.0 : 1.0;
            mix[start + n] += sig * gain * 0.62 * attack;
        }
    }

    private static double SmoothRamp(double u, double start, double end)
    {
        if (u <= start) return 0.0;
        if (u >= end) return 1.0;
        var x = (u - start) / Math.Max(0.001, end - start);
        return x * x * (3.0 - 2.0 * x); // smoothstep
    }

    private static void ApplyToneShaping(double[] mix, GuitarToneKind tone)
    {
        var totalSamples = mix.Length;
        if (tone == GuitarToneKind.ElectricOverdrive)
        {
            // Warm tube-style soft clipping (asymmetric tanh drive) + smooth guitar cabinet low-pass (~3.6 kHz)
            const double drive = 3.2;
            var invNorm = 1.0 / Math.Tanh(drive);
            const double cabAlpha = 0.36;
            var cabState = 0.0;
            for (var i = 0; i < totalSamples; i++)
            {
                var x = mix[i];
                var driven = Math.Tanh((x + 0.08 * x * x) * drive) * invNorm;
                cabState += cabAlpha * (driven - cabState);
                mix[i] = cabState * 0.92;
            }
        }
        else if (tone == GuitarToneKind.ElectricClean)
        {
            // Glossy neck-pickup warmth with gentle high-mid clarity
            var lp = 0.0;
            for (var i = 0; i < totalSamples; i++)
            {
                lp += 0.52 * (mix[i] - lp);
                mix[i] = lp * 0.84 + mix[i] * 0.16;
            }
        }
        else if (tone == GuitarToneKind.ClassicalNylon)
        {
            // Warm classical spruce-top nylon body resonance (~1.9 kHz mellow low-pass, silky zero-harshness highs)
            var lp1 = 0.0;
            var lp2 = 0.0;
            for (var i = 0; i < totalSamples; i++)
            {
                lp1 += 0.28 * (mix[i] - lp1);
                lp2 += 0.24 * (lp1 - lp2);
                mix[i] = lp2 * 0.78 + lp1 * 0.22;
            }
        }
    }

    private static void RenderKarplusStrongPluck(double[] mix, int start, int length, double freq, double gain, GuitarToneKind tone = GuitarToneKind.Acoustic)
    {
        // Two-point averaging filter has group delay (delayLen - 0.5).
        // Compensate with a stable 1st-order all-pass fractional delay (frac in [0.2, 1.2)) for <0.2 cents pitch accuracy.
        var exactPeriod = SampleRate / freq;
        var delayLen = Math.Max(2, (int)Math.Floor(exactPeriod + 0.5 - 0.2));
        var frac = exactPeriod - (delayLen - 0.5);
        var allPassCoeff = (1.0 - frac) / (1.0 + frac);
        var ring = new double[delayLen];

        var isNylon = tone == GuitarToneKind.ClassicalNylon;
        var isElectric = tone is GuitarToneKind.ElectricClean or GuitarToneKind.ElectricOverdrive;

        // Deterministic string excitation burst tailored by instrument tone
        var rng = new Random(delayLen * 7919 + 13);
        var prev = 0.0;
        for (var i = 0; i < delayLen; i++)
        {
            var white = rng.NextDouble() * 2.0 - 1.0;
            var phase = 2.0 * Math.PI * i / delayLen;
            if (isNylon)
            {
                // Warm fingertip nylon pluck: strong fundamental + gentle 2nd harmonic, heavily smoothed noise
                var warmCore = Math.Sin(phase) * 0.62 + Math.Sin(phase * 2.0) * 0.16;
                prev = prev * 0.74 + (white * 0.26 + warmCore) * 0.26;
                ring[i] = prev * 1.35;
            }
            else
            {
                var fundamental = Math.Sin(phase) * 0.35;
                prev = prev * 0.45 + (white * 0.65 + fundamental) * 0.55;
                ring[i] = prev;
            }
        }

        // Remove DC offset from initial burst
        var mean = 0.0;
        for (var i = 0; i < delayLen; i++) mean += ring[i];
        mean /= delayLen;
        for (var i = 0; i < delayLen; i++) ring[i] -= mean;

        // Higher strings decay slightly faster; electric pickup sustains longest, nylon decays softly and warmly
        var damping = isElectric
            ? (freq > 350 ? 0.9974 : (freq > 180 ? 0.9982 : 0.9988))
            : isNylon
                ? (freq > 350 ? 0.9928 : (freq > 180 ? 0.9950 : 0.9968))
                : (freq > 350 ? 0.9945 : (freq > 180 ? 0.9962 : 0.9974));
        var attackLen = isNylon ? 110 : 45;
        var idx = 0;
        var apPrevIn = 0.0;
        var apPrevOut = 0.0;

        for (var n = 0; n < length; n++)
        {
            var sample = ring[idx];
            var nextIdx = (idx + 1) % delayLen;
            // Two-point averaging low-pass + 1st-order all-pass fractional tuning filter
            var avg = 0.5 * (sample + ring[nextIdx]) * damping;
            var filtered = allPassCoeff * avg + apPrevIn - allPassCoeff * apPrevOut;
            apPrevIn = avg;
            apPrevOut = filtered;
            ring[idx] = filtered;

            var attack = n < attackLen ? (double)n / attackLen : 1.0;
            mix[start + n] += sample * gain * attack;
            idx = nextIdx;
        }
    }

    private static void MixPercussiveSlapStereo(double[] left, double[] right, int offsetSamples = 0, double gainScale = 1.0)
    {
        if (offsetSamples < 0 || offsetSamples >= left.Length) return;
        var slapSamples = Math.Min(left.Length - offsetSamples, (int)(SampleRate * 0.055));
        var rng = new Random(1741 + offsetSamples);
        var lp = 0.0;
        for (var i = 0; i < slapSamples; i++)
        {
            var t = (double)i / SampleRate;
            var noise = rng.NextDouble() * 2.0 - 1.0;
            lp = lp * 0.62 + noise * 0.38;
            var bodyThump = Math.Sin(2.0 * Math.PI * 138.0 * t) * Math.Exp(-t * 95.0) * 0.36;
            var wireSnap = lp * Math.Exp(-t * 170.0) * 0.48;
            var s = (bodyThump + wireSnap) * gainScale;
            left[offsetSamples + i] += s;
            right[offsetSamples + i] += s;
        }
    }

    private static void MixWoodblockClickStereo(double[] left, double[] right, bool isDownbeatClick)
    {
        var clickFreq = isDownbeatClick ? 1260.0 : 880.0;
        var clickGain = isDownbeatClick ? 0.34 : 0.22;
        var clickSamples = Math.Min(left.Length, (int)(SampleRate * 0.032));
        for (var i = 0; i < clickSamples; i++)
        {
            var t = (double)i / SampleRate;
            var env = Math.Exp(-t * 145.0);
            var body = (Math.Sin(2.0 * Math.PI * clickFreq * t) + 0.32 * Math.Sin(2.0 * Math.PI * clickFreq * 2.42 * t)) * clickGain * env;
            left[i] += body;
            right[i] += body;
        }
    }

    private static byte[] NormalizeAndEncodeStereoWav(double[] left, double[] right, double masterVolume)
    {
        var totalSamples = Math.Min(left.Length, right.Length);
        var peak = 0.0005;
        for (var i = 0; i < totalSamples; i++)
        {
            if (!double.IsFinite(left[i])) left[i] = 0.0;
            if (!double.IsFinite(right[i])) right[i] = 0.0;
            var aL = Math.Abs(left[i]);
            var aR = Math.Abs(right[i]);
            if (aL > peak) peak = aL;
            if (aR > peak) peak = aR;
        }

        // Bring quiet single-note SoundFont renders up to clear studio level while preventing clipping
        var targetPeak = peak > 0.88 ? 0.90 / peak : Math.Min(2.35, 0.84 / peak);
        var normGain = Math.Clamp(masterVolume, 0.0, 1.0) * targetPeak;

        var fadeSamples = Math.Min(totalSamples, SampleRate * 16 / 1000);
        for (var i = 0; i < fadeSamples; i++)
        {
            var factor = 1.0 - (double)i / fadeSamples;
            left[totalSamples - fadeSamples + i] *= factor;
            right[totalSamples - fadeSamples + i] *= factor;
        }

        var dataSize = totalSamples * 4; // 2 channels * 16-bit
        using var ms = new MemoryStream(44 + dataSize);
        using var writer = new BinaryWriter(ms);

        writer.Write("RIFF"u8);
        writer.Write(36 + dataSize);
        writer.Write("WAVE"u8);
        writer.Write("fmt "u8);
        writer.Write(16);
        writer.Write((short)1);               // PCM
        writer.Write((short)2);               // Stereo
        writer.Write(SampleRate);
        writer.Write(SampleRate * 4);         // ByteRate = SampleRate * 2 * 2
        writer.Write((short)4);               // BlockAlign = 4 bytes
        writer.Write((short)16);              // BitsPerSample
        writer.Write("data"u8);
        writer.Write(dataSize);

        for (var i = 0; i < totalSamples; i++)
        {
            var lVal = Math.Clamp(left[i] * normGain, -1.0, 1.0);
            var rVal = Math.Clamp(right[i] * normGain, -1.0, 1.0);
            writer.Write((short)(lVal * 32767.0));
            writer.Write((short)(rVal * 32767.0));
        }

        return ms.ToArray();
    }

    private static byte[] EncodePcm16Wav(double[] samples, double gain)
    {
        var dataSize = samples.Length * 2;
        using var ms = new MemoryStream(44 + dataSize);
        using var writer = new BinaryWriter(ms);

        writer.Write("RIFF"u8);
        writer.Write(36 + dataSize);
        writer.Write("WAVE"u8);
        writer.Write("fmt "u8);
        writer.Write(16);
        writer.Write((short)1); // PCM
        writer.Write((short)1); // Mono
        writer.Write(SampleRate);
        writer.Write(SampleRate * 2);
        writer.Write((short)2);
        writer.Write((short)16);
        writer.Write("data"u8);
        writer.Write(dataSize);

        for (var i = 0; i < samples.Length; i++)
        {
            var clamped = Math.Clamp(samples[i] * gain, -1.0, 1.0);
            writer.Write((short)(clamped * 32767.0));
        }

        return ms.ToArray();
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        Stop();
        _waveOut.Dispose();
    }
}
