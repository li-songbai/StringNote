import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { FastForward, Pause, Play, Rewind, Volume2 } from "lucide-react";
import { StudioDialog } from "@/components/studio-dialog";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { detectKeyFromPcm } from "@/ear-trainer";
import { loadGuitarSamples, playGuitarSample } from "@/guitar-sample-bank";
import { webAudioOutput } from "@/web-audio-output";
import { AndroidDisclosure } from "@/platform/android-disclosure";
import { androidWebAudioMayStart, subscribeAndroidWebAudioPause } from "@/platform/android";
import { useForegroundWebPreviews } from "@/platform/web-audio-previews";
import { pitchNames } from "@/theory";
import { readPracticeGain, type GuitarTone, type Message } from "@/session";
import { addDeckTrack, confirmedDeckKey, deckLoopFromB, deckLoopFromDrag, deckRestoredEvent, isDeckLoop, readDeckFile, readDeckTracks, removeDeckTrack, saveDeckKey, waveformPath, writeDeckTrack } from "@/real-song-deck";
import type { DeckBridge, DeckKeyChoice, DeckSettings, DeckTrack, HydratedDeckTrack } from "@/real-song-deck";
import "./real-song-deck.css";

const mb = 1024 * 1024;
const maximumSize = 64 * mb;
const supported = /\.(mp3|wav|flac|m4a|aac|ogg|opus|webm|aiff?)$/i;
const speeds = [0.75, 0.85, 1];
function clock(time: number) {
  const s = Math.max(0, Math.floor(time));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

type FretPick = { pc: number };
export function RealSongDeck({ message, minor, tone = "steel", fretPick, previewKey, bridge, compactMobile = false }: {
  bridge?: DeckBridge;
  tone?: GuitarTone;
  message: Message; minor: boolean; fretPick?: FretPick; previewKey: (key?: DeckKeyChoice) => void;
  compactMobile?: boolean;
}) {
  const [tracks, setTracks] = useState<DeckTrack[]>([]);
  const ref = useRef<DeckTrack[]>([]);
  const deleting = useRef(new Set<string>());
  const live = useRef(false);
  const [activeId, setActive] = useState("");
  const active = tracks.find((track) => track.id === activeId);
  const [loadedSong, setLoadedSong] = useState<{ id: string; file: File }>();
  const playingTrack: HydratedDeckTrack | undefined = active && loadedSong?.id === active.id
    ? { ...active, file: loadedSong.file } : undefined;
  const [search, setSearch] = useState("");
  const [ready, setReady] = useState(false);
  const [importing, setImporting] = useState(false);
  const importBusy = useRef(false);
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  function replace(next: DeckTrack[]) { ref.current = next; setTracks(next); }

  useEffect(() => {
    let current = true;
    live.current = true;
    function refresh() {
      void readDeckTracks().then((items) => {
        if (!current) return;
        replace(items);
        setActive((id) => items.some((track) => track.id === id) ? id : items[0]?.id ?? "");
        setError("");
      }).catch((failure) => {
        if (current) setError("无法读取真歌库：" + String(failure));
      }).finally(() => { if (current) setReady(true); });
    }
    refresh();
    window.addEventListener(deckRestoredEvent, refresh);
    return () => {
      current = false;
      live.current = false;
      window.removeEventListener(deckRestoredEvent, refresh);
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    let valid = true;
    setLoadedSong(undefined);
    void readDeckFile(active).then((file) => {
      if (valid) setLoadedSong({ id: active.id, file });
    }).catch((failure) => {
      if (valid) setError("无法读取原曲：" + String(failure));
    });
    return () => { valid = false; };
  }, [active?.id, active?.name, active?.mime]);

  async function importFiles(files: File[]) {
    if (!ready || importBusy.current || !files.length) return;
    importBusy.current = true;
    setImporting(true);
    setError("");
    let first = "";
    let imported = 0;
    let duplicates = 0;
    const failures: string[] = [];
    try {
      for (const file of files) {
        if (!live.current) break;
        if ((!file.type.startsWith("audio/") && !supported.test(file.name)) || file.size === 0 || file.size > maximumSize) {
          failures.push(file.name + "（格式不支持、文件为空或超过 64 MiB）");
          continue;
        }
        try {
          const saved = await addDeckTrack(file);
          if (!live.current) break;
          if (saved.added) imported++;
          else duplicates++;
          first ||= saved.id;
        } catch (failure) { failures.push(file.name + "（" + String(failure) + "）"); }
      }
      if (!live.current) return;
      if (first) {
        try {
          const updated = await readDeckTracks();
          if (!live.current) return;
          replace(updated);
          setActive(first);
          setSearch("");
        } catch (failure) { failures.push("刷新真歌库失败：" + String(failure)); }
      }
      if (failures.length) setError("未导入：" + failures.join("；"));
      if (imported || duplicates) message(`真歌库：导入 ${imported} 首，已存在 ${duplicates} 首。`);
    } finally { importBusy.current = false; if (live.current) setImporting(false); }
  }

  function update(id: string, patch: DeckSettings) {
    const old = ref.current.find((track) => track.id === id);
    if (!old || deleting.current.has(id)) return Promise.resolve(false);
    const track = { ...old, ...patch };
    replace(ref.current.map((item) => item.id === id ? track : item));
    return writeDeckTrack(track).then(() => true, (failure) => {
      if (live.current) setError("无法保存歌曲设置：" + String(failure));
      return false;
    });
  }

  async function persistKey(id: string, key: DeckKeyChoice) {
    setError("");
    try {
      if (!await saveDeckKey(id, key, () => deleting.current.has(id) ? undefined : ref.current.find((item) => item.id === id))) return false;
      if (live.current) replace(ref.current.map((item) => item.id === id ? { ...item, ...key } : item));
      return true;
    } catch (failure) {
      if (live.current) setError("无法保存调号：" + String(failure));
      return false;
    }
  }

  const [pendingRemove, setPendingRemove] = useState<DeckTrack | null>(null);
  const [removingTrack, setRemovingTrack] = useState(false);

  function remove(track: DeckTrack) {
    if (importBusy.current || deleting.current.has(track.id)) return;
    setPendingRemove(track);
  }

  async function confirmRemove() {
    if (!pendingRemove || importBusy.current || deleting.current.has(pendingRemove.id)) return;
    const track = pendingRemove;
    deleting.current.add(track.id);
    setRemovingTrack(true);
    try {
      await removeDeckTrack(track.id);
      if (!live.current) return;
      const next = ref.current.filter((item) => item.id !== track.id);
      replace(next);
      setActive((id) => id === track.id ? (next[0]?.id ?? "") : id);
      setPendingRemove(null);
    } catch (failure) { if (live.current) setError("无法移除歌曲：" + String(failure)); }
    finally {
      deleting.current.delete(track.id);
      if (live.current) setRemovingTrack(false);
    }
  }

  const filtered = tracks.filter((track) => {
    const key = track.root === undefined ? "" : pitchNames[track.root] + (track.minor ? "m" : "");
    return (track.name + " " + key + " " + (track.legacyReference ?? "")).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());
  });

  return <section className="real-song-deck" aria-label="真歌扒谱定调"
    data-drop={dragOver || undefined}
    onDragOver={(event) => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDragOver(true);
    }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false); }}
    onDrop={(event) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      event.stopPropagation();
      setDragOver(false);
      void importFiles(Array.from(event.dataTransfer.files));
    }}>
    <input ref={input} type="file" accept="audio/*,.wav,.mp3,.flac,.m4a,.aac" multiple hidden onChange={(event) => {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = "";
      void importFiles(files);
    }} />
    <aside className="real-song-panel">
      <AndroidDisclosure
        compact={compactMobile && !!playingTrack}
        forceOpen={!playingTrack}
        label={`真歌库（${tracks.length}）`}
        hint={playingTrack ? playingTrack.name.replace(/\.[^.]+$/, "") : undefined}
      >
        <div className="real-song-row real-song-split">
          <strong>真歌库 <small>{tracks.length}</small></strong>
          <Button type="button" size="sm" disabled={!ready || importing} onClick={() => input.current?.click()}>{importing ? "导入中…" : "＋ 导入歌曲"}</Button>
        </div>
        <Input className="real-song-search" aria-label="搜索歌名或调号" placeholder="搜索歌名或调号…" value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
        <div className="real-song-list">
          {filtered.map((track) => <button key={track.id} type="button" aria-pressed={track.id === activeId} title={track.name}
            onClick={() => { setError(""); setActive(track.id); }}>
            <span>{track.name.replace(/\.[^.]+$/, "")}</span>
            {track.root !== undefined && <small>{pitchNames[track.root]}{track.minor ? "m" : ""}</small>}
          </button>)}
          {!filtered.length && <span className="real-song-muted">{!ready ? "正在读取…" : tracks.length ? "没有匹配的歌曲" : "还没有导入歌曲"}</span>}
        </div>
      </AndroidDisclosure>
    </aside>
    <div className="real-song-panel">
      {error && <p className="real-song-error" role="alert">{error}</p>}
      {playingTrack ? <DeckPlayer key={playingTrack.id} track={playingTrack} write={(patch) => update(playingTrack.id, patch)}
        persistKey={(key) => persistKey(playingTrack.id, key)} remove={() => remove(playingTrack)}
        message={message} minor={minor} tone={tone} fretPick={fretPick} previewKey={previewKey} bridge={bridge} />
        : active ? <div className="real-song-box real-song-row real-song-split">
          <span>{error ? "原曲暂不可用" : "读取原曲中…"}</span>
          {error && <Button type="button" size="sm" variant="outline" onClick={() => remove(active)}>移除</Button>}
        </div> : <button className="real-song-empty" type="button" disabled={!ready || importing} onClick={() => input.current?.click()}>
          <strong>点击或拖入本地歌曲</strong><span>可多选，按内容去重。歌曲、A–B 循环和调性随曲库备份。</span>
        </button>}
    </div>
    {pendingRemove && (
      <StudioDialog
        label="移除真歌"
        appearance="danger"
        editor={{ busy: removingTrack }}
        close={() => { if (!removingTrack) setPendingRemove(null); }}
      >
        <div className="grid gap-4 p-5">
          <p className="studio-dialog-warning m-0 text-sm">
            从弦笺真歌库移除「<strong>{pendingRemove.name}</strong>」？此操作不会删除硬盘上的原音频文件。
          </p>
          <div className="studio-dialog-actions">
            <Button type="button" variant="outline" autoFocus disabled={removingTrack} onClick={() => setPendingRemove(null)}>取消</Button>
            <Button type="button" variant="destructive" disabled={removingTrack} onClick={() => void confirmRemove()}>
              {removingTrack ? "正在移除…" : "移除真歌"}
            </Button>
          </div>
        </div>
      </StudioDialog>
    )}
  </section>;
}

