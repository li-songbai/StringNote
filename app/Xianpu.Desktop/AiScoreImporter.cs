using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Xianpu.Desktop;

public enum AiImportMode
{
    Vocal = 0,
    Fingerstyle = 1,
    ElectricTab = 2,
    ElectricSolo = 3
}

public sealed record GuitaristReferencePreset(string Id, string Name, string Cue);

public sealed record ElectricSoloFretboardContext(
    int TonicPitch,
    string KeyLabel,
    bool IsMinor,
    string ScaleName,
    string TuningId,
    string TuningName,
    string PositionLabel,
    int MinFret,
    int MaxFret,
    string? SourceSongTitle = null,
    IReadOnlyList<string>? ProgressionChords = null);

public sealed record CurrentSongSoloSource(
    string Title,
    string Artist,
    string ConcertKey,
    int Bpm,
    IReadOnlyList<string> ConcertChordProgression,
    string? OriginalPlayKeySummary = null);

public sealed record ElectricSoloPromptOptions(
    string? GuitaristReference = null,
    ElectricSoloFretboardContext? FretboardContext = null,
    CurrentSongSoloSource? CurrentSongSource = null);

internal sealed record AiImportResult(
    SongModel Song,
    string DetectedKind,
    int LineCount,
    int ChordCount,
    int TabSectionCount,
    int TabBarCount,
    IReadOnlyList<string>? Warnings = null,
    int RefingeredCount = 0,
    int CompactedLineCount = 0,
    IReadOnlySet<LyricLine>? VocalPartStarts = null);

internal static class AiScoreImporter
{
    private static readonly JsonSerializerOptions NativeJsonOptions = new()
    {
        PropertyNameCaseInsensitive = true,
        AllowTrailingCommas = true,
        ReadCommentHandling = JsonCommentHandling.Skip,
        Converters = { new JsonStringEnumConverter() }
    };

