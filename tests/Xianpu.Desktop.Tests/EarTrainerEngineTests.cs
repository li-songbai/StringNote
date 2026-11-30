using System.IO;
using Xianpu.Desktop;
using Xunit;

namespace Xianpu.Desktop.Tests;

public sealed class EarTrainerEngineTests
{
    [Fact]
    public void BuildKeyFindChallenge_GeneratesFourValidChordsForMajorAndMinor()
    {
        var rng = new Random(42);
        var maj = EarTrainerEngine.BuildKeyFindChallenge(7, isMinor: false, EarDifficulty.Intermediate, rng);
        Assert.Equal(7, maj.TonicPitch);
        Assert.False(maj.IsMinor);
        Assert.Contains("G", maj.KeyDisplayName);
        Assert.Equal(4, maj.Romans.Count);
        Assert.Equal(4, maj.ChordSymbols.Count);
        Assert.All(maj.ChordSymbols, sym => Assert.True(ChordVoicingEngine.TryParseChord(sym, out _)));

        var min = EarTrainerEngine.BuildKeyFindChallenge(9, isMinor: true, EarDifficulty.Master, rng);
        Assert.Equal(9, min.TonicPitch);
        Assert.True(min.IsMinor);
        Assert.Contains("A", min.KeyDisplayName);
        Assert.Equal(4, min.ChordSymbols.Count);
        Assert.All(min.ChordSymbols, sym => Assert.True(ChordVoicingEngine.TryParseChord(sym, out _)));
    }

    [Fact]
    public void GetDegreeResolutionMidis_ResolvesLeadingToneAndFourthToTonic()
    {
        // In C major (tonic 0): B4 (71) -> C5 (72)
        var leading = EarTrainerEngine.GetDegreeResolutionMidis(71, tonicPitch: 0, isMinor: false);
        Assert.Equal([71, 72], leading);

        // In C major: F4 (65) -> E4 (64) -> C4 (60)
        var fourth = EarTrainerEngine.GetDegreeResolutionMidis(65, tonicPitch: 0, isMinor: false);
        Assert.Equal([65, 64, 60], fourth);

        // In C major: D4 (62) -> C4 (60)
        var second = EarTrainerEngine.GetDegreeResolutionMidis(62, tonicPitch: 0, isMinor: false);
        Assert.Equal([62, 60], second);
    }

    [Fact]
    public void ExtractLibraryProgressionClips_ExtractsRealSongOrFallsBackGracefully()
    {
        // Empty library should return curated fallback clips
        var fallback = EarTrainerEngine.ExtractLibraryProgressionClips(new LibraryData());
        Assert.NotEmpty(fallback);
        Assert.All(fallback, c =>
        {
            Assert.False(c.IsFromUserLibrary);
            Assert.Equal(4, c.Bars.Count);
        });

        // User library with a real song
        var lib = new LibraryData
        {
            Songs =
            [
                new SongModel
                {
                    Title = "晴天测试",
                    Artist = "测试歌手",
                    SelectedKey = "G",
                    Lines =
                    [
                        new LyricLine
                        {
                            Text = "故事的小黄花",
                            Chords =
                            [
                                new ChordPlacement { Position = 0, Name = "G" },
                                new ChordPlacement { Position = 2, Name = "Em" },
                                new ChordPlacement { Position = 4, Name = "C" },
                                new ChordPlacement { Position = 6, Name = "D" }
                            ]
                        }
                    ]
                }
            ]
        };

        var realClips = EarTrainerEngine.ExtractLibraryProgressionClips(lib);
        Assert.Single(realClips);
        Assert.True(realClips[0].IsFromUserLibrary);
        Assert.Equal("晴天测试", realClips[0].SongTitle);
        Assert.Equal(7, realClips[0].TonicPitch);
        Assert.Equal(["I", "vi", "IV", "V"], realClips[0].Bars.Select(b => b.Roman).ToArray());
    }

