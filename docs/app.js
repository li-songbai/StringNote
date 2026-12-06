(() => {
  'use strict';

  // ─── Lightweight Web Audio Acoustic Guitar Pluck Synth ─────────────────────
  let audioCtx = null;

  function ensureAudioCtx() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioCtx) audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  }

  function playPluckedMidi(midi, delaySec = 0, gainLevel = 0.16) {
    const ctx = ensureAudioCtx();
    if (!ctx) return;

    const now = ctx.currentTime + delaySec;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = 'triangle';
    osc2.type = 'sawtooth';
    osc1.frequency.setValueAtTime(freq, now);
    osc2.frequency.setValueAtTime(freq * 2, now);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(3400, freq * 6.5), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(320, freq * 1.4), now + 1.1);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainLevel, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 1.35);

    const harmGain = ctx.createGain();
    harmGain.gain.setValueAtTime(0.18, now);

    osc1.connect(filter);
    osc2.connect(harmGain);
    harmGain.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 1.4);
    osc2.stop(now + 1.4);
  }

  function playStrumMidis(midis) {
    midis.forEach((m, i) => playPluckedMidi(m, i * 0.032, 0.11));
  }

  // ─── Hero Interactive Score Sheet Preview ──────────────────────────────────
  const CHORD_SHAPES = {
    C:     { frets: [null, 3, 2, 0, 1, 0], baseFret: 1 },
    G:     { frets: [3, 2, 0, 0, 0, 3],    baseFret: 1 },
    Am:    { frets: [null, 0, 2, 2, 1, 0], baseFret: 1 },
    Em:    { frets: [0, 2, 2, 0, 0, 0],    baseFret: 1 },
    F:     { frets: [1, 3, 3, 2, 1, 1],    baseFret: 1, barre: 1 },
    Dm:    { frets: [null, null, 0, 2, 3, 1], baseFret: 1 },
    D:     { frets: [null, null, 0, 2, 3, 2], baseFret: 1 },
    Bm:    { frets: [null, 2, 4, 4, 3, 2], baseFret: 1, barre: 2 },
    A:     { frets: [null, 0, 2, 2, 2, 0], baseFret: 1 },
    Bb:    { frets: [null, 1, 3, 3, 3, 1], baseFret: 1, barre: 1 },
    Gm:    { frets: [3, 5, 5, 3, 3, 3],    baseFret: 3, barre: 3 },
    'F#m': { frets: [2, 4, 4, 2, 2, 2],    baseFret: 2, barre: 2 }
  };

  const ROMAN_PROGRESSION = ['I', 'V', 'vi', 'iii', 'IV', 'I', 'ii', 'V'];

  const KEY_PROFILES = {
    C: {
      label: 'C 调',
      capo: '不夹',
      chords: ['C', 'G', 'Am', 'Em', 'F', 'C', 'Dm', 'G'],
      harmonyTip: '原调 C（卡农骨架 I–V–vi–iii–IV–I–ii–V）· 可一键切换 G/D 等常用调性对比指法与把位。'
    },
    G: {
      label: 'G 调',
      capo: '夹 5 品',
      chords: ['G', 'D', 'Em', 'Bm', 'C', 'G', 'Am', 'D'],
      harmonyTip: '★ 黄金弹唱调性 G 调（夹 5 品保持原调 C 实际音高），开放空弦共鸣饱满！'
    },
    F: {
      label: 'F 调',
      capo: '夹 7 品',
      chords: ['F', 'C', 'Dm', 'Am', 'Bb', 'F', 'Gm', 'C'],
      harmonyTip: 'F 调含 F / Bb / Gm 三个横按 · 谱头「★ 选调/和声」可一键对比多把位与变调夹方案。'
    },
    D: {
      label: 'D 调',
      capo: '不夹（升全音）',
      chords: ['D', 'A', 'Bm', 'F#m', 'G', 'D', 'Em', 'A'],
      harmonyTip: '明亮通透的 D 调指法（比原调 C 升高全音），高音弦旋律线条清晰。'
    }
  };

  const SAMPLE_LINES = [
    {
      text: '晚风吹过旧窗台，木吉他轻轻响起来',
      alt:  '灯光落在乐谱纸，和弦陪夜色慢慢开',
      anchors: [
        { pos: 0, chordIdx: 0 },
        { pos: 4, chordIdx: 1 },
        { pos: 8, chordIdx: 2 },
        { pos: 13, chordIdx: 3 }
      ]
    },
    {
      text: '把每段旋律写下来，留给明天的自己听',
      alt:  '把每行词句对齐好，一页纸装下整首歌',
      anchors: [
        { pos: 0, chordIdx: 4 },
        { pos: 5, chordIdx: 5 },
        { pos: 9, chordIdx: 6 },
        { pos: 14, chordIdx: 7 }
      ]
    }
  ];

  const state = {
    key: 'C',
    mode: 'name',
    stacked: true,
    harmony: true
  };

  function renderChordDiagramSvg(chordName) {
    const shape = CHORD_SHAPES[chordName];
    if (!shape) return `<span class="chord-name-tag">${chordName}</span>`;
    const base = shape.baseFret || 1;
    const width = 44;
    const height = 54;
    const left = 7;
    const top = 19;
    const colGap = 6;
    const rowGap = 7.5;

    let svg = `<svg class="chord-diagram-svg" viewBox="0 0 ${width} ${height}" aria-label="${chordName} 指法图">`;
    svg += `<text x="${width / 2}" y="10" text-anchor="middle" font-family="JetBrains Mono, Consolas, monospace" font-size="9.5" font-weight="700" fill="#2F6B48">${chordName}</text>`;

    if (base === 1) {
      svg += `<line x1="${left}" y1="${top}" x2="${left + colGap * 5}" y2="${top}" stroke="#1B2620" stroke-width="2" />`;
    } else {
      svg += `<line x1="${left}" y1="${top}" x2="${left + colGap * 5}" y2="${top}" stroke="#8FA097" stroke-width="1" />`;
      svg += `<text x="2.5" y="${top + 6.5}" font-family="JetBrains Mono, monospace" font-size="6.5" fill="#66776E">${base}</text>`;
    }

    for (let r = 1; r <= 4; r++) {
      const y = top + r * rowGap;
      svg += `<line x1="${left}" y1="${y}" x2="${left + colGap * 5}" y2="${y}" stroke="#CDD7D1" stroke-width="0.9" />`;
    }

    for (let s = 0; s < 6; s++) {
      const x = left + s * colGap;
      svg += `<line x1="${x}" y1="${top}" x2="${x}" y2="${top + rowGap * 4}" stroke="#8FA097" stroke-width="0.85" />`;
    }

    let barreStart = -1;
    let barreEnd = -1;
    if (shape.barre) {
      shape.frets.forEach((f, idx) => {
        if (f === shape.barre) {
          if (barreStart === -1) barreStart = idx;
          barreEnd = idx;
        }
      });
      const relBarre = shape.barre - base + 1;
      if (barreStart >= 0 && barreEnd > barreStart && relBarre >= 1 && relBarre <= 4) {
        const bx = left + barreStart * colGap - 2.5;
        const bw = (barreEnd - barreStart) * colGap + 5;
        const by = top + (relBarre - 0.5) * rowGap - 2.5;
        svg += `<rect x="${bx}" y="${by}" width="${bw}" height="5" rx="2.5" ry="2.5" fill="#2F6B48" />`;
      }
    }

    shape.frets.forEach((fret, sIdx) => {
      const x = left + sIdx * colGap;
      if (fret === null) {
        svg += `<text x="${x}" y="${top - 3}" text-anchor="middle" font-size="7" fill="#8FA097">×</text>`;
      } else if (fret === 0) {
        svg += `<circle cx="${x}" cy="${top - 5}" r="2" fill="none" stroke="#66776E" stroke-width="0.9" />`;
      } else {
        if (shape.barre && fret === shape.barre && sIdx >= barreStart && sIdx <= barreEnd) return;
        const relFret = fret - base + 1;
        if (relFret >= 1 && relFret <= 4) {
          const cy = top + (relFret - 0.5) * rowGap;
          svg += `<circle cx="${x}" cy="${cy}" r="2.5" fill="#2F6B48" />`;
        }
      }
    });

    svg += '</svg>';
    return svg;
  }

  function renderPreviewSheet() {
    const container = document.getElementById('interactive-lyrics');
    const keyTag = document.getElementById('sheet-key-tag');
    const capoTag = document.getElementById('sheet-capo-tag');
    const harmonyBar = document.getElementById('sheet-harmony-bar');
    const harmonyTip = document.getElementById('sheet-harmony-tip');
    if (!container) return;

    const profile = KEY_PROFILES[state.key] || KEY_PROFILES.C;
    if (keyTag) keyTag.textContent = `选调 ${profile.label}`;
    if (capoTag) capoTag.textContent = `变调夹 ${profile.capo}`;
    if (harmonyBar) harmonyBar.classList.toggle('hidden', !state.harmony);
    if (harmonyTip) harmonyTip.textContent = profile.harmonyTip;

    const html = SAMPLE_LINES.map((line) => {
      const chars = Array.from(line.text);
      const altChars = Array.from(line.alt);
      const anchorMap = new Map();
      line.anchors.forEach((a) => {
        anchorMap.set(a.pos, {
          chord: profile.chords[a.chordIdx],
          roman: ROMAN_PROGRESSION[a.chordIdx]
        });
      });

      const cells = chars.map((ch, idx) => {
        const info = anchorMap.get(idx);
        const romanMarkup = info && state.harmony
          ? `<span class="chord-roman-badge">${info.roman}</span>`
          : '';
        const chordMarkup = info
          ? `${romanMarkup}${state.mode === 'diagram'
              ? renderChordDiagramSvg(info.chord)
              : `<span class="chord-name-tag">${info.chord}</span>`}`
          : '';
        const altMarkup = state.stacked
          ? `<span class="lyric-char-alt">${altChars[idx] ?? ''}</span>`
          : '';

        return `
          <span class="lyric-cell">
            <span class="lyric-chord-slot ${state.mode === 'diagram' ? 'diagram-mode' : ''}">${chordMarkup}</span>
            <span class="lyric-char">${ch}</span>
            ${altMarkup}
          </span>
        `;
      }).join('');

      return `<div class="lyric-line">${cells}</div>`;
    }).join('');

    container.innerHTML = html;
  }

  function bindSheetControls() {
    document.querySelectorAll('[data-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.key = btn.getAttribute('data-key') || 'C';
        document.querySelectorAll('[data-key]').forEach((b) => b.classList.toggle('active', b === btn));
        renderPreviewSheet();
      });
    });

    const modeBtn = document.getElementById('toggle-chord-mode');
    if (modeBtn) {
      modeBtn.addEventListener('click', () => {
        state.mode = state.mode === 'name' ? 'diagram' : 'name';
        modeBtn.classList.toggle('active', state.mode === 'diagram');
        modeBtn.textContent = state.mode === 'diagram' ? '指法图：开' : '指法图：关';
        renderPreviewSheet();
      });
    }

    const harmonyBtn = document.getElementById('toggle-harmony-lens');
    if (harmonyBtn) {
      harmonyBtn.addEventListener('click', () => {
        state.harmony = !state.harmony;
        harmonyBtn.classList.toggle('active', state.harmony);
        harmonyBtn.textContent = state.harmony ? '和声透视：开' : '和声透视：关';
        renderPreviewSheet();
      });
    }

    const stackBtn = document.getElementById('toggle-stacked-lyrics');
    if (stackBtn) {
      stackBtn.addEventListener('click', () => {
        state.stacked = !state.stacked;
        stackBtn.classList.toggle('active', state.stacked);
        stackBtn.textContent = state.stacked ? '叠行：开' : '叠行：关';
        renderPreviewSheet();
      });
    }
  }

  // ─── Interactive Studio Tabs ───────────────────────────────────────────────
  function bindStudioTabs() {
    const tabs = document.querySelectorAll('[data-studio-tab]');
    const panels = document.querySelectorAll('.studio-panel');
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.getAttribute('data-studio-tab');
        tabs.forEach((t) => {
          const isActive = t === tab;
          t.classList.toggle('active', isActive);
          t.setAttribute('aria-selected', String(isActive));
        });
        panels.forEach((p) => {
          p.classList.toggle('active', p.id === `studio-panel-${target}`);
        });
      });
    });
  }

  // ─── Studio Tab 1: Interactive 0-12 Fretboard SVG + CAGED ──────────────────
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const MAJOR_INTERVALS = [0, 2, 4, 5, 7, 9, 11];
  const DEGREE_MAP = { 0: '1', 2: '2', 4: '3', 5: '4', 7: '5', 9: '6', 11: '7' };
  const OPEN_MIDI_TOP_TO_BOTTOM = [64, 59, 55, 50, 45, 40]; // 1st e4 .. 6th E2

  // Scale-aware 7-note Major CAGED per-string spans (index 0 = 1st e .. 5 = 6th E),
  // matching MusicTheoryCatalog.ComputeScaleAwareCagedSpan with zero missing scale degrees!
  const CAGED_WINDOWS = {
    0: {
      C: { range: [0, 3],   perString: [[0, 3], [0, 3], [0, 2], [0, 3], [0, 3], [0, 3]] },
      A: { range: [2, 6],   perString: [[3, 5], [3, 6], [2, 5], [2, 5], [2, 5], [3, 5]] },
      G: { range: [4, 8],   perString: [[5, 8], [5, 8], [4, 7], [5, 7], [5, 8], [5, 8]] },
      E: { range: [7, 10],  perString: [[7, 10], [8, 10], [7, 10], [7, 10], [7, 10], [7, 10]] },
      D: { range: [9, 13],  perString: [[10, 12], [10, 12], [9, 12], [9, 12], [10, 12], [10, 12]] }
    },
    7: {
      G: { range: [0, 3],   perString: [[0, 3], [0, 3], [0, 2], [0, 2], [0, 3], [0, 3]] },
      E: { range: [2, 5],   perString: [[2, 5], [3, 5], [2, 5], [2, 5], [2, 5], [2, 5]] },
      D: { range: [4, 8],   perString: [[5, 8], [5, 8], [4, 7], [4, 7], [5, 7], [5, 8]] },
      C: { range: [7, 10],  perString: [[7, 10], [7, 10], [7, 9], [7, 10], [7, 10], [7, 10]] },
      A: { range: [9, 12],  perString: [[10, 12], [10, 12], [9, 12], [9, 12], [9, 12], [10, 12]] }
    },
    2: {
      D: { range: [0, 3],   perString: [[0, 3], [0, 3], [0, 2], [0, 2], [0, 2], [0, 3]] },
      C: { range: [2, 5],   perString: [[2, 5], [2, 5], [2, 4], [2, 5], [2, 5], [2, 5]] },
      A: { range: [4, 8],   perString: [[5, 7], [5, 8], [4, 7], [4, 7], [4, 7], [5, 7]] },
      G: { range: [6, 10],  perString: [[7, 10], [7, 10], [6, 9], [7, 9], [7, 10], [7, 10]] },
      E: { range: [9, 12],  perString: [[9, 12], [10, 12], [9, 12], [9, 12], [9, 12], [9, 12]] }
    }
  };

  const CAGED_COLORS = {
    C: '#7C9A46',
    A: '#D96B8A',
    G: '#8B74C4',
    E: '#4A8FD2',
    D: '#39A089'
  };

  const fbState = { tonic: 0, caged: 'ALL' };

  function renderInteractiveFretboard() {
    const svg = document.getElementById('interactive-fretboard-svg');
    if (!svg) return;

    const frets = 12;
    const leftPad = 46;
    const rightPad = 24;
    const topPad = 26;
    const stringGap = 28;
    const boardW = 920 - leftPad - rightPad;
    const fretW = boardW / frets;
    const boardH = stringGap * 5;

    let out = '';
    // Rosewood board surface
    out += `<rect x="${leftPad}" y="${topPad - 8}" width="${boardW}" height="${boardH + 16}" rx="6" fill="#3A2A22" />`;

    // CAGED highlight window
    const winMap = CAGED_WINDOWS[fbState.tonic] || CAGED_WINDOWS[0];
    const activeWin = fbState.caged !== 'ALL' ? winMap[fbState.caged] : null;
    if (activeWin) {
      const [fStart, fEndRaw] = activeWin.range;
      const fEnd = Math.min(frets, fEndRaw);
      const rx = fStart === 0 ? leftPad - 12 : leftPad + (fStart - 1) * fretW + 4;
      const rw = (fEnd - Math.max(0, fStart - 1)) * fretW - 6;
      const col = CAGED_COLORS[fbState.caged] || '#2F6B48';
      out += `<rect x="${rx}" y="${topPad - 12}" width="${Math.max(40, rw)}" height="${boardH + 24}" rx="8" fill="${col}" fill-opacity="0.22" stroke="${col}" stroke-width="1.8" />`;
    }

    // Pearl fret inlays (3, 5, 7, 9, 12)
    [3, 5, 7, 9, 12].forEach((f) => {
      const cx = leftPad + (f - 0.5) * fretW;
      if (f === 12) {
        out += `<circle cx="${cx}" cy="${topPad + stringGap * 1.5}" r="4.5" fill="#E8E1D5" fill-opacity="0.38" />`;
        out += `<circle cx="${cx}" cy="${topPad + stringGap * 3.5}" r="4.5" fill="#E8E1D5" fill-opacity="0.38" />`;
      } else {
        out += `<circle cx="${cx}" cy="${topPad + stringGap * 2.5}" r="4.5" fill="#E8E1D5" fill-opacity="0.38" />`;
      }
    });

    // Nut & metallic fretwires
    out += `<line x1="${leftPad}" y1="${topPad - 8}" x2="${leftPad}" y2="${topPad + boardH + 8}" stroke="#EDE6DA" stroke-width="4.5" />`;
    for (let f = 1; f <= frets; f++) {
      const x = leftPad + f * fretW;
      out += `<line x1="${x}" y1="${topPad - 8}" x2="${x}" y2="${topPad + boardH + 8}" stroke="#9E9489" stroke-width="1.4" />`;
      out += `<text x="${x - fretW / 2}" y="${topPad + boardH + 26}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" fill="#C7BEB5">${f}</text>`;
    }

    // 6 strings (top 1st e -> bottom 6th E)
    for (let s = 0; s < 6; s++) {
      const y = topPad + s * stringGap;
      const thickness = 1 + s * 0.34;
      out += `<line x1="${leftPad - 14}" y1="${y}" x2="${leftPad + boardW}" y2="${y}" stroke="#D7CFC4" stroke-opacity="0.72" stroke-width="${thickness.toFixed(2)}" />`;
    }

    // Scale notes
    for (let s = 0; s < 6; s++) {
      const y = topPad + s * stringGap;
      const strRange = activeWin ? activeWin.perString[s] : null;
      for (let f = 0; f <= frets; f++) {
        const midi = OPEN_MIDI_TOP_TO_BOTTOM[s] + f;
        const pc = midi % 12;
        const iv = (pc - fbState.tonic + 12) % 12;
        if (!MAJOR_INTERVALS.includes(iv)) continue;

        const inBox = !strRange || (f >= strRange[0] && f <= strRange[1]);
        const cx = f === 0 ? leftPad - 16 : leftPad + (f - 0.5) * fretW;
        const isRoot = iv === 0;
        const isChordTone = iv === 4 || iv === 7;
        const fill = isRoot
          ? '#2F6B48'
          : (isChordTone ? '#D97706' : '#F8FAFC');
        const textFill = isRoot || isChordTone ? '#FFFFFF' : '#1B2620';
        const opacity = inBox ? 1 : 0.24;
        const deg = DEGREE_MAP[iv];
        const noteName = NOTE_NAMES[pc];

        out += `
          <g class="fb-note-group" opacity="${opacity}" data-midi="${midi}" data-string="${s + 1}" data-fret="${f}" data-note="${noteName}" data-deg="${deg}">
            <circle cx="${cx}" cy="${y}" r="${isRoot ? 11.5 : 9.8}" fill="${fill}" stroke="#1F1713" stroke-width="1.3" />
            <text x="${cx}" y="${y + 3.6}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="${isRoot ? 10.5 : 9.5}" font-weight="700" fill="${textFill}">${isRoot ? noteName : deg}</text>
          </g>
        `;
      }
    }

    svg.innerHTML = out;
    svg.querySelectorAll('.fb-note-group').forEach((g) => {
      g.addEventListener('click', () => {
        const midi = Number(g.getAttribute('data-midi'));
        const strNum = g.getAttribute('data-string');
        const fretNum = g.getAttribute('data-fret');
        const note = g.getAttribute('data-note');
        const deg = g.getAttribute('data-deg');
        playPluckedMidi(midi, 0, 0.19);

        const readout = document.getElementById('fb-live-readout');
        if (readout) {
          readout.textContent = `🔊 ${note}（${strNum}弦 ${fretNum}品 · 首调 ${deg} 级音）`;
        }
      });
    });
  }

  function bindFretboardControls() {
    document.querySelectorAll('[data-fb-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        fbState.tonic = Number(btn.getAttribute('data-fb-key') || 0);
        document.querySelectorAll('[data-fb-key]').forEach((b) => b.classList.toggle('active', b === btn));
        renderInteractiveFretboard();
      });
    });

    document.querySelectorAll('[data-fb-caged]').forEach((btn) => {
      btn.addEventListener('click', () => {
        fbState.caged = btn.getAttribute('data-fb-caged') || 'ALL';
        document.querySelectorAll('[data-fb-caged]').forEach((b) => b.classList.toggle('active', b === btn));
        renderInteractiveFretboard();
      });
    });
  }

  // ─── Studio Tab 2: Chroma Energy Bars & Chord-Color Ear对比 ────────────────
  const CHROMA_G_MAJOR_DEMO = [0.68, 0.14, 0.84, 0.16, 0.62, 0.18, 0.56, 1.0, 0.15, 0.72, 0.12, 0.88];

  const CHORD_COLOR_DEMOS = [
    { label: 'C 大三',    midis: [48, 52, 55, 60, 64], cue: '【大三和弦 (1–3–5)】直白、稳定、阳光开阔，流行弹唱最核心的落脚底色。' },
    { label: 'Cm 小三',   midis: [48, 55, 60, 63, 67], cue: '【小三和弦 (1–b3–5)】b3 音瞬间收紧情绪，带来直接的忧郁、内敛与叙事感。' },
    { label: 'Cmaj7',    midis: [48, 52, 55, 59, 64], cue: '【大七和弦 (1–3–5–7)】高音大七度微摩擦，营造都市、日系、温柔梦幻的高级感。' },
    { label: 'Cm7',      midis: [48, 55, 58, 63, 67], cue: '【小七和弦 (1–b3–5–b7)】比纯小三更松弛圆润，R&B 与抒情慢歌高频微醺色彩。' },
    { label: 'C7 属七',   midis: [48, 52, 58, 60, 64], cue: '【属七和弦 (1–3–5–b7)】3 音与 b7 音形成三全音张力，强烈推向下属 F（副属离调利器）。' },
    { label: 'Csus4',    midis: [48, 53, 55, 60, 65], cue: '【挂四和弦 (1–4–5)】4 音取代 3 音，像悬在半空的开阔期待感，极想解决回 C。' },
    { label: 'Cadd9',    midis: [48, 52, 55, 62, 64], cue: '【加九和弦 (1–3–5–9)】高音点缀清澈 9 音，自带空气感与现代民谣指弹水晶质感。' }
  ];

  function renderEarTrainerDemo() {
    const chromaHost = document.getElementById('chroma-demo-bars');
    if (chromaHost) {
      chromaHost.innerHTML = CHROMA_G_MAJOR_DEMO.map((v, i) => {
        const isPeak = i === 7; // G
        const h = Math.max(4, Math.round(v * 38));
        return `
          <div class="chroma-col">
            <div class="chroma-bar ${isPeak ? 'peak' : ''}" style="height:${h}px"></div>
            <span class="chroma-note ${isPeak ? 'peak' : ''}">${NOTE_NAMES[i]}</span>
          </div>
        `;
      }).join('');
    }

    const chipsHost = document.getElementById('ear-color-chips');
    const cueEl = document.getElementById('ear-color-cue');
    if (chipsHost) {
      chipsHost.innerHTML = CHORD_COLOR_DEMOS.map((item, idx) =>
        `<button type="button" class="color-play-chip" data-color-idx="${idx}">▶ ${item.label}</button>`
      ).join('');

      chipsHost.querySelectorAll('.color-play-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-color-idx'));
          const item = CHORD_COLOR_DEMOS[idx];
          if (!item) return;
          chipsHost.querySelectorAll('.color-play-chip').forEach((b) => b.classList.toggle('active', b === btn));
          playStrumMidis(item.midis);
          if (cueEl) cueEl.textContent = item.cue;
        });
      });
    }
  }

  // ─── Studio Tab 3: Groove & Drill SVG TAB Showcase ─────────────────────────
  const GROOVE_PRESETS = {
    folk5323: {
      title: '民谣经典 53231323 指弹分解',
      tags: '4/4 · 84 BPM · 伴奏律动工坊（16 套之一）',
      desc: '自动识别当前进行里的每个和弦根音与高音弦指法，实时生成规范 8 分音符分解织体，可一键作为前奏或间奏插入主曲谱。',
      notes: [
        { col: 0, str: 4, txt: '3' }, { col: 1, str: 2, txt: '0' }, { col: 2, str: 1, txt: '1' }, { col: 3, str: 2, txt: '0' },
        { col: 4, str: 0, txt: '0' }, { col: 5, str: 2, txt: '0' }, { col: 6, str: 1, txt: '1' }, { col: 7, str: 2, txt: '0' },
        { col: 8, str: 5, txt: '3' }, { col: 9, str: 2, txt: '0' }, { col: 10, str: 1, txt: '0' }, { col: 11, str: 2, txt: '0' },
        { col: 12, str: 0, txt: '3' }, { col: 13, str: 2, txt: '0' }, { col: 14, str: 1, txt: '0' }, { col: 15, str: 2, txt: '0' }
      ],
      midis: [48, 55, 60, 55, 64, 55, 60, 55]
    },
    slap: {
      title: '民谣扫弦与拍弦打板切音 (✕)',
      tags: '4/4 · 96 BPM · 律动打板织体',
      desc: '内置真实原声木吉他拇指拍弦（箱体低频 + 品丝脆响）物理建模合成，让第 2、4 拍的反拍律动清晰可感。',
      notes: [
        { col: 0, str: 4, txt: '3' }, { col: 0, str: 2, txt: '0' }, { col: 0, str: 1, txt: '1' },
        { col: 2, str: 2, txt: '✕' }, { col: 2, str: 1, txt: '✕' },
        { col: 4, str: 1, txt: '1' }, { col: 5, str: 2, txt: '0' },
        { col: 6, str: 2, txt: '✕' }, { col: 6, str: 1, txt: '✕' },
        { col: 8, str: 4, txt: '0' }, { col: 8, str: 2, txt: '2' }, { col: 8, str: 1, txt: '1' },
        { col: 10, str: 2, txt: '✕' }, { col: 10, str: 1, txt: '✕' },
        { col: 12, str: 1, txt: '1' }, { col: 14, str: 2, txt: '✕' }
      ],
      midis: [48, 55, 60, 64]
    },
    doublestop: {
      title: '顺阶三度双音和声 (Double Stops · 1–2 弦)',
      tags: '4/4 · 88 BPM · 指板练功房第 6 单元',
      desc: '双弦并发合成音色 + 指板双点同步发光，涵盖 1–2/2–3 弦三度双音、1–3/2–4 弦跨弦六度双音与 6+3 弦开阔十度对位。',
      notes: [
        { col: 0, str: 1, txt: '1' }, { col: 0, str: 0, txt: '0' },
        { col: 2, str: 1, txt: '3' }, { col: 2, str: 0, txt: '1' },
        { col: 4, str: 1, txt: '5' }, { col: 4, str: 0, txt: '3' },
        { col: 6, str: 1, txt: '6' }, { col: 6, str: 0, txt: '5' },
        { col: 8, str: 1, txt: '8' }, { col: 8, str: 0, txt: '7' },
        { col: 10, str: 1, txt: '10' }, { col: 10, str: 0, txt: '8' },
        { col: 12, str: 1, txt: '12' }, { col: 12, str: 0, txt: '10' },
        { col: 14, str: 1, txt: '13' }, { col: 14, str: 0, txt: '12' }
      ],
      midis: [60, 64, 62, 65, 64, 67, 65, 69]
    },
    cof: {
      title: '自选把位 · 12 调五度圈同把位音阶闭环',
      tags: '4/4 · 92 BPM · 5–8 品五度圈转盘 HUD',
      desc: '锁定 5–8 品把位不换手，自动按五度圈顺时针切换 C → G → D → A → E 音阶并实时联动上方指板与五度圈转盘，彻底练熟全指板。',
      notes: [
        { col: 0, str: 5, txt: '8' }, { col: 1, str: 4, txt: '5' }, { col: 2, str: 4, txt: '7' }, { col: 3, str: 4, txt: '8' },
        { col: 4, str: 3, txt: '5' }, { col: 5, str: 3, txt: '7' }, { col: 6, str: 2, txt: '5' }, { col: 7, str: 2, txt: '7' },
        { col: 8, str: 4, txt: '10' }, { col: 9, str: 3, txt: '7' }, { col: 10, str: 3, txt: '9' }, { col: 11, str: 3, txt: '10' },
        { col: 12, str: 2, txt: '7' }, { col: 13, str: 2, txt: '9' }, { col: 14, str: 1, txt: '7' }, { col: 15, str: 1, txt: '8' }
      ],
      midis: [48, 50, 52, 53, 55, 57, 59, 60]
    }
  };

  function renderGroovePreset(key, playPreview = false) {
    const preset = GROOVE_PRESETS[key] || GROOVE_PRESETS.folk5323;
    const titleEl = document.getElementById('groove-title');
    const tagsEl = document.getElementById('groove-tags');
    const descEl = document.getElementById('groove-desc');
    const svg = document.getElementById('groove-tab-svg');
    if (!svg) return;

    if (titleEl) titleEl.textContent = preset.title;
    if (tagsEl) tagsEl.textContent = preset.tags;
    if (descEl) descEl.textContent = preset.desc;

    let out = '';
    out += '<text x="12" y="30" font-family="JetBrains Mono, monospace" font-size="11" font-weight="700" fill="#2F6B48">T</text>';
    out += '<text x="12" y="52" font-family="JetBrains Mono, monospace" font-size="11" font-weight="700" fill="#2F6B48">A</text>';
    out += '<text x="12" y="74" font-family="JetBrains Mono, monospace" font-size="11" font-weight="700" fill="#2F6B48">B</text>';

    for (let s = 0; s < 6; s++) {
      const y = 16 + s * 12;
      out += `<line x1="34" y1="${y}" x2="744" y2="${y}" stroke="#C8D3CD" stroke-width="1" />`;
    }
    // Barlines (2 bars)
    [34, 389, 740].forEach((x) => {
      out += `<line x1="${x}" y1="16" x2="${x}" y2="76" stroke="#66776E" stroke-width="1.4" />`;
    });
    out += '<line x1="744" y1="16" x2="744" y2="76" stroke="#66776E" stroke-width="2.6" />';

    preset.notes.forEach((n) => {
      const barOffset = n.col >= 8 ? 16 : 0;
      const x = 58 + n.col * 42 + barOffset;
      const y = 16 + n.str * 12;
      const isSlap = n.txt === '✕';
      out += `<rect x="${x - 9}" y="${y - 7}" width="18" height="14" fill="#FAF9F5" />`;
      out += `<text x="${x}" y="${y + 4}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11.5" font-weight="700" fill="${isSlap ? '#2F6B48' : '#1B2620'}">${n.txt}</text>`;
    });

    svg.innerHTML = out;

    if (playPreview && preset.midis) {
      preset.midis.forEach((m, i) => playPluckedMidi(m, i * 0.14, 0.13));
    }
  }

  function bindGrooveControls() {
    document.querySelectorAll('[data-groove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-groove') || 'folk5323';
        document.querySelectorAll('[data-groove]').forEach((b) => b.classList.toggle('active', b === btn));
        renderGroovePreset(key, true);
      });
    });
  }

  // ─── Studio Tab 4: 9-Tuning Reference Tuner & Electric Solo Preview ────────
  const TUNER_PRESETS = {
    standard: { label: '标准调弦 (EADGBE)', midis: [40, 45, 50, 55, 59, 64] },
    eb:       { label: '降半音 (Eb Ab Db Gb Bb Eb)', midis: [39, 44, 49, 54, 58, 63] },
    drop_d:   { label: 'Drop D (DADGBE)', midis: [38, 45, 50, 55, 59, 64] },
    dadgad:   { label: 'DADGAD (指弹特殊)', midis: [38, 45, 50, 55, 57, 62] },
    open_g:   { label: 'Open G (DGDGBD)', midis: [38, 43, 50, 55, 59, 62] }
  };

  function midiToNameOct(midi) {
    const oct = Math.floor(midi / 12) - 1;
    return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${oct}`;
  }

  function renderTunerDemo(tuningId = 'standard') {
    const host = document.getElementById('tuner-pegs-grid');
    const readout = document.getElementById('tuner-live-readout');
    if (!host) return;

    const preset = TUNER_PRESETS[tuningId] || TUNER_PRESETS.standard;
    host.innerHTML = preset.midis.map((midi, idx) => {
      const strNum = 6 - idx;
      const hz = (440 * Math.pow(2, (midi - 69) / 12)).toFixed(1);
      const note = midiToNameOct(midi);
      return `
        <button type="button" class="tuner-peg-btn" data-tuner-midi="${midi}" data-tuner-note="${note}" data-tuner-str="${strNum}" data-tuner-hz="${hz}">
          <span class="tuner-peg-str">${strNum} 弦</span>
          <span class="tuner-peg-note">${note}</span>
          <span class="tuner-peg-hz">${hz} Hz</span>
        </button>
      `;
    }).join('');

    host.querySelectorAll('.tuner-peg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        host.querySelectorAll('.tuner-peg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        const midi = Number(btn.getAttribute('data-tuner-midi'));
        const note = btn.getAttribute('data-tuner-note');
        const str = btn.getAttribute('data-tuner-str');
        const hz = btn.getAttribute('data-tuner-hz');
        playPluckedMidi(midi, 0, 0.2);
        if (readout) {
          readout.textContent = `🔊 ${preset.label} · ${str} 弦基准音 ${note}（${hz} Hz · A4 = 440 Hz）`;
        }
      });
    });
  }

  function bindTunerAndSoloControls() {
    document.querySelectorAll('[data-tuner-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-tuner-preset') || 'standard';
        document.querySelectorAll('[data-tuner-preset]').forEach((b) => b.classList.toggle('active', b === btn));
        renderTunerDemo(id);
      });
    });

    const playSoloBtn = document.getElementById('play-solo-lick-btn');
    if (playSoloBtn) {
      playSoloBtn.addEventListener('click', () => {
        // B minor / D major melodic lick preview (12-14-12-11-12-14 bend)
        const lick = [
          { midi: 66, t: 0.00 }, { midi: 68, t: 0.16 }, { midi: 71, t: 0.32 },
          { midi: 73, t: 0.50 }, { midi: 75, t: 0.66 }, { midi: 76, t: 0.86 },
          { midi: 75, t: 1.18 }, { midi: 73, t: 1.38 }, { midi: 71, t: 1.60 }
        ];
        lick.forEach((n) => playPluckedMidi(n.midi, n.t, 0.17));
      });
    }
  }

  // ─── Complete Feature Catalog Filter ───────────────────────────────────────
  function bindCatalogFilters() {
    const btns = document.querySelectorAll('[data-catalog-filter]');
    const cards = document.querySelectorAll('.catalog-card[data-catalog-group]');
    btns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const group = btn.getAttribute('data-catalog-filter') || 'all';
        btns.forEach((b) => b.classList.toggle('active', b === btn));
        cards.forEach((card) => {
          const cardGroup = card.getAttribute('data-catalog-group');
          card.classList.toggle('hidden', group !== 'all' && cardGroup !== group);
        });
      });
    });
  }

  // ─── Fetch Latest GitHub Release (stable releases only) ───────────────────
  async function loadLatestRelease() {
    const versionEls = document.querySelectorAll('[data-latest-version]');
    const setupLink = document.getElementById('download-setup-btn');
    const portableLink = document.getElementById('download-portable-btn');
    const heroDownloadBtn = document.getElementById('hero-download-btn');
    const releaseMeta = document.getElementById('release-meta-text');

    try {
      const resp = await fetch('https://api.github.com/repos/li-songbai/StringNote/releases/latest', {
        headers: { Accept: 'application/vnd.github+json' }
      });
      if (!resp.ok) return;
      const latest = await resp.json();
      if (!latest || !latest.tag_name) return;

      const tag = latest.tag_name;
      const published = latest.published_at ? latest.published_at.slice(0, 10) : '';
      const assets = Array.isArray(latest.assets) ? latest.assets : [];

      const setupAsset = assets.find((a) => /Setup-.*\.exe$/i.test(a.name));
      const portableAsset = assets.find((a) => /Portable-.*\.zip$/i.test(a.name));

      versionEls.forEach((el) => {
        el.textContent = tag;
      });

      if (setupAsset && setupLink) setupLink.href = setupAsset.browser_download_url;
      if (setupAsset && heroDownloadBtn) heroDownloadBtn.href = setupAsset.browser_download_url;
      if (portableAsset && portableLink) portableLink.href = portableAsset.browser_download_url;
      if (releaseMeta) {
        const datePart = published ? ` · 发布于 ${published}` : '';
        releaseMeta.textContent = `当前正式版本：${tag}${datePart}（支持应用内一键检查更新）`;
      }
    } catch {
      // Fallback to static release links already present in HTML
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindSheetControls();
    renderPreviewSheet();
    bindStudioTabs();
    bindFretboardControls();
    renderInteractiveFretboard();
    renderEarTrainerDemo();
    bindGrooveControls();
    renderGroovePreset('folk5323', false);
    bindTunerAndSoloControls();
    renderTunerDemo('standard');
    bindCatalogFilters();
    loadLatestRelease();
  });
})();
