using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Text;
using AlphaTab;
using AlphaTab.Importer;
using AlphaTab.Model;

namespace Xianpu.Desktop.Services;

internal sealed record GuitarProTrack(int Number, string Name, Staff Staff)
{
    public override string ToString() =>
        $"{Number} · {Name}（{string.Join(" ", Staff.Tuning.Reverse().Select(note => MusicTheoryCatalog.NoteName((int)note % 12)))} · {Staff.Bars.Count} 小节）";
}

internal sealed record GuitarProImport(SongModel Song, IReadOnlyList<string> Warnings);

internal static class GuitarProImporter
{
    private const int MaxFileBytes = 16 * 1024 * 1024;
    private const int MaxBars = 2048;
    private static readonly HashSet<string> Extensions = new(StringComparer.OrdinalIgnoreCase)
        { ".gp3", ".gp4", ".gp5", ".gpx", ".gp" };

    public const string FileFilter = "Guitar Pro 曲谱 (*.gp3;*.gp4;*.gp5;*.gpx;*.gp)|*.gp3;*.gp4;*.gp5;*.gpx;*.gp";

    public static bool SupportsPath(string path) => Extensions.Contains(Path.GetExtension(path));

    public static Score Load(string path, CancellationToken cancellationToken = default)
    {
        var extension = Path.GetExtension(path);
        using var file = File.OpenRead(path);
        if (file.Length is <= 0 or > MaxFileBytes)
            throw new InvalidDataException("Guitar Pro 文件为空或超过 16 MB。");

        var data = new byte[(int)file.Length];
        file.ReadExactly(data);
        cancellationToken.ThrowIfCancellationRequested();
        if (extension.Equals(".gp", StringComparison.OrdinalIgnoreCase))
            ValidateGpArchive(data);
        if (extension.Equals(".gpx", StringComparison.OrdinalIgnoreCase) &&
            data.AsSpan().StartsWith("BCFZ"u8) &&
            (data.Length < 8 || System.Buffers.Binary.BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(4, 4)) > MaxFileBytes))
            throw new InvalidDataException("GPX 解压后的数据超过 16 MB。");

        var settings = new Settings();
        var score = ScoreLoader.LoadScoreFromBytes(data, settings);
        cancellationToken.ThrowIfCancellationRequested();
        if (extension.Length == 4 && extension[^1] is '3' or '4' or '5' && ContainsReplacementText(score))
        {
            Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
            settings.Importer.Gp3To5encoding = "gb18030";
            var chinese = ScoreLoader.LoadScoreFromBytes(data, settings);
            cancellationToken.ThrowIfCancellationRequested();
            if (!ContainsReplacementText(chinese) && HasCjkText(chinese))
            {
                score = chinese;
            }
            else
            {
                settings.Importer.Gp3To5encoding = "windows-1252";
                score = ScoreLoader.LoadScoreFromBytes(data, settings);
                cancellationToken.ThrowIfCancellationRequested();
            }
        }

