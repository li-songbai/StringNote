using System.Text.RegularExpressions;

namespace Xianpu.Desktop;

public static class ChordCatalog
{
    private static readonly string[] CommonTemplate =
    [
        "C", "Dm", "Em", "F", "G", "Am",
        "G7", "Fmaj7", "Em7", "Dm7", "Am7", "Cadd9", "G/B", "Cmaj7"
    ];

    private static readonly List<ChordShape> Shapes = Build();
    private static readonly Dictionary<string, ChordShape> ById = Shapes.ToDictionary(x => x.Id, StringComparer.OrdinalIgnoreCase);
    private static readonly Dictionary<string, ChordShape> FirstByName = Shapes
        .GroupBy(x => x.Name, StringComparer.OrdinalIgnoreCase)
        .ToDictionary(
            x => x.Key,
            x => x.OrderBy(GetCuratedRank).First(),
            StringComparer.OrdinalIgnoreCase);

    private static int GetCuratedRank(ChordShape shape)
    {
        // Open chords always come first, followed by lowest-fret CAGED barre positions
        var typePenalty = string.Equals(shape.Type, "open", StringComparison.OrdinalIgnoreCase) ? 0 : 100;
        var aShapeTieBreaker = shape.Id.StartsWith("barre-A", StringComparison.OrdinalIgnoreCase) ? 1 : 0;
        return typePenalty + shape.BaseFret * 10 + aShapeTieBreaker;
    }

    private static string? FlipAccidental(string note) => note switch
    {
        "C#" => "Db",
        "Db" => "C#",
        "D#" => "Eb",
        "Eb" => "D#",
        "F#" => "Gb",
        "Gb" => "F#",
        "G#" => "Ab",
        "Ab" => "G#",
        "A#" => "Bb",
        "Bb" => "A#",
        _ => null
    };

    private static IEnumerable<string> GetBuiltInAliasNames(string normalized)
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { normalized };
        var variants = new List<string>();

        void AddIfNew(string candidate)
        {
            if (seen.Add(candidate))
                variants.Add(candidate);
        }

        // Handle m7b5 <-> m7-5 spelling alias
        if (normalized.Contains("m7b5", StringComparison.OrdinalIgnoreCase))
            AddIfNew(normalized.Replace("m7b5", "m7-5", StringComparison.OrdinalIgnoreCase));
        else if (normalized.Contains("m7-5", StringComparison.OrdinalIgnoreCase))
            AddIfNew(normalized.Replace("m7-5", "m7b5", StringComparison.OrdinalIgnoreCase));

        var match = Regex.Match(normalized, @"^([A-G][#b]?)(.*?)(?:/([A-G][#b]?))?$");
        if (match.Success)
        {
            var root = match.Groups[1].Value;
            var quality = match.Groups[2].Value;
            var bass = match.Groups[3].Success ? match.Groups[3].Value : "";
            var altRoot = FlipAccidental(root);
            var altBass = string.IsNullOrEmpty(bass) ? null : FlipAccidental(bass);

            var qualityForms = new List<string> { quality };
            if (quality.Contains("m7b5", StringComparison.OrdinalIgnoreCase))
                qualityForms.Add(quality.Replace("m7b5", "m7-5", StringComparison.OrdinalIgnoreCase));
            else if (quality.Contains("m7-5", StringComparison.OrdinalIgnoreCase))
                qualityForms.Add(quality.Replace("m7-5", "m7b5", StringComparison.OrdinalIgnoreCase));

            foreach (var qf in qualityForms)
            {
                if (altRoot is not null)
                    AddIfNew(string.IsNullOrEmpty(bass) ? $"{altRoot}{qf}" : $"{altRoot}{qf}/{bass}");
                if (altBass is not null)
                    AddIfNew($"{root}{qf}/{altBass}");
                if (altRoot is not null && altBass is not null)
                    AddIfNew($"{altRoot}{qf}/{altBass}");
            }
        }

