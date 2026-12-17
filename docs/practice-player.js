// The public practice pack is the only audio source. No audio is fetched
// before the first user gesture; no local files, recorder or remote service.
(() => {
  'use strict';
  const root = document.querySelector('[data-player]');
  if (!root) return;
  const audio = root.querySelector('audio');
  const play = root.querySelector('#play');
  const rates = [...root.querySelectorAll('[data-rate]')];
  const cycle = root.querySelector('#cycle');
  const now = root.querySelector('#now');
  const status = root.querySelector('#player-status');
  const time = root.querySelector('#time');
  const markers = [...root.querySelectorAll('.needle')];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const packDigest = '37832b7e4c2750b54abd225c16152620cce1713b61097c290178284dc3c77161';
  const secondsPerBar = 4 * 60 / 64;
  const from = 1.94 + secondsPerBar;
  const length = 2 * secondsPerBar;
  let rate = 0.75;
  let busy = false;
  let animation = 0;
  let request = 0;
  let clip;
  let pending;

  // This is not a ZIP extractor. Read the single, uncompressed MP3 entry
  // from our pinned release only. Reject replacements instead of guessing.
  async function backingBytes() {
    const embedded = document.getElementById('local-preview-pack');
    let bytes;
    if (embedded) {
      bytes = Uint8Array.from(atob(embedded.textContent.trim()), c => c.charCodeAt(0));
    } else {
      const response = await fetch(root.dataset.pack, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw Error('Pack unavailable');
      bytes = new Uint8Array(await response.arrayBuffer());
    }
    if (bytes.length !== 1414145 || !crypto.subtle) throw Error('Unsupported pack');
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hex = [...hash].map(b => b.toString(16).padStart(2,'0')).join('');
    if (hex !== packDigest) throw Error('Unexpected pack');
    const pos = 2437;
    const view = new DataView(bytes.buffer, pos);
    const size = view.getUint32(18, true);
    const start = pos + 30 + view.getUint16(26, true) + view.getUint16(28, true);
    if (view.getUint32(0, true) !== 0x04034b50 || view.getUint16(8, true) !== 0 ||
        new TextDecoder().decode(bytes.subarray(pos + 30, start)) !== 'audio/backing.mp3' ||
        size !== 1411456) throw Error('Unexpected audio');
    return bytes.slice(start, start + size).buffer;
  }

  // A physically bounded WAV lets the native media clock own the entire
  // A/B loop even while rendering is throttled. Keep pitch when slowing.
  async function makeClip() {
    const bytes = await backingBytes();
    const context = new OfflineAudioContext(2, 1, 48000);
    const source = await context.decodeAudioData(bytes);
    const hz = source.sampleRate;
    const channels = source.numberOfChannels;
    const samples = Math.round(hz * length);
    const first = Math.round(hz * from);
    if (source.length < first + samples || channels !== 2) throw Error('Incomplete audio');
    const size = channels * samples * 2;
    const buffer = new ArrayBuffer(44 + size);
    const view = new DataView(buffer);
    const tag = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
    const word = (at, x) => view.setUint16(at, x, true);
    const dword = (at, x) => view.setUint32(at, x, true);
    tag(0, 'RIFF'); dword(4, 36 + size); tag(8, 'WAVEfmt '); dword(16, 16);
    word(20, 1); word(22, channels); dword(24, hz); dword(28, hz * 2 * channels);
    word(32, 2 * channels); word(34, 16); tag(36, 'data'); dword(40, size);
    const fade = Math.round(hz * 0.004);
    for (let c = 0; c < channels; c++) {
      const data = source.getChannelData(c);
      for (let i = 0; i < samples; i++) {
        const gain = Math.min(i / fade, (samples - i - 1) / fade, 1);
        const value = Math.max(-1, Math.min(1, data[first+i])) * gain;
        view.setInt16(44 + (channels*i+c)*2, Math.round(32767 * value), true);
      }
    }
    return URL.createObjectURL(new Blob([buffer], { type:'audio/wav' }));
  }

  function render() {
    const t = Math.min(audio.currentTime || 0, length);
    const bar = t < secondsPerBar ? 0 : 1;
    markers.forEach((marker, i) => {
      const active = i === bar && !!clip && !audio.ended && (!audio.paused || t > 0);
      marker.closest('.measure').classList.toggle('in-play', active);
      marker.setAttribute('visibility', active && !reduced.matches ? 'visible' : 'hidden');
      if (active) marker.setAttribute('transform', 'translate(' + Math.min(330, 21 + (t % secondsPerBar) / secondsPerBar * 320) + ' 0)');
    });
    const clock = n => '0:' + String(n).padStart(2, '0');
    const total = Math.ceil(length / rate);
    const duration = clock(audio.ended ? total : Math.floor(t / rate)) + ' / ' + clock(total);
    if (time.textContent !== duration) time.textContent = duration;
    const playing = !audio.paused && !audio.ended;
    const label = busy ? '取消加载' : playing ? '暂停伴奏' : audio.ended ? '重新播放' : t > 0 ? '继续播放' : '播放伴奏';
    if (play.getAttribute('aria-label') !== label) play.setAttribute('aria-label', label);
    if (now.textContent !== label) now.textContent = label;
    root.classList.toggle('is-playing', playing || busy);
  }

  function update() {
    cancelAnimationFrame(animation);
    render();
    if (!audio.paused && !audio.ended) animation = requestAnimationFrame(update);
  }
  const setRate = value => {
    rate = value;
    audio.defaultPlaybackRate = audio.playbackRate = value;
    audio.preservesPitch = true;
    rates.forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.rate) === value)));
    render();
  };
  const stop = () => { request++; if (busy) status.textContent = ''; busy = false; audio.pause(); update(); };
  play.addEventListener('click', async () => {
    status.textContent = '';
    if (busy || !audio.paused) { stop(); return; }
    const ticket = ++request;
    try {
      if (!clip) {
        busy = true;
        status.textContent = '正在从练琴包读取伴奏…';
        render();
        pending ??= makeClip().catch(error => { pending = undefined; throw error; });
        const url = await pending;
        if (ticket !== request) return;
        clip = url;
        audio.src = clip;
        setRate(rate);
      }
      busy = false;
      if (audio.ended) audio.currentTime = 0;
      status.textContent = '';
      await audio.play();
    } catch (error) {
      if (ticket !== request) return;
      busy = false;
      status.textContent = error.name === 'NotAllowedError' ? '伴奏已就绪，请再点一次播放。'
        : '暂时无法试听。可以重试，或点「导入完整练琴包」在弦笺中播放。';
    } finally { update(); }
  });
  rates.forEach(b => b.addEventListener('click', () => setRate(Number(b.dataset.rate))));
  audio.loop = true;
  cycle.addEventListener('click', () => {
    audio.loop = !audio.loop;
    cycle.setAttribute('aria-pressed', String(audio.loop));
    cycle.title = audio.loop ? '循环第 2–3 小节' : '只播放一遍';
    if (!busy && clip) status.textContent = '';
  });
  for (const event of ['play','pause','ended','seeked','ratechange']) audio.addEventListener(event, update);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stop();
    }
  });
  window.addEventListener('pagehide', e => {
    stop();
    if (!e.persisted) pending?.then(url => URL.revokeObjectURL(url), () => {});
  });
  root.querySelector('.transport').hidden = false;
  setRate(rate);
})();
