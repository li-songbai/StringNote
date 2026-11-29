namespace Xianpu.Desktop;

public enum GrooveCategory
{
    Fingerstyle,
    Strumming,
    GrooveAndBossa
}

public enum GrooveActionKind
{
    Bass,               // Thumb lowest root/bass string of the chord
    AltBass,            // Thumb alternate bass string (next higher bass string)
    Treble3,            // Index finger: 3G string
    Treble2,            // Middle finger: 2B string
    Treble1,            // Ring finger: 1e string
    PinchBassAnd1,      // Thumb + 1e simultaneous pinch
    PinchBassAnd12,     // Thumb + (1e + 2B) simultaneous pinch
    PinchBassAnd123,    // Full 4-finger claw (Thumb + 3G + 2B + 1e) — Bossa / Neo-Soul / Ballad block
    Pluck12,            // Simultaneous 1e + 2B double stop
    Pluck123,           // Simultaneous 1e + 2B + 3G chordal grab
    StrumDown,          // Full chord downstroke arrow ↓
    StrumUp,            // Treble-focused upstroke arrow ↑
    StrumArp,           // Rolled arpeggio downstroke 琶音
    Slap,               // Right-hand thumb/palm percussive slap ✕
    MuteChop,           // Left/right hand muted chop
    PalmMuteBass,       // Palm-muted bass/power-chord chug (P.M.)
    Rest                // Explicit rhythmic rest
}

public sealed record GrooveEventSpec(
    int Column,
    GrooveActionKind Action,
    TabDuration Duration,
    bool Accent = false,
    bool LetRing = false,
    bool PalmMute = false);

public sealed record GroovePatternPreset(
    string Id,
    string Name,
    GrooveCategory Category,
    string CategoryBadge,
    string TimeSignature,
    int ColumnsPerBar,
    int SuggestedBpm,
    string FormulaBadge,
    string CoachingTip,
    IReadOnlyList<GrooveEventSpec> Events);