    private static readonly Regex FencedBlockRegex = new(
        @"```(?:json)?\s*\r?\n([\s\S]*?)\r?\n?```",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex InlineChordRegex = new(
        @"\[(\^?)([^\[\]\r\n]+)\]",
        RegexOptions.Compiled);

    private static readonly Regex GraceFretRegex = new(
        @"^(\d{1,2})\s*(s|/|\\|h|p)\s*(\d{1,2}|[xX])$",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex CjkMultiSpaceRegex = new(
        @"(?<=[\u4e00-\u9fff])[ \t]{2,}(?=[\u4e00-\u9fff])",
        RegexOptions.Compiled);

    private static readonly Regex InteriorMultiSpaceRegex = new(
        @"(?<=\S)[ \t]{2,}",
        RegexOptions.Compiled);

    private static readonly Regex FretRangeRegex = new(
        @"(\d{1,2})\s*[-–~至到]\s*(\d{1,2})",
        RegexOptions.Compiled);

    private static readonly Regex LeadingIntRegex = new(
        @"\d+",
        RegexOptions.Compiled);

    private const string TabDetailsPrompt = """
【六线谱小节和推弦的可选字段】
- `bars[].marker` 填该小节开始处的段落名，例如 `"marker": "间奏 Solo A"`。识谱时照录原谱已有的标记。行首小节号由软件计算，省略在 JSON 中。
- `sections[].time`（弹唱谱为 `tabs[].time`）是该段默认拍号。个别小节拍号不同时，在各对应小节填 `"time": "3/4"` 等，回到段落拍号时省略。
- 原谱出现六十四分音符时用 `"dur": "64"`。需要六十四等分的 4/4 小节单独填 `"cols": 64`，按需要保留同小节的休止和连音。
- 普通音符继续用紧凑数组。明确标出了推弦的幅度和形状，或编排时已确定推弦走向，可将该音改写成对象，例如 `{"col": 4, "str": 2, "fret": "15", "tech": "br", "bendCurve": [{"position": 0, "semitones": 0}, {"position": 0.5, "semitones": 2}, {"position": 1, "semitones": 0}]}`。`position` 是音符自身时值中的比例，按 0 到 1 递增。`semitones` 是相对原品位的半音数，1 为半音、2 为全音。形状不明时只用原有推弦技巧码，省略 `bendCurve`。
""";

    public const string VocalPrompt = """
请仔细识别我上传的吉他【弹唱谱】图片，并仅输出一个合法的 JSON 代码块（```json ... ```），不要额外解释，以便我直接导入到《弦笺》软件中。

请严格使用以下结构与格式：
```json
{
  "mode": "vocal",
  "title": "夜空中最亮的星",
  "artist": "逃跑计划",
  "bpm": 76,
  "originalKey": "B",
  "selectedKey": "G",
  "capo": "4品",
  "parts": [
    {
      "title": "主歌",
      "repeat": 1,
      "lines": [
        {
          "main": "[Em]给我再去相[C]信的勇气 越过[G]谎言去拥抱[D]你",
          "alt": ["给我再去相信的勇气 越过谎言去拥抱你"]
        }
      ]
    }
  ],
  "tabs": [
    {
      "kind": "intro",
      "title": "前奏",
      "insertAfterLine": -1,
      "time": "4/4",
      "cols": 8,
      "bars": [
        {
          "chords": [[0, "Em"]],
          "notes": [
            [0, 6, "0"],
            [1, 3, "0"],
            [2, 2, "0"],
            [3, 1, "0"],
            [4, 2, "3", "", "h"],
            [5, 2, "5"]
          ],
          "metas": [{ "col": 0, "dur": "8" }]
        }
      ]
    }
  ]
}
```

关键识别规则：
1. 【内联和弦精准定位】和弦必须直接写在对应歌词字/词前面，不要输出字符下标，严禁凭空补写谱面上没有的和弦：
   - `[C]爱` 表示和弦落在这个字正上方；
   - `[^Em]我` 表示和弦进在当前字之前（空拍先弹再进唱）；
   - `都是你 [Em]` 表示和弦落在该句结尾延音拍（若和弦悬在两乐句空隙处，请放在前句句尾或后句 `[^和弦]`，不要错粘到无关汉字上）；
   - 和弦名请使用标准记法（如 `Em7`、`Cmaj7`、`G/B`、`D/F#`、`Bm7-5`、`Asus4`、`Dsus2`，升降号统一用 `#`/`b`）。
2. 【多段叠行歌词对齐与紧凑中文排版】如遇主歌第1遍/第2遍上下对齐叠行，第一遍写 `main`，其余各遍按顺序写进 `alt` 数组。重要：软件会自动剥离 `main` 中的 `[和弦]` 标签后再按字对齐，因此 `alt` 只写干净纯歌词，严禁为了视觉对齐 `main` 里的 `[和弦]` 而在行首或字间塞入多余空格！（仅当第2遍开头少唱弱起词时，才按少唱字数留等量前置空格）。同时**严禁照抄原图印刷体逐字插空格**（例如必须写成 `大梦一场的董二千先生`，绝不要写成 `大 梦 一 场 的 董 二 千 先 生`）；英文单词间保留单个空格，中文仅在半句断气停顿处留 1 个空格。
   - 按演唱顺序录入。同一完整乐句若仅被原图的空白、折行或栏宽拆开，可连成一条 `lines[]`，在自然换气处留一个空格。段落、间奏、反复边界和独立前奏保留原分行。若连接会让空拍和弦或叠行对齐变得含糊，保留两句供软件试排。独立六线谱的位置用最终输出的歌词行序号。
3. 【曲头信息与前奏/间奏/尾奏六线谱】如实填写 `title`（歌名）、`artist`（歌手，无则留空 `""`）、`bpm`（整数速度，无则填 `0`）、`originalKey`（如 `1=B` -> `"B"`）、`selectedKey`（如 `G调指法` -> `"G"`）和 `capo`（如 `"4品"`，不夹留空 `""`）。
   - **独立器乐六线谱必录**：只要原图包含独立的前奏 / 间奏 / 尾奏旋律六线谱（即使上方未标和弦名），必须按上面 `tabs[]` 结构完整录入：`kind` 填 `"intro"`（`insertAfterLine: -1`）/ `"interlude"`（`insertAfterLine` 填其紧邻前一句歌词从 0 起算的全局行序号）/ `"outro"`（自动排在曲尾）；`time` 为拍号、`cols` 默认 `8`（`3/4` 或 `6/8` 用 `6`/`12`，含十六分/六连音/三十二分快句的小节可单小节覆写 `"cols": 16` / `24` / `32`，上限 `64`）；`bars[]` 中 `chords` 为 `[[col, "和弦"]]`（无则省略）、`notes` 中普通音符用 `[col, str, fret, tech?, link?]`（**`str`: `1`=最细1弦 ～ `6`=最粗6弦**；`tech` 如 `"b"`/`"b~"`/`"b0.5"`/`"br"`/`"~"`/`"nh"`/`"ah"`/`"ph"`/`"t"`/`"()"`/`"/"`/`"\\"`；`link` 为 `"h"`/`"p"`/`"s"`/`"tie"`；无 `tech` 有 `link` 时第 4 项填 `""`；前置倚音写进 `fret` 如 `"5s7"`，制音写 `"x"`）、`metas` 仅记录非默认拍位（`dur` `"1"`/`"2"`/`"4"`/`"8"`/`"16"`/`"32"`/`"64"`、`dot: true`、`rest: true`、`accent: true`、`pm: true`、`letRing: true`、`tuplet: 3`/`6`、`strum` `"down"`/`"up"`/`"mute"`/`"slap"`/`"arpeggio"`），反复小节可用 `repeatStart`/`repeatEnd`/`repeatCount`/`ending`。
   - **常规歌词伴奏格不录**：每句歌词正下方重复出现的常规分解/扫弦伴奏六线格（如 53231323）严禁抄进 `tabs`；若整首谱面没有独立前奏/间奏/尾奏六线谱，`"tabs": []` 留空即可。
4. 【段落、多页合并与输出前自检】`parts[].title` 使用清晰中文段名（`主歌`/`预副歌`/`副歌`/`桥段`/`尾声`），仅当谱面明确标有反复记号或 `×2` 时才把 `repeat` 设为对应次数。输出前请自检无漏字、和弦名与原图完全一致、JSON 括号闭合无截断；多页长谱可分次识别并在软件内点「追加到当前曲谱」逐页拼接。
""" + "\n\n" + TabDetailsPrompt;

    public const string FingerstylePrompt = """
请仔细识别我上传的吉他【指弹 / 独奏六线谱】图片，并仅输出一个合法的 JSON 代码块（```json ... ```），不要额外解释，以便我直接导入到《弦笺》软件中。

请严格使用以下紧凑 JSON 结构（只记录有音符/记号的拍位，省略为 false 的默认字段以节省长度避免截断）：
```json
{
  "mode": "fingerstyle",
  "title": "曲名",
  "artist": "编曲/演奏者",
  "originalKey": "C",
  "capo": "4品",
  "bpm": 78,
  "sections": [
    {
      "title": "A段 (1-4小节)",
      "time": "4/4",
      "cols": 8,
      "bars": [
        {
          "repeatStart": true,
          "chords": [[0, "C"], [4, "G/B"]],
          "notes": [
            [0, 5, "3"],
            [1, 3, "2"],
            [2, 2, "0", "nh"],
            [3, 1, "5s7", "b~"],
            [5, 1, "5", "", "h"],
            [6, 1, "7", "~"]
          ],
          "metas": [
            { "col": 0, "dur": "8", "strum": "arpeggio", "letRing": true },
            { "col": 4, "dur": "8", "strum": "slap", "accent": true }
          ]
        },
        {
          "repeatEnd": true,
          "repeatCount": 2,
          "ending": 1,
          "cols": 16,
          "chords": [[0, "Am7"]],
          "notes": [[0, 5, "0"], [0, 2, "1"]]
        }
      ]
    }
  ]
}
```

关键识别规则：
1. 【弦号方向绝不能反】`notes` 中普通音符用 `[col, str, fret, tech?, link?]`：
   - `str` 为弦号 `1`~`6`：**`1` = 最上面最细的 1弦(e)，`6` = 最下面最粗的 6弦(E)**！
   - 【网格精度】默认 `4/4` 优先用 `cols: 8`（`3/4` 或 `6/8` 用 `6` 或 `12`）；**仅当个别小节包含十六分音符、六连音或三十二分快句时，在该小节对象上单独写 `"cols": 16` / `24` / `32`（上限 `64`）**，避免整曲膨胀截断。`col` 严格落在 `0 .. cols-1`，同一拍多弦同时弹响使用相同 `col`。
   - `fret` 为品格数字（或 `"x"` 闷音）；不占拍子的前置倚音直接写成 `"5s7"` / `"5h7"` / `"7p5"`；持续响着的低音弦请标 `"tie"` 或在 `metas` 标 `"letRing": true`。
2. 【技巧码 `tech`（第4项）】无技巧可省略；**若无 `tech` 但有第5项 `link`，第4项请填 `""`**（如 `[5, 1, "5", "", "h"]`）：
   - 推弦：`"b"` 全音推弦、`"b~"` 全音推弦并揉弦、`"b0.5"` 半音推弦、`"br"` 全音推放、`"b0.5r"` 半音推放、`"pb"` 预推弦、`"pbr"` 预推释放；
   - 揉弦与泛音：`"~"` 揉弦、`"w~"` 大幅度宽揉弦、`"nh"` 自然泛音、`"ah"` 人工泛音、`"ph"` 人工捏泛音 P.H.；
   - 其他：`"t"` 点弦、`"()"` 轻音括号、`"/"` 无起点滑入、`"\\"` 无终点滑出。
3. 【连音码 `link`（第5项，连到同弦下一音）】：`"h"` 击弦、`"p"` 勾弦、`"s"` 滑音、`"tie"` 延音线（跨小节延音同样标记在起音上）。
4. 【`metas` 节奏与扫弦（仅填写非默认拍位，省略 `false` 键）】：
   - `dur`：`"1"`/`"2"`/`"4"`/`"8"`/`"16"`/`"32"`/`"64"`；`dot: true` 附点；`rest: true` 休止符；
   - `strum`：`"down"` 下扫、`"up"` 上扫、`"mute"` 切音、`"slap"` 打板/拍弦、`"arpeggio"` 琶音；
   - `pm: true` 右手闷音 P.M.；`letRing: true` 持续延音；`accent: true` 重音 `>`；`tuplet: 3` 三连音 / `tuplet: 6` 六连音（亦支持 `5`/`7`）。
5. 【反复、跳房子与多页拼接】`bars` 可按需标记 `repeatStart: true`、`repeatEnd: true`、`repeatCount: 2`（默认 2 遍）与 `ending: 1`（一房 `1.`）/ `ending: 2`（二房 `2.`）。如乐谱有多页，请完整识别当前页所有小节并在 `title` 标清小节号，我会在软件内点「追加到当前曲谱」逐页拼接。
""" + "\n\n" + TabDetailsPrompt;

    public const string ElectricTabPrompt = """
请仔细识别我上传的【电吉他六线谱 / Guitar Pro 谱】图片，并仅输出一个合法的 JSON 代码块（```json ... ```），不要额外解释，以便我直接导入到《弦笺》软件中。

核心原则：本次为【纯忠实识谱抄录】，请严格照原图逐音、逐拍、逐技巧转录，严禁自行改编、增删音符或脑补原图没有的加花！

请严格使用以下紧凑 JSON 结构（只记录有音符/记号的拍位，省略为 false 的默认字段以节省长度避免截断）：
```json
{
  "mode": "electric_tab",
  "title": "曲名",
  "artist": "歌手 / 乐队",
  "originalKey": "B",
  "selectedKey": "B",
  "capo": "",
  "bpm": 86,
  "tuning": "standard",
  "sections": [
    {
      "kind": "interlude",
      "title": "Solo (1-4小节)",
      "time": "4/4",
      "cols": 8,
      "bars": [
        {
          "repeatStart": true,
          "chords": [[0, "B"], [4, "F#"]],
          "notes": [
            [0, 3, "6s8"],
            [2, 2, "7", "~"],
            [4, 2, "9", "b~"],
            [6, 2, "7", "", "p"],
            [7, 3, "8"]
          ],
          "metas": [
            { "col": 2, "dur": "4", "accent": true },
            { "col": 4, "dur": "4" }
          ]
        },
        {
          "cols": 16,
          "chords": [[0, "G#m7"]],
          "notes": [
            [0, 6, "4"], [0, 5, "6"],
            [2, 6, "4"], [2, 5, "6"],
            [8, 1, "11", "ph"],
            [12, 1, "14", "t"]
          ],
          "metas": [
            { "col": 0, "dur": "8", "pm": true },
            { "col": 2, "dur": "8", "pm": true },
            { "col": 8, "dur": "4" },
            { "col": 12, "dur": "4" }
          ]
        }
      ]
    }
  ]
}
```

关键识别规则：
1. 【弦号与调弦绝不能反】`notes` 中普通音符用 `[col, str, fret, tech?, link?]`：
   - `str` 为弦号 `1`~`6`：**`1` = 最上面最细的 1弦(e)，`6` = 最下面最粗的 6弦(E)**！
   - `tuning` 如实填写原谱调弦：标准调弦填 `"standard"`，降半音填 `"eb_standard"`，Drop D 填 `"drop_d"`，全音降调填 `"d_standard"`，其他可写原谱标注。电吉他默认不夹变调夹（`"capo": ""`），若原图明确标了 Capo 再如实填写。
   - 【网格精度】`4/4` 默认用 `cols: 8`；**凡包含十六分快句、六连音（24音/小节）或三十二分音符的小节，在该小节对象上单独写 `"cols": 16` / `24` / `32`（上限 `64`，`3/4` 或 `6/8` 用 `6`/`12`/`24`）**，勿拆分原小节。`col` 严格落在 `0 .. cols-1`，强力和弦/双音同拍多弦使用相同 `col`。
2. 【忠实保留和弦与节奏记号】原图小节上方若标有和弦名，请如实填入 `chords`（如 `[[0, "B"], [4, "F#"]]`）；若原图有高把位（12–24品）数字请逐位看清，不要错把 `14` 看成 `1` 和 `4`。
3. 【电吉他技巧码 `tech`（第4项）】无技巧可省略；**若无 `tech` 但有第5项 `link`，第4项请填 `""`**（如 `[6, 2, "7", "", "p"]`）：
   - 推弦：`"b"` 全音推弦、`"b~"` 全音推弦并揉弦、`"b0.5"` 半音推弦、`"br"` 全音推放、`"b0.5r"` 半音推放、`"pb"` 预推弦、`"pbr"` 预推释放；
   - 揉弦与泛音：`"~"` 揉弦、`"w~"` 大幅度宽揉弦、`"nh"` 自然泛音、`"ah"` 人工泛音、`"ph"` 人工捏泛音 P.H.；
   - 其他：`"t"` 点弦、`"()"` 轻音/幽灵音、`"/"` 无起点滑入、`"\\"` 无终点滑出；前置倚音直接写进 `fret`（如 `"6s8"` / `"5h7"` / `"7p5"`），制音闷音写 `"x"`。
4. 【连音码 `link`（第5项，连到同弦下一音）】：`"h"` 击弦、`"p"` 勾弦、`"s"` 滑音、`"tie"` 延音线（跨小节延音同样标在起音上）。
5. 【`metas` 节奏、闷音与反复（仅填非默认拍位，省略 `false` 键）】：
   - `dur`：`"1"`/`"2"`/`"4"`/`"8"`/`"16"`/`"32"`/`"64"`；`dot: true` 附点；`rest: true` 休止符；
   - `pm: true` 右手闷音 P.M.；`letRing: true` 持续延音；`accent: true` 重音 `>`；`tuplet: 3` 三连音 / `tuplet: 6` 六连音（亦支持 `5`/`7`）；`strum`：`"down"`/`"up"`/`"mute"`/`"arpeggio"`；
   - `bars` 支持 `repeatStart: true`、`repeatEnd: true`、`repeatCount: 2`、`ending: 1` / `2`；`kind` 可按段落标 `"intro"` / `"interlude"` / `"outro"`。多页长谱请完整识别当前页并在 `title` 标清小节号，软件内可点「追加到当前曲谱」逐页拼接。
""" + "\n\n" + TabDetailsPrompt;

    public static readonly IReadOnlyList<GuitaristReferencePreset> GuitaristReferencePresets =
    [
        new("john_mayer", "John Mayer", "Blues-Pop / 温暖单线圈 / 双音滑音、拇指低音与细腻蓝调推弦揉弦"),
        new("david_gilmour", "David Gilmour", "氛围空间感 / 极简留白 / 高张力歌唱性长推弦与深沉呼吸感"),
        new("slash", "Slash", "经典旋律摇滚大 Solo / 五声音阶爆发力 / 强情绪推进与高音区拉满"),
        new("mateus_asato", "Mateus Asato", "现代流行与 Neo-Soul / 双音和弦旋律、开放声部与丝滑连奏滑音"),
        new("bbking_srv", "B.B. King / SRV", "纯正布鲁斯乐句 / 经典小三度微推、精准揉弦与问答式留白"),
        new("cpop_jrock", "华语/日系流行主音", "贴合人声的干净旋律加花与高记忆点间奏（如 Beyond / 五月天 / 日摇主音）")
    ];

    public static string ElectricSoloPrompt => BuildElectricSoloPrompt();

    public static CurrentSongSoloSource? ExtractCurrentSongSoloSource(SongModel? song)
    {
        if (song is null || song.Lines.Count == 0)
            return null;

        var capo = GuitarAudioService.ParseCapoFret(song.Capo);
        var playKeyRaw = !string.IsNullOrWhiteSpace(song.SelectedKey) ? song.SelectedKey.Trim() : (song.OriginalKey ?? "C").Trim();
        var parsedPlay = ChordTranspose.ReadKey(playKeyRaw);
        var concertKey = !string.IsNullOrWhiteSpace(song.OriginalKey) ? song.OriginalKey.Trim() : playKeyRaw;
        var preferFlats = false;

        if (parsedPlay is { } pk)
        {
            var concertPitch = ((pk.Pitch + capo) % 12 + 12) % 12;
            preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(concertPitch);
            concertKey = MusicTheoryCatalog.NoteName(concertPitch, preferFlats) + (pk.Minor ? "m" : "");
        }
        else if (ChordTranspose.ReadKey(concertKey) is { } ok)
        {
            preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(ok.Pitch);
        }

        // Prefer Chorus ("副歌") lines when available; otherwise walk all song lines
        var chorusChords = new List<string>();
        var allChords = new List<string>();
        var inChorus = false;
        foreach (var line in song.Lines)
        {
            if (!string.IsNullOrWhiteSpace(line.PartTitle))
                inChorus = line.PartTitle.Contains("副歌", StringComparison.Ordinal) ||
                           line.PartTitle.Contains("Chorus", StringComparison.OrdinalIgnoreCase);

            foreach (var c in line.Chords)
            {
                if (string.IsNullOrWhiteSpace(c.Name)) continue;
                var normalized = ChordCatalog.NormalizeChordName(c.Name);
                var concertChord = (capo > 0 ? ChordTranspose.Shift(normalized, capo, preferFlats) : normalized) ?? normalized;
                if (allChords.Count == 0 || !string.Equals(allChords[^1], concertChord, StringComparison.OrdinalIgnoreCase))
                    allChords.Add(concertChord);
                if (inChorus && (chorusChords.Count == 0 || !string.Equals(chorusChords[^1], concertChord, StringComparison.OrdinalIgnoreCase)))
                    chorusChords.Add(concertChord);
            }
        }

        var chosen = chorusChords.Count >= 4 ? chorusChords.Take(12).ToList() : allChords.Take(12).ToList();
        if (chosen.Count == 0)
            return null;

        var playSummary = capo > 0 ? $"{playKeyRaw}调指法 + 夹{capo}品 → 实际音高 {concertKey}调" : null;
        return new CurrentSongSoloSource(
            Title: string.IsNullOrWhiteSpace(song.Title) ? "未命名歌曲" : song.Title.Trim(),
            Artist: (song.Artist ?? "").Trim(),
            ConcertKey: string.IsNullOrWhiteSpace(concertKey) ? "C" : concertKey,
            Bpm: song.Bpm,
            ConcertChordProgression: chosen,
            OriginalPlayKeySummary: playSummary);
    }

    /// <summary>
    /// Pre-computes an exact 1st-4th string fretboard coordinate lookup table for a given concert key &amp; fret window
    /// so external LLMs can read exact frets directly instead of doing error-prone mental modular arithmetic.
    /// </summary>
    internal static string BuildFretboardLookupTable(
        int tonicPitch,
        bool isMinor,
        GuitarTuning tuning,
        int minFret,
        int maxFret)
    {
        var tonic = ((tonicPitch % 12) + 12) % 12;
        var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(tonic);
        int[] intervals = isMinor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
        string[] degreeNames = isMinor ? ["1", "2", "b3", "4", "5", "b6", "b7"] : ["1", "2", "3", "4", "5", "6", "7"];
        var degreeByOffset = new Dictionary<int, string>();
        for (var i = 0; i < intervals.Length; i++)
            degreeByOffset[intervals[i]] = degreeNames[i];

        var lo = Math.Clamp(minFret - 1, 1, 17);
        var hi = Math.Clamp(maxFret + 2, lo + 3, 19);
        var keyTitle = MusicTheoryCatalog.NoteName(tonic, preferFlats) + (isMinor ? " 小调" : " 大调");
        var sb = new StringBuilder();
        sb.AppendLine($"- 【精准指板品格速查表（{keyTitle} · {lo}–{hi}品，严禁自己心算品格，请直接查表取音！）】");

        string[] strNames = ["1弦(e)", "2弦(B)", "3弦(G)", "4弦(D)"];
        for (var tabStr = 0; tabStr < 4; tabStr++)
        {
            var openMidi = tuning.OpenMidi[5 - tabStr];
            var items = new List<string>();
            for (var f = lo; f <= hi; f++)
            {
                var pc = (openMidi + f) % 12;
                var offset = (pc - tonic + 12) % 12;
                if (degreeByOffset.TryGetValue(offset, out var deg))
                    items.Add($"{f}品={MusicTheoryCatalog.NoteName(pc, preferFlats)}({deg})");
            }
            if (items.Count > 0)
                sb.AppendLine($"  - {strNames[tabStr]}: {string.Join(", ", items)}");
        }

        if (!isMinor)
        {
            var b6Name = MusicTheoryCatalog.NoteName((tonic + 8) % 12, preferFlats);
            var b7Name = MusicTheoryCatalog.NoteName((tonic + 10) % 12, preferFlats);
            var b3Name = MusicTheoryCatalog.NoteName((tonic + 3) % 12, preferFlats);
            sb.AppendLine($"  - 常见借用/离调色彩靶向音：遇到 iv 小四级和弦必踩 b6={b6Name}；遇到 bVII 踩 b7={b7Name}；蓝调/微推色彩音 b3={b3Name}。");
        }
        else
        {
            var maj7Name = MusicTheoryCatalog.NoteName((tonic + 11) % 12, preferFlats);
            sb.AppendLine($"  - 常见和声小调靶向音：遇到属七和弦 V7 必踩导音 #7={maj7Name} 强烈解决回主音。");
        }

        return sb.ToString().TrimEnd();
    }

    public static string BuildElectricSoloPrompt(ElectricSoloPromptOptions? options = null)
    {
        var opt = options ?? new ElectricSoloPromptOptions();
        var refRaw = (opt.GuitaristReference ?? "").Trim();
        var matchedPreset = GuitaristReferencePresets.FirstOrDefault(p =>
            string.Equals(p.Id, refRaw, StringComparison.OrdinalIgnoreCase) ||
            string.Equals(p.Name, refRaw, StringComparison.OrdinalIgnoreCase));

        var guitaristLine = matchedPreset is not null
            ? $"- 【乐手语汇参考】：**{matchedPreset.Name}**（{matchedPreset.Cue}）——请借鉴其乐句呼吸、技巧语汇与情绪表达方式，同时以原曲本身的情感为第一优先，不要生搬硬套。"
            : !string.IsNullOrWhiteSpace(refRaw)
                ? $"- 【乐手语汇参考】：**{refRaw}**——请结合该乐手的典型演奏语汇、音色气质与乐句处理习惯来构思，同时以原曲本身的情感为第一优先。"
                : "- 【乐手语汇参考】：不限（请你先分析原曲的音乐风格与情绪色彩，主动推荐 1–2 位最契合这首歌的吉他手语汇或演奏气质供我选择）。";

        var tuningId = "standard";
        var exampleKey = "B";
        var contextBlocks = new StringBuilder();

        if (opt.CurrentSongSource is { } songSrc)
        {
            exampleKey = string.IsNullOrWhiteSpace(songSrc.ConcertKey) ? "B" : songSrc.ConcertKey;
            var bpmPart = songSrc.Bpm > 0 ? $" · 参考速度 {songSrc.Bpm} BPM" : "";
            var artistPart = string.IsNullOrWhiteSpace(songSrc.Artist) ? "" : $"（原唱：{songSrc.Artist}）";
            var capoNote = !string.IsNullOrWhiteSpace(songSrc.OriginalPlayKeySummary)
                ? $"\n  - 调性换算说明：原弹唱谱为 {songSrc.OriginalPlayKeySummary}，以下已换算为电吉他不夹变调夹的实际音高"
                : "";
            var progStr = string.Join(" → ", songSrc.ConcertChordProgression);
            contextBlocks.AppendLine($"""
- 【已附带当前曲谱上下文（免传图也可直接编配，若同时上传了其他乐谱图片请一并参考）】
  - 曲名：《{songSrc.Title}》{artistPart}
  - 实际调性：{songSrc.ConcertKey} 调{bpmPart}{capoNote}
  - 参考和弦进行：{progStr}
""");
        }

        if (opt.FretboardContext is { } fb)
        {
            tuningId = string.IsNullOrWhiteSpace(fb.TuningId) ? "standard" : fb.TuningId;
            if (opt.CurrentSongSource is null && !string.IsNullOrWhiteSpace(fb.KeyLabel))
                exampleKey = fb.KeyLabel;
            var progHint = fb.ProgressionChords is { Count: > 0 }
                ? $"\n  - 指板当前和弦进行：{string.Join(" → ", fb.ProgressionChords)}"
                : "";
            var songHint = !string.IsNullOrWhiteSpace(fb.SourceSongTitle)
                ? $"\n  - 关联曲目：《{fb.SourceSongTitle}》"
                : "";
            contextBlocks.AppendLine($"""
- 【指板软参考上下文（供参考，如编配需要可自由滑向相邻把位）】
  - 调性与音阶：{fb.KeyLabel}（{fb.ScaleName}）
  - 调弦：{fb.TuningName}（`"tuning": "{tuningId}"`）
  - 当前关注把位：{fb.PositionLabel}{songHint}{progHint}
""");
        }

        // Provide an optional deterministic fretboard lookup table whenever a concert key is already known
        var activeTuning = MusicTheoryCatalog.GetTuning(tuningId);
        if (opt.CurrentSongSource is { } csLut && ChordTranspose.ReadKey(csLut.ConcertKey) is { } csKey)
        {
            var lo = opt.FretboardContext?.MinFret ?? 5;
            var hi = opt.FretboardContext?.MaxFret ?? 14;
            contextBlocks.AppendLine(BuildFretboardLookupTable(csKey.Pitch, csKey.Minor, activeTuning, lo, hi));
        }
        else if (opt.FretboardContext is { } fbLut)
        {
            contextBlocks.AppendLine(BuildFretboardLookupTable(fbLut.TonicPitch, fbLut.IsMinor, activeTuning, fbLut.MinFret, fbLut.MaxFret));
        }

        var extraContext = contextBlocks.Length > 0 ? "\n" + contextBlocks.ToString().TrimEnd() : "";
        var firstChord = opt.CurrentSongSource?.ConcertChordProgression.FirstOrDefault() ?? exampleKey;
        var secondChord = opt.CurrentSongSource?.ConcertChordProgression.Skip(1).FirstOrDefault() ?? "F#";
        var exampleTitle = opt.CurrentSongSource is { } s ? $"{s.Title} (电吉他编配)" : "夜空中最亮的星 (电吉他编配)";
        var exampleArtist = opt.CurrentSongSource?.Artist ?? "逃跑计划";
        var exampleBpm = opt.CurrentSongSource is { Bpm: > 0 } sb ? sb.Bpm : 76;

        return $$"""
你是一位兼具音乐制作视野与扎实吉他演奏功底的职业电吉他编曲师。我将为你提供一首歌曲的线索（可能是弹唱谱/简谱/钢琴谱等非电吉他乐谱图片、下方附带的曲谱和弦，或仅仅是歌名），请你帮我创作并输出可导入《弦笺》软件的【电吉他六线谱】。

本次参考信息：
{{guitaristLine}}{{extraContext}}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
【第一阶段：先检索分析原曲并追问确认（暂不输出 JSON！）】
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
请不要急着直接吐出六线谱 JSON，先完成以下两步与我敲定方向：
1. **检索并分析原曲**：结合你的音乐知识或联网搜索，简短梳理这首歌的**原曲情绪色彩、标志性旋律记忆点、原版编曲层次与核心和声走向**（如果我上传了非电吉他谱图片，请先核对原图调号、变调夹换算后的实际音高与段落结构）。
2. **主动向我追问 3–4 个关键决策**，例如：
   - 想重点编配哪一段？（前奏 / 主歌铺底点缀 / 副歌加花 / 独立间奏 Solo / 尾奏）
   - 情绪张力希望偏向克制走心，还是层层递进到高音爆发？
   - 大致期望的小节数、演奏难度与把位倾向？（例如偏中把位稳健，还是冲高把位飙高音）
   - 若有多种编配气质或参考乐手语汇可选，请给出简明建议由我拍板。
> 兜底说明：如果我在发送本条消息时已经明确写着「直接出谱」，或我回复「按你建议直接出谱」，请你跳过追问，直接按你的最佳音乐判断进入第二阶段输出 JSON。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
【第二阶段：敲定方向后，严格按《弦笺》电吉他 JSON 结构出谱】
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
当我回复确认编配方向后，请**仅输出一个合法的 JSON 代码块（```json ... ```）**（不要截断），以便我直接粘贴导入《弦笺》：

```json
{
  "mode": "electric_solo",
  "title": "{{exampleTitle}}",
  "artist": "{{exampleArtist}}",
  "originalKey": "{{exampleKey}}",
  "selectedKey": "{{exampleKey}}",
  "capo": "",
  "bpm": {{exampleBpm}},
  "tuning": "{{tuningId}}",
  "sections": [
    {
      "kind": "interlude",
      "title": "电吉他编配 (1-4小节)",
      "time": "4/4",
      "cols": 8,
      "bars": [
        {
          "chords": [[0, "{{firstChord}}"], [4, "{{secondChord}}"]],
          "degrees": [[0, "I"], [4, "V"]],
          "notes": [
            [0, 3, "6s8"],
            [2, 2, "7", "~"],
            [4, 2, "9", "b~"],
            [6, 2, "7", "", "p"],
            [7, 3, "8"]
          ],
          "metas": [
            { "col": 2, "dur": "4", "accent": true },
            { "col": 4, "dur": "4" }
          ]
        }
      ]
    }
  ]
}
```

输出结构与可弹奏性硬约定（仅约束数据结构与吉他规范，不限制你的艺术发挥）：
1. 【小节上方保留原曲和弦标记】：每个小节请在 `chords` 中准确标出对应拍位的**原曲实际音高和弦**（如 `[[0, "B"], [4, "G#m7"]]`），软件会直接印在六线谱小节正上方，方便练琴时对照和弦靶向音。电吉他默认不夹变调夹（`"capo": ""`）。
2. 【弦号与网格精度】：
   - `notes` 中普通音符用 `[col, str, fret, tech?, link?]`，**`str`：`1` = 最细 1弦(e) ～ `6` = 最粗 6弦(E)**，绝不能写反！
   - `4/4` 默认 `cols: 8`（`3/4` 或 `6/8` 用 `6`/`12`）；**包含十六分快句、六连音或三十二分速弹的个别小节可单独写 `"cols": 16` / `24` / `32`（上限 `64`）**，保证谱面清晰不截断；`col` 严格落在 `0 .. cols-1`。
   - 保持真实吉他手手感：避免无意义的连续同弦同品机械连弹，善用长音、留白呼吸、跨弦把位衔接与和弦特征音（含借用/离调和弦特征音）。
3. 【《弦笺》标准技巧码与连音码】（省略为 `false` 的默认键）：
   - 第4项 `tech`：`"b"` 全音推弦、`"b~"` 推弦揉弦、`"b0.5"` 半音推弦、`"br"` 全音推放、`"b0.5r"` 半音推放、`"pb"` 预推弦、`"pbr"` 预推释放、`"~"` 揉弦、`"w~"` 宽揉弦、`"nh"` 自然泛音、`"ah"` 人工泛音、`"ph"` 捏泛音 P.H.、`"t"` 点弦、`"()"` 幽灵轻音、`"/"` 滑入、`"\\"` 滑出；前置倚音写进 `fret`（如 `"7s9"`/`"5h7"`），制音写 `"x"`。**无 `tech` 但有第5项 `link` 时第4项请填 `""`**。
   - 第5项 `link`（连向同弦下一音）：`"h"` 击弦、`"p"` 勾弦、`"s"` 滑音、`"tie"` 延音线。
   - `metas`（仅填非默认拍位）：`dur`（`"1"`/`"2"`/`"4"`/`"8"`/`"16"`/`"32"`/`"64"`）、`dot: true`、`rest: true`、`accent: true`、`pm: true`、`letRing: true`、`tuplet: 3`/`6`、`strum`（`"down"`/`"up"`/`"mute"`/`"slap"`/`"arpeggio"`）；反复小节支持 `repeatStart`/`repeatEnd`/`repeatCount`/`ending`。
   - `sections[].kind` 可按段落填 `"intro"` / `"interlude"` / `"outro"`；如整曲篇幅较长，可按段落分次输出，我在软件内点「追加到当前曲谱」即可拼接。
""" + "\n\n" + TabDetailsPrompt;
    }

    public static AiImportResult Parse(string rawText)
    {
        var json = ExtractJsonPayload(rawText);
        JsonDocument doc;
        try
        {
            doc = JsonDocument.Parse(json, new JsonDocumentOptions
            {
                AllowTrailingCommas = true,
                CommentHandling = JsonCommentHandling.Skip
            });
        }
        catch (JsonException ex)
        {
            throw new InvalidDataException($"JSON 格式有误（第 {ex.LineNumber + 1} 行附近）：可能是 AI 输出被截断或缺少括号/逗号。", ex);
        }

        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
                throw new InvalidDataException("根节点必须是 JSON 对象 { ... }。");

            SongModel song;
            string kindLabel;
            IReadOnlyList<string>? warnings = null;
            var refingeredCount = 0;
            var compactedLineCount = 0;
            IReadOnlySet<LyricLine>? vocalPartStarts = null;

            if (HasPropertyCI(root, "mode") || HasPropertyCI(root, "parts") || HasPropertyCI(root, "sections") || HasPropertyCI(root, "tabs"))
            {
                (song, kindLabel, warnings, refingeredCount, compactedLineCount, vocalPartStarts) = ParseCompactSong(root);
            }
            else if (HasPropertyCI(root, "lines") || HasPropertyCI(root, "tabSections"))
            {
                try
                {
                    song = JsonSerializer.Deserialize<SongModel>(json, NativeJsonOptions)
                           ?? throw new InvalidDataException("曲谱 JSON 内容为空或格式不正确。");
                }
                catch (JsonException ex)
                {
                    throw new InvalidDataException($"原生曲谱 JSON 解析失败（第 {ex.LineNumber + 1} 行附近）：{ex.Message}", ex);
                }
                song.Id = Guid.NewGuid().ToString("N");
                LibraryStore.NormalizeSong(song);
                kindLabel = song.Lines.Count > 0 ? "原生弦谱工程" : "原生指弹工程";
            }
            else if (HasPropertyCI(root, "bars"))
            {
                TabSection section;
                try
                {
                    section = JsonSerializer.Deserialize<TabSection>(json, NativeJsonOptions)
                              ?? throw new InvalidDataException("六线谱片段 JSON 内容为空或格式不正确。");
                }
                catch (JsonException ex)
                {
                    throw new InvalidDataException($"六线谱片段 JSON 解析失败（第 {ex.LineNumber + 1} 行附近）：{ex.Message}", ex);
                }
                section.Id = Guid.NewGuid().ToString("N");
                song = new SongModel
                {
                    Id = Guid.NewGuid().ToString("N"),
                    Title = string.IsNullOrWhiteSpace(section.Title) ? "导入指弹片段" : section.Title.Trim(),
                    OriginalKey = "C",
                    SelectedKey = "C",
                    Category = LibraryData.CategoryFingerstyle,
                    ShowTabSections = true,
                    TabSections = [section]
                };
                LibraryStore.NormalizeSong(song);
                kindLabel = "六线谱片段";
            }
            else
            {
                throw new InvalidDataException("未识别的曲谱结构，请使用本窗口提供的弹唱谱 / 指弹谱 / 电吉他 Solo Prompt 生成 JSON，或粘贴 .xianpu.json 内容。");
            }

            if (song.Lines.Count == 0 && song.TabSections.Count == 0)
                throw new InvalidDataException("未从 JSON 中解析出任何歌词行或六线谱小节，请检查 AI 返回内容是否完整。");

            var chordCount = song.Lines.Sum(l => l.Chords?.Count ?? 0);
            var barCount = song.TabSections.Sum(t => t.Bars?.Count ?? 0);
            return new AiImportResult(song, kindLabel, song.Lines.Count, chordCount, song.TabSections.Count, barCount,
                warnings, refingeredCount, compactedLineCount, vocalPartStarts);
        }
    }

    public static void MergeIntoSong(SongModel target, SongModel incoming)
    {
        var isTargetBlank = target.Lines.Count == 0 && target.TabSections.Count == 0;
        if (isTargetBlank)
        {
            if (string.IsNullOrWhiteSpace(target.Title) || target.Title == "未命名歌曲")
                target.Title = incoming.Title;
            if (string.IsNullOrWhiteSpace(target.Artist) && !string.IsNullOrWhiteSpace(incoming.Artist))
                target.Artist = incoming.Artist;
            if (target.Bpm <= 0 && incoming.Bpm > 0)
                target.Bpm = incoming.Bpm;
            if (!string.IsNullOrWhiteSpace(incoming.OriginalKey))
                target.OriginalKey = incoming.OriginalKey;
            if (!string.IsNullOrWhiteSpace(incoming.SelectedKey))
                target.SelectedKey = incoming.SelectedKey;
            if (string.IsNullOrWhiteSpace(target.Capo) && !string.IsNullOrWhiteSpace(incoming.Capo))
                target.Capo = incoming.Capo;
        }

        var lineOffset = target.Lines.Count;
        foreach (var line in incoming.Lines)
            target.Lines.Add(line.Clone());

        foreach (var sec in incoming.TabSections)
        {
            var cloned = sec.Clone();
            if (target.Lines.Count == 0)
            {
                cloned.Kind = TabSectionKind.Intro;
                cloned.InsertAfterLineIndex = -1;
            }
            else if (lineOffset > 0 && cloned.Kind == TabSectionKind.Intro)
            {
                // Appending a subsequent page whose TAB defaulted to Intro: place it after the existing page's last line
                cloned.Kind = TabSectionKind.Interlude;
                cloned.InsertAfterLineIndex = lineOffset - 1;
            }
            else if (cloned.InsertAfterLineIndex >= 0)
            {
                cloned.InsertAfterLineIndex += lineOffset;
            }
            target.TabSections.Add(cloned);
        }

        target.ShowTabSections = target.TabSections.Count > 0;
        LibraryStore.NormalizeSong(target);
    }

    private static string ExtractJsonPayload(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
            throw new InvalidDataException("请先粘贴 AI 返回的 JSON 内容。");

        var text = raw.Trim().TrimStart('\uFEFF');
        string? bestCandidate = null;
        foreach (Match match in FencedBlockRegex.Matches(text))
        {
            var candidate = match.Groups[1].Value.Trim();
            if (candidate.StartsWith('{') && candidate.EndsWith('}') &&
                (bestCandidate is null || candidate.Length > bestCandidate.Length))
            {
                bestCandidate = candidate;
            }
        }

        if (bestCandidate is not null)
            return bestCandidate;

        var firstBrace = text.IndexOf('{');
        var lastBrace = text.LastIndexOf('}');
        if (firstBrace >= 0 && lastBrace > firstBrace)
            return text[firstBrace..(lastBrace + 1)];

        throw new InvalidDataException("未识别到有效的 JSON 内容，请确认已完整复制包含 { ... } 的 AI 回复。");
    }

    private static (SongModel Song, string KindLabel, IReadOnlyList<string>? Warnings, int RefingeredCount,
        int CompactedLineCount, IReadOnlySet<LyricLine>? VocalPartStarts) ParseCompactSong(JsonElement root)
    {
        var mode = (GetStringCI(root, "mode") ?? "").Trim();
        var vocalPartStarts = mode.Equals("vocal", StringComparison.OrdinalIgnoreCase) ? new HashSet<LyricLine>() : null;
        var title = GetStringCI(root, "title") ?? "未命名歌曲";
        var artist = GetStringCI(root, "artist") ?? "";
        var bpm = ParseBpmField(root);
        var originalKey = GetStringCI(root, "originalKey") ?? "C";
        var selectedKey = GetStringCI(root, "selectedKey") ?? GetStringCI(root, "playKey");
        if (string.IsNullOrWhiteSpace(selectedKey))
            selectedKey = originalKey;
        var capo = GetStringCI(root, "capo") ?? "";

        var isElectricTab = mode.Equals("electric_tab", StringComparison.OrdinalIgnoreCase) ||
                            mode.Equals("electric-tab", StringComparison.OrdinalIgnoreCase);

        var isElectricSolo = !isElectricTab &&
                             (mode.Equals("electric_solo", StringComparison.OrdinalIgnoreCase) ||
                              mode.Equals("electric-solo", StringComparison.OrdinalIgnoreCase) ||
                              mode.Equals("electric_arrange", StringComparison.OrdinalIgnoreCase) ||
                              mode.Equals("solo", StringComparison.OrdinalIgnoreCase) ||
                              mode.Equals("electric", StringComparison.OrdinalIgnoreCase));

        var song = new SongModel
        {
            Id = Guid.NewGuid().ToString("N"),
            Title = string.IsNullOrWhiteSpace(title) ? "未命名歌曲" : title.Trim(),
            Artist = artist.Trim(),
            Bpm = bpm,
            OriginalKey = string.IsNullOrWhiteSpace(originalKey) ? "C" : originalKey.Trim(),
            SelectedKey = string.IsNullOrWhiteSpace(selectedKey) ? "C" : selectedKey.Trim(),
            Capo = capo.Trim(),
            ColumnMode = 0,
            ChordDisplayMode = "name"
        };

        if (TryGetPropCI(root, "parts", out var partsEl) && partsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var partEl in partsEl.EnumerateArray())
            {
                if (partEl.ValueKind != JsonValueKind.Object) continue;
                var partTitle = GetStringCI(partEl, "title") ?? "";
                var repeat = GetIntCI(partEl, "repeat") ?? 1;
                if (!TryGetPropCI(partEl, "lines", out var partLinesEl) || partLinesEl.ValueKind != JsonValueKind.Array)
                    continue;

                var firstInPart = true;
                foreach (var lineEl in partLinesEl.EnumerateArray())
                {
                    var parsedLine = ParseCompactLyricLine(lineEl);
                    if (parsedLine is null) continue;
                    if (firstInPart)
                    {
                        parsedLine.PartTitle = partTitle.Trim();
                        parsedLine.RepeatCount = Math.Clamp(repeat, 1, 16);
                        vocalPartStarts?.Add(parsedLine);
                        firstInPart = false;
                    }
                    song.Lines.Add(parsedLine);
                }
            }
        }
        else if (TryGetPropCI(root, "lines", out var linesEl) && linesEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var lineEl in linesEl.EnumerateArray())
            {
                var parsedLine = ParseCompactLyricLine(lineEl);
                if (parsedLine is not null)
                    song.Lines.Add(parsedLine);
            }
        }

