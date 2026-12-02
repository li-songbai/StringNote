using System.IO;
using System.Runtime.InteropServices;

namespace Xianpu.Desktop;

/// <summary>
/// Zero-dependency acoustic guitar plucked-string synthesizer using Karplus-Strong physical modeling
/// played directly from pinned in-memory WAV buffers via winmm.dll PlaySound.
/// </summary>
public sealed class GuitarAudioService : IDisposable
{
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

    public bool IsMuted { get; set; }
    public double Volume { get; set; } = 0.78;

    public void PlayNote(int midiNote, int durationMs = 1150)
    {
        if (_disposed || IsMuted) return;
        var wav = SynthesizeMixedNotes([(midiNote, 0, durationMs)], Volume);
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

        var wav = SynthesizeMixedNotes(events, Volume);
        PlayWavBytes(wav);
    }

    public void PlayScaleSequence(IReadOnlyList<int> midiNotes, int stepMs = 200)
    {
        if (_disposed || IsMuted || midiNotes.Count == 0) return;
        var events = new List<(int Midi, int OffsetMs, int DurationMs)>(midiNotes.Count);
        for (var i = 0; i < midiNotes.Count; i++)
            events.Add((midiNotes[i], i * stepMs, 520));

        var wav = SynthesizeMixedNotes(events, Volume);
        PlayWavBytes(wav);
    }

    public void PlayNoteSequence(IReadOnlyList<int> midiNotes, int stepMs = 290, int noteDurationMs = 740)
    {
        if (_disposed || IsMuted || midiNotes.Count == 0) return;
        var events = new List<(int Midi, int OffsetMs, int DurationMs)>(midiNotes.Count);
        for (var i = 0; i < midiNotes.Count; i++)
            events.Add((midiNotes[i], i * stepMs, noteDurationMs));

        var wav = SynthesizeMixedNotes(events, Volume);
        PlayWavBytes(wav);
    }

    public void PlayChordWithBassMode(IReadOnlyList<int> midiNotes, BassFilterMode bassMode, bool arpeggio = false)
    {
        if (_disposed || IsMuted || midiNotes.Count == 0) return;
        var wav = SynthesizeChordWithBassModeWav(midiNotes, bassMode, arpeggio, Volume);
        PlayWavBytes(wav);
    }

    public static byte[] SynthesizeChordWithBassModeWav(
        IReadOnlyList<int> midiNotes,
        BassFilterMode bassMode,
        bool arpeggio = false,
        double masterVolume = 0.78)
    {
        if (midiNotes.Count == 0)
            return SynthesizeMixedNotes([(48, 0, 200)], masterVolume);

        if (bassMode == BassFilterMode.Full)
        {
            var stepMs = arpeggio ? 155 : 32;
            var tailMs = arpeggio ? 1100 : 1450;
            var events = new List<(int Midi, int OffsetMs, int DurationMs)>(midiNotes.Count);
            for (var i = 0; i < midiNotes.Count; i++)
                events.Add((midiNotes[i], i * stepMs, tailMs));
            return SynthesizeMixedNotes(events, masterVolume);
        }

        var sorted = midiNotes.OrderBy(m => m).ToList();
        var bassMidi = sorted[0];

        if (bassMode == BassFilterMode.BassOnly)
        {
            // Keep bass in warm low guitar register (E2..E3) so root movement stands out clearly
            var warmBass = bassMidi > 55 ? bassMidi - 12 : bassMidi;
            return SynthesizeMixedNotes([(warmBass, 0, 1280)], Math.Clamp(masterVolume * 1.05, 0.05, 1.0));
        }

        // BassBoost: prominent bass root + gentle upper voices
        var step = arpeggio ? 145 : 28;
        var totalMs = Math.Clamp((sorted.Count - 1) * step + 1450, 300, 4000);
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
            RenderKarplusStrongPluck(mix, startSample, lenSamples, freq, gain);
        }

