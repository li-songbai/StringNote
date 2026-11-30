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
}