    [Fact]
    public void AudioKeyDetector_IdentifiesSynthesizedCMajorAndAMinorWavFiles()
    {
        // Synthesize a clear C major progression (C - F - G - C) into a temp WAV file
        var cMajEvents = new List<(int Midi, int OffsetMs, int DurationMs)>
        {
            // C major (C3, E3, G3, C4)
            (48, 0, 1200), (52, 0, 1200), (55, 0, 1200), (60, 0, 1200),
            // F major (F3, A3, C4)
            (53, 1200, 1200), (57, 1200, 1200), (60, 1200, 1200),
            // G major (G3, B3, D4)
            (55, 2400, 1200), (59, 2400, 1200), (62, 2400, 1200),
            // C major return
            (48, 3600, 1400), (52, 3600, 1400), (55, 3600, 1400), (60, 3600, 1400)
        };
        var wavBytes = GuitarAudioService.SynthesizeMixedNotes(cMajEvents, masterVolume: 0.85);
        var tempPath = Path.Combine(Path.GetTempPath(), $"xianpu_key_test_{Guid.NewGuid():N}.wav");
        try
        {
            File.WriteAllBytes(tempPath, wavBytes);
            var result = EarTrainerEngine.AnalyzeAudioFile(tempPath);
            Assert.True(result.Success, result.Message);
            Assert.NotEmpty(result.Candidates);
            Assert.Equal(12, result.ChromaEnergy.Length);
            Assert.Equal(0, result.Candidates[0].TonicPitch); // C
            Assert.False(result.Candidates[0].IsMinor);       // Major
        }
        finally
        {
            if (File.Exists(tempPath)) File.Delete(tempPath);
        }
    }

    [Fact]
    public void GuitarAudioService_BassFilterAndTonicDrone_ProduceValidWavBuffers()
    {
        var cChord = new[] { 48, 52, 55, 60, 64 };
        var wavFull = GuitarAudioService.SynthesizeChordWithBassModeWav(cChord, BassFilterMode.Full);
        var wavBoost = GuitarAudioService.SynthesizeChordWithBassModeWav(cChord, BassFilterMode.BassBoost);
        var wavBass = GuitarAudioService.SynthesizeChordWithBassModeWav(cChord, BassFilterMode.BassOnly);
        var wavDrone = GuitarAudioService.SynthesizeTonicDroneWithTargetWav(48, 64);

        foreach (var buf in new[] { wavFull, wavBoost, wavBass, wavDrone })
        {
            Assert.True(buf.Length > 44);
            Assert.Equal((byte)'R', buf[0]);
            Assert.Equal((byte)'I', buf[1]);
            Assert.Equal((byte)'F', buf[2]);
            Assert.Equal((byte)'F', buf[3]);
        }
    }

    [Fact]
    public void MediaAssetStore_InspectAudioHeader_DetectsDisguisedNcmAndMisnamedFlac()
    {
        var tempDisguisedNcm = Path.Combine(Path.GetTempPath(), $"fake_mp3_{Guid.NewGuid():N}.mp3");
        var tempMisnamedFlac = Path.Combine(Path.GetTempPath(), $"flac_as_mp3_{Guid.NewGuid():N}.mp3");
        var tempStoreDir = Path.Combine(Path.GetTempPath(), $"xianpu_store_hdr_{Guid.NewGuid():N}");

        try
        {
            // 1. NetEase Cloud Music NCM magic header "CTENFDAM" renamed to .mp3
            File.WriteAllBytes(tempDisguisedNcm, "CTENFDAM\x01\x02\x03\x04\x05\x06\x07\x08"u8.ToArray());
            var (isDrm, drmKind, _) = Xianpu.Desktop.Services.MediaAssetStore.InspectAudioHeader(tempDisguisedNcm);
            Assert.True(isDrm);
            Assert.Contains("NCM", drmKind);

            // MediaAssetStore.ImportAudioFile must refuse to import disguised DRM
            var store = new LibraryStore(tempStoreDir);
            Assert.Throws<InvalidDataException>(() => store.MediaAssets.ImportAudioFile(tempDisguisedNcm));

            // 2. Real FLAC header "fLaC" saved with .mp3 extension -> canonicalizes to .flac
            File.WriteAllBytes(tempMisnamedFlac, "fLaC\x00\x00\x00\x22\x10\x00\x10\x00\x00\x00\x00\x00"u8.ToArray());
            var (flacDrm, _, realExt) = Xianpu.Desktop.Services.MediaAssetStore.InspectAudioHeader(tempMisnamedFlac);
            Assert.False(flacDrm);
            Assert.Equal(".flac", realExt);
        }
        finally
        {
            if (File.Exists(tempDisguisedNcm)) File.Delete(tempDisguisedNcm);
            if (File.Exists(tempMisnamedFlac)) File.Delete(tempMisnamedFlac);
            if (Directory.Exists(tempStoreDir)) Directory.Delete(tempStoreDir, recursive: true);
        }
    }