        return NormalizeAndEncodeWav(mix, masterVolume);
    }

    /// <summary>
    /// Plays a warm sustained tonic drone (tonic + soft 5th harmonic pad) and overlays a clear plucked target note
    /// so the listener feels the exact scale-degree gravity and tension.
    /// </summary>
    public void PlayTonicDroneWithTarget(int tonicMidi, int targetMidi)
    {
        if (_disposed || IsMuted) return;
        var wav = SynthesizeTonicDroneWithTargetWav(tonicMidi, targetMidi, Volume);
        PlayWavBytes(wav);
    }

    public static byte[] SynthesizeTonicDroneWithTargetWav(int tonicMidi, int targetMidi, double masterVolume = 0.78)
    {
        const int totalMs = 2250;
        var totalSamples = (int)(SampleRate * totalMs / 1000.0);
        var mix = new double[totalSamples];

        var droneRoot = tonicMidi > 55 ? tonicMidi - 12 : tonicMidi;
        var fRoot = 440.0 * Math.Pow(2.0, (droneRoot - 69) / 12.0);
        var fFifth = fRoot * 1.5;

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
                RenderKarplusStrongPluck(mix, startSample, lenSamples, targetFreq, 0.72);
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

        var wav = SynthesizeMixedNotes(events, Math.Clamp(Volume * volumeScale, 0.05, 1.0));
        PlayWavBytes(wav);
    }

    public void PlayTabStep(TabPlaybackStep step, int durationMs = 480)
    {
        if (_disposed || IsMuted || step.IsRest) return;
        if (step.MidiNotes.Count == 0 && !step.IsSlap) return;

        var wav = SynthesizeTabStepWav(step, durationMs, Volume);
        PlayWavBytes(wav);
    }

    public static byte[] SynthesizeTabStepWav(TabPlaybackStep step, int durationMs = 480, double masterVolume = 0.78)
    {
        var clampedMs = Math.Clamp(durationMs, 110, 2400);
        var staggerMs = step.IsStrum ? 20 : 5;
        var totalMs = Math.Clamp(clampedMs + Math.Max(0, step.MidiNotes.Count - 1) * staggerMs + 180, 140, 3200);
        var totalSamples = (int)(SampleRate * totalMs / 1000.0);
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

                RenderKarplusStrongPluck(mix, startSample, lenSamples, freq, baseGain);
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

        var wav = SynthesizeDrillStepWav(midiNote, isNoteAccent, playClick, isDownbeatClick, durationMs, Volume, secondaryMidiNote);
        PlayWavBytes(wav);
    }

    public static byte[] SynthesizeDrillStepWav(
        int? midiNote,
        bool isNoteAccent,
        bool playClick,
        bool isDownbeatClick,
        int durationMs = 420,
        double masterVolume = 0.78,
        int? secondaryMidiNote = null)
    {
        var clampedMs = Math.Clamp(durationMs, 90, 1800);
        var totalSamples = (int)(SampleRate * clampedMs / 1000.0);
        var mix = new double[totalSamples];

        if (midiNote is { } midi)
        {
            var freq = 440.0 * Math.Pow(2.0, (midi - 69) / 12.0);
            if (freq is >= 55.0 and <= 2200.0)
            {
                var gain = isNoteAccent ? 0.90 : 0.60;
                RenderKarplusStrongPluck(mix, 0, totalSamples, freq, gain);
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
                    RenderKarplusStrongPluck(mix, offsetSamples, totalSamples - offsetSamples, freq2, isNoteAccent ? 0.84 : 0.56);
            }
        }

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
        double masterVolume = 0.78)
    {
        var totalMs = 0;
        foreach (var ev in events)
        {
            var end = ev.OffsetMs + ev.DurationMs;
            if (end > totalMs) totalMs = end;
        }
        totalMs = Math.Clamp(totalMs, 120, 8000);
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

            RenderKarplusStrongPluck(mix, startSample, lenSamples, freq, perNoteGain);
        }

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

    private static void RenderKarplusStrongPluck(double[] mix, int start, int length, double freq, double gain)
    {
        // Two-point averaging filter has group delay (delayLen - 0.5).
        // Compensate with a stable 1st-order all-pass fractional delay (frac in [0.2, 1.2)) for <0.2 cents pitch accuracy.
        var exactPeriod = SampleRate / freq;
        var delayLen = Math.Max(2, (int)Math.Floor(exactPeriod + 0.5 - 0.2));
        var frac = exactPeriod - (delayLen - 0.5);
        var allPassCoeff = (1.0 - frac) / (1.0 + frac);
        var ring = new double[delayLen];

        // Deterministic mellow acoustic pick burst (warm low-pass filtered noise + soft fundamental)
        var rng = new Random(delayLen * 7919 + 13);
        var prev = 0.0;
        for (var i = 0; i < delayLen; i++)
        {
            var white = rng.NextDouble() * 2.0 - 1.0;
            var fundamental = Math.Sin(2.0 * Math.PI * i / delayLen) * 0.35;
            prev = prev * 0.45 + (white * 0.65 + fundamental) * 0.55;
            ring[i] = prev;
        }

        // Remove DC offset from initial burst
        var mean = 0.0;
        for (var i = 0; i < delayLen; i++) mean += ring[i];
        mean /= delayLen;
        for (var i = 0; i < delayLen; i++) ring[i] -= mean;

        // Higher strings decay slightly faster like a real acoustic guitar
        var damping = freq > 350 ? 0.9945 : (freq > 180 ? 0.9962 : 0.9974);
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

            var attack = n < 45 ? n / 45.0 : 1.0;
            mix[start + n] += sample * gain * attack;
            idx = nextIdx;
        }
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
