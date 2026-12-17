// Browser rehearsal of bars 1–6. MIDI is rendered OFFLINE by StringNote Core;
// neither a synth library nor the user's own files are needed in this page.
(() => {
  'use strict';
  const root = document.querySelector('[data-player]');
  if (!root) return;
  const $ = selector => root.querySelector(selector);
  const all = selector => [...root.querySelectorAll(selector)];
  const play = $('#play'), cycle = $('#cycle'), now = $('#now'), time = $('#time');
  const status = $('#player-status'), reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const bars = all('[data-measure]'), seeks = all('[data-seek]'), rates = all('[data-rate]');
  const viewport = $("#score-window"), strip = $(".score-strip"), marker = $(".score-strip .needle");
  const follow = $("#follow-score"), spoken = $("#score-spoken");
  const tracks = all('[data-track]').map(el => ({
    name: el.dataset.track, toggle: el.querySelector('button'), level: el.querySelector('input'),
    output: el.querySelector('output'), channel: null
  }));
  const packDigest = '37832b7e4c2750b54abd225c16152620cce1713b61097c290178284dc3c77161';
  const guides = {
    64: 'fca1c30bf70409709d6a9de85a2039ddd8f2a2d687116442e3ea51899bb967c6',
    48: '856b2ba9a1775e4b540d347529b2979aad115573dfb84824402cfb81d12d30e4'
  };
  const secondsPerBar = 4 * 60 / 64;
  const from = 1.94;
  const length = 6 * secondsPerBar;
  const hz = 48000;
  const Context = window.AudioContext || window.webkitAudioContext;
  const pressed = b => b.getAttribute('aria-pressed') === 'true';
  const set = (b, on) => b.setAttribute('aria-pressed', String(on));
  let ctx, raw, playing, pending, rate = 1, offset = 0, ticket = 0, frame, shown = -1;
  const clips = new Map();

  async function bytesOf(id, url, digest) {
    const embedded = document.getElementById('local-preview-' + id);
    let bytes;
    if (embedded) {
      bytes = Uint8Array.from(atob(embedded.textContent.trim()), c => c.charCodeAt(0));
    } else {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 20000);
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw Error('Unavailable');
        bytes = new Uint8Array(await res.arrayBuffer());
      } finally { clearTimeout(timeout); }
    }
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if ([...hash].map(b => b.toString(16).padStart(2, '0')).join('') !== digest) throw Error('Wrong asset');
    return bytes;
  }

  // Only read our pinned uncompressed MP3; this is not a general ZIP reader.
  async function backing() {
    const bytes = await bytesOf('pack', root.dataset.pack, packDigest);
    if (bytes.length !== 1414145) throw Error('Wrong pack');
    const pos = 2437;
    const view = new DataView(bytes.buffer, pos);
    const size = view.getUint32(18, true);
    const start = pos + 30 + view.getUint16(26, true) + view.getUint16(28, true);
    if (view.getUint32(0, true) !== 0x04034b50 || view.getUint16(8, true) !== 0 ||
        new TextDecoder().decode(bytes.subarray(pos + 30, start)) !== 'audio/backing.mp3' ||
        size !== 1411456) throw Error('Unexpected audio');
    const src = await decode(bytes.slice(start, start + size).buffer);
    const first = Math.round(hz * from);
    if (src.length < first + hz * length || src.numberOfChannels !== 2) throw Error('Incomplete backing');
    const clip = ctx.createBuffer(2, hz * length, hz);
    for (let c = 0; c < 2; c++) clip.copyToChannel(src.getChannelData(c).subarray(first, first + clip.length), c);
    return fadeEdges(clip);
  }

  const decode = bytes => new OfflineAudioContext(1, 1, hz).decodeAudioData(bytes);
  function fadeEdges(buffer) {
    const fade = Math.round(hz * 0.004);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const x = buffer.getChannelData(c);
      for (let i = 0; i < fade; i++) {
        x[i] *= i / fade;
        x[x.length - 1 - i] *= i / fade;
      }
    }
    return buffer;
  }

  // Stereo WSOLA for 64 → 48 BPM. Keep the sample rate (and pitch) unchanged:
  // overlap short grains using the same best match for both channels. Choose
  // around an absolute source position every hop, never accumulate timing error.
  function slowBacking(src) {
    const hop = 1440, overlap = 720, radius = 360;
    const out = ctx.createBuffer(2, src.length / 0.75, hz);
    const input = [src.getChannelData(0), src.getChannelData(1)];
    const output = [out.getChannelData(0), out.getChannelData(1)];
    const mono = new Float32Array(src.length);
    for (let i = 0; i < mono.length; i++) mono[i] = input[0][i] + input[1][i];
    let prev = 0;
    for (let dest = 0; dest < out.length; dest += hop) {
      const count = Math.min(hop + overlap, out.length - dest);
      const center = Math.min(Math.round(dest * 0.75), src.length - count);
      let best = center, score = -Infinity;
      if (dest && dest + count < out.length) {
        const end = Math.min(src.length - count, center + radius);
        for (let first = center - radius; first <= end; first += 2) {
          let dot = 0, energy = 1e-9;
          for (let i = 0; i < overlap; i += 6) {
            const x = mono[first + i];
            dot += x * mono[prev + hop + i];
            energy += x * x;
          }
          const match = dot / Math.sqrt(energy);
          if (match > score) { score = match; best = first; }
        }
      }
      for (let c = 0; c < 2; c++) {
        const a = input[c], b = output[c];
        const fade = dest ? overlap : 0;
        for (let i = 0; i < fade; i++) b[dest + i] += (a[best + i] - b[dest + i]) * (i / fade);
        b.set(a.subarray(best + fade, best + count), dest + fade);
      }
      prev = best;
    }
    return fadeEdges(out);
  }

  // Same attack, partials and downbeat as crates/audio/src/practice_mix.rs.
  function woodblock(bpm) {
    const buf = ctx.createBuffer(1, hz * 24 * 60 / bpm, hz);
    const x = buf.getChannelData(0);
    for (let beat = 0; beat < 24; beat++) {
      const accent = beat % 4 === 0, start = Math.round(beat * hz * 60 / bpm);
      for (let i = 0; i < hz * 0.048; i++) {
        const t = i / hz, phase = 2 * Math.PI * (accent ? 1320 : 920) * t;
        const body = 0.72 * Math.sin(phase) + 0.28 * Math.sin(2.38 * phase);
        const mallet = 0.35 * Math.sin(3.85 * phase) * Math.exp(-420 * t);
        const sample = (accent ? 0.92 : 0.72) * Math.min(1, t / 0.0005) * (body * Math.exp(-92 * t) + mallet);
        x[start + i] = Math.max(-1, Math.min(1, sample));
      }
    }
    return buf;
  }

  async function prepare(speed) {
    const bpm = 64 * speed;
    // The MP3 encoder writes gapless metadata. Some decoders keep encoder
    // padding; line up the first attack against the known Core pickup.
    raw ??= backing().catch(err => { raw = null; throw err; });
    const [bed, src] = await Promise.all([raw,
      bytesOf('guide-' + bpm, './samples/guide-' + bpm + '.mp3', guides[bpm]).then(b => decode(b.buffer))]);
    const guitar = ctx.createBuffer(1, hz * length / speed, hz);
    const samples = src.getChannelData(0);
    const attack = samples.findIndex(x => Math.abs(x) > 0.004);
    const skip = attack - Math.round(hz * (3.75 * 60 / bpm + 0.0026));
    if (Math.abs(skip) > 0.06 * hz || samples.length < guitar.length - 0.002 * hz) throw Error('Wrong guide');
    const trim = Math.max(0, Math.min(skip, samples.length - guitar.length));
    guitar.copyToChannel(samples.subarray(trim, trim + guitar.length), 0);
    return { guitar: fadeEdges(guitar), backing: speed === 1 ? bed : slowBacking(bed), click: woodblock(bpm) };
  }

  // One audio clock and exact-length buffers. RAF only draws the playhead;
  // a slow frame or a hidden tab can never enqueue a second beat or loop.
  function position() {
    if (!playing) return offset;
    const t = playing.offset + Math.max(0, ctx.currentTime - playing.when) * playing.speed;
    return playing.loop ? t % length : Math.min(length, t);
  }

  function disconnect() {
    if (!playing) return;
    for (const node of playing.nodes) { node.onended = null; node.stop(); node.disconnect(); }
    playing = null;
  }

  function pause() {
    offset = position();
    ++ticket;
    disconnect();
    pending = false;
    status.textContent = '';
    render();
  }

  function sync(track) {
    const on = pressed(track.toggle);
    track.output.value = track.level.value + '%';
    track.toggle.querySelector('.toggle-word').textContent = on ? '开' : '关';
    track.toggle.closest('[data-track]').classList.toggle('muted', !on || +track.level.value === 0);
    if (track.channel) {
      const target = on ? +track.level.value / 100 * Number(track.level.dataset.scale) : 0;
      const gain = track.channel.gain;
      gain.cancelScheduledValues(ctx.currentTime);
      if (playing) gain.setTargetAtTime(target, ctx.currentTime, 0.008);
      else gain.value = target;
    }
    $('#muted-warning').hidden = tracks.some(t => pressed(t.toggle) && +t.level.value);
  }

  async function start() {
    const id = ++ticket;
    const speed = rate;
    pending = true;
    const wake = setTimeout(() => {
      if (ticket !== id || !pending) return;
      pause();
      status.textContent = '浏览器没有开始播放。请重试，或换系统浏览器打开。';
    }, 25000);
    try {
      if (!ctx) {
        ctx = new Context();
        for (const track of tracks) {
          track.channel = ctx.createGain();
          track.channel.connect(ctx.destination);
          sync(track);
        }
      }
      const resume = ctx.resume();
      if (!clips.has(speed)) {
        status.textContent = '正在准备伴奏、MIDI 吉他和节拍器…';
        clips.set(speed, prepare(speed).catch(err => { clips.delete(speed); throw err; }));
      }
      render();
      const [buffers] = await Promise.all([clips.get(speed), resume]);
      if (id !== ticket || document.hidden) return;
      if (offset >= length) offset = 0;
      const nodes = tracks.map(track => {
        const node = ctx.createBufferSource();
        node.buffer = buffers[track.name];
        node.loop = pressed(cycle);
        node.connect(track.channel);
        return node;
      });
      playing = { nodes, when: ctx.currentTime + 0.012, offset, speed, loop: pressed(cycle) };
      nodes[0].onended = () => {
        if (id !== ticket) return;
        offset = length;
        disconnect();
        render();
      };
      for (const node of nodes) node.start(playing.when, offset / speed);
      status.textContent = '';
    } catch {
      if (id !== ticket) return;
      disconnect();
      status.textContent = '暂时无法试听。请检查网络后重试，或下载完整练琴包，在弦笺里播放。';
    } finally {
      clearTimeout(wake);
      if (id === ticket) { pending = false; render(); }
    }
  }

  // Reading follows the same clock as all three audio sources; scrolling is
  // purely visual and never seeks playback. Numbered seeks are explicit.
  let following = true, repaintScore = true, lastLeft = 0, drag;
  function setFollow(next) {
    following = next;
    set(follow, next);
    if (next) repaintScore = true;
  }

  function syncScore(t, bar) {
    const changed = shown !== bar;
    if (changed) {
      shown = bar;
      strip.dataset.activeBar = String(bar + 1);
      bars.forEach((el, i) => {
        el.classList.toggle('in-play', i === bar);
        if (i === bar) seeks[i].setAttribute('aria-current', 'location');
        else seeks[i].removeAttribute('aria-current');
      });
      // Announce intentional seeks while paused; the live clock is visual.
      // Repeated announcements at every bar would compete with the audio.
      if (!playing) spoken.textContent = '第 ' + (bar + 1) + ' 小节';
    }
    const x = 22 + t / secondsPerBar * 362;
    marker.setAttribute('visibility', t < length && (playing || t) && !reduced.matches ? 'visible' : 'hidden');
    marker.setAttribute('transform', 'translate(' + x + ' 0)');
    if (!following || !(repaintScore || changed || playing && !reduced.matches)) return;
    if (playing && !reduced.matches) viewport.classList.add('has-clock');
    viewport.classList.toggle('step-motion', reduced.matches);
    repaintScore = false;
    const px = strip.clientWidth / strip.viewBox.baseVal.width;
    // The reel has a quiet lead/trail margin during playback, so the orange
    // line stays at one reading point even at the start and end of the excerpt.
    const reel = viewport.classList.contains('has-clock') && !reduced.matches;
    const target = reduced.matches ? (bar * 362 + 2) * px : (x - (reel ? 22 : 0)) * px - (reel ? 0 : viewport.clientWidth * 0.25);
    viewport.scrollLeft = Math.max(0, target);
    lastLeft = viewport.scrollLeft;
  }

  function wireScore() {
    follow.addEventListener('click', () => {
      setFollow(!following);
      render();
    });
    viewport.addEventListener('scroll', () => {
      // The browser may round our own scrollLeft writes to device pixels.
      if (following && Math.abs(viewport.scrollLeft - lastLeft) > 1) setFollow(false);
    }, { passive: true });
    viewport.addEventListener('wheel', e => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || (e.shiftKey && e.deltaY)) setFollow(false);
    }, { passive: true });
    // Native swipe momentum stays in the scroll region; a vertical swipe
    // over it still scrolls the page and does not turn following off.
    let startX = 0, startY = 0;
    viewport.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) return;
      ({ clientX: startX, clientY: startY } = e.touches[0]);
    }, { passive: true });
    viewport.addEventListener('touchmove', e => {
      if (e.touches.length !== 1) return;
      const { clientX, clientY } = e.touches[0];
      const dx = Math.abs(clientX - startX);
      if (dx > 6 && dx > Math.abs(clientY - startY)) setFollow(false);
    }, { passive: true });
    viewport.addEventListener('pointerdown', e => {
      if (e.pointerType !== 'mouse' || e.button !== 0 || e.clientY > strip.getBoundingClientRect().bottom) return;
      drag = { id: e.pointerId, x: e.clientX, left: viewport.scrollLeft };
      viewport.setPointerCapture(e.pointerId);
    });
    viewport.addEventListener('pointermove', e => {
      if (!drag || drag.id !== e.pointerId || Math.abs(e.clientX - drag.x) < 4 && !drag.moved) return;
      drag.moved = true;
      viewport.classList.add('dragging');
      setFollow(false);
      viewport.scrollLeft = drag.left + drag.x - e.clientX;
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      viewport.addEventListener(event, () => {
        drag = undefined;
        viewport.classList.remove('dragging');
      });
    }
    viewport.addEventListener('keydown', e => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const nav = { ArrowLeft: viewport.scrollLeft - 80, ArrowRight: viewport.scrollLeft + 80,
        Home: 0, End: viewport.scrollWidth };
      if (!Object.hasOwn(nav, e.key)) return;
      e.preventDefault();
      setFollow(false);
      viewport.scrollLeft = nav[e.key];
    });
    const refresh = () => { repaintScore = true; render(); };
    reduced.addEventListener('change', refresh);
    if (window.ResizeObserver) new ResizeObserver(refresh).observe(viewport);
  }


  function render() {
    cancelAnimationFrame(frame);
    const t = position(), bar = Math.min(5, Math.floor(t / secondsPerBar));
    syncScore(t, bar);
    const clock = v => '0:' + String(Math.floor(v)).padStart(2, '0');
    const elapsed = t === length && rate === 1 ? '0:22.5' : clock(t / rate);
    const display = elapsed + ' / ' + (rate === 1 ? '0:22.5' : '0:30');
    if (time.textContent !== display) time.textContent = display;
    const label = pending ? '取消加载' : playing ? '暂停' : t === length ? '重新播放' : t ? '继续播放' : '播放六小节';
    if (now.textContent !== label) { now.textContent = label; play.setAttribute('aria-label', label); }
    root.classList.toggle('is-playing', !!playing || !!pending);
    if (playing) frame = requestAnimationFrame(render);
  }

  function change(action) {
    const active = playing || pending;
    pause();
    action();
    if (active) start();
    else render();
  }
  play.addEventListener('click', () => playing || pending ? pause() : start());
  cycle.addEventListener('click', () => change(() => set(cycle, !pressed(cycle))));
  seeks.forEach((b, i) => b.addEventListener('click', () => change(() => { offset = i * secondsPerBar; setFollow(true); })));
  rates.forEach(b => b.addEventListener('click', () => {
    if (pressed(b)) return;
    change(() => {
      rate = Number(b.dataset.rate);
      rates.forEach(other => set(other, other === b));
    });
  }));
  for (const track of tracks) {
    track.toggle.addEventListener('click', () => {
      if (+track.level.value === 0) {
        track.level.value = track.level.defaultValue;
        set(track.toggle, true);
      } else set(track.toggle, !pressed(track.toggle));
      sync(track);
    });
    track.level.addEventListener('input', () => {
      set(track.toggle, +track.level.value > 0);
      sync(track);
    });
    sync(track);
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  window.addEventListener('pagehide', pause);
  wireScore();
  if (Context && window.OfflineAudioContext && window.crypto?.subtle) {
    root.classList.add('ready');
    all('[data-enhance]').forEach(el => { el.hidden = false; });
    render();
  } else {
    status.textContent = '当前浏览器不支持分轨试听。请用系统浏览器打开，或下载练琴包在弦笺中播放。';
  }
})();
