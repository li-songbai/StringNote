using System.Collections.Concurrent;
using System.IO;
using MeltySynth;

namespace Xianpu.Desktop.Services;

public readonly record struct SoundFontNoteEvent(
    int Midi,
    int OffsetMs,
    int DurationMs,
    int Velocity = 104,
    TabNoteTechnique LeadTechnique = TabNoteTechnique.None);

/// <summary>
/// Real multi-sampled studio guitar SoundFont (.sf2) synthesis engine powered by MeltySynth (MIT).
/// - Ships with 4 lightweight MIT-licensed MuseScore General guitar SoundFonts (~7 MB total):
///   Steel Acoustic (GM 25), Classical Nylon (GM 24), Electric Clean (GM 27), Electric Overdrive (GM 29).
/// - Also supports an optional user-selected custom .sf2 SoundFont (either a full GM bank or single-instrument bank).
/// - Renders lush 44.1 kHz stereo PCM with built-in room reverb, chorus (on clean electric), and 14-bit pitch-bend / vibrato.
/// - Gracefully returns null if no .sf2 file is found so GuitarAudioService seamlessly falls back to built-in DSP.
/// </summary>
public static class SoundFontGuitarEngine
{
    public const int SampleRate = 44100;
    private const int RenderChunkSamples = 256; // ~5.8 ms resolution for silky pitch bends & note timing

    private static readonly ConcurrentDictionary<string, SoundFont?> SoundFontCache = new(StringComparer.OrdinalIgnoreCase);

    private static string? _customSoundFontPath;

    public static string? CustomSoundFontPath
    {
        get => _customSoundFontPath;
        set
        {
            var trimmed = string.IsNullOrWhiteSpace(value) ? null : value.Trim();
            _customSoundFontPath = trimmed;
        }
    }

    public static void ClearCache() => SoundFontCache.Clear();

    public static string GetBundledFileName(GuitarToneKind tone) => tone switch
    {
        GuitarToneKind.ClassicalNylon => "guitar_nylon.sf2",
        GuitarToneKind.ElectricClean => "guitar_electric_clean.sf2",
        GuitarToneKind.ElectricOverdrive => "guitar_electric_overdrive.sf2",
        _ => "guitar_acoustic.sf2"
    };

    public static int GetPreferredGmProgram(GuitarToneKind tone) => tone switch
    {
        GuitarToneKind.ClassicalNylon => 24,     // Acoustic Guitar (nylon)
        GuitarToneKind.ElectricClean => 27,      // Electric Guitar (clean)
        GuitarToneKind.ElectricOverdrive => 29,  // Overdriven Guitar
        _ => 25                                  // Acoustic Guitar (steel)
    };

    public static bool IsAvailableForTone(GuitarToneKind tone) => ResolveSoundFont(tone) is not null;

    public static string GetActiveEngineStatusText()
    {
        if (!string.IsNullOrWhiteSpace(_customSoundFontPath) && File.Exists(_customSoundFontPath))
        {
            if (LoadCached(_customSoundFontPath) is not null)
                return $"自定义真琴音源：{Path.GetFileName(_customSoundFontPath)}";
        }
        return IsAvailableForTone(GuitarToneKind.Acoustic)
            ? "内置实录吉他音源（MuseScore General · MIT）"
            : "内置物理建模合成器（未找到 .sf2 音源，已自动回退）";
    }

