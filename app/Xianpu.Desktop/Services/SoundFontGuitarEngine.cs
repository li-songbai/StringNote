using System.Collections.Concurrent;
using System.IO;
using MeltySynth;

namespace Xianpu.Desktop.Services;

public readonly record struct SoundFontNoteEvent(
    int Midi,
    int OffsetMs,
    int DurationMs,
    int Velocity = 104,
    TabNoteTechnique LeadTechnique = TabNoteTechnique.None,
    int StringChannel = -1,
    double SlideStartSemitones = 0.0,
    int SlideInMs = 0,
    double SlideEndSemitones = 0.0,
    int SlideOutMs = 0,
    int VibratoDelayMs = 0,
    int FastReleaseMs = 0,
    TabBendPoint[]? BendCurve = null,
    int BendDurationMs = 0);

/// <summary>
/// Studio real-guitar SoundFont (.sf2) synthesis &amp; tone-shaping engine powered by MeltySynth (MIT).
/// - Ships with 44.1 kHz studio real-guitar SoundFonts (~25 MB total):
///   * Steel Acoustic: Martin 6-string steel acoustic (91 multi-velocity samples @ 44.1 kHz, MIT)
///   * Electric Clean: FreePats real Fender electric guitar (CC0 1.0 Public Domain @ 44.1 kHz)
///   * Electric Overdrive: Real Fender electric guitar pushed through asymmetric tube saturation &amp; 4x12 Celestion cabinet DSP
///   * Classical Nylon: Concert nylon classical guitar (MuseScore General MIT @ 44.1 kHz)
/// - Supports 4 independent per-tone custom .sf2 slots plus legacy global CustomSoundFontPath fallback.
/// - Applies optional studio guitar tone-shaping DSP (Martin Dreadnought EQ, Fender Twin Spring Reverb, Tube Overdrive + Cab Sim).
/// - Gracefully returns false if no .sf2 file is found so GuitarAudioService falls back to built-in Karplus-Strong DSP.
/// </summary>
public static class SoundFontGuitarEngine
{
    public const int SampleRate = 44100;
    private const int RenderChunkSamples = 256; // ~5.8 ms base resolution
    private const int PitchModChunkSamples = 64; // ~1.45 ms ultra-silky resolution for fast slides, bends & CC11 fades
    private const double PitchBendRangeSemitones = 12.0; // Set via MIDI RPN 0,0 so long fret slides (up to 12 frets) bend accurately
    private const int ReleaseTailGuardSamples = (int)(SampleRate * 0.28); // 280ms guard so pitch-bend never bleeds into a releasing tail
    private static readonly int[] MelodicChannels = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15]; // 15 melodic channels (skip GM ch 9 percussion)

    private static int MsToSamples(long ms) => (int)Math.Round(SampleRate * (ms / 1000.0));

    private static readonly ConcurrentDictionary<string, SoundFont> SoundFontCache = new(StringComparer.OrdinalIgnoreCase);
    private static readonly object SoundFontLoadLock = new();
    private static readonly ConcurrentDictionary<GuitarToneKind, string?> PerToneCustomPaths = new();

    private static string? _customSoundFontPath;

    /// <summary>Legacy global custom .sf2 fallback (used when a specific tone slot has no override).</summary>
    public static string? CustomSoundFontPath
    {
        get => _customSoundFontPath;
        set => _customSoundFontPath = string.IsNullOrWhiteSpace(value) ? null : value.Trim();
    }

    /// <summary>Enables Martin Dreadnought EQ / Fender Twin Spring Reverb / Boutique Tube Overdrive + 4x12 Cab DSP.</summary>
    public static bool EnableToneShaping { get; set; } = true;

    public static string? GetCustomSoundFontPath(GuitarToneKind tone) =>
        PerToneCustomPaths.TryGetValue(tone, out var p) && !string.IsNullOrWhiteSpace(p) ? p : null;

    public static void SetCustomSoundFontPath(GuitarToneKind tone, string? path)
    {
        if (string.IsNullOrWhiteSpace(path))
            PerToneCustomPaths.TryRemove(tone, out _);
        else
            PerToneCustomPaths[tone] = path.Trim();
    }

    public static void ClearPerToneCustomSoundFonts() => PerToneCustomPaths.Clear();

    public static void ClearCache() => SoundFontCache.Clear();

    public static string GetBundledFileName(GuitarToneKind tone) => tone switch
    {
        GuitarToneKind.ClassicalNylon => "guitar_nylon.sf2",
        GuitarToneKind.ElectricClean => "guitar_electric_clean.sf2",
        GuitarToneKind.ElectricOverdrive => "guitar_electric_clean.sf2", // Real Fender Clean driven through Tube Amp + 4x12 Cab DSP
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

    /// <summary>
    /// Preloads the SoundFont bank for <paramref name="tone"/> on a background thread so switching tones
    /// mid-playback never stalls the UI timer waiting for a 10+ MB .sf2 disk read.
    /// </summary>
    public static void PrewarmToneAsync(GuitarToneKind tone)
    {
        _ = Task.Run(() =>
        {
            try
            {
                _ = ResolveSoundFont(tone);
            }
            catch
            {
                // Best-effort prewarm; fallback synthesizer handles missing SoundFonts cleanly
            }
        });
    }

    public static string GetToneSourceSummary(GuitarToneKind tone)
    {
        var slotPath = GetCustomSoundFontPath(tone);
        if (!string.IsNullOrWhiteSpace(slotPath) && File.Exists(slotPath) && LoadCached(slotPath) is not null)
            return $"自定义：{Path.GetFileName(slotPath)}";

        if (!string.IsNullOrWhiteSpace(_customSoundFontPath) && File.Exists(_customSoundFontPath) && LoadCached(_customSoundFontPath) is not null)
            return $"全局自定义：{Path.GetFileName(_customSoundFontPath)}";

        if (FindBundledSoundFontPath(GetBundledFileName(tone)) is null)
            return "物理建模合成器（未找到内置 .sf2）";

        return tone switch
        {
            GuitarToneKind.Acoustic => "内置 Martin 6 弦原声钢弦（91 采样 · 48kHz）",
            GuitarToneKind.ClassicalNylon => "内置古典尼龙吉他（44.1kHz）",
            GuitarToneKind.ElectricClean => "内置 Fender 实录电吉他清音（CC0 · 44.1kHz）",
            GuitarToneKind.ElectricOverdrive => "内置 Fender 实录 + 电子管过载 4×12 箱体模拟",
            _ => "内置真琴音源"
        };
    }

    public static string GetActiveEngineStatusText()
    {
        var customSlotCount = PerToneCustomPaths.Values.Count(p => !string.IsNullOrWhiteSpace(p) && File.Exists(p) && LoadCached(p!) is not null);
        if (customSlotCount > 0)
            return $"实录真琴音源（已挂载 {customSlotCount} 个自定义槽位）";

        if (!string.IsNullOrWhiteSpace(_customSoundFontPath) && File.Exists(_customSoundFontPath) && LoadCached(_customSoundFontPath) is not null)
            return $"自定义真琴音源：{Path.GetFileName(_customSoundFontPath)}";

        return IsAvailableForTone(GuitarToneKind.Acoustic)
            ? "内置真琴音源（Martin 钢弦 + Fender 电吉他 · 44.1kHz）"
            : "内置物理建模合成器（未找到 .sf2 音源，已自动回退）";
    }

    internal const int MaxRenderDurationMs = 600_000;

    public static bool TryRenderEventsStereo(
        IReadOnlyList<SoundFontNoteEvent> events,
        GuitarToneKind tone,
        int totalMs,
        out double[] leftOut,
        out double[] rightOut,
        System.Threading.CancellationToken cancellation = default)
    {
        leftOut = [];
        rightOut = [];

        if (events.Count == 0 || totalMs > MaxRenderDurationMs)
            return false;

        var resolved = ResolveSoundFont(tone);
        if (resolved is null)
            return false;

        var (sf, bank, patch, isCustomOverride) = resolved.Value;
        var totalSamples = MsToSamples(Math.Max(totalMs, 120));
        if (totalSamples <= 32)
            return false;

        // Disable MeltySynth's built-in reverb when driving raw Fender into tube overdrive (reverb goes AFTER amp+cab!)
        var driveWithTubeAmp = tone == GuitarToneKind.ElectricOverdrive && !isCustomOverride;
        var settings = new SynthesizerSettings(SampleRate)
        {
            EnableReverbAndChorus = !driveWithTubeAmp,
            MaximumPolyphony = 48
        };
        var synth = new Synthesizer(sf, settings);

        // Configure 15 independent melodic MIDI channels (skipping ch 9 percussion) with ±12-semitone RPN pitch-bend sensitivity.
        // Rotating voice allocation guarantees a new grace-slide / bend / vibrato NEVER pitch-bends the release tail of the previous note!
        foreach (var chIdx in MelodicChannels)
            ConfigureChannel(synth, channel: chIdx, bank, patch, tone, driveWithTubeAmp);

        // Sort chronologically so LRU channel allocation cleanly avoids active release tails
        var orderedEvents = new List<SoundFontNoteEvent>(events.Count);
        for (var i = 0; i < events.Count; i++)
        {
            if (events[i].Midi is >= 24 and <= 108)
                orderedEvents.Add(events[i]);
        }
        if (orderedEvents.Count == 0)
            return false;
        orderedEvents.Sort((a, b) => a.OffsetMs.CompareTo(b.OffsetMs));

        var triggers = new List<(int SamplePos, bool IsOn, int Channel, int Midi, int Velocity, int ModIdx)>(orderedEvents.Count * 2);
        var channelMods = new List<ChannelPitchMod>[16];
        var channelReleases = new List<ChannelFastRelease>[16];
        var channelFreeAfter = new int[16];
        var channelLastEnd = new int[16];
        for (var c = 0; c < 16; c++)
        {
            channelMods[c] = [];
            channelReleases[c] = [];
            channelFreeAfter[c] = int.MinValue;
            channelLastEnd[c] = int.MinValue;
        }
        var anyPitchMod = false;
        var anyFastRelease = false;

        int AllocateVoiceChannel(int startSample)
        {
            // Prefer the least-recently-used channel whose release tail has completely finished
            var bestFreeCh = -1;
            var bestFreeLastEnd = int.MaxValue;
            var fallbackCh = MelodicChannels[0];
            var fallbackLastEnd = int.MaxValue;

            foreach (var ch in MelodicChannels)
            {
                if (channelFreeAfter[ch] <= startSample)
                {
                    if (channelLastEnd[ch] < bestFreeLastEnd)
                    {
                        bestFreeLastEnd = channelLastEnd[ch];
                        bestFreeCh = ch;
                    }
                }
                if (channelLastEnd[ch] < fallbackLastEnd)
                {
                    fallbackLastEnd = channelLastEnd[ch];
                    fallbackCh = ch;
                }
            }

            return bestFreeCh >= 0 ? bestFreeCh : fallbackCh;
        }

        for (var i = 0; i < orderedEvents.Count; i++)
        {
            var ev = orderedEvents[i];
            var startSample = Math.Clamp(MsToSamples(ev.OffsetMs), 0, totalSamples - 16);
            var endSample = Math.Clamp(MsToSamples((long)ev.OffsetMs + ev.DurationMs), startSample + 64, totalSamples - 1);
            var hasSlideIn = ev.SlideInMs > 0 && Math.Abs(ev.SlideStartSemitones) > 0.01;
            var hasSlideOut = ev.SlideOutMs > 0 && Math.Abs(ev.SlideEndSemitones) > 0.01;
            var hasTechBend = HasPitchModulation(ev.LeadTechnique) || ev.BendCurve is { Length: > 0 };
            var hasAnyMod = hasTechBend || hasSlideIn || hasSlideOut;

            var ch = AllocateVoiceChannel(startSample);
            var fastRelSamples = ev.FastReleaseMs > 0
                ? Math.Clamp(MsToSamples(ev.FastReleaseMs), 320, (int)(SampleRate * 0.12))
                : 0;
            channelLastEnd[ch] = endSample;
            channelFreeAfter[ch] = endSample + (fastRelSamples > 0 ? fastRelSamples + (int)(SampleRate * 0.03) : ReleaseTailGuardSamples);

            // Bundled Martin Acoustic SF2 maps vel 101-120 to an aggressive fret-buzz/slap layer and 121-127 to slide SFX.
            // Cap bundled Acoustic velocity at 98 so high-fret solos, grace slides, and accents stay silky and buzz-free.
            var vel = Math.Clamp(ev.Velocity, 16, 127);
            if (tone == GuitarToneKind.Acoustic && !isCustomOverride)
                vel = Math.Clamp(vel, 16, 98);

            var modIdx = -1;
            if (hasAnyMod)
            {
                anyPitchMod = true;
                var lenSamples = Math.Max(64, endSample - startSample);
                var slideInSamples = hasSlideIn ? Math.Clamp(MsToSamples(ev.SlideInMs), 48, Math.Max(48, lenSamples - 32)) : 0;
                var slideOutSamples = hasSlideOut ? Math.Clamp(MsToSamples(ev.SlideOutMs), 48, Math.Max(48, lenSamples - 32)) : 0;
                var vibDelaySamples = ev.VibratoDelayMs > 0 ? Math.Clamp(MsToSamples(ev.VibratoDelayMs), 0, Math.Max(0, lenSamples - 64)) : 0;
                modIdx = channelMods[ch].Count;
                channelMods[ch].Add(new ChannelPitchMod(
                    startSample,
                    lenSamples,
                    ev.LeadTechnique,
                    Math.Clamp(ev.SlideStartSemitones, -PitchBendRangeSemitones, PitchBendRangeSemitones),
                    slideInSamples,
                    Math.Clamp(ev.SlideEndSemitones, -PitchBendRangeSemitones, PitchBendRangeSemitones),
                    slideOutSamples,
                    vibDelaySamples,
                    ev.BendCurve,
                    ev.BendDurationMs > 0 ? MsToSamples(ev.BendDurationMs) : lenSamples));
            }

            if (fastRelSamples > 0)
            {
                anyFastRelease = true;
                // Start smooth CC11 Expression fade at endSample, then fire NoteOff once faded down
                channelReleases[ch].Add(new ChannelFastRelease(endSample, fastRelSamples));
            }

            triggers.Add((startSample, true, ch, ev.Midi, vel, modIdx));
            triggers.Add((Math.Min(totalSamples - 1, endSample + fastRelSamples), false, ch, ev.Midi, 0, -1));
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

        var chunkSize = (anyPitchMod || anyFastRelease) ? PitchModChunkSamples : RenderChunkSamples;
        var leftF = new float[chunkSize];
        var rightF = new float[chunkSize];
        leftOut = new double[totalSamples];
        rightOut = new double[totalSamples];

        var trigIdx = 0;
        var pos = 0;
        var lastPitchBend14 = new int[16];
        var lastExpression = new int[16];
        var activeModCursor = new int[16];
        var activeRelCursor = new int[16];
        for (var c = 0; c < 16; c++)
        {
            lastPitchBend14[c] = 8192;
            lastExpression[c] = 127;
        }

        void SetChannelPitchBendSemis(int ch, double semis)
        {
            var bend14 = Math.Clamp(8192 + (int)Math.Round(semis / PitchBendRangeSemitones * 8191.0), 0, 16383);
            if (bend14 != lastPitchBend14[ch])
            {
                synth.ProcessMidiMessage(ch, 0xE0, bend14 & 0x7F, (bend14 >> 7) & 0x7F);
                lastPitchBend14[ch] = bend14;
            }
        }

        void SetChannelExpression(int ch, int expr)
        {
            var clamped = Math.Clamp(expr, 0, 127);
            if (clamped != lastExpression[ch])
            {
                synth.ProcessMidiMessage(ch, 0xB0, 11, clamped);
                lastExpression[ch] = clamped;
            }
        }

        while (pos < totalSamples)
        {
            cancellation.ThrowIfCancellationRequested();
            // Fire all MIDI events up to current sample position (setting initial slide/pre-bend & full expression BEFORE NoteOn!)
            while (trigIdx < triggers.Count && triggers[trigIdx].SamplePos <= pos)
            {
                var tr = triggers[trigIdx++];
                if (tr.IsOn)
                {
                    SetChannelExpression(tr.Channel, 127);
                    if (tr.ModIdx >= 0)
                    {
                        var mod = channelMods[tr.Channel][tr.ModIdx];
                        SetChannelPitchBendSemis(tr.Channel, EvaluatePitchModSemitones(mod, 0));
                    }
                    else
                    {
                        SetChannelPitchBendSemis(tr.Channel, 0.0);
                    }
                    synth.NoteOn(tr.Channel, tr.Midi, tr.Velocity);
                }
                else
                {
                    synth.NoteOff(tr.Channel, tr.Midi);
                }
            }

            // Apply smooth CC11 Expression fast-mute ramps on releasing solo notes so short notes never smear into distortion
            if (anyFastRelease)
            {
                foreach (var ch in MelodicChannels)
                {
                    var rels = channelReleases[ch];
                    if (rels.Count == 0) continue;

                    var cur = activeRelCursor[ch];
                    while (cur < rels.Count && pos >= rels[cur].StartSample + rels[cur].LengthSamples + 256)
                        cur++;
                    activeRelCursor[ch] = cur;

                    for (var r = cur; r < rels.Count; r++)
                    {
                        var rel = rels[r];
                        if (rel.StartSample > pos) break;
                        if (pos <= rel.StartSample + rel.LengthSamples)
                        {
                            var u = Math.Clamp((double)(pos - rel.StartSample) / Math.Max(1, rel.LengthSamples), 0.0, 1.0);
                            var gain = 0.5 * (1.0 + Math.Cos(Math.PI * u)); // Smooth zero-click cosine fade
                            SetChannelExpression(ch, (int)Math.Round(127.0 * gain));
                            break;
                        }
                    }
                }
            }

            // Update expressive 14-bit pitch bend independently on every active melodic channel
            if (anyPitchMod)
            {
                foreach (var ch in MelodicChannels)
                {
                    var mods = channelMods[ch];
                    if (mods.Count == 0) continue;

                    var cur = activeModCursor[ch];
                    while (cur < mods.Count && pos >= mods[cur].StartSample + mods[cur].LengthSamples + ReleaseTailGuardSamples)
                        cur++;
                    activeModCursor[ch] = cur;

                    // Pick the latest modulation whose start <= pos (holding final bend across release tail)
                    var chosenIdx = -1;
                    for (var m = cur; m < mods.Count; m++)
                    {
                        if (mods[m].StartSample > pos) break;
                        if (pos < mods[m].StartSample + mods[m].LengthSamples + ReleaseTailGuardSamples)
                            chosenIdx = m;
                    }

                    if (chosenIdx >= 0)
                    {
                        var mod = mods[chosenIdx];
                        SetChannelPitchBendSemis(ch, EvaluatePitchModSemitones(mod, pos - mod.StartSample));
                    }
                }
            }

            // Advance up to next trigger or chunk size
            var nextLimit = Math.Min(totalSamples, pos + chunkSize);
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

        // Apply studio guitar body / amplifier / cabinet post-processing
        if (EnableToneShaping || driveWithTubeAmp)
        {
            ApplyGuitarToneShaping(leftOut, rightOut, tone, isCustomOverride, EnableToneShaping);
        }

        return true;
    }

    private readonly record struct ChannelFastRelease(int StartSample, int LengthSamples);

    private readonly record struct ChannelPitchMod(
        int StartSample,
        int LengthSamples,
        TabNoteTechnique Tech,
        double SlideStartSemitones,
        int SlideInSamples,
        double SlideEndSemitones,
        int SlideOutSamples,
        int VibratoDelaySamples,
        TabBendPoint[]? BendCurve,
        int BendDurationSamples);

    internal static double ComputeBendSemitonesForTest(TabNoteTechnique tech, double u, double t) => ComputeBendSemitones(tech, u, t);

    private static double EvaluatePitchModSemitones(in ChannelPitchMod mod, int sampleOffset)
    {
        var len = Math.Max(64, mod.LengthSamples);
        var n = Math.Clamp(sampleOffset, 0, len);
        var semis = 0.0;

        // 1. Snappy grace slide / Slide-In onset glide: brief clear starting-fret pick attack -> crisp ease-out lock onto target fret
        if (mod.SlideInSamples > 0 && Math.Abs(mod.SlideStartSemitones) > 0.01 && n < mod.SlideInSamples)
        {
            var slideU = (double)n / mod.SlideInSamples;
            var holdEnd = Math.Abs(mod.SlideStartSemitones) <= 2.5 ? 0.16 : 0.12;
            if (slideU <= holdEnd)
            {
                semis += mod.SlideStartSemitones;
            }
            else
            {
                var x = (slideU - holdEnd) / Math.Max(0.01, 1.0 - holdEnd);
                // Ease-out quadratic lands decisively onto the target fret so it sounds solidly fretted
                var progress = 1.0 - (1.0 - x) * (1.0 - x);
                semis += mod.SlideStartSemitones * (1.0 - progress);
            }
        }

        // 2. Expressive Bend / Vibrato (starts cleanly after onset slide & optional tie-delay)
        var techStart = Math.Max(mod.SlideInSamples, mod.VibratoDelaySamples);
        if (mod.BendCurve is { Length: > 0 } curve)
        {
            semis += InterpolateBend(curve, (double)n / Math.Max(1, mod.BendDurationSamples));
            if (mod.Tech == TabNoteTechnique.BendFullVibrato)
                semis += ComputeBendSemitones(TabNoteTechnique.Vibrato, (double)n / len, (double)n / SampleRate);
        }
        else if (HasPitchModulation(mod.Tech) && n >= techStart)
        {
            var remLen = Math.Max(64, len - techStart);
            var localN = n - techStart;
            var u = (double)localN / remLen;
            var t = (double)localN / SampleRate;
            semis += ComputeBendSemitones(mod.Tech, u, t);
        }

        // 3. Note-to-note slide / Slide-Out tail glide
        if (mod.SlideOutSamples > 0 && Math.Abs(mod.SlideEndSemitones) > 0.01)
        {
            var outStart = Math.Max(mod.SlideInSamples, len - mod.SlideOutSamples);
            if (n >= outStart)
            {
                var outU = (double)(n - outStart) / Math.Max(32, len - outStart);
                semis += mod.SlideEndSemitones * SmoothRamp(outU, 0.0, 0.94);
            }
        }

        return Math.Clamp(semis, -PitchBendRangeSemitones, PitchBendRangeSemitones);
    }

    internal static double InterpolateBend(IReadOnlyList<TabBendPoint> curve, double position)
    {
        if (position <= curve[0].Position)
            return curve[0].Semitones;
        for (var i = 1; i < curve.Count; i++)
        {
            var next = curve[i];
            if (position > next.Position)
                continue;
            var previous = curve[i - 1];
            var fraction = (position - previous.Position) / (next.Position - previous.Position);
            return previous.Semitones + (next.Semitones - previous.Semitones) * fraction;
        }
        return curve[^1].Semitones;
    }

    private static void ConfigureChannel(Synthesizer synth, int channel, int bank, int patch, GuitarToneKind tone, bool driveWithTubeAmp)
    {
        synth.ProcessMidiMessage(channel, 0xB0, 0, Math.Clamp(bank, 0, 127));      // Bank Select MSB
        synth.ProcessMidiMessage(channel, 0xB0, 32, 0);                            // Bank Select LSB
        synth.ProcessMidiMessage(channel, 0xC0, Math.Clamp(patch, 0, 127), 0);     // Program Change
        synth.ProcessMidiMessage(channel, 0xB0, 7, 118);                           // Channel Volume
        synth.ProcessMidiMessage(channel, 0xB0, 10, 64);                           // Center Pan

        // Set MIDI RPN 0,0 (Pitch Bend Sensitivity) to ±12 semitones for wide fret slides & bends
        synth.ProcessMidiMessage(channel, 0xB0, 101, 0);
        synth.ProcessMidiMessage(channel, 0xB0, 100, 0);
        synth.ProcessMidiMessage(channel, 0xB0, 6, (int)PitchBendRangeSemitones);
        synth.ProcessMidiMessage(channel, 0xB0, 38, 0);
        synth.ProcessMidiMessage(channel, 0xB0, 101, 127);
        synth.ProcessMidiMessage(channel, 0xB0, 100, 127);

        if (driveWithTubeAmp)
        {
            // Keep signal dry going into the tube amp stage; ambience is added post-cabinet
            synth.ProcessMidiMessage(channel, 0xB0, 91, 0);
            synth.ProcessMidiMessage(channel, 0xB0, 93, 0);
            return;
        }

        // Tailored studio room reverb & subtle chorus sends per guitar type
        var (reverb, chorus) = tone switch
        {
            GuitarToneKind.ClassicalNylon => (34, 0),
            GuitarToneKind.ElectricClean => (26, 14),
            GuitarToneKind.ElectricOverdrive => (22, 4),
            _ => (24, 0) // Martin Steel Acoustic — keep tight and woody, room width comes from DSP
        };
        synth.ProcessMidiMessage(channel, 0xB0, 91, reverb);
        synth.ProcessMidiMessage(channel, 0xB0, 93, chorus);
    }

    // ─── Studio Guitar Tone-Shaping DSP (Martin Dreadnought / Fender Twin / Tube Amp + 4x12 Cab) ───

    private static void ApplyGuitarToneShaping(
        double[] left,
        double[] right,
        GuitarToneKind tone,
        bool isCustomOverride,
        bool fullToneShaping)
    {
        var n = left.Length;
        if (n == 0) return;

        switch (tone)
        {
            case GuitarToneKind.Acoustic:
            {
                if (!fullToneShaping) return;
                // Martin Dreadnought profile: tight sub-cut, 118Hz rosewood body warmth, 340Hz mud cut, 4.2kHz bronze air
                var hpfL = Biquad.HighPass(SampleRate, 68, 0.707);
                var hpfR = hpfL;
                var bodyL = Biquad.Peaking(SampleRate, 118, 1.1, +2.6);
                var bodyR = bodyL;
                var mudL = Biquad.Peaking(SampleRate, 340, 1.3, -1.8);
                var mudR = mudL;
                var airL = Biquad.HighShelf(SampleRate, 4200, 0.75, +2.3);
                var airR = airL;

                for (var i = 0; i < n; i++)
                {
                    var l = airL.Process(mudL.Process(bodyL.Process(hpfL.Process(left[i]))));
                    var r = airR.Process(mudR.Process(bodyR.Process(hpfR.Process(right[i]))));
                    left[i] = l;
                    right[i] = r;
                }
                ApplyStereoRoomAmbience(left, right, wet: 0.14, delayMsL: 11.4, delayMsR: 16.9, feedback: 0.24, dampAlpha: 0.42);
                ApplySoftOpticalLimiter(left, right, makeupGain: 1.06);
                break;
            }

            case GuitarToneKind.ClassicalNylon:
            {
                if (!fullToneShaping) return;
                // Concert Cedar Classical: warm 145Hz resonance + subtle 2.6kHz nail articulation + concert hall tail
                var hpfL = Biquad.HighPass(SampleRate, 64, 0.707);
                var hpfR = hpfL;
                var cedarL = Biquad.Peaking(SampleRate, 145, 1.1, +2.2);
                var cedarR = cedarL;
                var nailL = Biquad.Peaking(SampleRate, 2650, 1.2, +1.3);
                var nailR = nailL;
                var silkL = Biquad.LowPass(SampleRate, 9200, 0.707);
                var silkR = silkL;

                for (var i = 0; i < n; i++)
                {
                    left[i] = silkL.Process(nailL.Process(cedarL.Process(hpfL.Process(left[i]))));
                    right[i] = silkR.Process(nailR.Process(cedarR.Process(hpfR.Process(right[i]))));
                }
                ApplyStereoRoomAmbience(left, right, wet: 0.18, delayMsL: 15.2, delayMsR: 22.8, feedback: 0.32, dampAlpha: 0.35);
                ApplySoftOpticalLimiter(left, right, makeupGain: 1.05);
                break;
            }

            case GuitarToneKind.ElectricClean:
            {
                if (!fullToneShaping) return;
                // Fender Twin Reverb Clean: tight low shelf, iconic 480Hz Fender mid scoop, glassy 2.7k/5.2k single-coil chime, 12" Jensen cab LPF
                var hpfL = Biquad.HighPass(SampleRate, 76, 0.707);
                var hpfR = hpfL;
                var bassL = Biquad.LowShelf(SampleRate, 115, 0.75, +1.5);
                var bassR = bassL;
                var scoopL = Biquad.Peaking(SampleRate, 480, 1.1, -2.6);
                var scoopR = scoopL;
                var chimeL = Biquad.Peaking(SampleRate, 2750, 1.25, +2.8);
                var chimeR = chimeL;
                var glassL = Biquad.HighShelf(SampleRate, 5200, 0.8, +1.5);
                var glassR = glassL;
                var cabL = Biquad.LowPass(SampleRate, 6900, 0.72);
                var cabR = cabL;

                for (var i = 0; i < n; i++)
                {
                    var l = cabL.Process(glassL.Process(chimeL.Process(scoopL.Process(bassL.Process(hpfL.Process(left[i]))))));
                    var r = cabR.Process(glassR.Process(chimeR.Process(scoopR.Process(bassR.Process(hpfR.Process(right[i]))))));
                    left[i] = l;
                    right[i] = r;
                }
                // Classic Fender Spring Reverb stereo tank
                ApplyFenderSpringReverb(left, right, wet: 0.22);
                ApplySoftOpticalLimiter(left, right, makeupGain: 1.12);
                break;
            }

            case GuitarToneKind.ElectricOverdrive:
            {
                if (isCustomOverride)
                {
                    if (!fullToneShaping) return;
                    // User mounted their own Overdrive .sf2: apply gentle cabinet polish without double-distorting
                    var cabL = Biquad.LowPass(SampleRate, 5200, 0.75);
                    var cabR = cabL;
                    for (var i = 0; i < n; i++)
                    {
                        left[i] = cabL.Process(left[i]);
                        right[i] = cabR.Process(right[i]);
                    }
                    ApplySoftOpticalLimiter(left, right, makeupGain: 1.04);
                    return;
                }

                // Real Fender Clean -> Tube Screamer mid push -> 2-stage asymmetric tube overdrive -> 4x12 Celestion V30 Cab Sim
                var preHpf = Biquad.HighPass(SampleRate, 118, 0.75);
                var tsMid = Biquad.Peaking(SampleRate, 820, 1.15, +5.2);
                var dcBlock = Biquad.HighPass(SampleRate, 32, 0.707);
                var cabThump = Biquad.Peaking(SampleRate, 138, 1.35, +2.4);
                var cabPresence = Biquad.Peaking(SampleRate, 2350, 1.3, +2.2);
                var cabLpf1 = Biquad.LowPass(SampleRate, 4350, 0.78);
                var cabLpf2 = Biquad.LowPass(SampleRate, 4700, 0.72);

                const double driveGain = 5.4;
                const double powerGain = 1.65;
                const double asymBias = 0.14;
                var biasOffset = Math.Tanh(asymBias);

                for (var i = 0; i < n; i++)
                {
                    var mono = 0.5 * (left[i] + right[i]);
                    var pre = tsMid.Process(preHpf.Process(mono));

                    // Stage 1: Asymmetric 12AX7 preamp tube saturation (rich even + odd harmonics)
                    var s1 = Math.Tanh(pre * driveGain + asymBias) - biasOffset;
                    // Stage 2: Smooth power-tube compression
                    var s2 = Math.Tanh(s1 * powerGain) * 0.72;

                    // 4x12 Celestion cabinet modeling (eliminates digital fizz, adds vocal guitar punch)
                    var cab = cabLpf2.Process(cabLpf1.Process(cabPresence.Process(cabThump.Process(dcBlock.Process(s2)))));
                    left[i] = cab;
                    right[i] = cab;
                }

                ApplyStereoRoomAmbience(left, right, wet: 0.16, delayMsL: 13.1, delayMsR: 19.7, feedback: 0.28, dampAlpha: 0.34);
                ApplySoftOpticalLimiter(left, right, makeupGain: 0.92);
                break;
            }
        }
    }

    private static void ApplyStereoRoomAmbience(
        double[] left,
        double[] right,
        double wet,
        double delayMsL,
        double delayMsR,
        double feedback,
        double dampAlpha)
    {
        var n = left.Length;
        var dL = Math.Max(32, (int)(SampleRate * delayMsL / 1000.0));
        var dR = Math.Max(48, (int)(SampleRate * delayMsR / 1000.0));
        var bufL = new double[dL];
        var bufR = new double[dR];
        int idxL = 0, idxR = 0;
        double lpL = 0, lpR = 0;

        for (var i = 0; i < n; i++)
        {
            var tapL = bufL[idxL];
            var tapR = bufR[idxR];
            lpL += dampAlpha * (tapL - lpL);
            lpR += dampAlpha * (tapR - lpR);

            var inL = left[i];
            var inR = right[i];
            // Cross-coupled stereo reflection for natural acoustic studio width
            bufL[idxL] = inL + lpR * feedback;
            bufR[idxR] = inR + lpL * feedback;

            idxL = (idxL + 1) % dL;
            idxR = (idxR + 1) % dR;

            left[i] = inL + lpL * wet;
            right[i] = inR + lpR * wet;
        }
    }

    private static void ApplyFenderSpringReverb(double[] left, double[] right, double wet)
    {
        var n = left.Length;
        int d1 = (int)(SampleRate * 0.0297); // ~29.7 ms spring bounce 1
        int d2 = (int)(SampleRate * 0.0431); // ~43.1 ms spring bounce 2
        int d3 = (int)(SampleRate * 0.0587); // ~58.7 ms spring bounce 3
        var b1 = new double[d1];
        var b2 = new double[d2];
        var b3 = new double[d3];
        int i1 = 0, i2 = 0, i3 = 0;
        double lp1 = 0, lp2 = 0, lp3 = 0;
        var springBand = Biquad.Peaking(SampleRate, 1950, 1.0, +2.0);

        for (var i = 0; i < n; i++)
        {
            var mono = 0.5 * (left[i] + right[i]);
            var r1 = b1[i1];
            var r2 = b2[i2];
            var r3 = b3[i3];

            lp1 += 0.36 * (r1 - lp1);
            lp2 += 0.32 * (r2 - lp2);
            lp3 += 0.28 * (r3 - lp3);

            b1[i1] = mono + lp2 * 0.38;
            b2[i2] = mono - lp3 * 0.34;
            b3[i3] = mono + lp1 * 0.31;

            i1 = (i1 + 1) % d1;
            i2 = (i2 + 1) % d2;
            i3 = (i3 + 1) % d3;

            var sprL = springBand.Process((lp1 + lp3 * 0.7 - lp2 * 0.35) * 0.52);
            var sprR = (lp2 + lp3 * 0.65 - lp1 * 0.35) * 0.52;
            left[i] += sprL * wet;
            right[i] += sprR * wet;
        }
    }

    private static void ApplySoftOpticalLimiter(double[] left, double[] right, double makeupGain)
    {
        var n = left.Length;
        for (var i = 0; i < n; i++)
        {
            var l = left[i] * makeupGain;
            var r = right[i] * makeupGain;
            // Transparent soft ceiling above 0.78 so strums stay punchy without harsh digital clipping
            left[i] = Math.Abs(l) > 0.78 ? Math.Sign(l) * (0.78 + 0.18 * Math.Tanh((Math.Abs(l) - 0.78) / 0.22)) : l;
            right[i] = Math.Abs(r) > 0.78 ? Math.Sign(r) * (0.78 + 0.18 * Math.Tanh((Math.Abs(r) - 0.78) / 0.22)) : r;
        }
    }

    private struct Biquad
    {
        private readonly double _b0, _b1, _b2, _a1, _a2;
        private double _z1, _z2;

        private Biquad(double b0, double b1, double b2, double a0, double a1, double a2)
        {
            _b0 = b0 / a0;
            _b1 = b1 / a0;
            _b2 = b2 / a0;
            _a1 = a1 / a0;
            _a2 = a2 / a0;
            _z1 = 0;
            _z2 = 0;
        }

        public double Process(double x)
        {
            var y = _b0 * x + _z1;
            _z1 = _b1 * x - _a1 * y + _z2;
            _z2 = _b2 * x - _a2 * y;
            return y;
        }

        public static Biquad HighPass(double sr, double freq, double q)
        {
            var w0 = 2.0 * Math.PI * freq / sr;
            var cos = Math.Cos(w0);
            var alpha = Math.Sin(w0) / (2.0 * q);
            return new Biquad((1.0 + cos) / 2.0, -(1.0 + cos), (1.0 + cos) / 2.0, 1.0 + alpha, -2.0 * cos, 1.0 - alpha);
        }

        public static Biquad LowPass(double sr, double freq, double q)
        {
            var w0 = 2.0 * Math.PI * freq / sr;
            var cos = Math.Cos(w0);
            var alpha = Math.Sin(w0) / (2.0 * q);
            return new Biquad((1.0 - cos) / 2.0, 1.0 - cos, (1.0 - cos) / 2.0, 1.0 + alpha, -2.0 * cos, 1.0 - alpha);
        }

        public static Biquad Peaking(double sr, double freq, double q, double gainDb)
        {
            var a = Math.Pow(10.0, gainDb / 40.0);
            var w0 = 2.0 * Math.PI * freq / sr;
            var cos = Math.Cos(w0);
            var alpha = Math.Sin(w0) / (2.0 * q);
            return new Biquad(1.0 + alpha * a, -2.0 * cos, 1.0 - alpha * a, 1.0 + alpha / a, -2.0 * cos, 1.0 - alpha / a);
        }

        public static Biquad LowShelf(double sr, double freq, double q, double gainDb)
        {
            var a = Math.Pow(10.0, gainDb / 40.0);
            var w0 = 2.0 * Math.PI * freq / sr;
            var cos = Math.Cos(w0);
            var sqrtA2Alpha = 2.0 * Math.Sqrt(a) * (Math.Sin(w0) / (2.0 * q));
            return new Biquad(
                a * ((a + 1.0) - (a - 1.0) * cos + sqrtA2Alpha),
                2.0 * a * ((a - 1.0) - (a + 1.0) * cos),
                a * ((a + 1.0) - (a - 1.0) * cos - sqrtA2Alpha),
                (a + 1.0) + (a - 1.0) * cos + sqrtA2Alpha,
                -2.0 * ((a - 1.0) + (a + 1.0) * cos),
                (a + 1.0) + (a - 1.0) * cos - sqrtA2Alpha);
        }

        public static Biquad HighShelf(double sr, double freq, double q, double gainDb)
        {
            var a = Math.Pow(10.0, gainDb / 40.0);
            var w0 = 2.0 * Math.PI * freq / sr;
            var cos = Math.Cos(w0);
            var sqrtA2Alpha = 2.0 * Math.Sqrt(a) * (Math.Sin(w0) / (2.0 * q));
            return new Biquad(
                a * ((a + 1.0) + (a - 1.0) * cos + sqrtA2Alpha),
                -2.0 * a * ((a - 1.0) + (a + 1.0) * cos),
                a * ((a + 1.0) + (a - 1.0) * cos - sqrtA2Alpha),
                (a + 1.0) - (a - 1.0) * cos + sqrtA2Alpha,
                2.0 * ((a - 1.0) - (a + 1.0) * cos),
                (a + 1.0) - (a - 1.0) * cos - sqrtA2Alpha);
        }
    }

    private static (SoundFont SoundFont, int Bank, int Patch, bool IsCustomOverride)? ResolveSoundFont(GuitarToneKind tone)
    {
        // 1. Per-tone custom .sf2 slot takes top priority
        var slotPath = GetCustomSoundFontPath(tone);
        if (!string.IsNullOrWhiteSpace(slotPath) && File.Exists(slotPath))
        {
            var slotSf = LoadCached(slotPath);
            if (slotSf is not null && TryFindBestPreset(slotSf, tone, out var sBank, out var sPatch))
                return (slotSf, sBank, sPatch, true);
        }

        // 2. Legacy global custom .sf2 fallback
        if (!string.IsNullOrWhiteSpace(_customSoundFontPath) && File.Exists(_customSoundFontPath))
        {
            var customSf = LoadCached(_customSoundFontPath);
            if (customSf is not null && TryFindBestPreset(customSf, tone, out var cBank, out var cPatch))
                return (customSf, cBank, cPatch, true);
        }

        // 3. Bundled 44.1 kHz studio real-guitar SoundFonts (Martin Acoustic + Fender Clean/Overdrive + Nylon)
        var bundledPath = FindBundledSoundFontPath(GetBundledFileName(tone));
        if (bundledPath is not null)
        {
            var bundledSf = LoadCached(bundledPath);
            if (bundledSf is not null && TryFindBestPreset(bundledSf, tone, out var bBank, out var bPatch))
                return (bundledSf, bBank, bPatch, false);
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
        if (SoundFontCache.TryGetValue(path, out var existing))
            return existing;

        lock (SoundFontLoadLock)
        {
            if (SoundFontCache.TryGetValue(path, out existing))
                return existing;

            try
            {
                if (!File.Exists(path))
                    return null;
                var loaded = new SoundFont(path);
                SoundFontCache[path] = loaded;
                return loaded;
            }
            catch
            {
                // Never permanently cache null on a transient load error
                return null;
            }
        }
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
                                            + Math.Sin(2.0 * Math.PI * 5.6 * t) * 0.24 * SmoothRamp(u, 0.30, 0.48),
        TabNoteTechnique.BendHalf => SmoothRamp(u, 0.08, 0.34) * 1.0
                                     + (u > 0.42 ? Math.Sin(2.0 * Math.PI * 5.2 * t) * 0.12 * Math.Min(1.0, (u - 0.42) / 0.2) : 0.0),
        TabNoteTechnique.BendRelease => (SmoothRamp(u, 0.06, 0.32) - SmoothRamp(u, 0.54, 0.82)) * 2.0,
        TabNoteTechnique.BendHalfRelease => (SmoothRamp(u, 0.06, 0.32) - SmoothRamp(u, 0.54, 0.82)) * 1.0,
        TabNoteTechnique.PreBend => 2.0 + Math.Sin(2.0 * Math.PI * 5.2 * t) * 0.14 * SmoothRamp(u, 0.20, 0.45),
        TabNoteTechnique.PreBendRelease => (1.0 - SmoothRamp(u, 0.26, 0.70)) * 2.0,
        // Real fretted guitar vibrato bends strictly UPWARD from the fretted pitch (never flat below the fret!)
        TabNoteTechnique.Vibrato => 0.5 * (1.0 - Math.Cos(2.0 * Math.PI * 5.2 * t)) * 0.22 * SmoothRamp(u, 0.22, 0.46),
        TabNoteTechnique.WideVibrato => 0.5 * (1.0 - Math.Cos(2.0 * Math.PI * 5.6 * t)) * 0.38 * SmoothRamp(u, 0.16, 0.38),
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
