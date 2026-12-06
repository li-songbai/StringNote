using System.Globalization;
using System.IO;
using System.Text;

namespace Xianpu.Desktop.Services;

/// <summary>
/// Pure-C# zero-dependency Standard MIDI File (SMF Format 1, 480 TPQN) exporter.
/// Exports TAB sections (with repeat/Volta expansion, strum stagger, accent velocities, GM guitar programs, and pitch-bend curves)
/// as well as full SongModel chord progressions ready to drag directly into any DAW.
/// </summary>
public static class MidiExporter
{
    private const ushort TicksPerQuarterNote = 480;

    private readonly record struct MidiEvent(long Tick, int SortOrder, byte[] Data);

    public static byte[] ExportTabSection(
        TabSection section,
        int bpm = 92,
        int capo = 0,
        GuitarToneKind tone = GuitarToneKind.Acoustic,
        GuitarTuning? tuning = null)
    {
        var safeBpm = Math.Clamp(bpm > 0 ? bpm : 92, 30, 240);
        var timeSig = string.IsNullOrWhiteSpace(section.TimeSignature) ? "4/4" : section.TimeSignature.Trim();
        var title = string.IsNullOrWhiteSpace(section.Title) ? "StringNote TAB" : section.Title.Trim();

        var tracks = new List<byte[]>
        {
            BuildConductorTrack(title, safeBpm, timeSig),
            BuildTabSectionTrack(section, channel: 0, capo, tone, tuning ?? MusicTheoryCatalog.Tunings[0])
        };

        return AssembleSmf(tracks);
    }

    public static byte[] ExportSong(SongModel song)
    {
        var safeBpm = Math.Clamp(song.Bpm > 0 ? song.Bpm : 88, 30, 240);
        var capo = GuitarAudioService.ParseCapoFret(song.Capo);
        var title = string.IsNullOrWhiteSpace(song.Title) ? "StringNote Song" : song.Title.Trim();
        var firstTimeSig = song.TabSections.FirstOrDefault()?.TimeSignature ?? "4/4";

        var tracks = new List<byte[]>
        {
            BuildConductorTrack(title, safeBpm, firstTimeSig)
        };

        // Track 1: Vocal Chord Progression accompaniment (if song has chord placements)
        var chordTrack = BuildSongChordProgressionTrack(song, channel: 0, capo);
        if (chordTrack is not null)
            tracks.Add(chordTrack);

        // Additional Tracks: Every TAB section in the song
        var nextChannel = chordTrack is not null ? 1 : 0;
        var stdTuning = MusicTheoryCatalog.Tunings[0];
        foreach (var sec in song.TabSections)
        {
            if (sec.Bars.Count == 0) continue;
            var isSolo = (sec.Title ?? "").Contains("Solo", StringComparison.OrdinalIgnoreCase) ||
                         (sec.Title ?? "").Contains("电吉他", StringComparison.Ordinal);
            var tone = isSolo ? GuitarToneKind.ElectricOverdrive : GuitarToneKind.Acoustic;
            var ch = nextChannel == 9 ? 10 : Math.Min(15, nextChannel); // Skip GM percussion channel 9
            tracks.Add(BuildTabSectionTrack(sec, ch, capo, tone, stdTuning));
            nextChannel = ch + 1;
        }

        if (tracks.Count == 1)
            throw new InvalidDataException("当前曲谱尚无和弦或六线谱小节，无法导出 MIDI。");

        return AssembleSmf(tracks);
    }

    private static byte[] BuildConductorTrack(string title, int bpm, string timeSignature)
    {
        var events = new List<MidiEvent>
        {
            new(0, 0, BuildMetaEvent(0x03, Encoding.UTF8.GetBytes(title)))
        };

        // Set Tempo: microseconds per quarter note (3 bytes big-endian)
        var usPerQuarter = (int)Math.Round(60_000_000.0 / Math.Clamp(bpm, 30, 240));
        events.Add(new(0, 1, BuildMetaEvent(0x51,
        [
            (byte)((usPerQuarter >> 16) & 0xFF),
            (byte)((usPerQuarter >> 8) & 0xFF),
            (byte)(usPerQuarter & 0xFF)
        ])));

        // Time Signature meta event
        byte num = 4;
        byte denPow = 2; // 2^2 = 4
        if (TabPainter.TryParseTimeSignature(timeSignature, out var topS, out var botS) &&
            int.TryParse(topS, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedNum) &&
            int.TryParse(botS, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedDen))
        {
            num = (byte)Math.Clamp(parsedNum, 1, 16);
            denPow = parsedDen switch
            {
                2 => 1,
                8 => 3,
                16 => 4,
                _ => 2
            };
        }
        events.Add(new(0, 2, BuildMetaEvent(0x58, [num, denPow, 24, 8])));
        return EncodeTrackChunk(events);
    }

