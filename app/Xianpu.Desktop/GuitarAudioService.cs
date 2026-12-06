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

    [DllImport("winmm.dll", SetLastError = false)]
    private static extern bool PlaySound(IntPtr pszSound, IntPtr hmod, uint fdwSound);

    private readonly object _lock = new();
    private byte[]? _currentWav;
    private GCHandle _currentHandle;
    private bool _disposed;

    public static GuitarToneKind DefaultTone { get; set; } = GuitarToneKind.Acoustic;

    public bool IsMuted { get; set; }
    public GuitarToneKind Tone { get; set; } = DefaultTone;

    public void PlayCountInClick(bool isDownbeat)
    {
        if (_disposed || IsMuted) return;
        var wav = SynthesizeDrillStepWav(null, false, playClick: true, isDownbeatClick: isDownbeat, durationMs: 140, masterVolume: Volume);
        PlayWavBytes(wav);
    }
    public double Volume { get; set; } = 0.78;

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
                var isLeadVoice = hasLeadPitchMod && i == step.MidiNotes.Count - 1;
                if (isLeadVoice)
                {
                    RenderExpressiveLeadVoice(mix, startSample, lenSamples, freq, baseGain, step.LeadTechnique, tone);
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
        lock (_lock)
        {
            try { PlaySound(IntPtr.Zero, IntPtr.Zero, SndSync); } catch { }
            ReleasePinned();
        }
    }

    private void PlayWavBytes(byte[] wav)
    {
        lock (_lock)
        {
            if (_disposed) return;
            try
            {
                // Stop previous sound cleanly before releasing its pinned buffer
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
        GuitarToneKind tone)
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

            var instFreq = baseFreq * Math.Pow(2.0, semitoneOffset / 12.0);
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
    }
}