        return variants;
    }

    private static ChordShape WithDisplayName(ChordShape shape, string displayName) =>
        string.Equals(shape.Name, displayName, StringComparison.Ordinal)
            ? shape
            : new ChordShape
            {
                Id = shape.Id,
                Name = displayName,
                Type = shape.Type,
                Frets = shape.Frets,
                Fingers = shape.Fingers,
                BaseFret = shape.BaseFret,
                Barre = shape.Barre,
                Label = shape.Label
            };

    private static bool TryGetBuiltInFirst(string normalized, out ChordShape shape)
    {
        if (FirstByName.TryGetValue(normalized, out var direct))
        {
            shape = direct;
            return true;
        }
        foreach (var alt in GetBuiltInAliasNames(normalized))
        {
            if (FirstByName.TryGetValue(alt, out var enharmonic))
            {
                shape = WithDisplayName(enharmonic, normalized);
                return true;
            }
        }
        shape = null!;
        return false;
    }

    private static readonly Lock CustomSync = new();
    private static readonly Dictionary<string, List<string>> CustomChordsByKey = new(StringComparer.OrdinalIgnoreCase);
    private static readonly Dictionary<string, ChordShape> CustomByName = new(StringComparer.OrdinalIgnoreCase);
    private static readonly Dictionary<string, ChordShape> CustomById = new(StringComparer.OrdinalIgnoreCase);

    public static IReadOnlyList<ChordShape> All => Shapes;

    public static ChordShape? Resolve(string? shapeId, string? chordName)
    {
        var normalized = NormalizeChordName(chordName);
        var byId = ByShapeId(shapeId);
        if (byId is not null)
            return string.IsNullOrWhiteSpace(normalized) ? byId : WithDisplayName(byId, normalized);
        return ByName(normalized);
    }

    public static ChordShape? ByShapeId(string? id)
    {
        if (string.IsNullOrWhiteSpace(id)) return null;
        lock (CustomSync)
        {
            if (CustomById.TryGetValue(id, out var custom)) return custom;
        }
        if (ById.TryGetValue(id, out var shape)) return shape;
        if (id.StartsWith("auto:", StringComparison.OrdinalIgnoreCase))
        {
            var lastColon = id.LastIndexOf(':');
            if (lastColon > 5)
            {
                var namePart = id[5..lastColon];
                if (int.TryParse(id[(lastColon + 1)..], out var idx) && idx >= 0)
                {
                    var derived = ChordVoicingEngine.DeriveCandidates(namePart);
                    if (idx < derived.Count) return derived[idx];
                }
            }
        }
        return null;
    }

    public static ChordShape? ByName(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return null;
        var normalized = NormalizeChordName(name);
        lock (CustomSync)
        {
            if (CustomByName.TryGetValue(normalized, out var custom)) return custom;
        }
        if (TryGetBuiltInFirst(normalized, out var shape)) return shape;
        return ChordVoicingEngine.DeriveCandidates(normalized, maxResults: 1).FirstOrDefault();
    }

    public static ChordShape? BuiltInByName(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return null;
        var normalized = NormalizeChordName(name);
        if (TryGetBuiltInFirst(normalized, out var shape)) return shape;
        return ChordVoicingEngine.DeriveCandidates(normalized, maxResults: 1).FirstOrDefault();
    }

    public static bool HasCuratedBuiltIn(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return false;
        var normalized = NormalizeChordName(name);
        return TryGetBuiltInFirst(normalized, out _);
    }

    public static bool HasCustomShape(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return false;
        var normalized = NormalizeChordName(name);
        lock (CustomSync)
            return CustomByName.ContainsKey(normalized);
    }

    public static IReadOnlyList<ChordShape> GetCandidates(string? name, int maxResults = 6)
    {
        if (string.IsNullOrWhiteSpace(name)) return [];
        var normalized = NormalizeChordName(name);
        if (string.IsNullOrWhiteSpace(normalized)) return [];

        var list = new List<ChordShape>();
        var seenFrets = new HashSet<string>(StringComparer.Ordinal);

        void TryAdd(ChordShape shape)
        {
            var fp = string.Join(',', shape.Frets.Select(f => f.HasValue ? f.Value.ToString() : "x"));
            if (seenFrets.Add(fp))
                list.Add(shape);
        }

        lock (CustomSync)
        {
            if (CustomByName.TryGetValue(normalized, out var custom))
                TryAdd(custom);
        }

        var aliasSet = new HashSet<string>(GetBuiltInAliasNames(normalized), StringComparer.OrdinalIgnoreCase) { normalized };
        var builtInMatches = Shapes
            .Where(s => aliasSet.Contains(s.Name))
            .OrderBy(GetCuratedRank);

        foreach (var builtIn in builtInMatches)
        {
            if (list.Count >= maxResults) break;
            TryAdd(WithDisplayName(builtIn, normalized));
        }

        foreach (var derived in ChordVoicingEngine.DeriveCandidates(normalized, maxResults))
        {
            if (list.Count >= maxResults) break;
            TryAdd(derived);
        }

        return list;
    }

    public static string NormalizeKeyBucket(string? key)
    {
        if (string.IsNullOrWhiteSpace(key)) return "C";
        var parsed = ChordTranspose.ReadKey(key);
        if (parsed is null) return key.Trim();
        var cleaned = Regex.Replace(key.Trim().Replace('♯', '#').Replace('♭', 'b'), @"(大调|小调|调)$", "", RegexOptions.CultureInvariant).Trim();
        var match = Regex.Match(cleaned, @"^([A-Ga-g])([#b]?)(m?)$");
        if (!match.Success) return key.Trim();
        return char.ToUpperInvariant(match.Groups[1].Value[0]) + match.Groups[2].Value + match.Groups[3].Value;
    }

    public static void LoadCustomData(
        IDictionary<string, List<string>>? chordsByKey,
        IEnumerable<CustomChordDefinition>? customShapes)
    {
        lock (CustomSync)
        {
            CustomChordsByKey.Clear();
            if (chordsByKey is not null)
            {
                foreach (var (rawKey, list) in chordsByKey)
                {
                    if (list is null) continue;
                    var bucket = NormalizeKeyBucket(rawKey);
                    if (!CustomChordsByKey.TryGetValue(bucket, out var target))
                    {
                        target = [];
                        CustomChordsByKey[bucket] = target;
                    }
                    foreach (var item in list)
                    {
                        var normalized = NormalizeChordName(item);
                        if (!string.IsNullOrWhiteSpace(normalized) &&
                            !target.Contains(normalized, StringComparer.OrdinalIgnoreCase))
                        {
                            target.Add(normalized);
                        }
                    }
                }
            }

            CustomByName.Clear();
            CustomById.Clear();
            if (customShapes is not null)
            {
                foreach (var def in customShapes)
                {
                    var normalized = NormalizeChordName(def.Name);
                    if (string.IsNullOrWhiteSpace(normalized)) continue;
                    var frets = new int?[6];
                    var fingers = new int[6];
                    for (var i = 0; i < 6; i++)
                    {
                        frets[i] = def.Frets is not null && i < def.Frets.Length ? def.Frets[i] : null;
                        fingers[i] = def.Fingers is not null && i < def.Fingers.Length ? Math.Clamp(def.Fingers[i], 0, 4) : 0;
                    }
                    var id = $"custom-{normalized}";
                    var shape = new ChordShape
                    {
                        Id = id,
                        Name = normalized,
                        Type = "custom",
                        Frets = frets,
                        Fingers = fingers,
                        BaseFret = Math.Clamp(def.BaseFret <= 0 ? 1 : def.BaseFret, 1, 15),
                        Barre = ChordVoicingEngine.InferBarre(frets, fingers),
                        Label = string.IsNullOrWhiteSpace(def.Label) ? "自定义和弦" : def.Label.Trim()
                    };
                    CustomByName[normalized] = shape;
                    CustomById[id] = shape;
                }
            }
        }
    }

    public static string NormalizeChordName(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "";
        var trimmed = raw.Trim().Replace('♯', '#').Replace('♭', 'b').Replace('m', 'm');
        var match = Regex.Match(trimmed, @"^([A-Ga-g])([#b]?)(.*?)(?:/([A-Ga-g])([#b]?))?$");
        if (!match.Success) return trimmed;

        var root = char.ToUpperInvariant(match.Groups[1].Value[0]) + NormalizeAccidental(match.Groups[2].Value);
        var quality = NormalizeQuality(match.Groups[3].Value.Trim());
        if (!match.Groups[4].Success || string.IsNullOrEmpty(match.Groups[4].Value))
            return root + quality;

        var bass = char.ToUpperInvariant(match.Groups[4].Value[0]) + NormalizeAccidental(match.Groups[5].Value);
        return $"{root}{quality}/{bass}";
    }

    private static string NormalizeAccidental(string value)
    {
        if (string.IsNullOrEmpty(value)) return "";
        return value[0] is '#' ? "#" : "b";
    }

    private static string NormalizeQuality(string quality)
    {
        if (string.IsNullOrEmpty(quality)) return "";
        quality = Regex.Replace(quality, @"^maj", "maj", RegexOptions.IgnoreCase);
        quality = Regex.Replace(quality, @"^min", "m", RegexOptions.IgnoreCase);
        quality = Regex.Replace(quality, @"^sus", "sus", RegexOptions.IgnoreCase);
        quality = Regex.Replace(quality, @"^add", "add", RegexOptions.IgnoreCase);
        quality = Regex.Replace(quality, @"^dim", "dim", RegexOptions.IgnoreCase);
        quality = Regex.Replace(quality, @"^aug", "aug", RegexOptions.IgnoreCase);
        if (quality.Equals("M", StringComparison.Ordinal))
            return "";
        if (Regex.IsMatch(quality, @"^M(7|9|11|13)"))
            quality = "maj" + quality[1..];
        return quality;
    }

    public static bool IsCustomChordInKey(string? key, string chordName)
    {
        var bucket = NormalizeKeyBucket(key);
        var normalized = NormalizeChordName(chordName);
        lock (CustomSync)
        {
            return CustomChordsByKey.TryGetValue(bucket, out var list) &&
                   list.Contains(normalized, StringComparer.OrdinalIgnoreCase);
        }
    }

    public static IReadOnlyList<string> GetCommonChordsForKey(string? key)
    {
        var parsed = ChordTranspose.ReadKey(key);
        var result = new List<string>(CommonTemplate.Length + 4);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        if (parsed is null)
        {
            foreach (var item in CommonTemplate)
            {
                if (seen.Add(item))
                    result.Add(item);
            }
        }
        else
        {
            var shift = parsed.Value.Minor ? (parsed.Value.Pitch + 3) % 12 : parsed.Value.Pitch;
            var flats = ChordTranspose.PreferFlats(key);
            foreach (var item in CommonTemplate)
            {
                var shifted = ChordTranspose.Shift(item, shift, flats) ?? item;
                var normalized = NormalizeChordName(shifted);
                if (seen.Add(normalized))
                    result.Add(normalized);
            }
        }

        var bucket = NormalizeKeyBucket(key);
        List<string>? customSnapshot = null;
        lock (CustomSync)
        {
            if (CustomChordsByKey.TryGetValue(bucket, out var customList))
                customSnapshot = [.. customList];
        }
        if (customSnapshot is not null)
        {
            foreach (var customChord in customSnapshot)
            {
                var normalized = NormalizeChordName(customChord);
                if (!string.IsNullOrWhiteSpace(normalized) && seen.Add(normalized))
                    result.Add(normalized);
            }
        }

        return result;
    }

    private static List<ChordShape> Build()
    {
        var shapes = new List<ChordShape>();
        void Add(string id, string name, string type, int?[] frets, int[] fingers, int baseFret = 1, BarreShape? barre = null, string label = "开放") =>
            shapes.Add(new ChordShape { Id = id, Name = name, Type = type, Frets = frets, Fingers = fingers, BaseFret = baseFret, Barre = barre, Label = label });

        Add("C", "C", "open", [null, 3, 2, 0, 1, 0], [0, 3, 2, 0, 1, 0]);
        Add("D", "D", "open", [null, null, 0, 2, 3, 2], [0, 0, 0, 1, 3, 2]);
        Add("E", "E", "open", [0, 2, 2, 1, 0, 0], [0, 2, 3, 1, 0, 0]);
        Add("F", "F", "barre", [1, 3, 3, 2, 1, 1], [1, 3, 4, 2, 1, 1], 1, new(1, 0, 5), "E 形横按");
        Add("G", "G", "open", [3, 2, 0, 0, 0, 3], [2, 1, 0, 0, 0, 3]);
        Add("A", "A", "open", [null, 0, 2, 2, 2, 0], [0, 0, 1, 2, 3, 0]);
        Add("Am", "Am", "open", [null, 0, 2, 2, 1, 0], [0, 0, 2, 3, 1, 0]);
        Add("Dm", "Dm", "open", [null, null, 0, 2, 3, 1], [0, 0, 0, 2, 3, 1]);
        Add("Em", "Em", "open", [0, 2, 2, 0, 0, 0], [0, 2, 3, 0, 0, 0]);
        Add("A7", "A7", "open", [null, 0, 2, 0, 2, 0], [0, 0, 2, 0, 3, 0]);
        Add("B7", "B7", "open", [null, 2, 1, 2, 0, 2], [0, 2, 1, 3, 0, 4]);
        Add("D7", "D7", "open", [null, null, 0, 2, 1, 2], [0, 0, 0, 2, 1, 3]);
        Add("E7", "E7", "open", [0, 2, 0, 1, 0, 0], [0, 2, 0, 1, 0, 0]);
        Add("G7", "G7", "open", [3, 2, 0, 0, 0, 1], [3, 2, 0, 0, 0, 1]);
        Add("C7", "C7", "open", [null, 3, 2, 3, 1, 0], [0, 3, 2, 4, 1, 0]);
        Add("Am7", "Am7", "open", [null, 0, 2, 0, 1, 0], [0, 0, 2, 0, 1, 0]);
        Add("Dm7", "Dm7", "open", [null, null, 0, 2, 1, 1], [0, 0, 0, 2, 1, 1], 1, new(1, 4, 5));
        Add("Em7", "Em7", "open", [0, 2, 2, 0, 3, 0], [0, 2, 3, 0, 4, 0]);
        Add("Bm7", "Bm7", "barre", [null, 2, 4, 2, 3, 2], [0, 1, 3, 1, 2, 1], 2, new(2, 1, 5), "Am7 形横按");
        Add("C#m7", "C#m7", "barre", [null, 4, 6, 4, 5, 4], [0, 1, 3, 1, 2, 1], 4, new(4, 1, 5), "Am7 形横按");
        Add("Cm7", "Cm7", "barre", [null, 3, 5, 3, 4, 3], [0, 1, 3, 1, 2, 1], 3, new(3, 1, 5), "Am7 形横按");
        Add("F#m7", "F#m7", "barre", [2, 4, 2, 2, 2, 2], [1, 3, 1, 1, 1, 1], 2, new(2, 0, 5), "Em7 形横按");
        Add("G#m7", "G#m7", "barre", [4, 6, 4, 4, 4, 4], [1, 3, 1, 1, 1, 1], 4, new(4, 0, 5), "Em7 形横按");
        Add("Gm7", "Gm7", "barre", [3, 5, 3, 3, 3, 3], [1, 3, 1, 1, 1, 1], 3, new(3, 0, 5), "Em7 形横按");
        Add("Fm7", "Fm7", "barre", [1, 3, 1, 1, 1, 1], [1, 3, 1, 1, 1, 1], 1, new(1, 0, 5), "Em7 形横按");
        Add("F#7", "F#7", "barre", [2, 4, 2, 3, 2, 2], [1, 3, 1, 2, 1, 1], 2, new(2, 0, 5), "E7 形横按");
        Add("F7", "F7", "barre", [1, 3, 1, 2, 1, 1], [1, 3, 1, 2, 1, 1], 1, new(1, 0, 5), "E7 形横按");
        Add("C#7", "C#7", "barre", [null, 4, 6, 4, 6, 4], [0, 1, 3, 1, 4, 1], 4, new(4, 1, 5), "A7 形横按");
        Add("Cmaj7", "Cmaj7", "open", [null, 3, 2, 0, 0, 0], [0, 3, 2, 0, 0, 0]);
        Add("Fmaj7", "Fmaj7", "open", [null, null, 3, 2, 1, 0], [0, 0, 3, 2, 1, 0]);
        Add("Gmaj7", "Gmaj7", "open", [3, 2, 0, 0, 0, 2], [2, 1, 0, 0, 0, 3]);
        Add("Dmaj7", "Dmaj7", "open", [null, null, 0, 2, 2, 2], [0, 0, 0, 1, 2, 3]);
        Add("Emaj7", "Emaj7", "open", [0, 2, 1, 1, 0, 0], [0, 3, 1, 2, 0, 0]);
        Add("Amaj7", "Amaj7", "open", [null, 0, 2, 1, 2, 0], [0, 0, 2, 1, 3, 0]);
        Add("E9", "E9", "open", [0, 2, 0, 1, 0, 2], [0, 2, 0, 1, 0, 3]);
        Add("E6", "E6", "open", [0, 2, 2, 1, 2, 0], [0, 2, 3, 1, 4, 0]);
        Add("A6", "A6", "open", [null, 0, 2, 2, 2, 2], [0, 0, 1, 1, 1, 1], 1, new(2, 2, 5));
        Add("D6", "D6", "open", [null, null, 0, 2, 0, 2], [0, 0, 0, 1, 0, 2]);
        Add("B/D#", "B/D#", "barre", [null, 6, 4, 4, 4, null], [0, 3, 1, 1, 1, 0], 4, new(4, 2, 4), "转位和弦");
        Add("Cadd9", "Cadd9", "open", [null, 3, 2, 0, 3, 0], [0, 2, 1, 0, 3, 0]);
        Add("Fadd9", "Fadd9", "open", [null, null, 3, 2, 1, 3], [0, 0, 3, 2, 1, 4]);
        Add("G/B", "G/B", "open", [null, 2, 0, 0, 3, 3], [0, 1, 0, 0, 3, 4], 1, null, "转位和弦");
        Add("D/F#", "D/F#", "open", [2, 0, 0, 2, 3, 2], [1, 0, 0, 2, 4, 3], 1, null, "转位和弦");
        Add("C/E", "C/E", "open", [0, 3, 2, 0, 1, 0], [0, 3, 2, 0, 1, 0], 1, null, "转位和弦");
        Add("C/G", "C/G", "open", [3, 3, 2, 0, 1, 0], [3, 4, 2, 0, 1, 0], 1, null, "转位和弦");
        Add("Am/G", "Am/G", "open", [3, 0, 2, 2, 1, 0], [3, 0, 2, 4, 1, 0], 1, null, "转位和弦");
        Add("F#m7-5", "F#m7-5", "open", [2, null, 2, 2, 1, 0], [2, 0, 3, 4, 1, 0], 1, null, "半减七");
        Add("Bm7-5", "Bm7-5", "open", [null, 2, 3, 2, 3, null], [0, 1, 3, 2, 4, 0], 1, null, "半减七");
        Add("Asus2", "Asus2", "open", [null, 0, 2, 2, 0, 0], [0, 0, 1, 2, 0, 0]);
        Add("Asus4", "Asus4", "open", [null, 0, 2, 2, 3, 0], [0, 0, 1, 2, 3, 0]);
        Add("Dsus2", "Dsus2", "open", [null, null, 0, 2, 3, 0], [0, 0, 0, 1, 3, 0]);
        Add("Dsus4", "Dsus4", "open", [null, null, 0, 2, 3, 3], [0, 0, 0, 1, 3, 4]);
        Add("Esus4", "Esus4", "open", [0, 2, 2, 2, 0, 0], [0, 1, 2, 3, 0, 0]);
        Add("Gsus4", "Gsus4", "open", [3, 3, 0, 0, 1, 3], [2, 3, 0, 0, 1, 4]);
        Add("Fsus2", "Fsus2", "open", [null, null, 3, 0, 1, 1], [0, 0, 3, 0, 1, 1], 1, new(1, 4, 5));
        Add("Csus2", "Csus2", "open", [null, 3, 0, 0, 1, 3], [0, 2, 0, 0, 1, 4]);
        Add("Csus4", "Csus4", "open", [null, 3, 3, 0, 1, 1], [0, 3, 4, 0, 1, 1], 1, new(1, 4, 5));
        Add("C9", "C9", "open", [null, 3, 2, 3, 3, 3], [0, 2, 1, 3, 3, 3], 1, null, "经典把位");
        Add("Am7sus4", "Am7sus4", "open", [null, 0, 2, 0, 3, 0], [0, 0, 1, 0, 3, 0]);
        Add("Gadd9", "Gadd9", "open", [3, 2, 0, 2, 0, 3], [2, 1, 0, 3, 0, 4]);
        Add("G6", "G6", "open", [3, 2, 0, 0, 0, 0], [2, 1, 0, 0, 0, 0]);
        Add("C6", "C6", "open", [null, 3, 2, 2, 1, 0], [0, 4, 2, 3, 1, 0]);
        Add("Em9", "Em9", "open", [0, 2, 0, 0, 0, 2], [0, 1, 0, 0, 0, 2]);
        Add("Emadd9", "Emadd9", "open", [0, 2, 4, 0, 0, 0], [0, 1, 3, 0, 0, 0]);
        Add("Eadd9", "Eadd9", "open", [0, 2, 4, 1, 0, 0], [0, 2, 4, 1, 0, 0]);
        Add("Aadd9", "Aadd9", "open", [null, 0, 2, 4, 2, 0], [0, 0, 1, 4, 2, 0]);
        Add("Em/D", "Em/D", "open", [null, null, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], 1, null, "转位和弦");
        Add("Em/B", "Em/B", "open", [null, 2, 2, 0, 0, 0], [0, 2, 3, 0, 0, 0], 1, null, "转位和弦");
        Add("G/F#", "G/F#", "open", [2, null, 0, 0, 0, 3], [1, 0, 0, 0, 0, 3], 1, null, "转位和弦");
        Add("Am/E", "Am/E", "open", [0, 0, 2, 2, 1, 0], [0, 0, 2, 3, 1, 0], 1, null, "转位和弦");
        Add("Am7/G", "Am7/G", "open", [3, 0, 2, 0, 1, 0], [3, 0, 2, 0, 1, 0], 1, null, "转位和弦");
        Add("C/B", "C/B", "open", [null, 2, 2, 0, 1, 0], [0, 2, 3, 0, 1, 0], 1, null, "转位和弦");
        Add("F/C", "F/C", "open", [null, 3, 3, 2, 1, 1], [0, 3, 4, 2, 1, 1], 1, new(1, 4, 5), "转位和弦");
        Add("F/G", "F/G", "open", [3, null, 3, 2, 1, 1], [3, 0, 4, 2, 1, 1], 1, new(1, 4, 5), "转位和弦");
        Add("Dm/C", "Dm/C", "open", [null, 3, 0, 2, 3, 1], [0, 3, 0, 2, 4, 1], 1, null, "转位和弦");
        Add("Dm7/G", "Dm7/G", "open", [3, null, 0, 2, 1, 1], [3, 0, 0, 2, 1, 1], 1, new(1, 4, 5), "转位和弦");
        Add("Fmaj7/G", "Fmaj7/G", "open", [3, null, 3, 2, 1, 0], [3, 0, 4, 2, 1, 0], 1, null, "转位和弦");
        Add("D/A", "D/A", "open", [null, 0, 0, 2, 3, 2], [0, 0, 0, 1, 3, 2], 1, null, "转位和弦");

        var roots = new[] { "C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B" };
        var eRootIndex = Array.IndexOf(roots, "E");
        var eShapeRoots = new HashSet<string>(["F", "F#", "G", "Ab", "Bb", "B", "C", "C#", "D", "Eb"], StringComparer.OrdinalIgnoreCase);
        for (var fret = 1; fret <= 11; fret++)
        {
            var root = roots[(eRootIndex + fret) % 12];
            if (!eShapeRoots.Contains(root)) continue;
            if (root != "F")
                Add($"barre-E-{root}", root, "barre", [fret, fret + 2, fret + 2, fret + 1, fret, fret], [1, 3, 4, 2, 1, 1], fret, new(fret, 0, 5), "E 形横按");
            Add($"barre-Em-{root}", root + "m", "barre", [fret, fret + 2, fret + 2, fret, fret, fret], [1, 3, 4, 1, 1, 1], fret, new(fret, 0, 5), "Em 形横按");
        }

        var aRootIndex = Array.IndexOf(roots, "A");
        var aShapeRoots = new HashSet<string>(["Bb", "B", "C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab"], StringComparer.OrdinalIgnoreCase);
        for (var fret = 1; fret <= 11; fret++)
        {
            var root = roots[(aRootIndex + fret) % 12];
            if (!aShapeRoots.Contains(root)) continue;
            Add($"barre-A-{root}", root, "barre", [null, fret, fret + 2, fret + 2, fret + 2, fret], [0, 1, 3, 3, 3, 1], fret, new(fret, 1, 5), "A 形横按");
            Add($"barre-Am-{root}", root + "m", "barre", [null, fret, fret + 2, fret + 2, fret + 1, fret], [0, 1, 3, 4, 2, 1], fret, new(fret, 1, 5), "Am 形横按");
        }
        return shapes;
    }
}