    public static bool TryRenderEventsStereo(
        IReadOnlyList<SoundFontNoteEvent> events,
        GuitarToneKind tone,
        int totalMs,
        out double[] leftOut,
        out double[] rightOut)
    {
        leftOut = [];
        rightOut = [];

        if (events.Count == 0)
            return false;

        var resolved = ResolveSoundFont(tone);
        if (resolved is null)
            return false;

        var (sf, bank, patch) = resolved.Value;
        var clampedMs = Math.Clamp(totalMs, 120, 8500);
        var totalSamples = (int)(SampleRate * clampedMs / 1000.0);
        if (totalSamples <= 32)
            return false;

        var settings = new SynthesizerSettings(SampleRate)
        {
            EnableReverbAndChorus = true,
            MaximumPolyphony = 32
        };
        var synth = new Synthesizer(sf, settings);

        // Configure Channel 0 (normal chord/melody voices) and Channel 1 (isolated expressive lead pitch-bend voice)
        ConfigureChannel(synth, channel: 0, bank, patch, tone);
        ConfigureChannel(synth, channel: 1, bank, patch, tone);

        // Build scheduled note-on and note-off triggers
        var triggers = new List<(int SamplePos, bool IsOn, int Channel, int Midi, int Velocity, int EventIdx)>(events.Count * 2);
        var leadBends = new List<(int StartSample, int LengthSamples, TabNoteTechnique Tech)>();

        for (var i = 0; i < events.Count; i++)
        {
            var ev = events[i];
            if (ev.Midi is < 24 or > 108) continue;

            var startSample = Math.Clamp((int)(SampleRate * ev.OffsetMs / 1000.0), 0, totalSamples - 16);
            var endSample = Math.Clamp((int)(SampleRate * (ev.OffsetMs + ev.DurationMs) / 1000.0), startSample + 64, totalSamples - 1);
            var hasBend = HasPitchModulation(ev.LeadTechnique);
            var ch = hasBend ? 1 : 0;
            var vel = Math.Clamp(ev.Velocity, 16, 127);

            triggers.Add((startSample, true, ch, ev.Midi, vel, i));
            triggers.Add((endSample, false, ch, ev.Midi, 0, i));

            if (hasBend)
                leadBends.Add((startSample, Math.Max(64, endSample - startSample), ev.LeadTechnique));
        }

        if (triggers.Count == 0)
            return false;

        triggers.Sort((a, b) =>
        {
            var cmp = a.SamplePos.CompareTo(b.SamplePos);
            if (cmp != 0) return cmp;
            // Process NoteOff before NoteOn at identical timestamps to avoid cutting off re-struck notes
            return a.IsOn.CompareTo(b.IsOn);
        });

        var leftF = new float[RenderChunkSamples];
        var rightF = new float[RenderChunkSamples];
        leftOut = new double[totalSamples];
        rightOut = new double[totalSamples];

        var trigIdx = 0;
        var pos = 0;
        var lastPitchBend14 = 8192;

        while (pos < totalSamples)
        {
            // Fire all MIDI events up to current sample position
            while (trigIdx < triggers.Count && triggers[trigIdx].SamplePos <= pos)
            {
                var tr = triggers[trigIdx++];
                if (tr.IsOn)
                    synth.NoteOn(tr.Channel, tr.Midi, tr.Velocity);
                else
                    synth.NoteOff(tr.Channel, tr.Midi);
            }

            // Update expressive 14-bit pitch bend on Channel 1 if a bend/vibrato lead note is active
            if (leadBends.Count > 0)
            {
                var bendSemis = 0.0;
                for (var b = 0; b < leadBends.Count; b++)
                {
                    var lb = leadBends[b];
                    if (pos >= lb.StartSample && pos < lb.StartSample + lb.LengthSamples)
                    {
                        var n = pos - lb.StartSample;
                        var u = (double)n / lb.LengthSamples;
                        var t = (double)n / SampleRate;
                        bendSemis = ComputeBendSemitones(lb.Tech, u, t);
                        break;
                    }
                }
                // Standard GM pitch bend range is ±2 semitones (8192 = center)
                var bend14 = Math.Clamp(8192 + (int)Math.Round(bendSemis / 2.0 * 8191.0), 0, 16383);
                if (bend14 != lastPitchBend14)
                {
                    synth.ProcessMidiMessage(1, 0xE0, bend14 & 0x7F, (bend14 >> 7) & 0x7F);
                    lastPitchBend14 = bend14;
                }
            }

            // Advance up to next trigger or standard chunk size
            var nextLimit = Math.Min(totalSamples, pos + RenderChunkSamples);
            if (trigIdx < triggers.Count && triggers[trigIdx].SamplePos < nextLimit)
                nextLimit = Math.Max(pos + 1, triggers[trigIdx].SamplePos);

            var count = nextLimit - pos;
            var lSpan = leftF.AsSpan(0, count);
            var rSpan = rightF.AsSpan(0, count);
            synth.Render(lSpan, rSpan);

            for (var k = 0; k < count; k++)
            {
                leftOut[pos + k] = leftF[k];
                rightOut[pos + k] = rightF[k];
            }

            pos += count;
        }

        return true;
    }