        if (score.MasterBars.Count is <= 0 or > MaxBars)
            throw new InvalidDataException("曲谱没有有效小节，或超过 2048 小节的导入上限。");
        return score;
    }

    private static void ValidateGpArchive(byte[] data)
    {
        using var stream = new MemoryStream(data, writable: false);
        using var archive = new ZipArchive(stream, ZipArchiveMode.Read);
        if (archive.Entries.Count > 1024 || archive.Entries.Sum(entry => entry.Length) > MaxFileBytes)
            throw new InvalidDataException("Guitar Pro 文件的解压数据超过导入上限。");
        if (!archive.Entries.Any(entry => entry.FullName.EndsWith("score.gpif", StringComparison.OrdinalIgnoreCase)))
            throw new InvalidDataException("Guitar Pro 文件缺少 score.gpif。");
    }

    private static IEnumerable<string> GetLabels(Score score) =>
        score.Tracks.Select(track => track.Name).Prepend(score.Title).Prepend(score.Artist);

    private static bool ContainsReplacementText(Score score) => GetLabels(score).Any(label => label.Contains('\uFFFD'));

    private static bool HasCjkText(Score score) =>
        GetLabels(score).Any(label => label.Any(character => character is >= '\u4E00' and <= '\u9FFF'));

    public static IReadOnlyList<GuitarProTrack> GetGuitarTracks(Score score)
    {
        static IEnumerable<GuitarProTrack> ExtractSixStringTracks(IEnumerable<Track> tracks) =>
            tracks.SelectMany(track => track.Staves
                .Where(staff => !staff.IsPercussion && staff.Tuning.Count == 6 &&
                    staff.Tuning.All(note => note is >= 1 and <= 127 && note == Math.Truncate(note)) &&
                    staff.Bars.Any(bar => bar.Voices.Any(HasNotes)))
                .Select(staff => new GuitarProTrack((int)track.Index + 1,
                    string.IsNullOrWhiteSpace(track.Name) ? "吉他" : track.Name, staff)));

        var gmGuitars = ExtractSixStringTracks(score.Tracks.Where(track => track.PlaybackInfo.Program is >= 24 and <= 31)).ToArray();
        if (gmGuitars.Length > 0)
            return gmGuitars;

        // Fallback: some user-authored tabs leave GM program at 0 (piano) or use plucked strings on a 6-string guitar staff.
        return ExtractSixStringTracks(score.Tracks).ToArray();
    }

    private static bool HasNotes(Voice voice) => voice.Beats.Any(beat => !beat.IsEmpty && beat.Notes.Count > 0);

    public static GuitarProImport ConvertTrack(Score score, GuitarProTrack track, string fallbackTitle,
        CancellationToken cancellationToken = default)
    {
        var staff = track.Staff;
        if (staff.Bars.Count != score.MasterBars.Count || staff.Bars.Count == 0)
            throw new InvalidDataException("该轨道的小节数与原谱不一致。");
        var meter = score.MasterBars[0];
        if (score.MasterBars.Any(bar => !TabPainter.TryParseTimeSignature(FormatMeter(bar), out _, out _)))
            throw new InvalidDataException("这份谱含有弦笺当前无法表示的拍号。");
        if (staff.Capo is < 0 or > 12)
            throw new InvalidDataException("该轨道的变调夹超出弦笺支持的 0–12 品。");

        var bpm = (int)Math.Round(score.Tempo);
        var warnings = new HashSet<string>();
        if (score.MasterBars.SelectMany(bar => bar.TempoAutomations).Any(automation => automation.Value != bpm))
            warnings.Add("变速记号未保留，全谱按开头的 BPM 播放。");
        if (score.MasterBars.Any(bar => bar.TripletFeel != TripletFeel.NoTripletFeel))
            warnings.Add("摇摆律动记号未保留。");
        if (bpm is < 24 or > 240)
            warnings.Add("原速超出回放支持的 24–240 BPM，回放速度将被限制在该范围内。");

        var openStrings = staff.Tuning.Reverse().Select(note => (int)note).ToArray();
        var section = new TabSection
        {
            Title = track.Name,
            TimeSignature = FormatMeter(meter),
            OpenStringMidi = openStrings.SequenceEqual(MusicTheoryCatalog.Tunings[0].OpenMidi) ? null : openStrings
        };
        for (var index = 0; index < staff.Bars.Count; index++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var sourceMeter = score.MasterBars[index];
            var nominalTicks = sourceMeter.CalculateDuration(false);
            var actualTicks = sourceMeter.CalculateDuration(true);
            if (sourceMeter.IsAnacrusis && (actualTicks <= 0 || actualTicks > nominalTicks))
                throw new InvalidDataException($"第 {index + 1} 小节的弱起时长无效。");
            var pickupTicks = sourceMeter.IsAnacrusis && actualTicks < nominalTicks
                ? (int?)Math.Max(1, Math.Round(actualTicks)) : null;
            var barTicks = pickupTicks ?? nominalTicks;
            var bar = ConvertBar(staff.Bars[index], sourceMeter, barTicks, index + 1, warnings);
            bar.PickupTicks = pickupTicks;
            var signature = FormatMeter(sourceMeter);
            if (signature != section.TimeSignature)
                bar.TimeSignature = signature;
            section.Bars.Add(bar);
        }
        cancellationToken.ThrowIfCancellationRequested();
        if (section.Bars.All(bar => bar.Notes.Count == 0))
            throw new InvalidDataException("该轨道没有可保留的 TAB 音符。");

        var song = new SongModel
        {
            Title = string.IsNullOrWhiteSpace(score.Title) ? fallbackTitle : score.Title.Trim(),
            Artist = score.Artist?.Trim() ?? "",
            Bpm = bpm,
            Category = staff.Track.PlaybackInfo.Program is < 24 or 24 or 25
                ? LibraryData.CategoryFingerstyle : LibraryData.CategoryElectricSolo,
            Capo = staff.Capo > 0 ? staff.Capo.ToString(CultureInfo.InvariantCulture) : "",
            TabSections = [section]
        };
        return new(song, warnings.ToArray());
    }

    private static string FormatMeter(MasterBar bar) =>
        FormattableString.Invariant($"{bar.TimeSignatureNumerator:0}/{bar.TimeSignatureDenominator:0}");

    private static TabBar ConvertBar(Bar source, MasterBar master, double barTicks, int number, HashSet<string> warnings)
    {
        var activeVoices = source.Voices.Where(HasNotes).ToArray();
        var isMultiVoice = activeVoices.Length > 1;
        if (isMultiVoice)
            warnings.Add("部分小节包含多声部，已自动合并为单声部六线谱。");

        var voicesToRead = activeVoices.Length > 0
            ? activeVoices
            : (source.Voices.FirstOrDefault() is { } fallbackVoice ? [fallbackVoice] : Array.Empty<Voice>());

        var attachedGraceByMainNote = new Dictionary<Note, Note>(ReferenceEqualityComparer.Instance);
        var hasUnattachedGrace = false;
        foreach (var voice in voicesToRead)
        {
            var pendingGraceByString = new Dictionary<int, Note>();
            foreach (var beat in voice.Beats)
            {
                if (beat.IsEmpty)
                    continue;
                if (beat.GraceType != GraceType.None)
                {
                    foreach (var gNote in beat.Notes)
                    {
                        var str = (int)gNote.String;
                        if (str is < 1 or > 6 || gNote.Fret is < 0 or > 36 || gNote.IsDead)
                        {
                            hasUnattachedGrace = true;
                            continue;
                        }
                        if (pendingGraceByString.ContainsKey(str))
                            hasUnattachedGrace = true;
                        pendingGraceByString[str] = gNote;
                    }
                    continue;
                }

                if (pendingGraceByString.Count > 0)
                {
                    foreach (var mainNote in beat.Notes)
                    {
                        var str = (int)mainNote.String;
                        if (pendingGraceByString.Remove(str, out var gNote))
                            attachedGraceByMainNote[mainNote] = gNote;
                    }
                    if (pendingGraceByString.Count > 0)
                    {
                        hasUnattachedGrace = true;
                        pendingGraceByString.Clear();
                    }
                }
            }

            if (pendingGraceByString.Count > 0)
                hasUnattachedGrace = true;
        }

        if (hasUnattachedGrace)
            warnings.Add("部分倚音未保留。");

        var beatGroups = voicesToRead
            .SelectMany((voice, voiceIdx) => voice.Beats
                .Where(beat => !beat.IsEmpty && beat.GraceType == GraceType.None)
                .Select(beat => (VoiceIndex: voiceIdx, Beat: beat)))
            .GroupBy(item => (long)Math.Round(item.Beat.DisplayStart))
            .OrderBy(group => group.Key)
            .Select(group => group.OrderBy(item => item.VoiceIndex).Select(item => item.Beat).ToArray())
            .ToArray();

        var columns = beatGroups.Length == 0 ? 8 : Enumerable.Range(4, TabSection.MaxColumnsPerBar - 3)
            .Where(count => beatGroups.Select(group => ToColumn(group[0], count, barTicks)).Distinct().Count() == beatGroups.Length)
            .OrderBy(count => beatGroups.Sum(group => Math.Abs(group[0].DisplayStart - ToColumn(group[0], count, barTicks) * barTicks / count)))
            .FirstOrDefault();
        if (columns == 0)
            throw new InvalidDataException($"第 {number} 小节的节奏超过 {TabSection.MaxColumnsPerBar} 列网格可表示的密度。");
        var ending = (int)master.AlternateEndings;
        if (ending is not (0 or 1 or 2))
            warnings.Add("部分复杂反复房记号未保留。");
        var bar = new TabBar
        {
            Marker = master.Section is { } section
                ? (string.IsNullOrWhiteSpace(section.Text) ? section.Marker : section.Text)
                : null,
            ColumnCount = columns,
            RepeatStart = master.IsRepeatStart,
            RepeatEnd = master.RepeatCount > 1,
            RepeatCount = Math.Clamp((int)master.RepeatCount, 2, 16),
            AlternateEnding = ending is 1 or 2 ? ending : 0
        };

        foreach (var group in beatGroups)
        {
            var primaryBeat = group.FirstOrDefault(beat => beat.Notes.Count > 0) ?? group[0];
            var column = ToColumn(primaryBeat, columns, barTicks);
            if (Math.Abs(primaryBeat.DisplayStart - column * barTicks / columns) > 0.01)
                warnings.Add("部分音符起点已就近对齐到小节网格。");

            var duration = (int)primaryBeat.Duration;
            var supportedDuration = Enum.IsDefined(typeof(TabDuration), duration);
            var tuplet = (int)primaryBeat.TupletNumerator;
            if (!supportedDuration || primaryBeat.Dots > 1 || tuplet is > 7 || tuplet > 1 &&
                Math.Abs(primaryBeat.TupletDenominator / tuplet - TabPainter.GetTupletDurationScale(tuplet)) > 0.001)
                warnings.Add("部分短时值、多附点或连音比例已简化。");
            if (group.Any(beat => beat.IsTremolo || beat.Pop || beat.Notes.Any(note => note.IsTrillStart || note.IsStaccato)))
                warnings.Add("部分颤音拨弦、震音、勾弦拍击或断奏效果未保留。");

            var allNotesAtColumn = group.SelectMany(beat => beat.Notes.Select(note => (Beat: beat, Note: note))).ToArray();
            bar.ColumnMetas.Add(new TabColumnMeta
            {
                Column = column,
                Duration = supportedDuration ? (TabDuration)duration : TabDuration.Auto,
                Dotted = primaryBeat.Dots > 0,
                TupletGroup = tuplet is >= 2 and <= 7 ? tuplet : 0,
                IsRest = allNotesAtColumn.Length == 0,
                Strum = group.Any(beat => beat.Slap) ? TabStrumKind.Slap : primaryBeat.BrushType switch
                {
                    BrushType.BrushUp => TabStrumKind.Up,
                    BrushType.BrushDown => TabStrumKind.Down,
                    BrushType.ArpeggioUp or BrushType.ArpeggioDown => TabStrumKind.Arpeggio,
                    _ => TabStrumKind.None
                },
                PalmMute = group.Any(beat => beat.IsPalmMute) || (allNotesAtColumn.Length > 0 && allNotesAtColumn.All(item => item.Note.IsPalmMute)),
                LetRing = group.Any(beat => beat.IsLetRing),
                Accent = allNotesAtColumn.Any(item => item.Note.Accentuated is AccentuationType.Normal or AccentuationType.Heavy)
            });

            var usedStrings = new HashSet<int>();
            foreach (var (beat, note) in allNotesAtColumn)
            {
                if (note.String is < 1 or > 6 || (note.Fret is < 0 or > 36 && !note.IsDead))
                    throw new InvalidDataException($"第 {number} 小节含有无法表示的弦号或品位。");
                var stringIndex = 6 - (int)note.String;
                if (!usedStrings.Add(stringIndex))
                    continue;
                attachedGraceByMainNote.TryGetValue(note, out var graceNote);
                bar.Notes.Add(ConvertNote(note, column, beat.Tap, graceNote, warnings));
            }
        }
        return bar;
    }

    private static int ToColumn(Beat beat, int columns, double barTicks) =>
        Math.Clamp((int)Math.Round(beat.DisplayStart * columns / barTicks), 0, columns - 1);

    private static TabLinkKind ResolveGraceLink(Note graceNote, Note targetNote)
    {
        if (graceNote.SlideTarget is not null || graceNote.SlideOutType != SlideOutType.None)
            return TabLinkKind.Slide;
        if (graceNote.HammerPullDestination is { } hammer)
            return hammer.Fret >= graceNote.Fret ? TabLinkKind.HammerOn : TabLinkKind.PullOff;
        if (targetNote.IsHammerPullDestination)
            return targetNote.Fret >= graceNote.Fret ? TabLinkKind.HammerOn : TabLinkKind.PullOff;
        if (graceNote.TieDestination is not null)
            return TabLinkKind.Tie;
        return TabLinkKind.None;
    }

    private static TabNote ConvertNote(Note note, int column, bool tap, Note? graceNote, HashSet<string> warnings)
    {
        var link = note.TieDestination is not null ? TabLinkKind.Tie
            : note.HammerPullDestination is { } hammer ? (hammer.Fret >= note.Fret ? TabLinkKind.HammerOn : TabLinkKind.PullOff)
            : note.SlideTarget is not null ? TabLinkKind.Slide
            : TabLinkKind.None;
        var technique = note.Vibrato switch
        {
            VibratoType.Wide => TabNoteTechnique.WideVibrato,
            VibratoType.Slight => TabNoteTechnique.Vibrato,
            _ => TabNoteTechnique.None
        };
        if (note.BendPoints is { Count: > 0 } bends)
        {
            var peak = bends.Max(point => point.Value);
            var release = bends[^1].Value < peak;
            var preBend = bends[0].Value > 0;
            if (bends.Any(point => Math.Abs(point.Value / 2.0) > 12))
                warnings.Add("部分推弦跨度超出试听的 ±12 半音范围。");
            technique = preBend ? (release ? TabNoteTechnique.PreBendRelease : TabNoteTechnique.PreBend)
                : peak <= 2 ? (release ? TabNoteTechnique.BendHalfRelease : TabNoteTechnique.BendHalf)
                : release ? TabNoteTechnique.BendRelease
                : technique is TabNoteTechnique.Vibrato or TabNoteTechnique.WideVibrato
                    ? TabNoteTechnique.BendFullVibrato : TabNoteTechnique.BendFull;
        }
        else if (note.HarmonicType != HarmonicType.None)
            technique = note.HarmonicType switch
            {
                HarmonicType.Natural => TabNoteTechnique.NaturalHarmonic,
                HarmonicType.Pinch => TabNoteTechnique.PinchHarmonic,
                _ => TabNoteTechnique.ArtificialHarmonic
            };
        else if (note.SlideInType != SlideInType.None)
            technique = TabNoteTechnique.SlideIn;
        else if (note.SlideOutType != SlideOutType.None && link == TabLinkKind.None)
            technique = TabNoteTechnique.SlideOut;
        else if (note.IsGhost && technique == TabNoteTechnique.None)
            technique = TabNoteTechnique.GhostNote;
        else if (tap && technique == TabNoteTechnique.None)
            technique = TabNoteTechnique.Tap;

        return new TabNote
        {
            Column = column,
            StringIndex = 6 - (int)note.String,
            Fret = note.IsDead ? "x" : note.Fret.ToString(CultureInfo.InvariantCulture),
            GraceFret = graceNote is not null ? graceNote.Fret.ToString(CultureInfo.InvariantCulture) : "",
            GraceLink = graceNote is not null ? ResolveGraceLink(graceNote, note) : TabLinkKind.None,
            LinkToNext = link,
            Technique = technique,
            BendCurve = note.BendPoints is { Count: > 0 } points
                ? points.Select(point => new TabBendPoint(point.Offset / 60.0, point.Value / 2.0)).ToArray()
                : null
        };
    }
}