    private static byte[] BuildTabSectionTrack(
        TabSection section,
        int channel,
        int capo,
        GuitarToneKind tone,
        GuitarTuning tuning)
    {
        var ch = (byte)Math.Clamp(channel, 0, 15);
        var gmProgram = tone switch
        {
            GuitarToneKind.ClassicalNylon => (byte)24,    // GM 25: Acoustic Guitar (nylon)
            GuitarToneKind.ElectricClean => (byte)27,     // GM 28: Electric Guitar (clean)
            GuitarToneKind.ElectricOverdrive => (byte)29, // GM 30: Overdriven Guitar
            _ => (byte)25                                 // GM 26: Acoustic Guitar (steel)
        };

        var trackName = string.IsNullOrWhiteSpace(section.Title) ? "Guitar TAB" : section.Title.Trim();
        var events = new List<MidiEvent>
        {
            new(0, 0, BuildMetaEvent(0x03, Encoding.UTF8.GetBytes(trackName))),
            new(0, 1, [(byte)(0xC0 | ch), gmProgram])
        };

        var quarterBeatsPerBar = 4.0;
        if (TabPainter.TryParseTimeSignature(section.TimeSignature, out var topS, out var botS) &&
            int.TryParse(topS, NumberStyles.Integer, CultureInfo.InvariantCulture, out var tsNum) &&
            int.TryParse(botS, NumberStyles.Integer, CultureInfo.InvariantCulture, out var tsDen) &&
            tsNum > 0 && tsDen > 0)
        {
            quarterBeatsPerBar = tsNum * (4.0 / tsDen);
        }

        var steps = TabPainter.BuildPlaybackSteps(section, tuning, Math.Clamp(capo, 0, 12));
        long cursorTick = 0;

        foreach (var step in steps)
        {
            var barCols = step.BarIndex >= 0 && step.BarIndex < section.Bars.Count
                ? Math.Max(1, section.Bars[step.BarIndex].ColumnCount)
                : Math.Max(1, section.ColumnsPerBar);

            var stepTicks = Math.Max(30L, (long)Math.Round(quarterBeatsPerBar * TicksPerQuarterNote * (step.StepColumns / barCols)));

            if (!step.IsRest && step.MidiNotes.Count > 0)
            {
                var vel = (byte)(step.IsAccent ? 112 : 86);
                var stagger = step.IsStrum ? 14L : 0L;
                var noteLen = Math.Max(40L, (long)Math.Round(stepTicks * 0.94));

                for (var i = 0; i < step.MidiNotes.Count; i++)
                {
                    var midi = (byte)Math.Clamp(step.MidiNotes[i], 24, 108);
                    var onTick = cursorTick + i * stagger;
                    var offTick = Math.Max(onTick + 30, cursorTick + noteLen);
                    events.Add(new(onTick, 20, [(byte)(0x90 | ch), midi, vel]));
                    events.Add(new(offTick, 10, [(byte)(0x80 | ch), midi, 0]));
                }

                // Emit expressive MIDI Pitch Bend curves (standard ±2 semitone pitch bend range)
                if (step.LeadTechnique is TabNoteTechnique.BendFull or TabNoteTechnique.BendHalf or
                    TabNoteTechnique.BendRelease or TabNoteTechnique.BendHalfRelease or
                    TabNoteTechnique.BendFullVibrato or TabNoteTechnique.PreBend or TabNoteTechnique.PreBendRelease)
                {
                    var peakBend = step.LeadTechnique is TabNoteTechnique.BendHalf or TabNoteTechnique.BendHalfRelease
                        ? 12288 // +1 semitone
                        : 16383; // +2 semitones
                    var isPreBend = step.LeadTechnique is TabNoteTechnique.PreBend or TabNoteTechnique.PreBendRelease;
                    var isRelease = step.LeadTechnique is TabNoteTechnique.BendRelease or TabNoteTechnique.BendHalfRelease or TabNoteTechnique.PreBendRelease;

                    if (isPreBend)
                    {
                        events.Add(new(cursorTick, 15, BuildPitchBend(ch, peakBend)));
                    }
                    else
                    {
                        events.Add(new(cursorTick, 15, BuildPitchBend(ch, 8192)));
                        events.Add(new(cursorTick + noteLen / 6, 15, BuildPitchBend(ch, (8192 + peakBend) / 2)));
                        events.Add(new(cursorTick + noteLen / 3, 15, BuildPitchBend(ch, peakBend)));
                    }
                    if (isRelease)
                    {
                        events.Add(new(cursorTick + (noteLen * 2) / 3, 15, BuildPitchBend(ch, (8192 + peakBend) / 2)));
                        events.Add(new(cursorTick + (noteLen * 5) / 6, 15, BuildPitchBend(ch, 8192)));
                    }
                    events.Add(new(cursorTick + noteLen, 12, BuildPitchBend(ch, 8192)));
                }
            }

            cursorTick += stepTicks;
        }

        return EncodeTrackChunk(events);
    }

