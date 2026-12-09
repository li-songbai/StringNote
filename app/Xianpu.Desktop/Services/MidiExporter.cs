using System.Globalization;
using System.IO;
using System.Text;
using NAudio.Midi;

namespace Xianpu.Desktop.Services;

/// <summary>
/// Standard MIDI File (SMF Format 1, 480 TPQN) exporter.
/// Exports TAB sections (with repeat/Volta expansion, strum stagger, accent velocities, GM guitar programs, and pitch-bend curves)
/// as well as full SongModel chord progressions ready to drag directly into any DAW.
/// </summary>
public static class MidiExporter
{
    private const ushort TicksPerQuarterNote = 480;

    private readonly record struct OrderedEvent(int SortOrder, MidiEvent Event);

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

        var tracks = new List<IList<MidiEvent>>
        {
            BuildConductorTrack(title, safeBpm, timeSig, section),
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

        var tracks = new List<IList<MidiEvent>>
        {
            BuildConductorTrack(title, safeBpm, firstTimeSig, song.TabSections.FirstOrDefault())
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

    private static IList<MidiEvent> BuildConductorTrack(string title, int bpm, string timeSignature, TabSection? section)
    {
        var events = new List<OrderedEvent>
        {
            new(0, TrackName(title))
        };

        // Set Tempo: microseconds per quarter note (3 bytes big-endian)
        var usPerQuarter = (int)Math.Round(60_000_000.0 / Math.Clamp(bpm, 30, 240));
        events.Add(new(1, new TempoEvent(usPerQuarter, 0)));

        if (section is null || !section.Bars.Any(bar => bar.TimeSignature is not null))
            events.Add(new(2, CreateMeterEvent(0, timeSignature)));
        else
        {
            var starts = new List<int>();
            var steps = TabPainter.BuildPlaybackSteps(section, MusicTheoryCatalog.Tunings[0], barStartSteps: starts);
            var barTicks = GetTicksPerBar(section);
            long tick = 0;
            var visit = 0;
            string? lastMeter = null;
            for (var i = 0; i < steps.Count; i++)
            {
                if (visit < starts.Count && i == starts[visit])
                {
                    var meter = TabPainter.GetBarTimeSignature(section, steps[i].BarIndex);
                    if (meter != lastMeter)
                        events.Add(new(2, CreateMeterEvent(tick, meter)));
                    lastMeter = meter;
                    visit++;
                }
                tick += GetStepTicks(section, steps[i], barTicks);
            }
        }
        return OrderTrack(events);
    }

    private static TimeSignatureEvent CreateMeterEvent(long tick, string timeSignature)
    {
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
        return new TimeSignatureEvent(tick, num, denPow, 24, 8);
    }

    private static IList<MidiEvent> BuildTabSectionTrack(
        TabSection section,
        int channel,
        int capo,
        GuitarToneKind tone,
        GuitarTuning tuning)
    {
        var ch = Math.Clamp(channel, 0, 15) + 1;
        var gmProgram = tone switch
        {
            GuitarToneKind.ClassicalNylon => (byte)24,    // GM 25: Acoustic Guitar (nylon)
            GuitarToneKind.ElectricClean => (byte)27,     // GM 28: Electric Guitar (clean)
            GuitarToneKind.ElectricOverdrive => (byte)29, // GM 30: Overdriven Guitar
            _ => (byte)25                                 // GM 26: Acoustic Guitar (steel)
        };

        var trackName = string.IsNullOrWhiteSpace(section.Title) ? "Guitar TAB" : section.Title.Trim();
        var events = new List<OrderedEvent>
        {
            new(0, TrackName(trackName)),
            new(1, new PatchChangeEvent(0, ch, gmProgram))
        };

        var barTicks = GetTicksPerBar(section);
        var steps = TabPainter.BuildPlaybackSteps(section, tuning, Math.Clamp(capo, 0, 12));
        long cursorTick = 0;

        foreach (var step in steps)
        {
            var stepTicks = GetStepTicks(section, step, barTicks);

            if (!step.IsRest && step.MidiNotes.Count > 0)
            {
                var vel = (byte)(step.IsAccent ? 112 : 86);
                var stagger = step.IsStrum ? 14L : 0L;
                var noteLen = Math.Max(1L, (long)Math.Round(stepTicks * 0.94));

                for (var i = 0; i < step.MidiNotes.Count; i++)
                {
                    var midi = (byte)Math.Clamp(step.MidiNotes[i], 24, 108);
                    var onTick = cursorTick + i * stagger;
                    var offTick = Math.Max(onTick + Math.Min(30, noteLen), cursorTick + noteLen);
                    events.Add(new(20, new NoteEvent(onTick, ch, MidiCommandCode.NoteOn, midi, vel)));
                    events.Add(new(10, new NoteEvent(offTick, ch, MidiCommandCode.NoteOff, midi, 0)));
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
                        events.Add(new(15, new PitchWheelChangeEvent(cursorTick, ch, peakBend)));
                    }
                    else
                    {
                        events.Add(new(15, new PitchWheelChangeEvent(cursorTick, ch, 8192)));
                        events.Add(new(15, new PitchWheelChangeEvent(cursorTick + noteLen / 6, ch, (8192 + peakBend) / 2)));
                        events.Add(new(15, new PitchWheelChangeEvent(cursorTick + noteLen / 3, ch, peakBend)));
                    }
                    if (isRelease)
                    {
                        events.Add(new(15, new PitchWheelChangeEvent(cursorTick + (noteLen * 2) / 3, ch, (8192 + peakBend) / 2)));
                        events.Add(new(15, new PitchWheelChangeEvent(cursorTick + (noteLen * 5) / 6, ch, 8192)));
                    }
                    events.Add(new(12, new PitchWheelChangeEvent(cursorTick + noteLen, ch, 8192)));
                }
            }

            cursorTick += stepTicks;
        }

        return OrderTrack(events);
    }

    private static double[] GetTicksPerBar(TabSection section) =>
        Enumerable.Range(0, section.Bars.Count + 1)
            .Select(index => TicksPerQuarterNote * TabPainter.GetQuarterBeatsPerBar(TabPainter.GetBarTimeSignature(section, index)))
            .ToArray();

    private static long GetStepTicks(TabSection section, TabPlaybackStep step, double[] barTicks)
    {
        var index = step.BarIndex >= 0 && step.BarIndex < section.Bars.Count ? step.BarIndex : section.Bars.Count;
        var cols = Math.Max(1, index < section.Bars.Count ? section.Bars[index].ColumnCount : section.ColumnsPerBar);
        return Math.Max(1L, (long)Math.Round(barTicks[index] * step.StepColumns / cols));
    }

    private static IList<MidiEvent>? BuildSongChordProgressionTrack(SongModel song, int channel, int capo)
    {
        var allChords = song.Lines
            .Where(l => !l.IsReferenceLine)
            .SelectMany(l => l.Chords)
            .Where(c => !string.IsNullOrWhiteSpace(c.Name))
            .ToList();

        if (allChords.Count == 0)
            return null;

        var ch = Math.Clamp(channel, 0, 15) + 1;
        var events = new List<OrderedEvent>
        {
            new(0, TrackName("Chords Accompaniment")),
            new(1, new PatchChangeEvent(0, ch, 25)) // GM Acoustic Steel Guitar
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
                    events.Add(new(20, new NoteEvent(onTick, ch, MidiCommandCode.NoteOn, midi, 78)));
                    events.Add(new(10, new NoteEvent(Math.Max(onTick + 30, offTick), ch, MidiCommandCode.NoteOff, midi, 0)));
                }
            }
            cursorTick += chordTicks;
        }

        return OrderTrack(events);
    }

    private static TextEvent TrackName(string name) =>
        new("", MetaEventType.SequenceTrackName, 0) { Data = Encoding.UTF8.GetBytes(name) };

    private static IList<MidiEvent> OrderTrack(List<OrderedEvent> events)
    {
        var track = events.OrderBy(entry => entry.Event.AbsoluteTime)
            .ThenBy(entry => entry.SortOrder)
            .Select(entry => entry.Event)
            .ToList();
        track.Add(new MetaEvent(MetaEventType.EndTrack, 0, track[^1].AbsoluteTime));
        return track;
    }

    private static byte[] AssembleSmf(List<IList<MidiEvent>> tracks)
    {
        var sequence = new MidiEventCollection(1, TicksPerQuarterNote);
        foreach (var track in tracks)
            sequence.AddTrack(track);

        using var output = new MemoryStream();
        MidiFile.Export(output, sequence);
        return output.ToArray();
    }
}