    private static void ConfigureChannel(Synthesizer synth, int channel, int bank, int patch, GuitarToneKind tone)
    {
        synth.ProcessMidiMessage(channel, 0xB0, 0, Math.Clamp(bank, 0, 127));      // Bank Select MSB
        synth.ProcessMidiMessage(channel, 0xB0, 32, 0);                            // Bank Select LSB
        synth.ProcessMidiMessage(channel, 0xC0, Math.Clamp(patch, 0, 127), 0);     // Program Change
        synth.ProcessMidiMessage(channel, 0xB0, 7, 118);                           // Channel Volume
        synth.ProcessMidiMessage(channel, 0xB0, 10, 64);                           // Center Pan

        // Tailored studio room reverb & chorus sends per guitar type
        var (reverb, chorus) = tone switch
        {
            GuitarToneKind.ClassicalNylon => (42, 0),
            GuitarToneKind.ElectricClean => (46, 28),
            GuitarToneKind.ElectricOverdrive => (30, 8),
            _ => (36, 4) // Steel Acoustic
        };
        synth.ProcessMidiMessage(channel, 0xB0, 91, reverb);
        synth.ProcessMidiMessage(channel, 0xB0, 93, chorus);
    }

    private static (SoundFont SoundFont, int Bank, int Patch)? ResolveSoundFont(GuitarToneKind tone)
    {
        // 1. User-configured custom .sf2 SoundFont takes top priority
        if (!string.IsNullOrWhiteSpace(_customSoundFontPath) && File.Exists(_customSoundFontPath))
        {
            var customSf = LoadCached(_customSoundFontPath);
            if (customSf is not null && TryFindBestPreset(customSf, tone, out var cBank, out var cPatch))
                return (customSf, cBank, cPatch);
        }

        // 2. Bundled studio MuseScore General MIT guitar SoundFonts
        var bundledPath = FindBundledSoundFontPath(GetBundledFileName(tone));
        if (bundledPath is not null)
        {
            var bundledSf = LoadCached(bundledPath);
            if (bundledSf is not null && TryFindBestPreset(bundledSf, tone, out var bBank, out var bPatch))
                return (bundledSf, bBank, bPatch);
        }

        return null;
    }

    private static string? FindBundledSoundFontPath(string fileName)
    {
        // Check standard output/install path first: <AppDir>\Assets\SoundFonts\<fileName>
        var direct = Path.Combine(AppContext.BaseDirectory, "Assets", "SoundFonts", fileName);
        if (File.Exists(direct))
            return direct;

        // Fallback search upward for dev/test runners
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (var depth = 0; depth < 6 && dir is not null; depth++)
        {
            var candidate1 = Path.Combine(dir.FullName, "Assets", "SoundFonts", fileName);
            if (File.Exists(candidate1)) return candidate1;
            var candidate2 = Path.Combine(dir.FullName, "app", "Xianpu.Desktop", "Assets", "SoundFonts", fileName);
            if (File.Exists(candidate2)) return candidate2;
            dir = dir.Parent;
        }
        return null;
    }

    private static SoundFont? LoadCached(string path)
    {
        return SoundFontCache.GetOrAdd(path, static p =>
        {
            try
            {
                if (!File.Exists(p)) return null;
                return new SoundFont(p);
            }
            catch
            {
                return null;
            }
        });
    }