    [Fact]
    public void WinMediaFoundationDecoder_DecodesAudioStreamOnWindows()
    {
        if (!OperatingSystem.IsWindows())
            return;

        // Synthesize a G major progression WAV and decode via Media Foundation Source Reader
        var gMajEvents = new List<(int Midi, int OffsetMs, int DurationMs)>
        {
            (55, 0, 1000), (59, 0, 1000), (62, 0, 1000),
            (48, 1000, 1000), (52, 1000, 1000), (55, 1000, 1000),
            (50, 2000, 1000), (54, 2000, 1000), (57, 2000, 1000),
            (55, 3000, 1200), (59, 3000, 1200), (62, 3000, 1200)
        };
        var wavBytes = GuitarAudioService.SynthesizeMixedNotes(gMajEvents, masterVolume: 0.85);
        // Save with .wma/.audio-neutral extension or .wav to exercise WinMediaFoundationDecoder directly
        var tempPath = Path.Combine(Path.GetTempPath(), $"xianpu_mf_test_{Guid.NewGuid():N}.wav");
        try
        {
            File.WriteAllBytes(tempPath, wavBytes);
            var ok = Xianpu.Desktop.Services.WinMediaFoundationDecoder.TryDecodeMonoSamples(
                tempPath,
                maxSeconds: 10.0,
                out var mono,
                out var sr,
                out var err);

            // Windows Server CI runners without "Desktop Experience" lack MF audio source resolvers (0xC00D36B3 / 0xC00D36C4).
            // Verify TryDecodeMonoSamples returns cleanly in <8s without throwing, and validate decoded PCM when MF codecs are present.
            if (!ok && err is not null && (err.Contains("0xC00D", StringComparison.OrdinalIgnoreCase) || err.Contains("未检测到", StringComparison.Ordinal)))
                return;

            Assert.True(ok, err ?? "WinMediaFoundationDecoder failed");
            Assert.True(sr >= 22050);
            Assert.True(mono.Length > sr * 2);

            var keyRes = EarTrainerEngine.EstimateKeyFromSamples(mono, sr);
            Assert.True(keyRes.Success, keyRes.Message);
            Assert.Equal(7, keyRes.Candidates[0].TonicPitch); // G major
        }
        finally
        {
            if (File.Exists(tempPath)) File.Delete(tempPath);
        }
    }