function DeckPlayer({ track, write, persistKey, remove, message, minor, tone = "steel", fretPick, previewKey, bridge }: {
  bridge?: DeckBridge;
  tone?: GuitarTone;
  track: HydratedDeckTrack; write: (patch: DeckSettings) => Promise<boolean>; persistKey: (key: DeckKeyChoice) => Promise<boolean>; remove: () => void;
  message: Message; minor: boolean; fretPick?: FretPick; previewKey: (key?: DeckKeyChoice) => void;
}) {
  const media = useRef<HTMLAudioElement>(null);
  const decoded = useRef<AudioBuffer | null>(null);
  const attempt = useRef(0);
  const lastFretPick = useRef(fretPick);
  const dragStart = useRef<number | null>(null);
  const [rangeEnd, setRangeEnd] = useState<number | null>(null);
  const [path, setPath] = useState("");
  const [waveError, setWaveError] = useState("");
  const [playError, setPlayError] = useState("");
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(() => {
    try { return Math.min(1, Math.max(0, Number(localStorage.getItem("stringnote.real-song.volume") ?? "0.92") || 0)); } catch { return 0.92; }
  });
  const [analyzing, setAnalyzing] = useState(false);
  const speed = track.speed ?? 1;
  const [draft, setDraft] = useState<DeckKeyChoice>();
  const [savingKey, setSavingKey] = useState(false);
  const savedKey = confirmedDeckKey(track);
  const selectedKey = draft ?? savedKey;
  const pickedMinor = selectedKey?.minor ?? track.minor ?? minor;
  const usableKey = savingKey ? undefined : confirmedDeckKey(track, draft);
  const keyName = (choice: DeckKeyChoice) => pitchNames[choice.root] + (choice.minor ? " 小调" : " 大调");
  const previews = useForegroundWebPreviews();
  const auditionTonic = (keyRoot: number, isMinor: boolean) => {
    void (async () => {
      let audio: AudioContext | null = null;
      try {
        audio = previews.open();
        if (!audio) return;
        await audio.resume();
        if (!previews.active(audio)) return;
        const third = isMinor ? 3 : 4;
        const base = 48 + ((keyRoot % 12) + 12) % 12;
        const midis = [base, base + third, base + 7, base + 12];
        const samples = await loadGuitarSamples(audio, midis, tone);
        if (!previews.active(audio)) return;
        const currentAudio = audio;
        const output = webAudioOutput(audio);
        const now = audio.currentTime + 0.02;
        const vol = (0.78 / Math.max(1, Math.sqrt(midis.length))) * readPracticeGain("audition");
        midis.forEach((midi, idx) => {
          playGuitarSample(currentAudio, output, samples.get(midi), midi, now + idx * 0.028, vol, 0.95);
        });
        previews.closeAfter(audio, 1250);
      } catch { if (audio) previews.close(audio); }
    })();
  };

  useEffect(() => {
    previewKey(selectedKey);
  }, [previewKey, selectedKey?.root, selectedKey?.minor]);
  useEffect(() => () => previewKey(), [previewKey]);

  async function confirmKey() {
    if (!draft || savingKey) return;
    setSavingKey(true);
    try {
      if (await persistKey(draft)) setDraft(undefined);
    } finally { setSavingKey(false); }
  }
  const a = track.a;
  const b = track.b;
  const loop = isDeckLoop(a, b, duration) && b !== undefined ? { a, b } : null;

  useEffect(() => {
    const element = media.current;
    if (!element) return;
    let valid = true;
    const url = URL.createObjectURL(track.file);
    element.src = url;
    void (async () => {
      try {
        const decoder = new OfflineAudioContext(1, 1, 22050);
        const buffer = await decoder.decodeAudioData(await track.file.arrayBuffer());
        if (!valid) return;
        decoded.current = buffer;
        setPath(waveformPath(buffer));
      } catch {
        if (valid) setWaveError("无法绘制此格式的波形；如需自动定调，可试用 WAV 或 MP3。");
      }
    })();
    return () => {
      valid = false;
      attempt.current++;
      decoded.current = null;
      element.pause();
      element.removeAttribute("src");
      element.load();
      URL.revokeObjectURL(url);
    };
  }, [track.file]);

  useEffect(() => {
    const element = media.current;
    if (!element) return;
    element.playbackRate = speed;
    element.preservesPitch = true;
    element.volume = volume;
  }, [speed, volume]);

  useEffect(() => {
    if (!fretPick || lastFretPick.current === fretPick) return;
    lastFretPick.current = fretPick;
    if (!savingKey) setDraft({ root: fretPick.pc, minor: pickedMinor });
  }, [fretPick, pickedMinor, savingKey]);

  useEffect(() => {
    if (!playing || !loop) return;
    const element = media.current;
    if (!element) return;
    let frame = 0;
    const tick = () => {
      if (!element.paused && element.currentTime >= loop.b) {
        element.currentTime = loop.a;
        setPosition(loop.a);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, loop?.a, loop?.b]);

  function seek(value: number) {
    if (!media.current || duration <= 0) return;
    const time = Math.min(duration, Math.max(0, value));
    media.current.currentTime = time;
    setPosition(time);
  }

  useEffect(() => subscribeAndroidWebAudioPause(() => media.current?.pause()), []);

  async function playPause() {
    const element = media.current;
    if (!element || !androidWebAudioMayStart()) return;
    if (!element.paused) { element.pause(); return; }
    if (loop && (element.currentTime < loop.a || element.currentTime >= loop.b)) seek(loop.a);
    try { await element.play(); }
    catch (failure) {
      if (media.current === element && androidWebAudioMayStart()
        && !(failure instanceof DOMException && failure.name === "AbortError")) {
        setPlayError("播放失败：" + String(failure));
      }
    }
  }

  function markB() {
    const range = deckLoopFromB(a, media.current?.currentTime ?? position, duration);
    if (!range) { message("循环至少需要 1.5 秒，请换个位置设置 B 点。", true); return; }
    write(range);
    seek(range.a);
  }

  function timeFromPointer(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (event.clientX - box.left) / Math.max(1, box.width))) * duration;
  }

  async function analyze() {
    const buffer = decoded.current;
    if (!buffer || analyzing) return;
    const run = ++attempt.current;
    setAnalyzing(true);
    // Yield so the analysis label can paint before the PCM work begins.
    await new Promise<void>((resolve) => setTimeout(resolve, 35));
    if (run !== attempt.current) return;
    try {
      const sampleRate = buffer.sampleRate;
      const start = loop ? Math.floor(loop.a * sampleRate) : 0;
      const end = loop ? Math.min(buffer.length, Math.ceil(loop.b * sampleRate), start + sampleRate * 90) : buffer.length;
      const clipLength = end - start;
      const size = Math.min(clipLength, sampleRate * 90);
      const offset = start + Math.floor((clipLength - size) * 0.30);
      const left = buffer.getChannelData(0).subarray(offset, offset + size);
      let samples = left;
      if (buffer.numberOfChannels > 1) {
        const right = buffer.getChannelData(1).subarray(offset, offset + size);
        samples = new Float32Array(size);
        for (let i = 0; i < size; i++) samples[i] = (left[i] + right[i]) * 0.5;
      }
      const result = detectKeyFromPcm(samples, sampleRate);
      if (!result.candidates.length || !result.chroma.some((power) => power > 1e-8)) {
        message("这段音频没有足够清楚的音高，试试选择旋律更明显的片段。", true);
        return;
      }
      write({ analysis: result });
    } catch (failure) { message("定调失败：" + String(failure), true); }
    finally { if (run === attempt.current) setAnalyzing(false); }
  }

  function transfer(createNew: boolean) {
    if (!bridge || bridge.busy) return;
    if (createNew && !usableKey) return;
    bridge.transfer({
      file: track.file,
      tonic: createNew ? usableKey?.root : undefined,
      minor: createNew ? usableKey?.minor ?? false : false,
      speed,
      loopRange: loop ? [loop.a, loop.b] : null,
    }, createNew);
  }

  const percent = (time: number) => duration > 0 ? 360 * time / duration : 0;
  const preview = rangeEnd !== null && dragStart.current !== null
    ? { a: Math.min(rangeEnd, dragStart.current), b: Math.max(rangeEnd, dragStart.current) } : loop;

  return <div className="real-song-player">
    <audio ref={media} preload="metadata"
      onLoadedMetadata={(event) => {
        const element = event.currentTarget;
        if (!Number.isFinite(element.duration)) return;
        setDuration(element.duration);
        if (isDeckLoop(a, b, element.duration)) { element.currentTime = a; setPosition(a); }
      }}
      onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
      onEnded={(event) => {
        setPlaying(false);
        if (loop) {
          event.currentTarget.currentTime = loop.a;
          void event.currentTarget.play().catch(() => {});
        }
      }}
      onError={() => setPlayError("无法播放此文件。当前 WebView 可能不支持该格式，可以改用 WAV 或 MP3。")} />
    <div className="real-song-box real-song-row real-song-split">
      <div className="real-song-title"><strong title={track.name}>{track.name.replace(/\.[^.]+$/, "")}</strong>
        <small>{(track.file.size / mb).toFixed(1)} MiB · {duration ? clock(duration) : "时长未知"}</small></div>
      <div className="real-song-row">
        <Button type="button" size="sm" variant="outline" disabled={!path || analyzing} onClick={() => void analyze()}>
          {analyzing ? "分析中…" : loop ? "分析循环段调性" : "自动检测参考调性"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={remove}>移除</Button>
      </div>
    </div>
    {playError && <p className="real-song-error" role="alert">{playError}</p>}
    <div className="real-song-box real-song-player">
      <div className="real-song-row real-song-split">
        <ButtonGroup aria-label="原曲播放">
          <Button type="button" size="sm" variant="outline" disabled={!duration} onClick={() => seek(position - 5)}>
            <Rewind className="size-3.5" aria-hidden="true" />-5 秒
          </Button>
          <Button type="button" size="sm" disabled={!duration} onClick={() => void playPause()}>
            {playing ? <><Pause className="size-3.5" aria-hidden="true" />暂停</> : <><Play className="size-3.5" aria-hidden="true" />播放原曲</>}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={!duration} onClick={() => seek(position + 5)}>
            +5 秒<FastForward className="size-3.5" aria-hidden="true" />
          </Button>
        </ButtonGroup>
        <output className="real-song-clock">{clock(position)} / {clock(duration)}</output>
        <div className="real-song-row">
          <span className="shrink-0 text-xs text-muted-foreground">音量</span>
          <Slider className="w-24" aria-label="原曲音量" min={0} max={1} step={0.01} value={[volume]} onValueChange={([next]) => {
            if (typeof next !== "number") return;
            setVolume(next);
            try { localStorage.setItem("stringnote.real-song.volume", String(next)); } catch { /* use current session */ }
          }} />
        </div>
      </div>
      <svg className="real-song-wave" aria-label="歌曲波形，可点击定位或框选循环" role="img"
        viewBox="0 0 360 96" preserveAspectRatio="none"
        onPointerDown={(event) => {
          if (!duration || event.button !== 0 || !event.isPrimary) return;
          dragStart.current = timeFromPointer(event);
          setRangeEnd(dragStart.current);
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => { if (dragStart.current !== null && event.isPrimary) setRangeEnd(timeFromPointer(event)); }}
        onPointerUp={(event) => {
          if (dragStart.current === null || !event.isPrimary) return;
          const start = dragStart.current;
          const end = timeFromPointer(event);
          dragStart.current = null;
          setRangeEnd(null);
          const range = deckLoopFromDrag(start, end, duration);
          const tapSlop = event.pointerType === "touch" ? 14 : 4;
          if (Math.abs(start - end) / duration * event.currentTarget.clientWidth < tapSlop) seek(end);
          else if (range) { write(range); seek(range.a); }
          else message("循环至少需要 1.5 秒，请选长一些。", true);
        }}
        onLostPointerCapture={() => { dragStart.current = null; setRangeEnd(null); }}>
        {preview && <rect className="real-song-selection" x={percent(preview.a)} y="0" width={percent(preview.b - preview.a)} height="96" />}
        <path className="real-song-peaks" d={path || "M0 48H360"} />
        {a !== undefined && a <= duration && !preview && <line className="real-song-marker" x1={percent(a)} x2={percent(a)} y1="0" y2="96" />}
        <line className="real-song-playhead" x1={percent(position)} x2={percent(position)} y1="0" y2="96" />
      </svg>
      {waveError && <span className="real-song-muted">{waveError}</span>}
      <Slider className="real-song-seek" aria-label="歌曲播放进度" min={0} max={duration || 1} step={0.01} value={[position]} disabled={!duration}
        onValueChange={([next]) => { if (typeof next === "number") seek(next); }} />
      <div className="real-song-transport">
        <div className="real-song-row">
          <span className="real-song-muted">速度 · 保持音高</span>
          <ToggleGroup type="single" size="sm" variant="outline" aria-label="原曲速度（保持音高）" value={String(speed)}
            onValueChange={(value) => { if (value) void write({ speed: Number(value) }); }}>
            {Array.from(new Set([...speeds, speed])).sort((left, right) => left - right).map((value) =>
              <ToggleGroupItem key={value} value={String(value)}>{value}×</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
        <div className="real-song-row">
          <ButtonGroup aria-label="A–B 循环">
            <Button type="button" size="sm" variant="outline" disabled={!duration} onClick={() => {
              const next = media.current?.currentTime ?? position;
              void write({ a: next, b: isDeckLoop(next, b, duration) ? b : undefined });
            }}>设 A 点</Button>
            <Button type="button" size="sm" variant="outline" disabled={!duration} onClick={markB}>设 B 点</Button>
            <Button type="button" size="sm" variant="outline" disabled={a === undefined} onClick={() => void write({ a: undefined, b: undefined })}>清除</Button>
          </ButtonGroup>
          <span className="real-song-loop-status" data-loop={!!loop || undefined} role="status">{loop ? `循环 ${clock(loop.a)} → ${clock(loop.b)}` : a !== undefined ? `A 点 ${clock(a)}` : "拖动波形可框选循环"}</span>
        </div>
      </div>
    </div>
    <div className="real-song-box real-song-player" data-key-panel>
      <div className="real-song-row real-song-split">
        <div className="real-song-title">
          <strong>听辨定调</strong>
          <small role="status">{draft ? `指板预览：${keyName(draft)}，尚未确认` : savedKey ? `已保存：${keyName(savedKey)}` : "点指板选主音，或从参考调性里挑一个试听。"}</small>
        </div>
        <div className="real-song-row">
          <ToggleGroup type="single" size="sm" variant="outline" aria-label="听辨调式" value={pickedMinor ? "minor" : "major"}
            disabled={!selectedKey || savingKey}
            onValueChange={(value) => { if (value && selectedKey) setDraft({ root: selectedKey.root, minor: value === "minor" }); }}>
            <ToggleGroupItem value="major">大调</ToggleGroupItem>
            <ToggleGroupItem value="minor">小调</ToggleGroupItem>
          </ToggleGroup>
          {draft && <Button type="button" size="sm" variant="ghost" disabled={savingKey} onClick={() => setDraft(undefined)}>取消试调</Button>}
          <Button type="button" size="sm" disabled={!draft || savingKey} onClick={() => void confirmKey()}>{savingKey ? "保存中…" : "确认并保存调号"}</Button>
        </div>
      </div>
      {track.analysis ? <>
        <div className="real-song-row">
          <span className="real-song-muted">算法参考 · {track.analysis.analyzedSeconds} 秒</span>
          {track.analysis.candidates.map((candidate) => {
            const isChosen = selectedKey?.root === candidate.root && selectedKey.minor === candidate.minor;
            return (
              <ButtonGroup key={candidate.label}>
                <Button type="button" size="sm" variant={isChosen ? "secondary" : "outline"}
                  aria-pressed={isChosen} disabled={savingKey}
                  onClick={() => setDraft({ root: candidate.root, minor: candidate.minor })}>
                  {candidate.label} · {candidate.confidence}%
                </Button>
                <Button type="button" size="icon-sm" variant={isChosen ? "secondary" : "outline"}
                  disabled={savingKey} title={`试听 ${candidate.label} 主和弦`} aria-label={`试听 ${candidate.label} 主和弦`}
                  onClick={() => {
                    setDraft({ root: candidate.root, minor: candidate.minor });
                    auditionTonic(candidate.root, candidate.minor);
                  }}>
                  <Volume2 className="size-3.5" />
                </Button>
              </ButtonGroup>
            );
          })}
        </div>
        {track.analysis.chroma?.length === 12 && (() => {
          const activeChoice = selectedKey ?? track.analysis.candidates[0];
          const scaleIntervals = activeChoice?.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
          const inScale = new Set(activeChoice ? scaleIntervals.map((iv) => (activeChoice.root + iv) % 12) : []);
          return (
            <div className="mt-1 rounded-xl border border-border/80 bg-secondary/50 px-3 py-2.5" aria-label="12 音 Chroma 能量分布">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                <span className="min-w-0">12 音 Chroma 频谱能量（点击音柱试听主和弦）</span>
                <span className="inline-flex shrink-0 items-center gap-2.5 whitespace-nowrap">
                  <span className="inline-flex items-center gap-1"><i className="inline-block size-2 rounded-full bg-orange-500" />主音</span>
                  <span className="inline-flex items-center gap-1"><i className="inline-block size-2 rounded-full bg-primary" />调内音</span>
                </span>
              </div>
              <div className="real-song-chroma-grid">
                {track.analysis.chroma.map((energy, pc) => {
                  const pct = Math.max(8, Math.round(energy * 100));
                  const isTonic = activeChoice?.root === pc;
                  const isDiatonic = inScale.has(pc);
                  return (
                    <button
                      key={pc}
                      type="button"
                      disabled={savingKey}
                      title={`${pitchNames[pc]} · 能量 ${Math.round(energy * 100)}%（点击试听并设为预览主音）`}
                      onClick={() => {
                        const nextMinor = activeChoice?.minor ?? pickedMinor;
                        setDraft({ root: pc, minor: nextMinor });
                        auditionTonic(pc, nextMinor);
                      }}
                      className="group flex cursor-pointer flex-col items-center gap-1 rounded-md px-0.5 py-0.5 transition hover:bg-card"
                    >
                      <div className="flex h-12 w-full items-end justify-center">
                        <div
                          className={`w-full max-w-[18px] rounded-t transition-[height] ${
                            isTonic
                              ? "bg-orange-500"
                              : isDiatonic
                                ? "bg-primary/85 group-hover:bg-primary"
                                : "bg-border group-hover:bg-muted-foreground/50"
                          }`}
                          style={{ height: `${pct}%` }}
                        />
                      </div>
                      <span className={`font-mono text-[10.5px] leading-none ${
                        isTonic ? "font-bold text-orange-600 dark:text-orange-400" : isDiatonic ? "font-semibold text-foreground" : "text-muted-foreground"
                      }`}>
                        {pitchNames[pc]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })()}
        {track.analysis.ambiguousRelative && <span className="real-song-muted">关系大小调接近。切换候选后可直接点喇叭听主和弦，对照循环段再确认。</span>}
      </> : track.legacyReference && <small className="real-song-muted">旧版算法参考：{track.legacyReference}（未确认）</small>}
    </div>
    {bridge && <div className="real-song-box real-song-row real-song-split" data-bridge>
      <span>{bridge.currentTitle ? `当前曲谱：《${bridge.currentTitle}》` : "尚未选中曲谱"} · 保留原曲、速度与 A–B
        {!usableKey && <small className="real-song-muted block">先确认调号再新建；绑定已有曲谱不改调号。</small>}</span>
      <div className="real-song-row">
        <Button type="button" size="sm" variant="outline" disabled={!bridge.currentTitle || bridge.busy} onClick={() => transfer(false)}>绑定到当前曲谱</Button>
        <Button type="button" size="sm" disabled={!usableKey || bridge.busy} onClick={() => transfer(true)}>以确认调号＋伴奏新建曲谱</Button>
      </div>
    </div>}
  </div>;
}