    private static bool TryFindBestPreset(SoundFont sf, GuitarToneKind tone, out int bank, out int patch)
    {
        bank = 0;
        patch = 0;
        var presets = sf.Presets;
        if (presets.Count == 0)
            return false;

        int[] preferredPatches = tone switch
        {
            GuitarToneKind.ClassicalNylon => [24, 25],
            GuitarToneKind.ElectricClean => [27, 26, 25],
            GuitarToneKind.ElectricOverdrive => [29, 30, 27],
            _ => [25, 24]
        };

        // Prefer Bank 0 exact GM patch match
        foreach (var targetPatch in preferredPatches)
        {
            foreach (var p in presets)
            {
                if (p.BankNumber == 0 && p.PatchNumber == targetPatch)
                {
                    bank = p.BankNumber;
                    patch = p.PatchNumber;
                    return true;
                }
            }
        }

        // Next: any non-percussion bank matching preferred patch
        foreach (var targetPatch in preferredPatches)
        {
            foreach (var p in presets)
            {
                if (p.BankNumber < 128 && p.PatchNumber == targetPatch)
                {
                    bank = p.BankNumber;
                    patch = p.PatchNumber;
                    return true;
                }
            }
        }

        // Single-instrument or custom non-GM SoundFont: pick first melodic preset
        foreach (var p in presets)
        {
            if (p.BankNumber < 128)
            {
                bank = p.BankNumber;
                patch = p.PatchNumber;
                return true;
            }
        }

        return false;
    }

    private static bool HasPitchModulation(TabNoteTechnique tech) =>
        tech is TabNoteTechnique.BendFull or TabNoteTechnique.BendHalf or
            TabNoteTechnique.BendRelease or TabNoteTechnique.BendHalfRelease or
            TabNoteTechnique.BendFullVibrato or TabNoteTechnique.PreBend or
            TabNoteTechnique.PreBendRelease or TabNoteTechnique.Vibrato or
            TabNoteTechnique.WideVibrato;

    private static double ComputeBendSemitones(TabNoteTechnique tech, double u, double t) => tech switch
    {
        TabNoteTechnique.BendFull => SmoothRamp(u, 0.08, 0.36) * 2.0
                                     + (u > 0.42 ? Math.Sin(2.0 * Math.PI * 5.2 * t) * 0.14 * Math.Min(1.0, (u - 0.42) / 0.2) : 0.0),
        TabNoteTechnique.BendFullVibrato => SmoothRamp(u, 0.06, 0.30) * 2.0
                                            + Math.Sin(2.0 * Math.PI * 5.6 * t) * 0.28 * SmoothRamp(u, 0.30, 0.48),
        TabNoteTechnique.BendHalf => SmoothRamp(u, 0.08, 0.34) * 1.0
                                     + (u > 0.42 ? Math.Sin(2.0 * Math.PI * 5.2 * t) * 0.12 * Math.Min(1.0, (u - 0.42) / 0.2) : 0.0),
        TabNoteTechnique.BendRelease => (SmoothRamp(u, 0.06, 0.32) - SmoothRamp(u, 0.54, 0.82)) * 2.0,
        TabNoteTechnique.BendHalfRelease => (SmoothRamp(u, 0.06, 0.32) - SmoothRamp(u, 0.54, 0.82)) * 1.0,
        TabNoteTechnique.PreBend => 2.0 + Math.Sin(2.0 * Math.PI * 5.2 * t) * 0.14 * SmoothRamp(u, 0.20, 0.45),
        TabNoteTechnique.PreBendRelease => (1.0 - SmoothRamp(u, 0.26, 0.70)) * 2.0,
        TabNoteTechnique.Vibrato => Math.Sin(2.0 * Math.PI * 5.4 * t) * 0.24 * SmoothRamp(u, 0.18, 0.40),
        TabNoteTechnique.WideVibrato => Math.Sin(2.0 * Math.PI * 5.8 * t) * 0.45 * SmoothRamp(u, 0.12, 0.32),
        _ => 0.0
    };

    private static double SmoothRamp(double u, double start, double end)
    {
        if (u <= start) return 0.0;
        if (u >= end) return 1.0;
        var x = (u - start) / Math.Max(0.001, end - start);
        return x * x * (3.0 - 2.0 * x);
    }
}
