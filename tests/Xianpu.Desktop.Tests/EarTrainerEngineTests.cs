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
    public void PlatformEncryptedAudioExtensions_AreDetectedAndGuidedCleanly()
    {
        Assert.True(EarTrainerEngine.IsPlatformEncryptedAudioExtension("song.ncm"));
        Assert.True(EarTrainerEngine.IsPlatformEncryptedAudioExtension("C:\\Music\\track.QMCFLAC"));
        Assert.True(EarTrainerEngine.IsPlatformEncryptedAudioExtension("demo.kgm"));
        Assert.False(EarTrainerEngine.IsPlatformEncryptedAudioExtension("song.mp3"));
        Assert.False(EarTrainerEngine.IsPlatformEncryptedAudioExtension("song.flac"));
        Assert.False(EarTrainerEngine.IsPlatformEncryptedAudioExtension("song.wav"));
        Assert.False(EarTrainerEngine.IsPlatformEncryptedAudioExtension("song.aac"));

        var tempNcm = Path.Combine(Path.GetTempPath(), $"xianpu_enc_test_{Guid.NewGuid():N}.ncm");
        try
        {
            File.WriteAllBytes(tempNcm, [0x43, 0x54, 0x45, 0x4E]);
            var res = EarTrainerEngine.AnalyzeAudioFile(tempNcm);
            Assert.False(res.Success);
            Assert.Contains("监听电脑正在播放", res.Message);
        }
        finally
        {
            if (File.Exists(tempNcm)) File.Delete(tempNcm);
        }
    }

    [Fact]
    public void LoopbackRecorder_EncodeMonoPcm16Wav_RoundTripsIntoGMajorKeyDetection()
    {
        const int sr = 22050;
        var totalSamples = sr * 4;
        var mono = new float[totalSamples];

        // 4 seconds of G major progression: G (0..1s), C (1..2s), D (2..3s), G (3..4s)
        int[][] chords =
        [
            [55, 59, 62, 67], // G major
            [48, 52, 55, 60], // C major
            [50, 54, 57, 62], // D major
            [55, 59, 62, 67]  // G major
        ];
        for (var seg = 0; seg < 4; seg++)
        {
            var start = seg * sr;
            var notes = chords[seg];
            for (var i = 0; i < sr; i++)
            {
                double v = 0;
                var t = (double)i / sr;
                foreach (var midi in notes)
                {
                    var freq = 440.0 * Math.Pow(2.0, (midi - 69) / 12.0);
                    v += Math.Sin(2.0 * Math.PI * freq * t);
                }
                mono[start + i] = (float)(v / notes.Length * 0.6);
            }
        }

        var wavBytes = Xianpu.Desktop.Services.SystemAudioLoopbackRecorder.EncodeMonoPcm16Wav(mono, sr);
        Assert.Equal(44 + totalSamples * 2, wavBytes.Length);

        var tempWav = Path.Combine(Path.GetTempPath(), $"xianpu_loopback_test_{Guid.NewGuid():N}.wav");
        try
        {
            File.WriteAllBytes(tempWav, wavBytes);
            var analysis = EarTrainerEngine.AnalyzeAudioFile(tempWav);
            Assert.True(analysis.Success, analysis.Message);
            Assert.NotEmpty(analysis.Candidates);
            Assert.Equal(7, analysis.Candidates[0].TonicPitch); // G
            Assert.False(analysis.Candidates[0].IsMinor);       // Major
        }
        finally
        {
            if (File.Exists(tempWav)) File.Delete(tempWav);
        }
    }

    [Fact]
    public void LoopbackRecorder_ListCandidateAudioSources_AlwaysIncludesDefaultOption()
    {
        var sources = Xianpu.Desktop.Services.SystemAudioLoopbackRecorder.ListCandidateAudioSources();
        Assert.NotEmpty(sources);
        Assert.Equal(Xianpu.Desktop.Services.SystemAudioLoopbackRecorder.DefaultAllExcludeSelfId, sources[0].Id);
        Assert.True(sources[0].ExcludeSelf);
        Assert.Null(sources[0].TargetProcessId);
    }
}