public static class GroovePatternCatalog
{
    public static readonly IReadOnlyList<GroovePatternPreset> Presets =
    [
        // ─── 1. 分解指弹 (Fingerstyle · 6 Presets) ────────────────────────────
        new(
            Id: "fs_53231323",
            Name: "经典民谣分解 (T-3-2-3-1-3-2-3)",
            Category: GrooveCategory.Fingerstyle,
            CategoryBadge: "分解指弹",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 76,
            FormulaBadge: "T · 3 · 2 · 3 · 1 · 3 · 2 · 3",
            CoachingTip: "华语民谣第一黄金指法（俗称 53231323）：拇指 T 自动跟随和弦切换 6/5/4 弦根音，全程保持 Let Ring 延音不断。",
            Events:
            [
                new(0, GrooveActionKind.Bass, TabDuration.Eighth, Accent: true, LetRing: true),
                new(1, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(2, GrooveActionKind.Treble2, TabDuration.Eighth, LetRing: true),
                new(3, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(4, GrooveActionKind.Treble1, TabDuration.Eighth, Accent: true, LetRing: true),
                new(5, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(6, GrooveActionKind.Treble2, TabDuration.Eighth, LetRing: true),
                new(7, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true)
            ]),

        new(
            Id: "fs_pinch_ballad",
            Name: "拍头双音捏弦叙事分解",
            Category: GrooveCategory.Fingerstyle,
            CategoryBadge: "分解指弹",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 72,
            FormulaBadge: "(T+1) · 3 · 2 · 3 · 1 · 3 · 2 · 3",
            CoachingTip: "第一拍用拇指与无名指同时捏响根音与 1 弦高音，瞬间点亮主歌开场旋律轮廓。",
            Events:
            [
                new(0, GrooveActionKind.PinchBassAnd1, TabDuration.Eighth, Accent: true, LetRing: true),
                new(1, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(2, GrooveActionKind.Treble2, TabDuration.Eighth, LetRing: true),
                new(3, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(4, GrooveActionKind.Treble1, TabDuration.Eighth, LetRing: true),
                new(5, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(6, GrooveActionKind.Treble2, TabDuration.Eighth, LetRing: true),
                new(7, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true)
            ]),

        new(
            Id: "fs_pop_grab",
            Name: "现代流行双音抓弦分解",
            Category: GrooveCategory.Fingerstyle,
            CategoryBadge: "分解指弹",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 82,
            FormulaBadge: "T · 3 · (1+2) · 3 · T · 3 · (1+2) · 3",
            CoachingTip: "第 2、4 拍用中指+无名指同时齐抓 1、2 弦双音，比传统单音分解更具律动推进感。",
            Events:
            [
                new(0, GrooveActionKind.Bass, TabDuration.Eighth, Accent: true, LetRing: true),
                new(1, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(2, GrooveActionKind.Pluck12, TabDuration.Eighth, Accent: true, LetRing: true),
                new(3, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(4, GrooveActionKind.AltBass, TabDuration.Eighth, LetRing: true),
                new(5, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(6, GrooveActionKind.Pluck12, TabDuration.Eighth, Accent: true, LetRing: true),
                new(7, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true)
            ]),

        new(
            Id: "fs_travis",
            Name: "美式指弹交替低音 (Travis Picking)",
            Category: GrooveCategory.Fingerstyle,
            CategoryBadge: "分解指弹",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 88,
            FormulaBadge: "T · 2 · B2 · 3 · T · 1 · B2 · 3",
            CoachingTip: "《Dust in the Wind》灵魂指法：拇指稳如钟摆在主根音 (T) 与交替低音弦 (B2) 之间切换，上方织入高音旋律。",
            Events:
            [
                new(0, GrooveActionKind.Bass, TabDuration.Eighth, Accent: true, LetRing: true),
                new(1, GrooveActionKind.Treble2, TabDuration.Eighth, LetRing: true),
                new(2, GrooveActionKind.AltBass, TabDuration.Eighth, LetRing: true),
                new(3, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(4, GrooveActionKind.Bass, TabDuration.Eighth, LetRing: true),
                new(5, GrooveActionKind.Treble1, TabDuration.Eighth, Accent: true, LetRing: true),
                new(6, GrooveActionKind.AltBass, TabDuration.Eighth, LetRing: true),
                new(7, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true)
            ]),

        new(
            Id: "fs_waltz_34",
            Name: "三拍子华尔兹分解 (3/4)",
            Category: GrooveCategory.Fingerstyle,
            CategoryBadge: "分解指弹",
            TimeSignature: "3/4",
            ColumnsPerBar: 6,
            SuggestedBpm: 92,
            FormulaBadge: "T · 3 · (1+2) · 3 · (1+2) · 3",
            CoachingTip: "『强 - 弱 - 弱』三拍子圆舞曲呼吸感，第一拍沉稳拨响根音，二三拍轻巧托起高音双弦。",
            Events:
            [
                new(0, GrooveActionKind.Bass, TabDuration.Eighth, Accent: true, LetRing: true),
                new(1, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(2, GrooveActionKind.Pluck12, TabDuration.Eighth, LetRing: true),
                new(3, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(4, GrooveActionKind.Pluck12, TabDuration.Eighth, LetRing: true),
                new(5, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true)
            ]),

        new(
            Id: "fs_slow_68",
            Name: "六八拍摇摆抒情分解 (6/8)",
            Category: GrooveCategory.Fingerstyle,
            CategoryBadge: "分解指弹",
            TimeSignature: "6/8",
            ColumnsPerBar: 6,
            SuggestedBpm: 78,
            FormulaBadge: "T · 3 · 2 · 1 · 2 · 3",
            CoachingTip: "《Nothing Else Matters》与经典慢摇滚灵魂 6/8 拍：第 1 列与第 4 列构成『强 — 次强』两大拍浪潮。",
            Events:
            [
                new(0, GrooveActionKind.Bass, TabDuration.Eighth, Accent: true, LetRing: true),
                new(1, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(2, GrooveActionKind.Treble2, TabDuration.Eighth, LetRing: true),
                new(3, GrooveActionKind.Treble1, TabDuration.Eighth, Accent: true, LetRing: true),
                new(4, GrooveActionKind.Treble2, TabDuration.Eighth, LetRing: true),
                new(5, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true)
            ]),

        // ─── 2. 扫弦律动 (Strumming · 6 Presets) ──────────────────────────────
        new(
            Id: "st_campfire",
            Name: "民谣万能切分扫弦 (↓  ↓↑  ↑↓↑)",
            Category: GrooveCategory.Strumming,
            CategoryBadge: "扫弦律动",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 96,
            FormulaBadge: "↓ · — · ↓ · ↑ · — · ↑ · ↓ · ↑",
            CoachingTip: "全宇宙覆盖率最高的吉他扫弦型！秘诀在于第 3 拍正拍右手『空挥不下落』，让第 2 拍反拍的 ↑ 自然延音过去。",
            Events:
            [
                new(0, GrooveActionKind.StrumDown, TabDuration.Quarter, Accent: true),
                new(2, GrooveActionKind.StrumDown, TabDuration.Eighth),
                new(3, GrooveActionKind.StrumUp, TabDuration.Quarter), // sustains across col 4 (beat 3 downbeat)!
                new(5, GrooveActionKind.StrumUp, TabDuration.Eighth),
                new(6, GrooveActionKind.StrumDown, TabDuration.Eighth, Accent: true),
                new(7, GrooveActionKind.StrumUp, TabDuration.Eighth)
            ]),

        new(
            Id: "st_pop_drive",
            Name: "副歌推进饱满扫弦 (↓ ↓ ↑↓ ↑)",
            Category: GrooveCategory.Strumming,
            CategoryBadge: "扫弦律动",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 104,
            FormulaBadge: "↓ · — · ↓ · ↑ · ↓ · ↑ · ↓ · ↑",
            CoachingTip: "适合副歌情绪推高：第 2、4 拍加重重音（>），手腕像甩水珠一样松弛摆动。",
            Events:
            [
                new(0, GrooveActionKind.StrumDown, TabDuration.Quarter, Accent: true),
                new(2, GrooveActionKind.StrumDown, TabDuration.Eighth, Accent: true),
                new(3, GrooveActionKind.StrumUp, TabDuration.Eighth),
                new(4, GrooveActionKind.StrumDown, TabDuration.Eighth),
                new(5, GrooveActionKind.StrumUp, TabDuration.Eighth),
                new(6, GrooveActionKind.StrumDown, TabDuration.Eighth, Accent: true),
                new(7, GrooveActionKind.StrumUp, TabDuration.Eighth)
            ]),

        new(
            Id: "st_slap_groove",
            Name: "木吉他打板切音扫弦 (↓  ✕↑  ↑✕↑)",
            Category: GrooveCategory.Strumming,
            CategoryBadge: "扫弦律动",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 94,
            FormulaBadge: "↓ · — · ✕ · ↑ · — · ↑ · ✕ · ↑",
            CoachingTip: "在第 2、4 拍正拍用大鱼际/拇指侧击弦打板（✕ 模拟军鼓 Snare），单把木吉他直接自带架子鼓律动！",
            Events:
            [
                new(0, GrooveActionKind.StrumDown, TabDuration.Quarter, Accent: true),
                new(2, GrooveActionKind.Slap, TabDuration.Eighth, Accent: true),
                new(3, GrooveActionKind.StrumUp, TabDuration.Quarter),
                new(5, GrooveActionKind.StrumUp, TabDuration.Eighth),
                new(6, GrooveActionKind.Slap, TabDuration.Eighth, Accent: true),
                new(7, GrooveActionKind.StrumUp, TabDuration.Eighth)
            ]),

        new(
            Id: "st_palm_mute",
            Name: "右手闷音驱动律动 (Palm Mute 8ths)",
            Category: GrooveCategory.Strumming,
            CategoryBadge: "扫弦律动",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 112,
            FormulaBadge: "PM · PM · >↓ · PM · PM · PM · >↓ · ↑",
            CoachingTip: "流行摇滚主歌神器（Ed Sheeran / 周杰伦 / 朋克风）：右手小鱼际轻贴琴桥做 P.M. 颗粒闷音，在 2、4 拍瞬间抬手放开扫响！",
            Events:
            [
                new(0, GrooveActionKind.PalmMuteBass, TabDuration.Eighth, PalmMute: true),
                new(1, GrooveActionKind.PalmMuteBass, TabDuration.Eighth, PalmMute: true),
                new(2, GrooveActionKind.StrumDown, TabDuration.Eighth, Accent: true),
                new(3, GrooveActionKind.PalmMuteBass, TabDuration.Eighth, PalmMute: true),
                new(4, GrooveActionKind.PalmMuteBass, TabDuration.Eighth, PalmMute: true),
                new(5, GrooveActionKind.PalmMuteBass, TabDuration.Eighth, PalmMute: true),
                new(6, GrooveActionKind.StrumDown, TabDuration.Eighth, Accent: true),
                new(7, GrooveActionKind.StrumUp, TabDuration.Eighth)
            ]),

        new(
            Id: "st_funk_16th",
            Name: "放克十六分制音扫弦 (Funk 16ths)",
            Category: GrooveCategory.Strumming,
            CategoryBadge: "扫弦律动",
            TimeSignature: "4/4",
            ColumnsPerBar: 16,
            SuggestedBpm: 92,
            FormulaBadge: "↓ · ✕ · ↑ · ✕ · ✕ · ↑ · ↓ · ↑ ...",
            CoachingTip: "右手全程保持 16 分音符恒定上下摆动，左手按压与松浮交替制造干脆利落的制音切分。",
            Events:
            [
                new(0, GrooveActionKind.StrumDown, TabDuration.Sixteenth, Accent: true),
                new(1, GrooveActionKind.MuteChop, TabDuration.Sixteenth),
                new(2, GrooveActionKind.StrumUp, TabDuration.Sixteenth),
                new(3, GrooveActionKind.MuteChop, TabDuration.Sixteenth),
                new(4, GrooveActionKind.Slap, TabDuration.Sixteenth, Accent: true),
                new(5, GrooveActionKind.StrumUp, TabDuration.Sixteenth),
                new(6, GrooveActionKind.StrumDown, TabDuration.Sixteenth),
                new(7, GrooveActionKind.StrumUp, TabDuration.Sixteenth),
                new(8, GrooveActionKind.MuteChop, TabDuration.Sixteenth),
                new(9, GrooveActionKind.StrumUp, TabDuration.Sixteenth, Accent: true),
                new(10, GrooveActionKind.StrumDown, TabDuration.Sixteenth),
                new(11, GrooveActionKind.MuteChop, TabDuration.Sixteenth),
                new(12, GrooveActionKind.Slap, TabDuration.Sixteenth, Accent: true),
                new(13, GrooveActionKind.MuteChop, TabDuration.Sixteenth),
                new(14, GrooveActionKind.StrumDown, TabDuration.Sixteenth),
                new(15, GrooveActionKind.StrumUp, TabDuration.Sixteenth)
            ]),

        new(
            Id: "st_boom_chick",
            Name: "乡村根五低音扫弦 (Boom-Chick)",
            Category: GrooveCategory.Strumming,
            CategoryBadge: "扫弦律动",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 108,
            FormulaBadge: "T · — · ↓ · ↑ · B2 · — · ↓ · ↑",
            CoachingTip: "第 1 拍单拨和弦主根音 (Boom)，第 2 拍扫高音弦 (Chick)，第 3 拍换交替低音弦，轻快跳跃感十足！",
            Events:
            [
                new(0, GrooveActionKind.Bass, TabDuration.Quarter, Accent: true, LetRing: true),
                new(2, GrooveActionKind.StrumDown, TabDuration.Eighth),
                new(3, GrooveActionKind.StrumUp, TabDuration.Eighth),
                new(4, GrooveActionKind.AltBass, TabDuration.Quarter, Accent: true, LetRing: true),
                new(6, GrooveActionKind.StrumDown, TabDuration.Eighth),
                new(7, GrooveActionKind.StrumUp, TabDuration.Eighth)
            ]),

        // ─── 3. R&B / Neo-Soul / Bossa 切分律动 (Groove & Bossa · 4 Presets) ──
        new(
            Id: "gv_neosoul_slap",
            Name: "Neo-Soul 抓弦打板切分 (R&B Pocket)",
            Category: GrooveCategory.GrooveAndBossa,
            CategoryBadge: "R&B与切分",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 84,
            FormulaBadge: "T · (123) · ✕ · (123) · — · T · ✕ · (123)",
            CoachingTip: "John Mayer / 陶喆 / 方大同式 R&B 招牌伴奏：拇指低音 → 食中无三指齐抓高音 → 拇指拍弦打板 ✕ → 反拍抢拍延音！",
            Events:
            [
                new(0, GrooveActionKind.Bass, TabDuration.Eighth, Accent: true),
                new(1, GrooveActionKind.Pluck123, TabDuration.Eighth),
                new(2, GrooveActionKind.Slap, TabDuration.Eighth, Accent: true),
                new(3, GrooveActionKind.Pluck123, TabDuration.Quarter, Accent: true), // syncopated tie across beat 3!
                new(5, GrooveActionKind.Bass, TabDuration.Eighth),
                new(6, GrooveActionKind.Slap, TabDuration.Eighth, Accent: true),
                new(7, GrooveActionKind.Pluck123, TabDuration.Eighth)
            ]),

        new(
            Id: "gv_bossa_nova",
            Name: "Bossa Nova 经典巴西切分",
            Category: GrooveCategory.GrooveAndBossa,
            CategoryBadge: "R&B与切分",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 96,
            FormulaBadge: "(T+123) · — · (123) · (T2+123) · — · (123) · B2 · (123)",
            CoachingTip: "《Fly Me to the Moon》/ 咖啡馆爵士核心：拇指稳走 1、3 拍根五低音，食中无三指在切分反拍轻巧点缀和弦内音（绝佳搭配 7 / maj7 / m7 壳和弦）！",
            Events:
            [
                new(0, GrooveActionKind.PinchBassAnd123, TabDuration.Quarter, Accent: true),
                new(2, GrooveActionKind.Pluck123, TabDuration.Eighth),
                new(3, GrooveActionKind.Pluck123, TabDuration.Eighth, Accent: true),
                new(4, GrooveActionKind.AltBass, TabDuration.Quarter),
                new(6, GrooveActionKind.Pluck123, TabDuration.Eighth, Accent: true),
                new(7, GrooveActionKind.Bass, TabDuration.Eighth)
            ]),

        new(
            Id: "gv_reggae_skank",
            Name: "Reggae / 轻快反拍切音 (Offbeat Skank)",
            Category: GrooveCategory.GrooveAndBossa,
            CategoryBadge: "R&B与切分",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 90,
            FormulaBadge: "T · >↓ · 休 · >↓ · B2 · >↓ · 休 · >↓",
            CoachingTip: "《Jason Mraz - I'm Yours》夏日海风律动：所有重音全部落在每拍『反拍 (&)』短促切住，瞬间让人跟着晃头！",
            Events:
            [
                new(0, GrooveActionKind.Bass, TabDuration.Eighth),
                new(1, GrooveActionKind.StrumDown, TabDuration.Eighth, Accent: true),
                new(2, GrooveActionKind.Rest, TabDuration.Eighth),
                new(3, GrooveActionKind.StrumDown, TabDuration.Eighth, Accent: true),
                new(4, GrooveActionKind.AltBass, TabDuration.Eighth),
                new(5, GrooveActionKind.StrumDown, TabDuration.Eighth, Accent: true),
                new(6, GrooveActionKind.Rest, TabDuration.Eighth),
                new(7, GrooveActionKind.StrumDown, TabDuration.Eighth, Accent: true)
            ]),

        new(
            Id: "gv_arp_cinematic",
            Name: "琶音滚奏宽广抒情铺底",
            Category: GrooveCategory.GrooveAndBossa,
            CategoryBadge: "R&B与切分",
            TimeSignature: "4/4",
            ColumnsPerBar: 8,
            SuggestedBpm: 68,
            FormulaBadge: "琶音滚奏 · — · 3 · 2 · (T+1) · — · 2 · 3",
            CoachingTip: "极适合前奏 Intro 与尾奏 Outro：小节拍头用波浪琶音柔美铺开全和弦，随后轻点内弦余韵。",
            Events:
            [
                new(0, GrooveActionKind.StrumArp, TabDuration.Quarter, Accent: true, LetRing: true),
                new(2, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true),
                new(3, GrooveActionKind.Treble2, TabDuration.Eighth, LetRing: true),
                new(4, GrooveActionKind.PinchBassAnd1, TabDuration.Quarter, LetRing: true),
                new(6, GrooveActionKind.Treble2, TabDuration.Eighth, LetRing: true),
                new(7, GrooveActionKind.Treble3, TabDuration.Eighth, LetRing: true)
            ])
    ];

    public static GroovePatternPreset GetById(string? id) =>
        Presets.FirstOrDefault(p => string.Equals(p.Id, id, StringComparison.OrdinalIgnoreCase)) ?? Presets[0];

    public static TabSection GenerateTabSection(
        GroovePatternPreset preset,
        IReadOnlyList<ProgressionStep> progression,
        GuitarTuning tuning,
        int capo,
        TabSectionKind sectionKind = TabSectionKind.Intro,
        string? customTitle = null)
    {
        var steps = progression.Count > 0
            ? progression
            : [new ProgressionStep("C", "I", 4), new ProgressionStep("G", "V", 4), new ProgressionStep("Am", "vi", 4), new ProgressionStep("F", "IV", 4)];

        var bars = new List<TabBar>();
        var idx = 0;
        while (idx < steps.Count)
        {
            var cur = steps[idx];
            // Pair two consecutive 2-beat chords into a single split bar when in 4/4!
            if (cur.Beats <= 2 &&
                preset.TimeSignature == "4/4" &&
                idx + 1 < steps.Count &&
                steps[idx + 1].Beats <= 2)
            {
                var second = steps[idx + 1];
                bars.Add(BuildBarForChords(preset, [(0, cur.ChordName), (preset.ColumnsPerBar / 2, second.ChordName)], tuning, capo));
                idx += 2;
            }
            else
            {
                bars.Add(BuildBarForChords(preset, [(0, cur.ChordName)], tuning, capo));
                idx++;
            }
        }

        var kindPrefix = sectionKind switch
        {
            TabSectionKind.Intro => "前奏",
            TabSectionKind.Outro => "尾奏",
            _ => "伴奏间奏"
        };

        return new TabSection
        {
            Kind = sectionKind,
            Title = string.IsNullOrWhiteSpace(customTitle) ? $"{kindPrefix} · {preset.Name}" : customTitle!,
            TimeSignature = preset.TimeSignature,
            ColumnsPerBar = preset.ColumnsPerBar,
            ShowRhythmStems = true,
            Bars = bars
        };
    }

    private static TabBar BuildBarForChords(
        GroovePatternPreset preset,
        IReadOnlyList<(int StartCol, string ChordSymbol)> chordSpans,
        GuitarTuning tuning,
        int capo)
    {
        var bar = new TabBar { ColumnCount = preset.ColumnsPerBar };

        // Resolve ChordShapes for each span in the bar
        var resolvedSpans = chordSpans
            .Select(sp =>
            {
                var norm = ChordCatalog.NormalizeChordName(sp.ChordSymbol);
                var shape = ResolveShapeForTuning(norm, tuning, capo);
                bar.ChordMarks.Add(new TabChordMark { Column = sp.StartCol, Text = norm });
                return (sp.StartCol, Symbol: norm, Shape: shape);
            })
            .OrderBy(x => x.StartCol)
            .ToList();

        foreach (var ev in preset.Events)
        {
            if (ev.Column < 0 || ev.Column >= preset.ColumnsPerBar) continue;

            // Find active chord at ev.Column
            var active = resolvedSpans[0];
            for (var i = resolvedSpans.Count - 1; i >= 0; i--)
            {
                if (ev.Column >= resolvedSpans[i].StartCol)
                {
                    active = resolvedSpans[i];
                    break;
                }
            }

            // If a second chord enters mid-bar at StartCol and this preset event is NOT at StartCol,
            // also ensure the new chord's bass/strum triggers if StartCol had no event
            ApplyGrooveEventToBar(bar, ev, active.Shape);
        }

        // Ensure mid-bar chord change column always has an audible attack if preset skipped col 4
        foreach (var sp in resolvedSpans)
        {
            if (sp.StartCol == 0) continue;
            var hasColEvent = bar.ColumnMetas.Any(m => m.Column == sp.StartCol) || bar.Notes.Any(n => n.Column == sp.StartCol);
            if (!hasColEvent)
            {
                var fallbackKind = preset.Category == GrooveCategory.Fingerstyle ? GrooveActionKind.Bass : GrooveActionKind.StrumDown;
                ApplyGrooveEventToBar(bar, new GrooveEventSpec(sp.StartCol, fallbackKind, TabDuration.Eighth, Accent: true), sp.Shape);
            }
        }

        return bar;
    }

    private static ChordShape ResolveShapeForTuning(string chordSymbol, GuitarTuning tuning, int capo)
    {
        if (string.Equals(tuning.Id, "standard", StringComparison.OrdinalIgnoreCase))
        {
            var stdShape = ChordCatalog.ByName(chordSymbol);
            if (stdShape is not null) return stdShape;
        }

        // Note: on score TAB, frets are relative to Capo in the selected tuning
        var derived = ChordVoicingEngine.DeriveCandidatesForTuning(chordSymbol, tuning, capo: 0, maxResults: 1);
        if (derived.Count > 0) return derived[0];

        return ChordCatalog.ByName(chordSymbol) ?? new ChordShape
        {
            Id = "fallback-c",
            Name = chordSymbol,
            Frets = [null, 3, 2, 0, 1, 0],
            Fingers = [0, 3, 2, 0, 1, 0]
        };
    }

    private static void ApplyGrooveEventToBar(TabBar bar, GrooveEventSpec ev, ChordShape shape)
    {
        var sounding = Enumerable.Range(0, 6)
            .Where(s => s < shape.Frets.Length && shape.Frets[s].HasValue)
            .ToList();
        if (sounding.Count == 0)
            sounding = [1, 2, 3, 4, 5];

        var bassStr = sounding[0]; // 0=6E .. 5=1e
        var altBassStr = sounding.Count >= 2 ? sounding[1] : bassStr;

        int PickTrebleString(int preferredFbStr)
        {
            if (shape.Frets[preferredFbStr].HasValue) return preferredFbStr;
            return sounding.OrderBy(s => Math.Abs(s - preferredFbStr)).First();
        }

        void AddFret(int fbStr)
        {
            var fretVal = shape.Frets[fbStr] ?? 0;
            var tabStrIdx = 5 - fbStr; // TabNote.StringIndex: 0=1e .. 5=6E
            if (bar.Notes.Any(n => n.Column == ev.Column && n.StringIndex == tabStrIdx))
                return;
            bar.Notes.Add(new TabNote
            {
                Column = ev.Column,
                StringIndex = tabStrIdx,
                Fret = fretVal.ToString()
            });
        }

        var meta = new TabColumnMeta
        {
            Column = ev.Column,
            Duration = ev.Duration,
            Accent = ev.Accent,
            LetRing = ev.LetRing,
            PalmMute = ev.PalmMute
        };

        switch (ev.Action)
        {
            case GrooveActionKind.Bass:
                AddFret(bassStr);
                break;

            case GrooveActionKind.AltBass:
                AddFret(altBassStr);
                break;

            case GrooveActionKind.Treble3:
                AddFret(PickTrebleString(3));
                break;

            case GrooveActionKind.Treble2:
                AddFret(PickTrebleString(4));
                break;

            case GrooveActionKind.Treble1:
                AddFret(PickTrebleString(5));
                break;

            case GrooveActionKind.PinchBassAnd1:
                AddFret(bassStr);
                AddFret(PickTrebleString(5));
                break;

            case GrooveActionKind.PinchBassAnd12:
                AddFret(bassStr);
                AddFret(PickTrebleString(4));
                AddFret(PickTrebleString(5));
                break;

            case GrooveActionKind.PinchBassAnd123:
                AddFret(bassStr);
                AddFret(PickTrebleString(3));
                AddFret(PickTrebleString(4));
                AddFret(PickTrebleString(5));
                break;

            case GrooveActionKind.Pluck12:
                AddFret(PickTrebleString(4));
                AddFret(PickTrebleString(5));
                break;

            case GrooveActionKind.Pluck123:
                AddFret(PickTrebleString(3));
                AddFret(PickTrebleString(4));
                AddFret(PickTrebleString(5));
                break;

            case GrooveActionKind.PalmMuteBass:
                AddFret(bassStr);
                if (altBassStr != bassStr && altBassStr <= 3)
                    AddFret(altBassStr);
                meta.PalmMute = true;
                break;

            case GrooveActionKind.StrumDown:
                meta.Strum = TabStrumKind.Down;
                break;

            case GrooveActionKind.StrumUp:
                meta.Strum = TabStrumKind.Up;
                break;

            case GrooveActionKind.StrumArp:
                meta.Strum = TabStrumKind.Arpeggio;
                foreach (var s in sounding)
                    AddFret(s);
                break;

            case GrooveActionKind.Slap:
                meta.Strum = TabStrumKind.Slap;
                break;

            case GrooveActionKind.MuteChop:
                meta.Strum = TabStrumKind.Mute;
                break;

            case GrooveActionKind.Rest:
                meta.IsRest = true;
                break;
        }

        bar.ColumnMetas.Add(meta);
    }
}
