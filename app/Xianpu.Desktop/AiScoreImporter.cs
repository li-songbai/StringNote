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
    ElectricSolo = 2
}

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

public sealed record ElectricSoloPromptOptions(
    string Style = "流行抒情",
    string PositionPreset = "mid",
    string Density = "standard",
    ElectricSoloFretboardContext? FretboardContext = null);

internal sealed record AiImportResult(
    SongModel Song,
    string DetectedKind,
    int LineCount,
    int ChordCount,
    int TabSectionCount,
    int TabBarCount,
    IReadOnlyList<string>? Warnings = null,
    int RefingeredCount = 0);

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
  "tabs": []
}
```

关键识别规则：
1. 【内联和弦定位】和弦必须直接写在对应歌词字/词前面，不要输出字符下标，严禁凭空补写谱面上没有的和弦：
   - `[C]爱` 表示和弦落在这个字正上方；
   - `[^Em]我` 表示和弦进在当前字之前（空拍进唱）；
   - `都是你 [Em]` 表示和弦落在该句结尾延音拍；
   - 和弦名请使用标准记法（如 `Em7`、`Cmaj7`、`G/B`、`D/F#`、`Bm7-5`、`Asus4`、`Dsus2`，升降号用 `#`/`b`）。
2. 【多段叠行歌词对齐】如遇主歌第1遍/第2遍上下对齐叠行，第一遍写 `main`，其余各遍按顺序写进 `alt` 数组。重要：软件会自动剥离 `main` 中的 `[和弦]` 标签后再按字对齐，因此 `alt` 只写干净纯歌词，严禁为了对齐 `main` 里的 `[和弦]` 而在行首或字间塞入多余空格！（仅当第2遍开头少唱弱起词时，才按少唱字数留等量前置空格）。
3. 【曲头信息与伴奏六线谱过滤】如实填写 `title`（歌名）、`artist`（歌手，无则留空 `""`）、`bpm`（整数速度，无则填 `0`）、`originalKey`（如 `1=B` -> `"B"`）、`selectedKey`（如 `G调指法` -> `"G"`）和 `capo`（如 `"4品"`，不夹留空 `""`）。注意：若图片在每句歌词下方印有重复扫弦/分解伴奏六线格（如 53231323），严禁抄进 `tabs`，`tabs` 留空 `[]` 即可；仅当存在独立的纯器乐前奏/间奏/尾奏旋律六线谱时，才放入 `tabs`（并标注 `"kind": "intro"|"interlude"|"outro"` 及 `"insertAfterLine"` 从 0 起算的歌词行序号）。
4. 【段落与多页合并】`parts[].title` 使用清晰中文段名（`主歌`/`预副歌`/`副歌`/`桥段`/`尾声`），仅当谱面明确标有反复记号或 `×2` 时才把 `repeat` 设为对应次数。长谱可每次只识别当前几页，我会在软件里点「追加到当前曲谱」逐页拼接。
""";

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
            [3, 1, "5s7", "b0.5r"],
            [5, 1, "5", "", "h"],
            [6, 1, "7"]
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
          "chords": [[0, "Am7"]],
          "notes": [[0, 5, "0"], [0, 2, "1"]]
        }
      ]
    }
  ]
}
```

关键识别规则：
1. 【弦号方向绝不能反】`notes` 每项为 `[col, str, fret, tech?, link?]`：
   - `str` 为弦号 `1`~`6`：**`1` = 最上面最细的 1弦(e)，`6` = 最下面最粗的 6弦(E)**！
   - `cols` 须与拍号 `time` 匹配：`4/4` 填 `8`（八分网格）或 `16`（含十六分音符）；`3/4` 或 `6/8` 填 `6` 或 `12`；`col` 严格落在 `0 .. cols-1`，同一拍多弦同时弹响使用相同 `col`。
   - `fret` 为品格数字（或 `"x"` 闷音）；不占拍子的前置倚音直接写成 `"5s7"` / `"5h7"` / `"7p5"`。
2. 【技巧码 `tech`（第4项）】无技巧可省略；**若无 `tech` 但需要填写第5项 `link`，第4项请填 `""`**（如 `[5, 1, "5", "", "h"]`）：
   - `"b"` 全音推弦、`"b0.5"` 半音推弦、`"br"` 全音推弦回放、`"b0.5r"` 半音推弦回放；
   - `"nh"` 自然泛音、`"ah"` 人工泛音、`"~"` 揉弦、`"t"` 点弦、`"()"` 轻音括号、`"/"` 无起点滑入、`"\\"` 无终点滑出。
3. 【连音码 `link`（第5项，连到同弦下一音）】：`"h"` 击弦、`"p"` 勾弦、`"s"` 滑音、`"tie"` 延音线（跨小节延音同样标记在起音上）。
4. 【`metas` 节奏与扫弦（仅填写非默认拍位，省略 `false` 键）】：
   - `dur`：`"1"`/`"2"`/`"4"`/`"8"`/`"16"`；`dot: true` 附点；`rest: true` 休止符；
   - `strum`：`"down"` 下扫、`"up"` 上扫、`"mute"` 切音、`"slap"` 打板/拍弦、`"arpeggio"` 琶音；
   - `pm: true` 右手闷音 P.M.；`letRing: true` 持续延音；`accent: true` 重音 `>`；`tuplet: 3` 三连音。
5. 【反复、跳房子与多页拼接】`bars` 可按需标记 `repeatStart: true`、`repeatEnd: true`、`repeatCount: 2`（默认 2 遍）与 `ending: 1`（一房 `1.`）/ `ending: 2`（二房 `2.`）。如乐谱有多页，请完整识别当前页所有小节并在 `title` 标清小节号，我会在软件内点「追加到当前曲谱」逐页拼接。
""";

    public static string ElectricSoloPrompt => BuildElectricSoloPrompt();

    public static string BuildElectricSoloPrompt(ElectricSoloPromptOptions? options = null)
    {
        var opt = options ?? new ElectricSoloPromptOptions();
        var style = string.IsNullOrWhiteSpace(opt.Style) ? "流行抒情" : opt.Style.Trim();
        var styleDesc = style switch
        {
            "港摇经典" => "港摇经典（Beyond / 经典摇滚主音：高音区全音强力推弦与回放 b/br、干脆的击勾连奏 h/p、八度或双音推进，副歌直冲高把位长音深揉弦 ~）",
            "Blues 蓝调" => "Blues 蓝调（小三度微推/半音推弦 b0.5、蓝调 b5 经过音、三连音 tuplet:3 切分、双音推揉与清晰的休止呼吸问答句）",
            "日系华丽" => "日系华丽（City Pop / J-Rock：高把位细腻滑音与击勾快句、9音/maj7 顺阶琶音填充、点弦/泛音点缀 t/nh、灵动切分与强拍重音 accent:true）",
            _ => "流行抒情（歌唱性主音：柔美推弦 b/b0.5/br、长音深揉弦 ~、前置滑入倚音如 7s9、三/六度双音收尾，紧贴大/小调五声与和弦 3/7/9 色彩音）"
        };

        var densityDesc = opt.Density switch
        {
            "light" => "原味轻饰（80%+ 忠实保留原唱主旋律轮廓；仅在句首轻滑入、长音加推弦或揉弦，句尾空拍留白或仅补 1–2 音轻垫）",
            "rich" => "华丽炫技（强拍保住可辨识的主旋律骨架，在过门与空拍处积极编配十六分音符模进/顺阶琶音、3/6 度双音和声、滑音跨把与高潮区长音推弦释放）",
            _ => "标准主奏（强拍核心主音紧扣原唱旋律，长音 ≥2 拍加推弦/揉弦，同弦级进用击勾连奏，句尾 ≥2 拍空拍按和弦级数编配五声/琶音过门并平滑导向下一小节 3 音或根音）"
        };

        string positionDesc;
        string positionRangeExample;
        string keyContextLines;
        var tuningId = "standard";

        if (string.Equals(opt.PositionPreset, "fretboard", StringComparison.OrdinalIgnoreCase) &&
            opt.FretboardContext is { } fb)
        {
            tuningId = string.IsNullOrWhiteSpace(fb.TuningId) ? "standard" : fb.TuningId;
            positionRangeExample = $"{fb.MinFret}-{fb.MaxFret}品";
            positionDesc = $"锁定当前指板把位：{fb.PositionLabel}（核心品格窗口 {fb.MinFret}–{fb.MaxFret} 品，主音优先落在 1–3 弦，高潮句可顺滑延伸至相邻把位）";
            var progHint = fb.ProgressionChords is { Count: > 0 }
                ? $"\n  - 参考和弦进行：{string.Join(" → ", fb.ProgressionChords)}"
                : "";
            var songHint = !string.IsNullOrWhiteSpace(fb.SourceSongTitle)
                ? $"\n  - 参考曲目：《{fb.SourceSongTitle}》"
                : "";
            keyContextLines = $"""
- 【已联动指板上下文】
  - 目标调性与音阶：{fb.KeyLabel}（{fb.ScaleName}）
  - 目标调弦：{fb.TuningName}（`"tuning": "{tuningId}"`）{songHint}{progHint}
""";
        }
        else
        {
            (positionDesc, positionRangeExample) = opt.PositionPreset switch
            {
                "lowmid" => ("低中把位温暖区（核心 3–9 品，1–4 弦为主，音色浑厚扎实，适合主歌叙事）", "3-9品"),
                "high" => ("高把位张力区（核心 10–17 品，1–3 弦为主，音色穿透亮丽，适合副歌高潮）", "10-17品"),
                _ => ("中把位甜区（核心 5–12 品，1–3 弦为主，推弦与揉弦手感最舒适）", "5-12品")
            };
            keyContextLines = "";
        }

        var exampleKey = opt.FretboardContext is { } ctx ? ctx.KeyLabel : "B";

        return $$"""
请将我上传的吉他【弹唱谱 / 简谱旋律谱】改编为【电吉他主旋律加花 Solo 六线谱】，并仅输出一个合法的 JSON 代码块（```json ... ```），不要额外解释，以便我直接导入到《弦笺》软件中。

本次编配目标参数：
- 演奏风格：{{styleDesc}}
- 目标把位：{{positionDesc}}
- 加花密度：{{densityDesc}}
{{keyContextLines}}
请严格使用以下“先扒旋律与级数，再映射指板品格”的紧凑 JSON 结构（每小节必须按 `lyric` → `chords` → `degrees` → `melody` → `notes` → `metas` 顺序推理输出，以防止跑调或错品）：
```json
{
  "mode": "electric_solo",
  "title": "夜空中最亮的星 (电吉他 Solo)",
  "artist": "逃跑计划",
  "originalKey": "{{exampleKey}}",
  "selectedKey": "{{exampleKey}}",
  "capo": "",
  "bpm": 76,
  "tuning": "{{tuningId}}",
  "style": "{{style}}",
  "positionRange": "{{positionRangeExample}}",
  "sections": [
    {
      "title": "主歌 Solo (1-4小节)",
      "time": "4/4",
      "cols": 8,
      "bars": [
        {
          "lyric": "夜空中最亮的星",
          "chords": [[0, "B"], [4, "G#m"]],
          "degrees": [[0, "I"], [4, "vi"]],
          "melody": "3 5 6 5 | 3 2 1 -",
          "notes": [
            [0, 3, "6s8"],
            [2, 2, "7", "~"],
            [4, 2, "9", "b"],
            [6, 2, "7", "", "p"],
            [7, 2, "5"]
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

关键编配与记谱规则：
1. 【去变调夹、按原唱实际音高编配】：电吉他 Solo 默认不夹变调夹（`"capo": ""`）。若原弹唱谱写着「选调 G + 变调夹 4 品」，请先自动换算回原唱实际音高（如 `B` 调），并统一按实际音高标注 `originalKey`、`selectedKey`、`chords` 与指板品格！（若原图只有歌词和弦而无简谱，请依据原曲经典主旋律准确还原并在 `melody` 字段标明简谱）。
2. 【弦号方向与指板人体工学】：`notes` 每项为 `[col, str, fret, tech?, link?]`：
   - **`str` 为弦号 `1`~`6`：`1` = 最上面最细的 1弦(e)，`6` = 最下面最粗的 6弦(E)**，绝不能写反！
   - `cols` 匹配拍号（`4/4` 用 `8` 或 `16`，`3/4` 与 `6/8` 用 `6` 或 `12`），`col` 严格落在 `0 .. cols-1`。
   - 优先把主旋律安排在目标把位窗口（`{{positionRangeExample}}`）的 **1–3 弦**，尽量少用 0 品空弦以便揉弦与推弦；同一乐句内相邻单音跨度尽量 `<= 4` 品，跨把位移动务必加滑音（`"s"` 或前置倚音如 `"7s9"`）。
3. 【按级数做音乐性加花】：
   - 每小节先准确标注 `chords` 和 `degrees`（罗马级数，如 `I`/`ii`/`iii`/`IV`/`V`/`vi`/`V7/vi`）与主旋律简谱 `melody`，再把每个音严格校验为当前调与和弦的合法音高后再写进 `notes`。
   - 强拍核心旋律音保留原味；≥2 拍长音适当用推弦/揉弦（`"b"`/`"b0.5"`/`"br"`/`"~"`）；同弦级进加击勾连奏（`"h"`/`"p"`）；句尾 ≥2 拍空拍结合当前与下一小节和弦级数设计五声/琶音/半音趋近过门，自然落到下一小节的 3 音或根音。
4. 【技巧码、连音码与节奏字段】（与《弦笺》渲染器完全对齐，省略为 `false` 的键）：
   - 第4项 `tech`：`"b"` 全音推弦、`"b0.5"` 半音推弦、`"br"` 全音推弦回放、`"b0.5r"` 半音推弦回放、`"~"` 揉弦、`"nh"`/`"ah"` 泛音、`"t"` 点弦、`"()"` 轻音、`"/"` 滑入、`"\\"` 滑出；前置倚音写进 `fret` 如 `"7s9"`/`"5h7"`。**若无 `tech` 但有第5项 `link`，第4项务必写 `""`**。
   - 第5项 `link`（连向同弦下一音）：`"h"` 击弦、`"p"` 勾弦、`"s"` 滑音、`"tie"` 延音线。
   - `metas`（仅写非默认拍位）：`dur`（`"1"`/`"2"`/`"4"`/`"8"`/`"16"`）、`dot: true`、`rest: true`、`accent: true`、`pm: true`、`letRing: true`、`tuplet: 3` 三连音。
5. 【分段输出防截断】：若整首歌较长，可按段落（如先编「主歌 Solo」，再编「副歌 Solo」）分次生成，在软件里点「追加到当前曲谱」即可无缝拼接；导入后软件会自动进行跨把跳跃体检与调内音校验。
""";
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

            if (HasPropertyCI(root, "mode") || HasPropertyCI(root, "parts") || HasPropertyCI(root, "sections") || HasPropertyCI(root, "tabs"))
            {
                (song, kindLabel, warnings, refingeredCount) = ParseCompactSong(root);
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
            return new AiImportResult(song, kindLabel, song.Lines.Count, chordCount, song.TabSections.Count, barCount, warnings, refingeredCount);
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

    private static (SongModel Song, string KindLabel, IReadOnlyList<string>? Warnings, int RefingeredCount) ParseCompactSong(JsonElement root)
    {
        var mode = (GetStringCI(root, "mode") ?? "").Trim();
        var title = GetStringCI(root, "title") ?? "未命名歌曲";
        var artist = GetStringCI(root, "artist") ?? "";
        var bpm = ParseBpmField(root);
        var originalKey = GetStringCI(root, "originalKey") ?? "C";
        var selectedKey = GetStringCI(root, "selectedKey") ?? GetStringCI(root, "playKey");
        if (string.IsNullOrWhiteSpace(selectedKey))
            selectedKey = originalKey;
        var capo = GetStringCI(root, "capo") ?? "";

        var isElectricSolo = mode.Equals("electric_solo", StringComparison.OrdinalIgnoreCase) ||
                             mode.Equals("electric-solo", StringComparison.OrdinalIgnoreCase) ||
                             mode.Equals("solo", StringComparison.OrdinalIgnoreCase) ||
                             mode.Equals("electric", StringComparison.OrdinalIgnoreCase);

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

        var isFingerstyle = !isElectricSolo &&
                            (mode.Equals("fingerstyle", StringComparison.OrdinalIgnoreCase) ||
                             (song.Lines.Count == 0 && TryGetPropCI(root, "sections", out _)));

        if (TryGetPropCI(root, "sections", out var sectionsEl) && sectionsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var secEl in sectionsEl.EnumerateArray())
            {
                var tabSec = ParseCompactTabSection(secEl, song.Lines.Count, isFingerstyle, isElectricSolo);
                if (tabSec is not null)
                    song.TabSections.Add(tabSec);
            }
        }

        if (TryGetPropCI(root, "tabs", out var tabsEl) && tabsEl.ValueKind == JsonValueKind.Array)
        {
            foreach (var secEl in tabsEl.EnumerateArray())
            {
                var tabSec = ParseCompactTabSection(secEl, song.Lines.Count, isFingerstyle, isElectricSolo);
                if (tabSec is not null)
                    song.TabSections.Add(tabSec);
            }
        }

        song.ShowTabSections = song.TabSections.Count > 0;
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

        var kindLabel = isElectricSolo
            ? (song.Lines.Count > 0 ? "电吉他 Solo（含弹唱）" : "电吉他 Solo")
            : song.Lines.Count > 0 && song.TabSections.Count > 0
                ? "弹唱谱（含六线谱）"
                : isFingerstyle || song.Lines.Count == 0
                    ? "指弹谱"
                    : "弹唱谱";

        return (song, kindLabel, warnings, refingeredCount);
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
        var cols = Math.Clamp(GetIntCI(secEl, "cols") ?? GetIntCI(secEl, "columnsPerBar") ?? 8, 4, 16);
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

        var barCols = Math.Clamp(GetIntCI(barEl, "cols") ?? GetIntCI(barEl, "columnCount") ?? defaultCols, 1, 16);
        var repeatCount = Math.Clamp(GetIntCI(barEl, "repeatCount") ?? 2, 2, 16);
        var alternateEnding = ParseAlternateEnding(barEl);

        var bar = new TabBar
        {
            ColumnCount = barCols,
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
            var rawNotes = new List<(int Col, int RawStr, string RawFret, string? Tech, string? Link, string? Grace, string? GraceLink)>();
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
                    rawNotes.Add((col.Value, rawStr.Value, rawFret.Trim(), tech, link, null, null));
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
                    rawNotes.Add((col.Value, rawStr.Value, rawFret.Trim(), tech, link, grace, graceLink));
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
                        StringIndex = strIdx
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
                            note.Technique is TabNoteTechnique.NaturalHarmonic or TabNoteTechnique.ArtificialHarmonic ||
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
            "b0.5" or "half" or "1/2" or "½" or "bendhalf" => TabNoteTechnique.BendHalf,
            "br" or "bendrelease" or "release" => TabNoteTechnique.BendRelease,
            "b0.5r" or "halfrelease" or "bendhalfrelease" => TabNoteTechnique.BendHalfRelease,
            "nh" or "naturalharmonic" => TabNoteTechnique.NaturalHarmonic,
            "ah" or "artificialharmonic" => TabNoteTechnique.ArtificialHarmonic,
            "~" or "v" or "vib" or "vibrato" => TabNoteTechnique.Vibrato,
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
