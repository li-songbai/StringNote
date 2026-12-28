import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { aiModes, scorePrompt, type AiMode } from "@/ai-score";
import { arrangementPrompt, guitaristPresets, type ArrangementOptions, type ArrangementSource } from "@/ai-arrangement";
import { buildLyricChordPreview, prepareAiImport, missingDiagramWarning, unpinnedChordNames } from "@/ai-import-preview";
import { fitAiVocalPhrases } from "@/ai-lyrics";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useStudioDialogDismiss } from "@/components/studio-dialog";
import { combineCustomChords, type CustomPaletteChord, type Voicings } from "@/chord-diagram";
import type { Score } from "@/score";
import type { Message } from "@/session";
import type { ScoreRevision } from "@/api/studio-types";
import type { IoErrorInfo } from "@/services/io-errors";
import { guitarTunings } from "@/tunings";

export type AiImportResult = { ok: boolean; cancelled?: boolean; error?: IoErrorInfo };

export function AiImport({ busy, onBusyChange, onDirtyChange, scoreId, revision, currentTitle, importScore, close, message, arrangeCurrentSong = false, initialArrangement }: {
  busy: boolean;
  onBusyChange?: (busy: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  scoreId?: string;
  revision?: number;
  currentTitle?: string;
  importScore: (score: Score, target: ScoreRevision | undefined, preserveIntro: boolean, summary: string) => Promise<AiImportResult>;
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
  const [refinger, setRefinger] = useState(true);
  const [fitPhrases, setFitPhrases] = useState(true);
  const [preview, setPreview] = useState<(ReturnType<typeof prepareAiImport> & { raw: string; key: string; joined: number; target?: ScoreRevision })>();
  const [missingChordsWarning, setMissingChordsWarning] = useState<{ raw: string; key: string; text: string }>();
  const [previewError, setPreviewError] = useState("");
  const [writing, setWriting] = useState(false);
  const writeLock = useRef(false);
  const [options, setOptions] = useState<ArrangementOptions>({
    song: "", reference: "", tuning: "standard", key: "", minFret: 5, maxFret: 14, direct: false,
    ...initialArrangement,
  });
  const arranging = mode === "electric_solo";
  const locked = busy || writing;
  const dismiss = useStudioDialogDismiss(close);
  useEffect(() => {
    onBusyChange?.(writing);
    return () => onBusyChange?.(false);
  }, [onBusyChange, writing]);
  useEffect(() => {
    onDirtyChange?.(raw.trim().length > 0);
    return () => onDirtyChange?.(false);
  }, [onDirtyChange, raw]);
  const previewKey = JSON.stringify([mode, fitPhrases, refinger, options.minFret, options.maxFret, options.reference, scoreId, revision]);
  const checked = preview?.raw === raw && preview.key === previewKey ? preview : undefined;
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

  useEffect(() => {
    if (!checked || arranging) return;
    const names = unpinnedChordNames(checked.score);
    if (!names.length) return;
    let cancelled = false;
    const snapshotRaw = checked.raw;
    const snapshotKey = checked.key;
    Promise.all([
      invoke<Voicings>("score_chord_voicings", { names }),
      invoke<CustomPaletteChord[]>("list_library_custom_chords").catch(() => [] as CustomPaletteChord[]),
    ])
      .then(([voicings, libraryChords]) => {
        if (cancelled) return;
        const custom = combineCustomChords(libraryChords, checked.score.CustomChordPalette);
        const hasCustom = (chordName: string) =>
          custom.some((entry) => !entry.suggestionOnly && entry.frets && entry.name.toLowerCase() === chordName.toLowerCase());
        const missing = names.filter((name) => !voicings[name]?.length && !hasCustom(name));
        const text = missingDiagramWarning(missing);
        setMissingChordsWarning(text ? { raw: snapshotRaw, key: snapshotKey, text } : undefined);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [checked, arranging]);

  function option<K extends keyof ArrangementOptions>(key: K, value: ArrangementOptions[K]) {
    setOptions((previous) => ({ ...previous, [key]: value }));
  }

  function inspect() {
    if (locked || !raw.trim()) return;
    setPreviewError("");
    try {
      let joined = 0;
      const plan = prepareAiImport(raw, {
        arranging,
        compactPhrases: !arranging && fitPhrases ? (score, boundaries) => {
          joined = fitAiVocalPhrases(score, boundaries, document.createElement("canvas"));
        } : undefined,
        refinger: arranging && refinger ? { low: options.minFret, high: options.maxFret } : undefined,
        reference: options.reference,
      });
      setPreview({ ...plan, raw, key: previewKey, joined,
        target: scoreId && revision !== undefined ? { id: scoreId, revision } : undefined });
      (document.activeElement as HTMLElement | null)?.blur();
    } catch (error) {
      setPreview(undefined);
      setPreviewError(error instanceof SyntaxError ? "JSON 格式有误，请检查识谱结果是否完整。"
        : error instanceof Error ? error.message : String(error));
    }
  }

  async function commit(append: boolean) {
    if (!checked || locked || writeLock.current || (append && !checked.target)) return;
    writeLock.current = true;
    setWriting(true);
    setPreviewError("");
    try {
      const summary = `${checked.lines} 句歌词、${checked.chords} 个和弦、${checked.bars} 个六线谱小节。`;
      const result = await importScore(checked.score, append ? checked.target : undefined, arranging, summary);
      if (!result.ok && !result.cancelled) {
        const err = result.error;
        if (err) {
          const suffix = err.alreadySaved
            ? ""
            : err.retryable
              ? " 原 JSON 与预检已保留，可重试。"
              : " 原 JSON 已保留，请检查内容或重新打开原曲核对。";
          setPreviewError(`${err.message}${suffix}`);
        } else {
          setPreviewError("未写入曲库。原 JSON 和预检仍保留，请核对后重试。");
        }
      }
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : String(error));
    } finally {
      writeLock.current = false;
      setWriting(false);
    }
  }

  const [copiedPrompt, setCopiedPrompt] = useState(false);

  if (checked) {
    const { score, lines, chords, bars, notes, joined, refingered, warnings, target } = checked;
    const extraWarning = missingChordsWarning?.raw === checked.raw && missingChordsWarning.key === checked.key
      ? [missingChordsWarning.text] : [];
    const allWarnings = [...warnings, ...extraWarning];
    const lyricPreview = score.Lines.filter((line) => line.Text.trim() || line.Chords.length).slice(0, 2);
    return <section className="ai-import" aria-label="AI 导入预检" aria-busy={locked}>
      <div className="studio-dialog-body grid gap-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="m-0 text-sm font-bold text-foreground">导入前预检</h3>
            <p className="m-0 mt-0.5 text-xs text-muted-foreground">本地检查，还没写入曲库。请对照原谱确认。</p>
          </div>
        </div>
        <article className="grid min-w-0 gap-1.5 rounded-xl border border-border bg-secondary/45 p-3">
          <h4 className="m-0 break-all text-sm font-bold text-foreground">{score.Title || "未命名曲谱"}{score.Artist ? ` · ${score.Artist}` : ""}</h4>
          <p className="m-0 text-xs text-muted-foreground">原调 {score.OriginalKey || "未设"} · 指法调 {score.SelectedKey || "未设"}{score.Bpm ? ` · ${score.Bpm} BPM` : ""}</p>
          <p className="m-0 text-xs font-medium text-foreground">{lines} 句歌词 · {chords} 个歌词和弦 · {bars} 小节六线谱 · {notes} 个谱面音符</p>
          {lyricPreview.length > 0
            ? <div className="mt-1 grid gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 py-2" aria-label="和弦与歌词落点预览">
              {lyricPreview.map((line, index) => (
                <div key={index} className="flex flex-wrap items-end gap-x-0.5 gap-y-1 text-xs leading-snug text-foreground">
                  {line.PartTitle?.trim() && (
                    <span className="mr-1.5 self-center rounded bg-accent px-1.5 py-0.5 text-[10.5px] font-semibold text-primary">
                      {line.PartTitle.trim()}
                    </span>
                  )}
                  {buildLyricChordPreview(line).map((seg, segIdx) => (
                    <span key={segIdx} className="inline-flex flex-col">
                      {seg.chord && (
                        <span className="font-bold text-[11px] leading-tight text-primary">
                          {seg.beforeChar ? `^${seg.chord}` : seg.chord}
                        </span>
                      )}
                      <span className="whitespace-pre">{seg.text || (seg.chord ? "\u00A0\u00A0" : "")}</span>
                    </span>
                  ))}
                </div>
              ))}
            </div>
            : score.TabSections.slice(0, 2).map((section, index) => <p key={index} className="m-0 truncate text-xs text-muted-foreground">
              {section.Title || `六线谱段 ${index + 1}`} · {section.Bars.length} 小节{section.TimeSignature ? ` · ${section.TimeSignature}` : ""}
            </p>)}
          {(joined > 0 || refingered > 0) && <p className="m-0 text-xs text-muted-foreground">
            {[joined > 0 && `合并了 ${joined} 处短句`, refingered > 0 && `同音换把 ${refingered} 处`].filter(Boolean).join(" · ")}
          </p>}
        </article>
        {allWarnings.length > 0 && <details className="rounded-lg border border-border bg-card px-3 py-2 text-xs">
          <summary className="cursor-pointer font-medium">有 {allWarnings.length} 项需要人工核对</summary>
          <ul className="m-0 mt-1.5 list-disc pl-4">{allWarnings.map((item, index) => <li key={index}>{item}</li>)}</ul>
        </details>}
        {target && <p className="m-0 break-all text-xs text-muted-foreground">选择追加会修改「{currentTitle || "当前曲谱"}」，可撤销；导入新曲谱不会改原谱。</p>}
        {previewError && <p className="m-0 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">{previewError}</p>}
      </div>
      <div className="studio-dialog-footer">
        <Button type="button" variant="outline" className="mr-auto" disabled={locked}
          onClick={() => { setPreview(undefined); setPreviewError(""); }}>返回修改</Button>
        {target && <Button type="button" variant="outline" disabled={locked} onClick={() => void commit(true)}>确认追加</Button>}
        <Button type="button" disabled={locked} onClick={() => void commit(false)}>
          {writing ? "正在导入…" : "确认导入为新曲谱"}
        </Button>
      </div>
    </section>;
  }

  return <section className="ai-import" aria-label="AI 识谱与编排" aria-busy={locked}>
    <div className="studio-dialog-body grid gap-4 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs font-medium">1. 工作模式 <NativeSelect size="sm" value={mode} disabled={locked} onChange={(event) => {
          setMode(event.target.value as typeof mode);
          setPreview(undefined);
          setPreviewError("");
        }}>
          {Object.entries(aiModes).map(([id, name]) => <NativeSelectOption key={id} value={id}>{name}</NativeSelectOption>)}
          <NativeSelectOption value="electric_solo">电吉他编排</NativeSelectOption>
        </NativeSelect></label>
        <Button type="button" size="sm" variant={copiedPrompt ? "secondary" : "outline"} disabled={locked || pending || !!source?.error} onClick={async () => {
          try {
            await navigator.clipboard.writeText(prompt);
            setCopiedPrompt(true);
            window.setTimeout(() => setCopiedPrompt(false), 2000);
            message(arranging ? "提示词已复制，请发给外部 AI，确认编排方向后粘贴最终 JSON。"
              : "提示词已复制，请与谱图一起发给识谱 AI。");
          } catch {
            message("请展开提示词并手动复制。", true);
          }
        }}>
          {copiedPrompt ? <Check className="size-3.5 text-primary" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
          {copiedPrompt ? "已复制提示词" : "2. 复制提示词"}
        </Button>
      </div>
      {arranging && <>
        <div className="ai-arrangement-fields">
          <label>歌曲线索<Input value={options.song} maxLength={150} disabled={locked} onChange={(event) => option("song", event.target.value)} /></label>
          <label>乐手参考<Input list="ai-guitarists" value={options.reference} maxLength={120} disabled={locked}
            placeholder="选择预设或自行输入" onChange={(event) => option("reference", event.target.value)} />
            <datalist id="ai-guitarists">{Object.keys(guitaristPresets).map((name) => <option key={name} value={name} />)}</datalist>
          </label>
          <label>调弦 <NativeSelect className="w-full" value={options.tuning} disabled={locked} onChange={(event) => option("tuning", event.target.value as ArrangementOptions["tuning"])}>
            {Object.entries(guitarTunings).map(([id, value]) => <NativeSelectOption key={id} value={id}>{value.label}</NativeSelectOption>)}
          </NativeSelect></label>
          <label>实际调性<Input value={options.key} maxLength={12} disabled={locked} placeholder={source?.data?.concertKey || "如 B 或 Am"}
            onChange={(event) => option("key", event.target.value)} /></label>
          <label>起始品<Input type="number" min={0} max={24} disabled={locked} value={options.minFret}
            onChange={(event) => option("minFret", event.currentTarget.valueAsNumber)} /></label>
          <label>结束品<Input type="number" min={0} max={24} disabled={locked} value={options.maxFret}
            onChange={(event) => option("maxFret", event.currentTarget.valueAsNumber)} /></label>
          <label className="ai-arrangement-check"><input type="checkbox" className="size-4 shrink-0" checked={includeScore && !!scoreId} disabled={locked || !scoreId}
            onChange={(event) => setIncludeScore(event.target.checked)} />附带当前曲谱和声</label>
          <label className="ai-arrangement-check"><input type="checkbox" className="size-4 shrink-0" checked={options.direct} disabled={locked}
            onChange={(event) => option("direct", event.target.checked)} />直接出谱</label>
          <label className="ai-arrangement-check"><input type="checkbox" className="size-4 shrink-0" checked={refinger} disabled={locked}
            onChange={(event) => { setRefinger(event.target.checked); setPreview(undefined); setPreviewError(""); }} />导入时同音优化把位</label>
        </div>
        {pending && <p role="status" className="m-0 text-xs text-muted-foreground">正在提取曲谱和声。</p>}
        {source?.error && <p role="alert" className="m-0 text-xs text-destructive">{source.error}</p>}
      </>}
      {mode === "vocal" && <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="size-4 shrink-0" checked={fitPhrases} disabled={locked}
        onChange={(event) => { setFitPhrases(event.target.checked); setPreview(undefined); setPreviewError(""); }} />按谱面宽度合并短句</label>}
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">查看完整提示词</summary>
        <Textarea className="ai-import-text mt-1.5 font-mono text-xs" aria-label="AI 提示词" rows={5} readOnly value={prompt} />
      </details>
      <label className="grid gap-1 text-xs font-medium">3. 粘贴 AI 返回的谱面 JSON
        <Textarea className="ai-import-text font-mono text-xs" rows={6} maxLength={2 * 1024 * 1024} disabled={locked} value={raw}
          onChange={(event) => { setRaw(event.target.value); setPreview(undefined); setPreviewError(""); }} />
      </label>
      {(previewError || preview) && <p className="m-0 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
        {previewError || "曲谱或导入选项已变更，请重新预检。"}
      </p>}
    </div>
    <div className="studio-dialog-footer">
      <Button type="button" variant="outline" disabled={locked} onClick={dismiss}>关闭</Button>
      <Button type="button" disabled={locked || !raw.trim()} onClick={inspect}>预检谱面</Button>
    </div>
  </section>;
}
