import { useRef, type ReactNode } from "react";
import { ChevronDown, Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import type { BackingPanelKey } from "@/features/practice";

export interface BackingDesktopBarProps {
  options: BackingPanelKey | null;
  openPanel: (next: BackingPanelKey | null) => void;
  mixerOpen: boolean;
  setMixer: (open: boolean) => void;
  segmentsPanelId: string;
  disabled: boolean;
  baseBpm: number;
  offset: string;
  mismatchedScoreBpm: number | null;
  speedButtonLabel: string;
  hasGuideSections: boolean;
  following: boolean;
  activeSyncTitle: string;
  segmentButtonLabel: string;
  soundHasMuted: boolean;
  soundSummary: string;
  onResetSegmentTarget: () => void;
  loopButtons: ReactNode;
  meterButton: ReactNode;
  speedPanelBody: ReactNode;
  segmentsPanelBody: ReactNode;
  syncPanelBody: ReactNode;
  soundPanelBody: ReactNode;
  alignPanelBody: ReactNode;
  sceneControls?: ReactNode;
}

export function BackingDesktopBar(props: BackingDesktopBarProps) {
  const {
    options, openPanel, mixerOpen, setMixer, segmentsPanelId, disabled,
    baseBpm, offset, mismatchedScoreBpm, speedButtonLabel, hasGuideSections,
    following, activeSyncTitle, segmentButtonLabel, soundHasMuted, soundSummary,
    onResetSegmentTarget, loopButtons, meterButton, speedPanelBody,
    segmentsPanelBody, syncPanelBody, soundPanelBody, alignPanelBody, sceneControls,
  } = props;
  const speedRef = useRef<HTMLDivElement>(null);
  const segmentsRef = useRef<HTMLDivElement>(null);
  const syncRef = useRef<HTMLDivElement>(null);
  const alignRef = useRef<HTMLDivElement>(null);
  const soundRef = useRef<HTMLDivElement>(null);

  return (
    <div className="practice-backing-controls" aria-label="速度、循环、联动与场景控制">
      <div className="practice-backing-core">
        <Popover open={options === "speed"} onOpenChange={(open) => { if (!open && options === "speed") openPanel(null); }}>
          <PopoverAnchor asChild>
            <div ref={speedRef} className="inline-flex items-center">
              <Button size="xs" variant="outline" type="button" id="backing-speed"
                aria-label="伴奏速度与练习 BPM" aria-expanded={options === "speed"} disabled={disabled}
                title={mismatchedScoreBpm !== null
                  ? `伴奏原速 ${baseBpm} BPM 与曲谱 ${mismatchedScoreBpm} BPM 不一致，点击调整或一键恢复`
                  : `伴奏原速 ${baseBpm} BPM · 点击调整倍速或目标练习 BPM`}
                onClick={() => openPanel(options === "speed" ? null : "speed")}>
                <span className="tabular-nums">{speedButtonLabel}</span>
                {mismatchedScoreBpm !== null && <span className="practice-status-dot practice-status-dot-warn" aria-hidden="true" />}
                <ChevronDown className="size-3 opacity-75" aria-hidden="true" />
              </Button>
            </div>
          </PopoverAnchor>
          <PopoverContent side="top" align="start" sideOffset={8} collisionPadding={12} data-dock-popover="nonmodal"
            onPointerDownOutside={(event) => { if (speedRef.current?.contains(event.target as Node)) event.preventDefault(); }}
            className="flex max-h-[min(65dvh,420px)] w-[min(284px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
            {speedPanelBody}
          </PopoverContent>
        </Popover>

        {loopButtons}

        {hasGuideSections && (
          <Popover open={options === "segments"} onOpenChange={(open) => { if (!open && options === "segments") openPanel(null); }}>
            <PopoverAnchor asChild>
              <div ref={segmentsRef} className="inline-flex items-center">
                <Button size="xs" variant={segmentButtonLabel === "保存练习段" ? "default" : "outline"} type="button"
                  aria-expanded={options === "segments"} aria-controls={segmentsPanelId} disabled={disabled}
                  title={segmentButtonLabel === "保存练习段" ? "保存当前完整小节范围，并设置目标 BPM" : "查看已保存练习段或微调 A/B 秒数"}
                  onClick={() => { onResetSegmentTarget(); openPanel(options === "segments" ? null : "segments"); }}>
                  {segmentButtonLabel}
                </Button>
              </div>
            </PopoverAnchor>
            <PopoverContent id={segmentsPanelId} side="top" align="start" sideOffset={8} collisionPadding={12} data-dock-popover="nonmodal"
              onPointerDownOutside={(event) => { if (segmentsRef.current?.contains(event.target as Node)) event.preventDefault(); }}
              aria-label="分段练习"
              className="practice-segment-panel grid max-h-[min(60dvh,420px)] w-[min(320px,calc(100vw-24px))] gap-2 overflow-y-auto rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
              {segmentsPanelBody}
            </PopoverContent>
          </Popover>
        )}

        <span className="practice-dock-divider" aria-hidden="true" />

        {hasGuideSections && (
          <Popover open={options === "sync"} onOpenChange={(open) => { if (!open && options === "sync") openPanel(null); }}>
            <PopoverAnchor asChild>
              <div ref={syncRef} className="inline-flex items-center">
                <Button id="backing-follow" size="xs" variant={following ? "default" : "outline"} type="button"
                  aria-pressed={following} aria-expanded={options === "sync"} disabled={disabled}
                  title={following ? `当前联动：${activeSyncTitle}（点击选择联动谱段或关闭）` : "谱面联动已关闭（点击开启）"}
                  onClick={() => openPanel(options === "sync" ? null : "sync")}>
                  <span className="max-w-24 truncate">联动: {activeSyncTitle}</span>
                  <ChevronDown className="size-3 opacity-75" aria-hidden="true" />
                </Button>
              </div>
            </PopoverAnchor>
            <PopoverContent side="top" align="center" sideOffset={8} collisionPadding={12} data-dock-popover="nonmodal"
              onPointerDownOutside={(event) => { if (syncRef.current?.contains(event.target as Node)) event.preventDefault(); }}
              className="w-[min(280px,calc(100vw-24px))] rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
              {syncPanelBody}
            </PopoverContent>
          </Popover>
        )}

        {meterButton}

        <Popover open={mixerOpen} onOpenChange={setMixer}>
          <PopoverAnchor asChild>
            <div ref={soundRef} className="inline-flex items-center">
              <Button type="button" size="xs" variant="outline" aria-expanded={mixerOpen} disabled={disabled}
                title={soundSummary} onClick={() => setMixer(!mixerOpen)}>
                {soundHasMuted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
                声音
                {soundHasMuted && <span className="practice-status-dot practice-status-dot-muted" aria-hidden="true" />}
                <ChevronDown className="size-3 opacity-75" aria-hidden="true" />
              </Button>
            </div>
          </PopoverAnchor>
          <PopoverContent side="top" align="center" sideOffset={8} collisionPadding={12} data-dock-popover="nonmodal"
            onPointerDownOutside={(event) => { if (soundRef.current?.contains(event.target as Node)) event.preventDefault(); }}
            className="w-[min(280px,calc(100vw-24px))] rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl"
            aria-label="练琴声音与跟拍设置">
            {soundPanelBody}
          </PopoverContent>
        </Popover>

        <Popover open={options === "align"} onOpenChange={(open) => { if (!open && options === "align") openPanel(null); }}>
          <PopoverAnchor asChild>
            <div ref={alignRef} className="inline-flex items-center">
              <Button size="xs" variant="outline" type="button" aria-expanded={options === "align"} disabled={disabled}
                title={`同步偏移 ${Number(offset || 0).toFixed(2)}s · 原速 ${baseBpm} BPM（点击调整对齐与原速）`}
                onClick={() => openPanel(options === "align" ? null : "align")}>
                对齐
                {(Math.abs(Number(offset || 0)) > 0.001 || mismatchedScoreBpm !== null) && (
                  <span className={`practice-status-dot ${mismatchedScoreBpm !== null ? "practice-status-dot-warn" : "practice-status-dot-active"}`} aria-hidden="true" />
                )}
                <ChevronDown className="size-3 opacity-75" aria-hidden="true" />
              </Button>
            </div>
          </PopoverAnchor>
          <PopoverContent side="top" align="end" sideOffset={8} collisionPadding={12} data-dock-popover="nonmodal"
            onPointerDownOutside={(event) => { if (alignRef.current?.contains(event.target as Node)) event.preventDefault(); }}
            className="w-[min(308px,calc(100vw-24px))] rounded-xl border-border bg-popover p-3 text-popover-foreground shadow-xl">
            {alignPanelBody}
          </PopoverContent>
        </Popover>
      </div>

      {sceneControls && (
        <>
          <span className="practice-dock-divider practice-scene-divider" aria-hidden="true" />
          {sceneControls}
        </>
      )}
    </div>
  );
}