    private static byte[]? BuildSongChordProgressionTrack(SongModel song, int channel, int capo)
    {
        var allChords = song.Lines
            .Where(l => !l.IsReferenceLine)
            .SelectMany(l => l.Chords)
            .Where(c => !string.IsNullOrWhiteSpace(c.Name))
            .ToList();

        if (allChords.Count == 0)
            return null;

        var ch = (byte)Math.Clamp(channel, 0, 15);
        var events = new List<MidiEvent>
        {
            new(0, 0, BuildMetaEvent(0x03, Encoding.UTF8.GetBytes("Chords Accompaniment"))),
            new(0, 1, [(byte)(0xC0 | ch), 25]) // GM Acoustic Steel Guitar
        };

        var stdTuning = MusicTheoryCatalog.Tunings[0];
        const long chordTicks = TicksPerQuarterNote * 2; // Half-note (2 beats) per chord placement
        long cursorTick = 0;

        foreach (var placement in allChords)
        {
            var shape = ChordCatalog.Resolve(placement.ShapeId, placement.Name);
            if (shape is not null)
            {
                var midis = MusicTheoryCatalog.GetChordMidiNotes(shape, stdTuning, Math.Clamp(capo, 0, 12));
                for (var i = 0; i < midis.Count; i++)
                {
                    var midi = (byte)Math.Clamp(midis[i], 24, 108);
                    var onTick = cursorTick + i * 16L;
                    var offTick = cursorTick + chordTicks - 20;
                    events.Add(new(onTick, 20, [(byte)(0x90 | ch), midi, 78]));
                    events.Add(new(Math.Max(onTick + 30, offTick), 10, [(byte)(0x80 | ch), midi, 0]));
                }
            }
            cursorTick += chordTicks;
        }

        return EncodeTrackChunk(events);
    }

    private static byte[] BuildPitchBend(byte channel, int value14Bit)
    {
        var clamped = Math.Clamp(value14Bit, 0, 16383);
        var lsb = (byte)(clamped & 0x7F);
        var msb = (byte)((clamped >> 7) & 0x7F);
        return [(byte)(0xE0 | channel), lsb, msb];
    }

    private static byte[] BuildMetaEvent(byte metaType, byte[] payload)
    {
        using var ms = new MemoryStream(payload.Length + 6);
        ms.WriteByte(0xFF);
        ms.WriteByte(metaType);
        WriteVlq(ms, payload.Length);
        ms.Write(payload, 0, payload.Length);
        return ms.ToArray();
    }

    private static byte[] EncodeTrackChunk(List<MidiEvent> events)
    {
        events.Sort((a, b) =>
        {
            var t = a.Tick.CompareTo(b.Tick);
            return t != 0 ? t : a.SortOrder.CompareTo(b.SortOrder);
        });

        using var body = new MemoryStream();
        long prevTick = 0;
        foreach (var ev in events)
        {
            var delta = Math.Max(0, ev.Tick - prevTick);
            WriteVlq(body, delta);
            body.Write(ev.Data, 0, ev.Data.Length);
            prevTick = ev.Tick;
        }

        // End of Track meta event
        WriteVlq(body, 0);
        body.Write([0xFF, 0x2F, 0x00]);

        var bodyBytes = body.ToArray();
        using var chunk = new MemoryStream(bodyBytes.Length + 8);
        chunk.Write("MTrk"u8);
        WriteBigEndianUInt32(chunk, (uint)bodyBytes.Length);
        chunk.Write(bodyBytes, 0, bodyBytes.Length);
        return chunk.ToArray();
    }

    private static byte[] AssembleSmf(List<byte[]> trackChunks)
    {
        using var ms = new MemoryStream();
        // Header Chunk: MThd
        ms.Write("MThd"u8);
        WriteBigEndianUInt32(ms, 6);
        WriteBigEndianUInt16(ms, 1); // Format 1 (multi-track)
        WriteBigEndianUInt16(ms, (ushort)trackChunks.Count);
        WriteBigEndianUInt16(ms, TicksPerQuarterNote);

        foreach (var trk in trackChunks)
            ms.Write(trk, 0, trk.Length);

        return ms.ToArray();
    }

    private static void WriteVlq(Stream stream, long value)
    {
        var v = Math.Max(0L, value);
        Span<byte> buf = stackalloc byte[5];
        var count = 0;
        buf[count++] = (byte)(v & 0x7F);
        v >>= 7;
        while (v > 0 && count < 5)
        {
            buf[count++] = (byte)((v & 0x7F) | 0x80);
            v >>= 7;
        }
        for (var i = count - 1; i >= 0; i--)
            stream.WriteByte(buf[i]);
    }

    private static void WriteBigEndianUInt16(Stream s, ushort val)
    {
        s.WriteByte((byte)((val >> 8) & 0xFF));
        s.WriteByte((byte)(val & 0xFF));
    }

    private static void WriteBigEndianUInt32(Stream s, uint val)
    {
        s.WriteByte((byte)((val >> 24) & 0xFF));
        s.WriteByte((byte)((val >> 16) & 0xFF));
        s.WriteByte((byte)((val >> 8) & 0xFF));
        s.WriteByte((byte)(val & 0xFF));
    }
}
