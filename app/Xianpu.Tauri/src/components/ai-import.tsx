import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { aiModes, scorePrompt, parseAiScore, type AiMode } from "@/ai-score";
import { arrangementPrompt, guitaristPresets, type ArrangementOptions, type ArrangementSource } from "@/ai-arrangement";
import { refingerArrangement, soloWarnings } from "@/ai-solo-edit";
import { fitAiVocalPhrases } from "@/ai-lyrics";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { Score } from "@/score";
import type { Message } from "@/session";
import { guitarTunings } from "@/tunings";

export function AiImport({ busy, scoreId, revision, importScore, close, message, arrangeCurrentSong = false, initialArrangement }: {
  busy: boolean;
  scoreId?: string;
  revision?: number;
  importScore: (score: Score, append: boolean, preserveIntro: boolean, summary: string) => void;
  close: () => void;
  message: Message;
  arrangeCurrentSong?: boolean;
  initialArrangement?: Pick<ArrangementOptions, "key" | "tuning" | "minFret" | "maxFret">;
}) {
  const [mode, setMode] = useState<AiMode | "electric_solo">(
    arrangeCurrentSong || initialArrangement ? "electric_solo" : "vocal",
  );
  const [raw, setRaw] = useState("");
  const [includeScore, setIncludeScore] = useState(arrangeCurrentSong);
  const [sourceState, setSourceState] = useState<{ key: string; data?: ArrangementSource; error?: string }>();
  const [warnings, setWarnings] = useState<string[]>([]);
  const [refinger, setRefinger] = useState(true);
  const [refingered, setRefingered] = useState(0);
  const [fitPhrases, setFitPhrases] = useState(true);
  const [joined, setJoined] = useState(0);
  const [options, setOptions] = useState<ArrangementOptions>({
    song: "", reference: "", tuning: "standard", key: "", minFret: 5, maxFret: 14, direct: false,
    ...initialArrangement,
  });
  const arranging = mode === "electric_solo";
  const sourceKey = arranging && includeScore && scoreId && revision !== undefined ? `${scoreId}:${revision}` : "";
  const source = sourceKey && sourceState?.key === sourceKey ? sourceState : undefined;
  const pending = !!sourceKey && !source;
  const prompt = arranging ? arrangementPrompt({ ...options, source: source?.data }) : scorePrompt(mode);

  useEffect(() => {
    if (!sourceKey) return;
    let active = true;
    void invoke<ArrangementSource>("ai_arrangement_source", { id: scoreId, revision })
      .then((data) => { if (active) setSourceState({ key: sourceKey, data }); })
      .catch((error) => { if (active) setSourceState({ key: sourceKey, error: String(error) }); });
    return () => { active = false; };
  }, [sourceKey, scoreId, revision]);

  function option<K extends keyof ArrangementOptions>(key: K, value: ArrangementOptions[K]) {
    setOptions((previous) => ({ ...previous, [key]: value }));
  }

  function submit(append: boolean) {
    try {
      let joinedCount = 0;
      const score = parseAiScore(raw, !arranging && fitPhrases ? (score, boundaries) => {
        joinedCount = fitAiVocalPhrases(score, boundaries, document.createElement("canvas"));
      } : undefined);
      if (arranging && !score.TabSections?.some((section) => section.Bars.some((bar) => bar.Notes.length))) {
        throw new Error("编排结果应包含六线谱音符。");
      }
      const refingeredCount = arranging && refinger ? refingerArrangement(score, options.minFret, options.maxFret) : 0;
      const notes = arranging ? soloWarnings(score, options.reference) : [];
      setRefingered(refingeredCount);
      setJoined(joinedCount);
      setWarnings(notes);
      const chords = score.Lines.reduce((count, line) => count + line.Chords.length, 0);
      const bars = score.TabSections.reduce((count, section) => count + section.Bars.length, 0);
      const summary = [
        `${score.Lines.length} 句歌词、${chords} 个和弦、${bars} 个六线谱小节`,
        joinedCount > 0 ? `已合并 ${joinedCount} 处相邻短句` : "",
        refingeredCount > 0 ? `已同音换把 ${refingeredCount} 处` : "",
        ...notes,
      ].filter(Boolean).join("。");
      importScore(score, append, arranging, summary);
    } catch (error) {
      message(error instanceof SyntaxError ? "JSON 格式有误，请检查识谱结果是否完整。" : String(error), true);
    }
  }

  return <section className="ai-import" aria-label="AI 识谱与编排" aria-busy={busy}>
    <header className="tool-dialog-head">
      <div><h2>AI 识谱与编排</h2><p className="text-xs text-muted-foreground">选择模式，复制提示词给外部 AI，再粘贴返回的谱面 JSON。</p></div>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>关闭</Button>
    </header>
    <div className="flex flex-wrap items-center gap-2">
      <label>工作模式 <NativeSelect value={mode} disabled={busy} onChange={(event) => {
        setMode(event.target.value as typeof mode);
        setWarnings([]);
        setRefingered(0);
        setJoined(0);
      }}>
        {Object.entries(aiModes).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        <option value="electric_solo">电吉他编排</option>
      </NativeSelect></label>
      <Button type="button" variant="outline" disabled={pending || !!source?.error} onClick={async () => {
        try {
          await navigator.clipboard.writeText(prompt);
          message(arranging ? "提示词已复制，请发给外部 AI，确认编排方向后粘贴最终 JSON。"
            : "提示词已复制，请与谱图一起发给识谱 AI。");
        } catch {
          message("请展开提示词并手动复制。", true);
        }
      }}>复制提示词</Button>

    </div>
    {arranging && <>
      <div className="ai-arrangement-fields">
        <label>歌曲线索<Input value={options.song} maxLength={150} onChange={(event) => option("song", event.target.value)} /></label>
        <label>乐手参考<Input list="ai-guitarists" value={options.reference} maxLength={120}
          placeholder="选择预设或自行输入" onChange={(event) => option("reference", event.target.value)} />
          <datalist id="ai-guitarists">{Object.keys(guitaristPresets).map((name) => <option key={name} value={name} />)}</datalist>
        </label>
        <label>调弦 <NativeSelect value={options.tuning} onChange={(event) => option("tuning", event.target.value as ArrangementOptions["tuning"])}>
          {Object.entries(guitarTunings).map(([id, value]) => <option key={id} value={id}>{value.label}</option>)}
        </NativeSelect></label>
        <label>实际调性<Input value={options.key} maxLength={12} placeholder={source?.data?.concertKey || "如 B 或 Am"}
          onChange={(event) => option("key", event.target.value)} /></label>
        <label>起始品<Input type="number" min={0} max={24} value={options.minFret}
          onChange={(event) => option("minFret", event.currentTarget.valueAsNumber)} /></label>
        <label>结束品<Input type="number" min={0} max={24} value={options.maxFret}
          onChange={(event) => option("maxFret", event.currentTarget.valueAsNumber)} /></label>
        <label className="ai-arrangement-check"><Input type="checkbox" checked={includeScore && !!scoreId} disabled={!scoreId}
          onChange={(event) => setIncludeScore(event.target.checked)} />附带当前曲谱和声</label>
        <label className="ai-arrangement-check"><Input type="checkbox" checked={options.direct}
          onChange={(event) => option("direct", event.target.checked)} />直接出谱</label>
        <label className="ai-arrangement-check"><Input type="checkbox" checked={refinger}
          onChange={(event) => { setRefinger(event.target.checked); setRefingered(0); setWarnings([]); }} />导入时同音优化把位</label>
      </div>
      {pending && <p role="status">正在提取曲谱和声。</p>}
      {source?.error && <p role="alert">{source.error}</p>}
    </>}
    {mode === "vocal" && <label className="flex items-center gap-2"><Input type="checkbox" checked={fitPhrases}
      onChange={(event) => { setFitPhrases(event.target.checked); setJoined(0); }} />按谱面宽度合并短句</label>}
    <details>
      <summary>查看提示词</summary>
      <textarea className="ai-import-text" aria-label="AI 提示词" rows={6} readOnly value={prompt} />
    </details>
    <label>AI 返回的谱面 JSON
      <textarea className="ai-import-text" rows={7} maxLength={2 * 1024 * 1024} disabled={busy} value={raw}
        onChange={(event) => { setRaw(event.target.value); setWarnings([]); setRefingered(0); setJoined(0); }} />
    </label>
    {refingered > 0 && <p>已对 {refingered} 个音同音换把。</p>}
    {joined > 0 && <p>已合并 {joined} 处短句。</p>}
    {warnings.length > 0 && <ul className="ai-arrangement-warnings">
      {warnings.map((warning) => <li key={warning}>{warning}</li>)}
    </ul>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" disabled={busy || !raw.trim()} onClick={() => submit(false)}>导入为新曲谱</Button>
      <Button type="button" variant="outline" disabled={busy || !scoreId || !raw.trim()}
        onClick={() => submit(true)}>追加到当前曲谱</Button>
    </div>
  </section>;
}