    [Fact]
    public void AudioKeyDetector_DistinguishesNaturalMinorFromRelativeMajor_AndResistsDrumNoise()
    {
        // 1. Natural A minor pop progression (Am -> F -> G -> Am, NO G# harmonic leading tone!)
        var amEvents = new List<(int Midi, int OffsetMs, int DurationMs)>
        {
            // Am (A2, E3, A3, C4, E4)
            (45, 0, 1100), (52, 0, 1100), (57, 0, 1100), (60, 0, 1100), (64, 0, 1100),
            // F (F2, C3, F3, A3, C4)
            (41, 1100, 1100), (48, 1100, 1100), (53, 1100, 1100), (57, 1100, 1100), (60, 1100, 1100),
            // G (G2, D3, G3, B3, D4)
            (43, 2200, 1100), (50, 2200, 1100), (55, 2200, 1100), (59, 2200, 1100), (62, 2200, 1100),
            // Am cadence resolution (A2, E3, A3, C4, E4)
            (45, 3300, 1500), (52, 3300, 1500), (57, 3300, 1500), (60, 3300, 1500), (64, 3300, 1500)
        };
        var amWav = GuitarAudioService.SynthesizeMixedNotes(amEvents, masterVolume: 0.85);
        var tempAm = Path.Combine(Path.GetTempPath(), $"xianpu_am_nat_{Guid.NewGuid():N}.wav");
        try
        {
            File.WriteAllBytes(tempAm, amWav);
            var res = EarTrainerEngine.AnalyzeAudioFile(tempAm);
            Assert.True(res.Success, res.Message);
            Assert.Equal(9, res.Candidates[0].TonicPitch); // A
            Assert.True(res.Candidates[0].IsMinor);        // Minor!
        }
        finally
        {
            if (File.Exists(tempAm)) File.Delete(tempAm);
        }

        // 2. C Major progression with heavy 3rd harmonics + broadband snare drum bursts -> must NOT misclassify as G Major!
        const int sr = 22050;
        var samples = SynthesizeRichChordProgressionWithDrums(
            sr,
            [
                ([48, 52, 55, 60], 1.2), // C
                ([41, 48, 53, 57], 1.2), // F
                ([43, 50, 55, 59], 1.2), // G
                ([48, 52, 55, 60], 1.5)  // C
            ],
            centsDetune: 0,
            addDrums: true);
        var cRes = EarTrainerEngine.EstimateKeyFromSamples(samples, sr);
        Assert.True(cRes.Success, cRes.Message);
        Assert.Equal(0, cRes.Candidates[0].TonicPitch);
        Assert.False(cRes.Candidates[0].IsMinor);
    }

    [Fact]
    public void AudioKeyDetector_HandlesDetunedAudio_ABLoopRange_AndLateSongModulation()
    {
        const int sr = 11025;

        // 1. Detuned +28 cents D Major recording (D -> G -> A -> D)
        var detunedD = SynthesizeRichChordProgressionWithDrums(
            sr,
            [
                ([50, 57, 62, 66], 1.1), // D
                ([43, 50, 55, 59], 1.1), // G
                ([45, 52, 57, 61], 1.1), // A
                ([50, 57, 62, 66], 1.4)  // D
            ],
            centsDetune: 28.0,
            addDrums: false);
        var detRes = EarTrainerEngine.EstimateKeyFromSamples(detunedD, sr);
        Assert.True(detRes.Success);
        Assert.Equal(2, detRes.Candidates[0].TonicPitch); // D Major despite +28c detuning!
        Assert.False(detRes.Candidates[0].IsMinor);
        Assert.True(detRes.TuningCentsOffset >= 12);

        // 2. A-B Loop Range Targeting on WAV: 0..4s C Major, 4.2..9.2s E Major
        var cMajEvents = new List<(int Midi, int OffsetMs, int DurationMs)>
        {
            (48, 0, 1800), (52, 0, 1800), (55, 0, 1800),
            (41, 1800, 1000), (53, 1800, 1000), (57, 1800, 1000),
            (48, 2800, 1200), (52, 2800, 1200), (55, 2800, 1200),
            // Modulate to E Major at 4300ms..9200ms (E - A - B - E)
            (40, 4300, 1200), (47, 4300, 1200), (52, 4300, 1200), (56, 4300, 1200),
            (45, 5500, 1200), (52, 5500, 1200), (57, 5500, 1200), (61, 5500, 1200),
            (47, 6700, 1100), (54, 6700, 1100), (59, 6700, 1100), (63, 6700, 1100),
            (40, 7800, 1400), (47, 7800, 1400), (52, 7800, 1400), (56, 7800, 1400)
        };
        var twoKeyWav = GuitarAudioService.SynthesizeMixedNotes(cMajEvents, masterVolume: 0.85);
        var tempTwoKey = Path.Combine(Path.GetTempPath(), $"xianpu_ab_loop_{Guid.NewGuid():N}.wav");
        try
        {
            File.WriteAllBytes(tempTwoKey, twoKeyWav);
            var loopRes = EarTrainerEngine.AnalyzeAudioFile(tempTwoKey, loopStartSec: 4.3, loopEndSec: 9.1);
            Assert.True(loopRes.Success);
            Assert.True(loopRes.UsedLoopWindow);
            Assert.Equal(4, loopRes.Candidates[0].TonicPitch); // E Major!
            Assert.False(loopRes.Candidates[0].IsMinor);
        }
        finally
        {
            if (File.Exists(tempTwoKey)) File.Delete(tempTwoKey);
        }

        // 3. Full-song late modulation warning (60s song: first 36s C Major -> last 24s Db Major +1 semitone chorus!)
        var modChords = new List<(int[] Midis, double Sec)>();
        for (var r = 0; r < 6; r++)
        {
            modChords.Add(([48, 52, 55, 60], 1.5)); // C
            modChords.Add(([41, 48, 53, 57], 1.5)); // F
            modChords.Add(([43, 50, 55, 59], 1.5)); // G
            modChords.Add(([48, 52, 55, 60], 1.5)); // C
        }
        for (var r = 0; r < 4; r++)
        {
            modChords.Add(([49, 53, 56, 61], 1.5)); // Db
            modChords.Add(([42, 49, 54, 58], 1.5)); // Gb
            modChords.Add(([44, 51, 56, 60], 1.5)); // Ab
            modChords.Add(([49, 53, 56, 61], 1.5)); // Db
        }
        var modSamples = SynthesizeRichChordProgressionWithDrums(sr, modChords, centsDetune: 0, addDrums: false);
        var modRes = EarTrainerEngine.EstimateKeyFromSamples(modSamples, sr, isSubLoopWindow: false);
        Assert.True(modRes.Success);
        Assert.False(string.IsNullOrWhiteSpace(modRes.ModulationHint));
        Assert.Contains("转调", modRes.ModulationHint);
    }

