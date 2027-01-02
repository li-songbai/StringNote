import { useEffect, useMemo, useRef, useState } from "react";
import type { TonePresetSpec, ToneStudioStartRequest } from "@/api/tone-types";
import type { OpenScore } from "@/session";
import { tabTitle } from "@/tab";
import type { PreviewTemplate } from "./tone-preview-bar";

export interface ScoreTabSectionOption {
  index: number;
  label: string;
  barCount: number;
}

function clampScoreLoopRange(
  prev: [number, number],
  hasScoreTab: boolean,
  switchedScoreOrSec: boolean,
  scoreBarCount: number,
): [number, number] {
  if (!hasScoreTab) return [0, 0];
  if (switchedScoreOrSec) return [0, Math.min(1, Math.max(0, scoreBarCount - 1))];
  const s = Math.max(0, Math.min(scoreBarCount - 1, prev[0]));
  const e = Math.max(s, Math.min(scoreBarCount - 1, Math.min(prev[1], s + 3)));
  return [s, e];
}

export function useToneStudioScoreSync(params: {
  current: OpenScore | null;
  onScoreRestart: (nextTemplate: PreviewTemplate, nextRange: [number, number], nextSection: number) => void;
}) {
  const { current, onScoreRestart } = params;
  const tabSections: ScoreTabSectionOption[] = useMemo(
    () =>
      (current?.score.TabSections ?? [])
        .map((sec, index) => ({
          index,
          label: `${index + 1} · ${tabTitle(sec)} (${sec.Bars.length}小节)`,
          barCount: sec.Bars.length,
        }))
        .filter((s) => s.barCount > 0),
    [current?.score.TabSections],
  );
  const [sectionIndex, setSectionIndex] = useState<number>(() => tabSections[0]?.index ?? 0);
  const activeSectionIndex = tabSections.some((s) => s.index === sectionIndex)
    ? sectionIndex
    : (tabSections[0]?.index ?? 0);
  const scoreBarCount = current?.score.TabSections?.[activeSectionIndex]?.Bars?.length ?? 0;
  const hasScoreTab = Boolean(current && scoreBarCount > 0);
  const [template, setTemplate] = useState<PreviewTemplate>(hasScoreTab ? "score" : "arpeggio");
  const [loopRange, setLoopRange] = useState<[number, number]>([0, Math.min(1, Math.max(0, scoreBarCount - 1))]);

  const stateRef = useRef({ template, loopRange, onScoreRestart });
  stateRef.current = { template, loopRange, onScoreRestart };
  const prevMetaRef = useRef({ id: current?.id, rev: current?.revision, bpm: current?.score.Bpm, section: activeSectionIndex, bars: scoreBarCount });

  useEffect(() => {
    const prev = prevMetaRef.current;
    const switched = prev.id !== current?.id || prev.section !== activeSectionIndex;
    const changed = switched || prev.rev !== current?.revision || prev.bpm !== current?.score.Bpm || prev.bars !== scoreBarCount;
    prevMetaRef.current = { id: current?.id, rev: current?.revision, bpm: current?.score.Bpm, section: activeSectionIndex, bars: scoreBarCount };
    if (sectionIndex !== activeSectionIndex) setSectionIndex(activeSectionIndex);
    if (!changed) return;

    const nextRange = clampScoreLoopRange(stateRef.current.loopRange, hasScoreTab, switched, scoreBarCount);
    const prevTpl = stateRef.current.template;
    const nextTpl: PreviewTemplate = !hasScoreTab && prevTpl === "score" ? "arpeggio" : prevTpl;
    stateRef.current.loopRange = nextRange;
    stateRef.current.template = nextTpl;
    setLoopRange(nextRange);
    if (nextTpl !== prevTpl) setTemplate(nextTpl);
    if (prevTpl === "score") stateRef.current.onScoreRestart(nextTpl, nextRange, activeSectionIndex);
  }, [current?.id, current?.revision, current?.score.Bpm, sectionIndex, activeSectionIndex, scoreBarCount, hasScoreTab]);

  return { tabSections, activeSectionIndex, setSectionIndex, scoreBarCount, hasScoreTab, template, setTemplate, loopRange, setLoopRange };
}

export function buildToneStudioLoopRequest(args: {
  current: OpenScore | null;
  hasScoreTab: boolean;
  sectionIndex: number;
  template: PreviewTemplate;
  loopRange: [number, number];
  baseline: TonePresetSpec | null;
  draft: TonePresetSpec | null;
  abMode: ToneStudioStartRequest["abMode"];
}): ToneStudioStartRequest | null {
  if (!args.baseline || !args.draft) return null;
  return {
    template: args.template,
    scoreId: args.current?.id ?? null,
    revision: args.current?.revision ?? null,
    section: args.hasScoreTab ? args.sectionIndex : null,
    loopBars: args.hasScoreTab && args.template === "score" ? args.loopRange : null,
    bpm: args.current?.score.Bpm || null,
    baseline: args.baseline,
    draft: args.draft,
    abMode: args.abMode,
  };
}