        var isFingerstyle = !isElectricSolo && !isElectricTab &&
                            (mode.Equals("fingerstyle", StringComparison.OrdinalIgnoreCase) ||
                             (song.Lines.Count == 0 && TryGetPropCI(root, "sections", out _)));

        if (TryGetPropCI(root, "sections", out var sectionsEl) && sectionsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var secEl in sectionsEl.EnumerateArray())
            {
                var tabSec = ParseCompactTabSection(secEl, song.Lines.Count, isFingerstyle, isElectricSolo || isElectricTab);
                if (tabSec is not null)
                    song.TabSections.Add(tabSec);
            }
        }

        if (TryGetPropCI(root, "tabs", out var tabsEl) && tabsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var secEl in tabsEl.EnumerateArray())
            {
                var tabSec = ParseCompactTabSection(secEl, song.Lines.Count, isFingerstyle, isElectricSolo || isElectricTab);
                if (tabSec is not null)
                    song.TabSections.Add(tabSec);
            }
        }

        song.ShowTabSections = song.TabSections.Count > 0;
        song.Category = (isElectricTab || isElectricSolo)
            ? LibraryData.CategoryElectricSolo
            : (isFingerstyle || (song.Lines.Count == 0 && song.TabSections.Count > 0))
                ? LibraryData.CategoryFingerstyle
                : LibraryData.CategoryVocal;

        var compactedLineCount = LyricLineEditHelper.CompactSpacedCjkLyrics(song);
        LibraryStore.NormalizeSong(song);
        ChordVoicingOptimizer.OptimizeSong(song);

        IReadOnlyList<string>? warnings = null;
        var refingeredCount = 0;
        if (isElectricSolo && song.TabSections.Count > 0)
        {
            var style = GetStringCI(root, "style");
            var posRange = GetStringCI(root, "positionRange");
            var tuningId = GetStringCI(root, "tuning");
            (warnings, refingeredCount) = AuditElectricSoloSong(song, style, posRange, tuningId);
        }

        var kindLabel = isElectricTab
            ? "电吉他谱"
            : isElectricSolo
                ? (song.Lines.Count > 0 ? "电吉他编排（含弹唱）" : "电吉他编排")
                : song.Lines.Count > 0 && song.TabSections.Count > 0
                    ? "弹唱谱（含六线谱）"
                    : isFingerstyle || song.Lines.Count == 0
                        ? "指弹谱"
                    : "弹唱谱";

        return (song, kindLabel, warnings, refingeredCount, compactedLineCount, vocalPartStarts);
    }

    private static int ParseBpmField(JsonElement root)
    {
        var direct = GetIntCI(root, "bpm") ?? GetIntCI(root, "tempo");
        if (direct is > 0)
            return direct.Value;
        var rawStr = GetStringCI(root, "bpm") ?? GetStringCI(root, "tempo");
        if (!string.IsNullOrWhiteSpace(rawStr))
        {
            var m = LeadingIntRegex.Match(rawStr);
            if (m.Success && int.TryParse(m.Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed) && parsed > 0)
                return parsed;
        }
        return 0;
    }

    private static LyricLine? ParseCompactLyricLine(JsonElement lineEl)
    {
        if (lineEl.ValueKind == JsonValueKind.String)
        {
            var raw = lineEl.GetString() ?? "";
            ParseInlineChordLine(raw, out var text, out var chords);
            return new LyricLine { Text = text, Chords = chords };
        }

        if (lineEl.ValueKind != JsonValueKind.Object)
            return null;

        var rawMain = GetStringCI(lineEl, "main")
                      ?? GetStringCI(lineEl, "text")
                      ?? GetStringCI(lineEl, "lyric")
                      ?? "";
        ParseInlineChordLine(rawMain, out var mainText, out var mainChords);

        if (mainChords.Count == 0 && TryGetPropCI(lineEl, "chords", out var chordsEl) && chordsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var chEl in chordsEl.EnumerateArray())
            {
                if (chEl.ValueKind != JsonValueKind.Object) continue;
                var chName = GetStringCI(chEl, "name");
                var pos = GetIntCI(chEl, "position") ?? GetIntCI(chEl, "pos") ?? 0;
                var before = GetBoolCI(chEl, "beforeChar") ?? GetBoolCI(chEl, "before") ?? false;
                if (string.IsNullOrWhiteSpace(chName)) continue;
                var normalized = ChordCatalog.NormalizeChordName(chName);
                mainChords.Add(new ChordPlacement
                {
                    Position = Math.Clamp(pos, 0, mainText.Length),
                    BeforeChar = before,
                    Name = normalized,
                    ShapeId = ChordCatalog.ByName(normalized)?.Id ?? ""
                });
            }
            mainChords.Sort((a, b) =>
            {
                var cmp = a.Position.CompareTo(b.Position);
                return cmp != 0 ? cmp : (a.BeforeChar == b.BeforeChar ? 0 : (a.BeforeChar ? -1 : 1));
            });
        }

        var altLyrics = new List<string>();
        if (TryGetPropCI(lineEl, "alt", out var altEl) || TryGetPropCI(lineEl, "altLyrics", out altEl))
        {
            if (altEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in altEl.EnumerateArray())
                {
                    if (item.ValueKind != JsonValueKind.String) continue;
                    ParseInlineChordLine(item.GetString() ?? "", out var cleanAlt, out _);
                    altLyrics.Add(NormalizeAiAltLyric(rawMain, mainText, cleanAlt));
                }
            }
            else if (altEl.ValueKind == JsonValueKind.String)
            {
                ParseInlineChordLine(altEl.GetString() ?? "", out var cleanAlt, out _);
                altLyrics.Add(NormalizeAiAltLyric(rawMain, mainText, cleanAlt));
            }
        }

        var partTitle = GetStringCI(lineEl, "partTitle") ?? "";
        var repeat = GetIntCI(lineEl, "repeat") ?? 1;

        return new LyricLine
        {
            Text = mainText,
            Chords = mainChords,
            AltLyrics = altLyrics,
            PartTitle = partTitle.Trim(),
            RepeatCount = Math.Clamp(repeat, 1, 16)
        };
    }

    private static string NormalizeAiAltLyric(string rawMain, string mainText, string cleanAlt)
    {
        if (string.IsNullOrEmpty(cleanAlt) || !InlineChordRegex.IsMatch(rawMain))
            return cleanAlt;

        // If main starts directly with an inline [Chord] (no pickup word before '['),
        // any leading spaces in alt were inserted by the LLM to sit beneath '[Chord]'.
        if (!mainText.StartsWith(' ') && rawMain.AsSpan().TrimStart().StartsWith("[", StringComparison.Ordinal))
            cleanAlt = cleanAlt.TrimStart();

        // If plain mainText does not contain multi-space runs, strip chord-padding spaces inside alt:
        // 2+ spaces between CJK characters collapse to "", and any remaining 2+ spaces collapse to " ".
        if (!mainText.Contains("  ", StringComparison.Ordinal))
        {
            cleanAlt = CjkMultiSpaceRegex.Replace(cleanAlt, "");
            cleanAlt = InteriorMultiSpaceRegex.Replace(cleanAlt, " ");
        }

        return cleanAlt;
    }

    private static void ParseInlineChordLine(string rawLine, out string plainText, out List<ChordPlacement> chords)
    {
        chords = [];
        if (string.IsNullOrEmpty(rawLine))
        {
            plainText = "";
            return;
        }

        var normalizedInput = rawLine.Replace("\r", "", StringComparison.Ordinal).Replace("\n", "", StringComparison.Ordinal);
        var sb = new StringBuilder(normalizedInput.Length);
        var cursor = 0;

        foreach (Match match in InlineChordRegex.Matches(normalizedInput))
        {
            if (match.Index > cursor)
                sb.Append(normalizedInput, cursor, match.Index - cursor);

            var hasCaret = match.Groups[1].Value == "^";
            var rawChord = match.Groups[2].Value.Trim();
            if (!string.IsNullOrEmpty(rawChord) && IsChordTokenCandidate(rawChord))
            {
                var chordName = ChordCatalog.NormalizeChordName(rawChord);
                if (!string.IsNullOrWhiteSpace(chordName))
                {
                    chords.Add(new ChordPlacement
                    {
                        Position = sb.Length,
                        BeforeChar = hasCaret,
                        Name = chordName,
                        ShapeId = ChordCatalog.ByName(chordName)?.Id ?? ""
                    });
                    cursor = match.Index + match.Length;
                    continue;
                }
            }

            // Literal non-chord bracketed text stays untouched
            sb.Append(match.Value);
            cursor = match.Index + match.Length;
        }

        if (cursor < normalizedInput.Length)
            sb.Append(normalizedInput, cursor, normalizedInput.Length - cursor);

        // Trim only trailing whitespace so leading spaces on stacked alt lines remain aligned
        plainText = sb.ToString().TrimEnd();
        foreach (var chord in chords)
            chord.Position = Math.Clamp(chord.Position, 0, plainText.Length);

        chords = chords
            .OrderBy(c => c.Position)
            .ThenBy(c => c.BeforeChar ? 0 : 1)
            .ToList();
    }

    private static bool IsChordTokenCandidate(string token) =>
        token.Length > 0 && token[0] is >= 'A' and <= 'G' or >= 'a' and <= 'g';

    private static TabSection? ParseCompactTabSection(JsonElement secEl, int songLineCount, bool isFingerstyle, bool isElectricSolo = false)
    {
        if (secEl.ValueKind != JsonValueKind.Object) return null;

        var kindRaw = GetStringCI(secEl, "kind") ?? "";
        var insertAfter = GetIntCI(secEl, "insertAfterLine") ?? GetIntCI(secEl, "afterLine");
        var kind = kindRaw.Trim().ToLowerInvariant() switch
        {
            "interlude" or "间奏" => TabSectionKind.Interlude,
            "outro" or "尾奏" => TabSectionKind.Outro,
            "intro" or "前奏" => TabSectionKind.Intro,
            _ => songLineCount > 0 && insertAfter is >= 0 ? TabSectionKind.Interlude : TabSectionKind.Intro
        };

        var defaultTitle = isElectricSolo
            ? "Solo 主奏段"
            : isFingerstyle
                ? "指弹段"
                : kind switch
                {
                    TabSectionKind.Interlude => "间奏",
                    TabSectionKind.Outro => "尾奏",
                    _ => "前奏"
                };

        var title = GetStringCI(secEl, "title");
        var timeSig = GetStringCI(secEl, "time") ?? GetStringCI(secEl, "timeSignature") ?? "4/4";
        var cols = Math.Clamp(GetIntCI(secEl, "cols") ?? GetIntCI(secEl, "columnsPerBar") ?? 8, 4, TabSection.MaxColumnsPerBar);
        var showRhythm = GetBoolCI(secEl, "showRhythm") ?? GetBoolCI(secEl, "showRhythmStems") ?? true;

        var bars = new List<TabBar>();
        if (TryGetPropCI(secEl, "bars", out var barsEl) && barsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var barEl in barsEl.EnumerateArray())
            {
                var bar = ParseCompactTabBar(barEl, cols);
                if (bar is not null)
                    bars.Add(bar);
            }
        }

        if (bars.Count == 0)
            return null;

        return new TabSection
        {
            Id = Guid.NewGuid().ToString("N"),
            Kind = kind,
            Title = string.IsNullOrWhiteSpace(title) ? defaultTitle : title.Trim(),
            InsertAfterLineIndex = kind == TabSectionKind.Intro
                ? -1
                : kind == TabSectionKind.Outro
                    ? Math.Max(-1, songLineCount - 1)
                    : (insertAfter ?? 0),
            TimeSignature = string.IsNullOrWhiteSpace(timeSig) ? "4/4" : timeSig.Trim(),
            ColumnsPerBar = cols,
            ShowRhythmStems = showRhythm,
            Bars = bars
        };
    }

    private static TabBar? ParseCompactTabBar(JsonElement barEl, int defaultCols)
    {
        if (barEl.ValueKind != JsonValueKind.Object) return null;

        var explicitCols = GetIntCI(barEl, "cols") ?? GetIntCI(barEl, "columnCount");
        var barCols = Math.Clamp(explicitCols ?? defaultCols, 1, TabSection.MaxColumnsPerBar);
        if (explicitCols is null)
        {
            var maxSeenCol = FindMaxColumnIndexInBarJson(barEl);
            if (maxSeenCol >= barCols)
                barCols = SnapColumnCountToGrid(Math.Min(maxSeenCol + 1, TabSection.MaxColumnsPerBar));
        }
        var repeatCount = Math.Clamp(GetIntCI(barEl, "repeatCount") ?? 2, 2, 16);
        var alternateEnding = ParseAlternateEnding(barEl);

        var bar = new TabBar
        {
            ColumnCount = barCols,
            Marker = GetStringCI(barEl, "marker"),
            TimeSignature = GetStringCI(barEl, "time") ?? GetStringCI(barEl, "timeSignature"),
            RepeatStart = GetBoolCI(barEl, "repeatStart") ?? false,
            RepeatEnd = GetBoolCI(barEl, "repeatEnd") ?? false,
            RepeatCount = repeatCount,
            AlternateEnding = alternateEnding
        };

        if (TryGetPropCI(barEl, "chords", out var chordsEl) && chordsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var chEl in chordsEl.EnumerateArray())
            {
                if (chEl.ValueKind == JsonValueKind.Array && chEl.GetArrayLength() >= 2)
                {
                    var col = ReadJsonInt(chEl[0]) ?? 0;
                    var text = ReadJsonString(chEl[1]);
                    if (!string.IsNullOrWhiteSpace(text))
                        bar.ChordMarks.Add(new TabChordMark { Column = Math.Clamp(col, 0, barCols - 1), Text = text.Trim() });
                }
                else if (chEl.ValueKind == JsonValueKind.Object)
                {
                    var col = GetIntCI(chEl, "col") ?? GetIntCI(chEl, "column") ?? 0;
                    var text = GetStringCI(chEl, "text") ?? GetStringCI(chEl, "name");
                    if (!string.IsNullOrWhiteSpace(text))
                        bar.ChordMarks.Add(new TabChordMark { Column = Math.Clamp(col, 0, barCols - 1), Text = text.Trim() });
                }
            }
        }

        if (TryGetPropCI(barEl, "degrees", out var degreesEl) && degreesEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var degEl in degreesEl.EnumerateArray())
            {
                int? col = null;
                string? degText = null;
                if (degEl.ValueKind == JsonValueKind.Array && degEl.GetArrayLength() >= 2)
                {
                    col = ReadJsonInt(degEl[0]);
                    degText = ReadJsonString(degEl[1]);
                }
                else if (degEl.ValueKind == JsonValueKind.Object)
                {
                    col = GetIntCI(degEl, "col") ?? GetIntCI(degEl, "column") ?? 0;
                    degText = GetStringCI(degEl, "degree") ?? GetStringCI(degEl, "text") ?? GetStringCI(degEl, "roman");
                }
                if (col is null || string.IsNullOrWhiteSpace(degText)) continue;

                var clampedCol = Math.Clamp(col.Value, 0, barCols - 1);
                var cleanDeg = degText.Trim();
                var existing = bar.ChordMarks.FirstOrDefault(m => m.Column == clampedCol);
                if (existing is not null)
                {
                    if (!existing.Text.Contains('(', StringComparison.Ordinal) &&
                        !existing.Text.Contains('（', StringComparison.Ordinal))
                    {
                        existing.Text = $"{existing.Text} ({cleanDeg})";
                    }
                }
                else
                {
                    bar.ChordMarks.Add(new TabChordMark { Column = clampedCol, Text = cleanDeg });
                }
            }
        }

        if (TryGetPropCI(barEl, "notes", out var notesEl) && notesEl.ValueKind == JsonValueKind.Array)
        {
            var rawNotes = new List<(int Col, int RawStr, string RawFret, string? Tech, string? Link, string? Grace, string? GraceLink, TabBendPoint[]? BendCurve)>();
            foreach (var nEl in notesEl.EnumerateArray())
            {
                if (nEl.ValueKind == JsonValueKind.Array && nEl.GetArrayLength() >= 3)
                {
                    var col = ReadJsonInt(nEl[0]);
                    var rawStr = ReadJsonInt(nEl[1]);
                    var rawFret = ReadJsonString(nEl[2]);
                    if (col is null || rawStr is null || string.IsNullOrWhiteSpace(rawFret)) continue;
                    var tech = nEl.GetArrayLength() >= 4 ? ReadJsonString(nEl[3]) : null;
                    var link = nEl.GetArrayLength() >= 5 ? ReadJsonString(nEl[4]) : null;
                    rawNotes.Add((col.Value, rawStr.Value, rawFret.Trim(), tech, link, null, null, null));
                }
                else if (nEl.ValueKind == JsonValueKind.Object)
                {
                    var col = GetIntCI(nEl, "col") ?? GetIntCI(nEl, "column");
                    var rawStr = GetIntCI(nEl, "str") ?? GetIntCI(nEl, "string") ?? GetIntCI(nEl, "stringIndex");
                    var rawFret = GetStringCI(nEl, "fret");
                    if (col is null || rawStr is null || string.IsNullOrWhiteSpace(rawFret)) continue;
                    var tech = GetStringCI(nEl, "tech") ?? GetStringCI(nEl, "technique");
                    var link = GetStringCI(nEl, "link") ?? GetStringCI(nEl, "linkToNext");
                    var grace = GetStringCI(nEl, "grace") ?? GetStringCI(nEl, "graceFret");
                    var graceLink = GetStringCI(nEl, "graceLink");
                    rawNotes.Add((col.Value, rawStr.Value, rawFret.Trim(), tech, link, grace, graceLink, ParseBendCurve(nEl)));
                }
            }

            if (rawNotes.Count > 0)
            {
                var useZeroBased = rawNotes.Any(r => r.RawStr == 0) && rawNotes.All(r => r.RawStr is >= 0 and <= 5);
                foreach (var item in rawNotes)
                {
                    var strIdx = Math.Clamp(useZeroBased ? item.RawStr : item.RawStr - 1, 0, 5);
                    var note = new TabNote
                    {
                        Column = Math.Clamp(item.Col, 0, barCols - 1),
                        StringIndex = strIdx,
                        BendCurve = item.BendCurve
                    };
                    ParseCompactNoteFret(item.RawFret, note);

                    if (!string.IsNullOrWhiteSpace(item.Grace))
                    {
                        note.GraceFret = item.Grace.Trim();
                        note.GraceLink = ParseLinkToken(item.GraceLink) is var gl && gl != TabLinkKind.None
                            ? gl
                            : TabLinkKind.Slide;
                    }

                    var parsedTech = ParseTechniqueToken(item.Tech);
                    var parsedLink = ParseLinkToken(item.Link);
                    if (parsedTech != TabNoteTechnique.None)
                    {
                        note.Technique = parsedTech;
                    }
                    else if (parsedLink == TabLinkKind.None && !string.IsNullOrWhiteSpace(item.Tech))
                    {
                        // Resilient fallback: if AI wrote 4-item [col, str, fret, "h"] omitting "", recognize link token cleanly
                        var fallbackLink = ParseLinkToken(item.Tech);
                        if (fallbackLink != TabLinkKind.None)
                            parsedLink = fallbackLink;
                    }

                    note.LinkToNext = parsedLink;
                    if (!string.IsNullOrWhiteSpace(note.Fret))
                        bar.Notes.Add(note);
                }
            }
        }

        if (TryGetPropCI(barEl, "metas", out var metasEl) && metasEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var mEl in metasEl.EnumerateArray())
            {
                if (mEl.ValueKind != JsonValueKind.Object) continue;
                var col = GetIntCI(mEl, "col") ?? GetIntCI(mEl, "column");
                if (col is null) continue;
                var tuplet = GetIntCI(mEl, "tuplet") ?? GetIntCI(mEl, "tupletGroup") ?? 0;
                var meta = new TabColumnMeta
                {
                    Column = Math.Clamp(col.Value, 0, barCols - 1),
                    Duration = ParseDurationToken(GetStringCI(mEl, "dur") ?? GetStringCI(mEl, "duration")),
                    Dotted = GetBoolCI(mEl, "dot") ?? GetBoolCI(mEl, "dotted") ?? false,
                    IsRest = GetBoolCI(mEl, "rest") ?? GetBoolCI(mEl, "isRest") ?? false,
                    Strum = ParseStrumToken(GetStringCI(mEl, "strum")),
                    PalmMute = GetBoolCI(mEl, "pm") ?? GetBoolCI(mEl, "palmMute") ?? false,
                    LetRing = GetBoolCI(mEl, "letRing") ?? GetBoolCI(mEl, "ring") ?? false,
                    Accent = GetBoolCI(mEl, "accent") ?? false,
                    TupletGroup = tuplet is >= 2 and <= 7 ? tuplet : 0
                };
                if (meta.Duration != TabDuration.Auto || meta.Dotted || meta.IsRest ||
                    meta.Strum != TabStrumKind.None || meta.PalmMute ||
                    meta.LetRing || meta.Accent || meta.TupletGroup > 0)
                {
                    bar.ColumnMetas.Add(meta);
                }
            }
        }

        return bar;
    }

    private static TabBendPoint[]? ParseBendCurve(JsonElement note)
    {
        if (!TryGetPropCI(note, "bendCurve", out var curve) || curve.ValueKind != JsonValueKind.Array)
            return null;

        var points = new List<TabBendPoint>();
        foreach (var point in curve.EnumerateArray())
        {
            if (TryGetPropCI(point, "position", out var position) && position.ValueKind == JsonValueKind.Number &&
                position.TryGetDouble(out var ratio) && ratio is >= 0 and <= 1 &&
                TryGetPropCI(point, "semitones", out var semitones) && semitones.ValueKind == JsonValueKind.Number &&
                semitones.TryGetDouble(out var offset) && double.IsFinite(offset))
                points.Add(new TabBendPoint(ratio, offset));
        }
        return points.Count > 0 ? points.ToArray() : null;
    }

    private static int FindMaxColumnIndexInBarJson(JsonElement barEl)
    {
        var maxCol = -1;
        void Consider(int? col)
        {
            if (col.HasValue && col.Value > maxCol)
                maxCol = col.Value;
        }

        if (TryGetPropCI(barEl, "notes", out var notesEl) && notesEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var nEl in notesEl.EnumerateArray())
            {
                if (nEl.ValueKind == JsonValueKind.Array && nEl.GetArrayLength() >= 1)
                    Consider(ReadJsonInt(nEl[0]));
                else if (nEl.ValueKind == JsonValueKind.Object)
                    Consider(GetIntCI(nEl, "col") ?? GetIntCI(nEl, "column"));
            }
        }

        if (TryGetPropCI(barEl, "metas", out var metasEl) && metasEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var mEl in metasEl.EnumerateArray())
            {
                if (mEl.ValueKind == JsonValueKind.Object)
                    Consider(GetIntCI(mEl, "col") ?? GetIntCI(mEl, "column"));
            }
        }

        if (TryGetPropCI(barEl, "chords", out var chordsEl) && chordsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var chEl in chordsEl.EnumerateArray())
            {
                if (chEl.ValueKind == JsonValueKind.Array && chEl.GetArrayLength() >= 1)
                    Consider(ReadJsonInt(chEl[0]));
                else if (chEl.ValueKind == JsonValueKind.Object)
                    Consider(GetIntCI(chEl, "col") ?? GetIntCI(chEl, "column"));
            }
        }

        return maxCol;
    }

    private static int SnapColumnCountToGrid(int requiredCount)
    {
        if (requiredCount <= 8) return 8;
        if (requiredCount <= 12) return 12;
        if (requiredCount <= 16) return 16;
        if (requiredCount <= 24) return 24;
        if (requiredCount <= 32) return 32;
        if (requiredCount <= 48) return 48;
        return TabSection.MaxColumnsPerBar;
    }

    private static int ParseAlternateEnding(JsonElement barEl)
    {
        var rawInt = GetIntCI(barEl, "ending") ?? GetIntCI(barEl, "alternateEnding") ?? GetIntCI(barEl, "volta");
        if (rawInt is 1 or 2)
            return rawInt.Value;
        var rawStr = GetStringCI(barEl, "ending") ?? GetStringCI(barEl, "alternateEnding") ?? GetStringCI(barEl, "volta");
        if (!string.IsNullOrWhiteSpace(rawStr))
        {
            var m = LeadingIntRegex.Match(rawStr);
            if (m.Success && int.TryParse(m.Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed) && parsed is 1 or 2)
                return parsed;
        }
        return 0;
    }

    private static (IReadOnlyList<string>? Warnings, int RefingeredCount) AuditElectricSoloSong(
        SongModel song,
        string? style,
        string? positionRange,
        string? tuningId)
    {
        var tuning = MusicTheoryCatalog.GetTuning(string.IsNullOrWhiteSpace(tuningId) ? "standard" : tuningId.Trim());
        var capo = GuitarAudioService.ParseCapoFret(song.Capo);

        int? targetMinFret = null;
        int? targetMaxFret = null;
        if (!string.IsNullOrWhiteSpace(positionRange))
        {
            var rm = FretRangeRegex.Match(positionRange);
            if (rm.Success &&
                int.TryParse(rm.Groups[1].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var f1) &&
                int.TryParse(rm.Groups[2].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var f2))
            {
                targetMinFret = Math.Min(f1, f2);
                targetMaxFret = Math.Max(f1, f2);
            }
        }

        var warnings = new List<string>();
        var refingeredCount = 0;
        var clampedOutOfRangeCount = 0;

        // Pass 1: Clamp impossible frets (>24) and auto-refinger extreme un-slid single-note jumps (>=6 frets) using exact same-MIDI alternatives
        foreach (var section in song.TabSections)
        {
            TabNote? prevSingleNote = null;
            var prevFret = 0;
            var prevGlobalCol = -100;
            var globalColBase = 0;

            foreach (var bar in section.Bars)
            {
                var restCols = bar.ColumnMetas.Where(m => m.IsRest).Select(m => m.Column).ToHashSet();
                var notesByCol = bar.Notes
                    .Where(n => n.StringIndex is >= 0 and <= 5 && n.Column >= 0 && n.Column < bar.ColumnCount)
                    .GroupBy(n => n.Column)
                    .OrderBy(g => g.Key)
                    .ToList();

                foreach (var group in notesByCol)
                {
                    var col = group.Key;
                    var colNotes = group.ToList();
                    foreach (var n in colNotes)
                    {
                        if (TryParseStrictFret(n.Fret, out var rawFret) && rawFret > 24)
                        {
                            n.Fret = "24";
                            clampedOutOfRangeCount++;
                        }
                    }

                    if (restCols.Contains(col) || colNotes.Count != 1)
                    {
                        prevSingleNote = null;
                        continue;
                    }

                    var note = colNotes[0];
                    if (!TryParseStrictFret(note.Fret, out var fret) ||
                        note.Technique is TabNoteTechnique.NaturalHarmonic or TabNoteTechnique.ArtificialHarmonic)
                    {
                        prevSingleNote = null;
                        continue;
                    }

                    var globalCol = globalColBase + col;
                    var canCheckJump = prevSingleNote is not null &&
                                       (globalCol - prevGlobalCol) <= Math.Max(4, bar.ColumnCount) &&
                                       prevSingleNote.LinkToNext == TabLinkKind.None &&
                                       note.LinkToNext == TabLinkKind.None &&
                                       string.IsNullOrEmpty(note.GraceFret) &&
                                       Math.Abs(fret - prevFret) >= 6;

                    if (canCheckJump && prevSingleNote is not null)
                    {
                        var exactMidi = tuning.OpenMidi[5 - note.StringIndex] + capo + fret;
                        var bestStr = -1;
                        var bestFret = -1;
                        var bestScore = int.MaxValue;
                        var oldJump = Math.Abs(fret - prevFret);

                        for (var candStr = 0; candStr <= 3; candStr++) // 1-4 strings lead zone
                        {
                            var candFret = exactMidi - tuning.OpenMidi[5 - candStr] - capo;
                            if (candFret is < 1 or > 21) continue;
                            var newJump = Math.Abs(candFret - prevFret);
                            if (newJump > 4 || (oldJump - newJump) < 3) continue;

                            var inTarget = targetMinFret is null || targetMaxFret is null ||
                                           (candFret >= targetMinFret.Value && candFret <= targetMaxFret.Value);
                            var score = newJump * 10
                                        + (inTarget ? 0 : 12)
                                        + (candStr <= 2 ? 0 : 6)
                                        + Math.Abs(candStr - prevSingleNote.StringIndex) * 2;
                            if (score < bestScore)
                            {
                                bestScore = score;
                                bestStr = candStr;
                                bestFret = candFret;
                            }
                        }

                        if (bestStr >= 0)
                        {
                            note.StringIndex = bestStr;
                            note.Fret = bestFret.ToString(CultureInfo.InvariantCulture);
                            fret = bestFret;
                            refingeredCount++;
                        }
                    }

                    prevSingleNote = note;
                    prevFret = fret;
                    prevGlobalCol = globalCol;
                }

                globalColBase += Math.Max(1, bar.ColumnCount);
            }
        }

        if (clampedOutOfRangeCount > 0)
            warnings.Add($"检测到 {clampedOutOfRangeCount} 处超出 24 品范围的音符，已自动截断至 24 品。");

        // Pass 2: Out-of-key / out-of-chord pitch sanity diagnostics (advisory, non-blocking)
        var parsedKey = ChordTranspose.ReadKey(song.SelectedKey) ?? ChordTranspose.ReadKey(song.OriginalKey);
        if (parsedKey is { } pk)
        {
            var concertTonic = ((pk.Pitch + capo) % 12 + 12) % 12;
            var preferFlats = MusicTheoryCatalog.PreferFlatsForTonic(concertTonic);
            int[] baseIntervals = pk.Minor
                ? [0, 2, 3, 5, 7, 8, 9, 10, 11] // Natural + harmonic + melodic minor tones
                : [0, 2, 4, 5, 7, 9, 11];        // Major diatonic scale
            var allowedKeyPcs = baseIntervals.Select(i => (concertTonic + i) % 12).ToHashSet();

            if (!string.IsNullOrWhiteSpace(style) &&
                (style.Contains("blues", StringComparison.OrdinalIgnoreCase) || style.Contains("蓝调", StringComparison.Ordinal)))
            {
                allowedKeyPcs.Add((concertTonic + 3) % 12);
                allowedKeyPcs.Add((concertTonic + 6) % 12);
                allowedKeyPcs.Add((concertTonic + 10) % 12);
            }

            var suspicious = new List<string>();
            var globalBarNo = 0;
            HashSet<int> activeChordPcs = [];

            foreach (var section in song.TabSections)
            {
                foreach (var bar in section.Bars)
                {
                    globalBarNo++;
                    var chordMarks = bar.ChordMarks.OrderBy(m => m.Column).ToList();
                    var chordIdx = 0;

                    foreach (var note in bar.Notes.OrderBy(n => n.Column).ThenBy(n => n.StringIndex))
                    {
                        while (chordIdx < chordMarks.Count && chordMarks[chordIdx].Column <= note.Column)
                        {
                            var sym = TabPainter.ExtractBaseChordSymbol(chordMarks[chordIdx].Text);
                            if (!string.IsNullOrWhiteSpace(sym) && ChordVoicingEngine.TryParseChord(sym, out var parsedChord))
                                activeChordPcs = parsedChord.AllPitches.Select(p => (p + capo) % 12).ToHashSet();
                            chordIdx++;
                        }

                        if (note.StringIndex is < 0 or > 5 ||
                            note.Technique is TabNoteTechnique.NaturalHarmonic or TabNoteTechnique.ArtificialHarmonic or TabNoteTechnique.PinchHarmonic ||
                            !TryParseStrictFret(note.Fret, out var fret))
                        {
                            continue;
                        }

                        var pc = ((tuning.OpenMidi[5 - note.StringIndex] + capo + fret) % 12 + 12) % 12;
                        if (!allowedKeyPcs.Contains(pc) && !activeChordPcs.Contains(pc))
                        {
                            var noteName = MusicTheoryCatalog.NoteName(pc, preferFlats);
                            suspicious.Add($"第{globalBarNo}小节第{note.Column + 1}格({note.StringIndex + 1}弦{fret}品={noteName})");
                        }
                    }
                }
            }

            if (suspicious.Count > 0)
            {
                var keyDisplay = MusicTheoryCatalog.NoteName(concertTonic, preferFlats) + (pk.Minor ? "小调" : "大调");
                var sample = string.Join("、", suspicious.Take(3));
                var suffix = suspicious.Count > 3 ? $" 等共 {suspicious.Count} 处" : "";
                warnings.Add($"调内音体检：{sample}{suffix}偏离 {keyDisplay} 及当前和弦（若非刻意经过音，可在六线谱编辑器微调）。");
            }
        }

        // Pass 3: Detect overly mechanical 4+ consecutive identical-fret repeats inside a bar
        var repeatBars = new List<int>();
        var barCounter = 0;
        foreach (var section in song.TabSections)
        {
            foreach (var bar in section.Bars)
            {
                barCounter++;
                var ordered = bar.Notes
                    .Where(n => n.StringIndex is >= 0 and <= 5 && TryParseStrictFret(n.Fret, out _))
                    .GroupBy(n => n.Column)
                    .OrderBy(g => g.Key)
                    .Where(g => g.Count() == 1)
                    .Select(g => g.First())
                    .ToList();

                var runLen = 1;
                for (var i = 1; i < ordered.Count; i++)
                {
                    var prev = ordered[i - 1];
                    var cur = ordered[i];
                    if (prev.StringIndex == cur.StringIndex &&
                        string.Equals(prev.Fret, cur.Fret, StringComparison.Ordinal) &&
                        prev.LinkToNext != TabLinkKind.Tie)
                    {
                        runLen++;
                        if (runLen >= 4)
                        {
                            repeatBars.Add(barCounter);
                            break;
                        }
                    }
                    else
                    {
                        runLen = 1;
                    }
                }
            }
        }

        if (repeatBars.Count > 0)
        {
            var barList = string.Join("、", repeatBars.Take(3).Select(b => $"第{b}小节"));
            var more = repeatBars.Count > 3 ? $" 等 {repeatBars.Count} 处" : "";
            warnings.Add($"乐句体检：{barList}{more}存在连续 4 次以上同品重复，建议合并为长音揉弦或加滑音/击勾提升歌唱性。");
        }

        return (warnings.Count > 0 ? warnings : null, refingeredCount);
    }

    private static bool TryParseStrictFret(string? raw, out int fret)
    {
        fret = 0;
        if (string.IsNullOrWhiteSpace(raw)) return false;
        return int.TryParse(raw.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out fret) && fret >= 0;
    }

    private static void ParseCompactNoteFret(string rawFret, TabNote note)
    {
        var tok = rawFret.Trim();
        var graceMatch = GraceFretRegex.Match(tok);
        if (graceMatch.Success)
        {
            note.GraceFret = graceMatch.Groups[1].Value;
            note.GraceLink = graceMatch.Groups[2].Value.ToLowerInvariant() switch
            {
                "h" => TabLinkKind.HammerOn,
                "p" => TabLinkKind.PullOff,
                _ => TabLinkKind.Slide
            };
            note.Fret = graceMatch.Groups[3].Value.ToLowerInvariant();
            return;
        }

        if (tok.StartsWith('(') && tok.EndsWith(')') && tok.Length >= 3)
        {
            note.Fret = tok[1..^1].Trim();
            note.Technique = TabNoteTechnique.GhostNote;
            return;
        }
        if (tok.StartsWith('<') && tok.EndsWith('>') && tok.Length >= 3)
        {
            note.Fret = tok[1..^1].Trim();
            note.Technique = TabNoteTechnique.NaturalHarmonic;
            return;
        }
        if (tok.StartsWith('/') && tok.Length >= 2)
        {
            note.Fret = tok[1..].Trim();
            note.Technique = TabNoteTechnique.SlideIn;
            return;
        }
        if (tok.EndsWith('\\') && tok.Length >= 2)
        {
            note.Fret = tok[..^1].Trim();
            note.Technique = TabNoteTechnique.SlideOut;
            return;
        }

        note.Fret = tok;
    }

    private static TabNoteTechnique ParseTechniqueToken(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return TabNoteTechnique.None;
        return raw.Trim().ToLowerInvariant() switch
        {
            "b" or "bend" or "full" or "bendfull" => TabNoteTechnique.BendFull,
            "b~" or "bv" or "bendvib" or "bendvibrato" or "bendfullvibrato" => TabNoteTechnique.BendFullVibrato,
            "b0.5" or "half" or "1/2" or "½" or "bendhalf" => TabNoteTechnique.BendHalf,
            "br" or "bendrelease" or "release" => TabNoteTechnique.BendRelease,
            "b0.5r" or "halfrelease" or "bendhalfrelease" => TabNoteTechnique.BendHalfRelease,
            "pb" or "prebend" or "pre-bend" => TabNoteTechnique.PreBend,
            "pbr" or "prebendrelease" or "pre-bend-release" => TabNoteTechnique.PreBendRelease,
            "nh" or "naturalharmonic" => TabNoteTechnique.NaturalHarmonic,
            "ah" or "artificialharmonic" => TabNoteTechnique.ArtificialHarmonic,
            "ph" or "p.h." or "pinch" or "pinchharmonic" => TabNoteTechnique.PinchHarmonic,
            "~" or "v" or "vib" or "vibrato" => TabNoteTechnique.Vibrato,
            "w~" or "~~" or "wv" or "widevib" or "widevibrato" => TabNoteTechnique.WideVibrato,
            "t" or "tap" or "tapping" => TabNoteTechnique.Tap,
            "()" or "g" or "ghost" or "ghostnote" => TabNoteTechnique.GhostNote,
            "/" or "slidein" => TabNoteTechnique.SlideIn,
            "\\" or "slideout" => TabNoteTechnique.SlideOut,
            _ => TabNoteTechnique.None
        };
    }

    private static TabLinkKind ParseLinkToken(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return TabLinkKind.None;
        return raw.Trim().ToLowerInvariant() switch
        {
            "h" or "hammer" or "hammeron" => TabLinkKind.HammerOn,
            "p" or "pull" or "pulloff" => TabLinkKind.PullOff,
            "s" or "/" or "\\" or "slide" => TabLinkKind.Slide,
            "tie" or "t" or "~" => TabLinkKind.Tie,
            _ => TabLinkKind.None
        };
    }

    private static TabDuration ParseDurationToken(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return TabDuration.Auto;
        return raw.Trim().ToLowerInvariant() switch
        {
            "1" or "w" or "whole" => TabDuration.Whole,
            "2" or "h" or "half" => TabDuration.Half,
            "4" or "q" or "quarter" => TabDuration.Quarter,
            "8" or "e" or "eighth" => TabDuration.Eighth,
            "16" or "s" or "sixteenth" => TabDuration.Sixteenth,
            "32" or "t" or "thirtysecond" or "thirty-second" or "32nd" => TabDuration.ThirtySecond,
            "64" or "sixtyfourth" or "sixty-fourth" or "64th" => TabDuration.SixtyFourth,
            _ => TabDuration.Auto
        };
    }

    private static TabStrumKind ParseStrumToken(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return TabStrumKind.None;
        return raw.Trim().ToLowerInvariant() switch
        {
            "down" or "d" => TabStrumKind.Down,
            "up" or "u" => TabStrumKind.Up,
            "mute" or "x" or "m" => TabStrumKind.Mute,
            "slap" or "hit" or "perc" or "percussion" => TabStrumKind.Slap,
            "arpeggio" or "arp" => TabStrumKind.Arpeggio,
            _ => TabStrumKind.None
        };
    }

    private static bool HasPropertyCI(JsonElement obj, string name) => TryGetPropCI(obj, name, out _);

    private static bool TryGetPropCI(JsonElement obj, string name, out JsonElement value)
    {
        if (obj.ValueKind == JsonValueKind.Object)
        {
            if (obj.TryGetProperty(name, out value))
                return true;
            foreach (var prop in obj.EnumerateObject())
            {
                if (string.Equals(prop.Name, name, StringComparison.OrdinalIgnoreCase))
                {
                    value = prop.Value;
                    return true;
                }
            }
        }
        value = default;
        return false;
    }

    private static string? GetStringCI(JsonElement obj, string name) =>
        TryGetPropCI(obj, name, out var el) ? ReadJsonString(el) : null;

    private static int? GetIntCI(JsonElement obj, string name) =>
        TryGetPropCI(obj, name, out var el) ? ReadJsonInt(el) : null;

    private static bool? GetBoolCI(JsonElement obj, string name)
    {
        if (!TryGetPropCI(obj, name, out var el)) return null;
        return el.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            JsonValueKind.String when bool.TryParse(el.GetString(), out var b) => b,
            _ => null
        };
    }

    private static string? ReadJsonString(JsonElement el) =>
        el.ValueKind switch
        {
            JsonValueKind.String => el.GetString(),
            JsonValueKind.Number => el.GetRawText(),
            JsonValueKind.True => "true",
            JsonValueKind.False => "false",
            _ => null
        };

    private static int? ReadJsonInt(JsonElement el)
    {
        if (el.ValueKind == JsonValueKind.Number && el.TryGetInt32(out var val))
            return val;
        if (el.ValueKind == JsonValueKind.String &&
            int.TryParse(el.GetString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed))
            return parsed;
        return null;
    }
}