    private static float[] SynthesizeRichChordProgressionWithDrums(
        int sampleRate,
        IReadOnlyList<(int[] Midis, double DurationSec)> chords,
        double centsDetune,
        bool addDrums)
    {
        var totalSamples = (int)Math.Ceiling(chords.Sum(c => c.DurationSec) * sampleRate);
        var buf = new float[totalSamples];
        var rng = new Random(12345);
        var cursor = 0;

        foreach (var (midis, durSec) in chords)
        {
            var len = Math.Min((int)(durSec * sampleRate), totalSamples - cursor);
            for (var i = 0; i < len; i++)
            {
                var t = (double)i / sampleRate;
                var env = Math.Exp(-t * 1.4);
                double s = 0;
                foreach (var m in midis)
                {
                    var f0 = 440.0 * Math.Pow(2.0, (m + centsDetune / 100.0 - 69.0) / 12.0);
                    // Include strong 2nd, 3rd (5th overtone!), and 4th harmonics
                    s += 0.55 * Math.Sin(2.0 * Math.PI * f0 * t);
                    if (f0 * 2 < sampleRate * 0.45) s += 0.30 * Math.Sin(2.0 * Math.PI * f0 * 2.0 * t);
                    if (f0 * 3 < sampleRate * 0.45) s += 0.28 * Math.Sin(2.0 * Math.PI * f0 * 3.0 * t);
                    if (f0 * 4 < sampleRate * 0.45) s += 0.12 * Math.Sin(2.0 * Math.PI * f0 * 4.0 * t);
                }

                if (addDrums && (i % (sampleRate / 2) < sampleRate / 28))
                {
                    // Loud broadband snare/kick burst every half second
                    var dt = (double)(i % (sampleRate / 2)) / sampleRate;
                    s += (rng.NextDouble() * 2.0 - 1.0) * Math.Exp(-dt * 45.0) * 1.1;
                }

                buf[cursor + i] = (float)(s * env * 0.22);
            }
            cursor += len;
        }

        return buf;
    }
}
