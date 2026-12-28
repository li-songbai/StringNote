
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { renderManual } from './build-user-manual.mjs';
import { createHash } from 'node:crypto';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../site.js', import.meta.url), 'utf8');
const samples = ['li-ronghao','stefanie-sun'].map(name =>
  readFileSync(new URL('../samples/wo-bu-nan-guo-'+name+'-share.txt', import.meta.url), 'utf8').trim());
const token = samples[0];
const appSource = readFileSync(new URL('../../app/Xianpu.Tauri/src/share-code.ts', import.meta.url), 'utf8')
  .replace(/^import .*;\r?\n/gm, '');
const { decodeShareInput, looksLikeShareInput } = await import('data:text/javascript;base64,'+
  Buffer.from(stripTypeScriptTypes(appSource)).toString('base64'));

function mount({ clipboard, cold = false, missing = false, inline = false, secure = true, raw = token, caption = '《我不难过》' } = {}) {
  let finish;
  let fetches = 0;
  const pending = new Promise(resolve => { finish = resolve; });
  const response = { ok: !missing, text: async () => raw };
  const events = {};
  const status = { textContent: '' };
  const manual = { open: false };
  const field = { hidden: true, focus() { this.focused = true; }, select() { this.selected = true; } };
  const button = {
    hidden: true, dataset: { stealthCaption: caption, ...(inline ? { tokenInline: raw } : { copyToken: './test.txt' }) },
    addEventListener(name, handler) { events[name] = handler; },
  };
  const selectors = { '[data-copy-token],[data-token-inline]': button,
    '[data-token-status]': status, '[data-token-manual]': manual, '[data-token-field]': field };
  const card = { dataset: {}, querySelector: selector => selectors[selector] };
  const document = {
    body: { dataset: {} }, activeElement: button, querySelectorAll: () => [card], addEventListener() {},
  };
  vm.runInNewContext(source, {
    document, navigator: { userAgent: '', clipboard }, window: { isSecureContext: secure },
    location: { protocol: 'https:' }, atob, Blob, ClipboardItem: class { constructor(data) { this.data = data; } },
    fetch: () => { fetches++; return cold ? pending : Promise.resolve(response); },
  });
  return { click: events.click, finish: () => finish(response), status, manual, field, fetches: () => fetches };
}

test('inline token copies immediately without a fetch', async () => {
  let value;
  const ui = mount({ inline: true, clipboard: { writeText: async text => { value = text; } } });
  await ui.click();
  assert.equal(value.split('\n').length, 2);
  assert.ok(looksLikeShareInput(value));
  assert.deepEqual(await decodeShareInput(value), await decodeShareInput(token));
  assert.equal(ui.fetches(), 0);
  assert.equal(ui.manual.open, false);
});

test('cold cache starts clipboard write before the response and fetches once', async () => {
  let registered = false, value;
  const ui = mount({ cold: true, clipboard: { write: async ([item]) => {
    registered = true;
    value = await (await item.data['text/plain']).text();
  } } });
  const action = ui.click();
  assert.equal(registered, true);
  ui.finish();
  await action;
  assert.equal(value.split('\n').length, 2);
  assert.ok(looksLikeShareInput(value));
  assert.deepEqual(await decodeShareInput(value), await decodeShareInput(token));
  assert.equal(ui.fetches(), 1);
  assert.equal(ui.manual.open, false);
});

test('cold cache without async clipboard write exposes the full selectable token', async () => {
  const ui = mount({ cold: true, clipboard: { writeText: () => assert.fail('must not write after waiting for fetch') } });
  const action = ui.click();
  assert.equal(ui.manual.open, true);
  ui.finish();
  await action;
  assert.equal(ui.field.value, token);
  assert.equal(ui.field.hidden, false);
  assert.equal(ui.field.selected, true);
});

test('clipboard permission denial does not report success and shows manual copy', async () => {
  const ui = mount({ inline: true, clipboard: { writeText: async () => { throw Error('NotAllowedError'); } } });
  await ui.click();
  assert.equal(ui.manual.open, true);
  assert.equal(ui.field.value, token);
  assert.match(ui.status.textContent, /手动复制/);
});

test('token fetch failure leaves the plaintext link visible and never reports copied', async () => {
  const ui = mount({ missing: true, clipboard: { write: async ([item]) => { await item.data['text/plain']; } } });
  await ui.click();
  assert.equal(ui.manual.open, true);
  assert.equal(ui.field.hidden, true);
  assert.match(ui.status.textContent, /纯文本口令/);
});

test('both published arrangements round-trip through the app decoder; caption cannot add payload bytes', async () => {
  for (const raw of samples) {
    let value;
    const ui = mount({ raw, inline: true, caption: '《我不难过》\uFE0F\n版本', clipboard: {
      writeText: async text => { value = text; },
    } });
    await ui.click();
    assert.equal(value.split('\n').length, 2);
    assert.match(value.split('\n')[0], /《我不难过》 版本$/);
    assert.deepEqual(await decodeShareInput(value), await decodeShareInput(raw));
  }
});
test('homepage six-bar intro matches the fret positions in the published electric score', () => {
  const rawScore = JSON.parse(gunzipSync(Buffer.from(token.split('/').at(-1), 'base64url')));
  const home = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const guide = readFileSync(new URL('../start.html', import.meta.url), 'utf8');
  const excerpts = [...home.matchAll(/data-bar="(\d+)"[^>]*>([\s\S]*?)<!-- \/measure -->/g)];
  assert.deepEqual(excerpts.map(match => Number(match[1])), [1, 2, 3, 4, 5, 6]);
  for (const [, number, svg] of excerpts) {
    const expected = rawScore.TabSections[0].Bars[Number(number) - 1].Notes
      .map(note => [note.Column, note.StringIndex, note.Fret]);
    const actual = [...svg.matchAll(/data-note="(\d+),(\d+),(\d+)"/g)]
      .map(([, column, stringIndex, fret]) => [Number(column), Number(stringIndex), fret]);
    assert.deepEqual(actual, expected);
  }
  assert.ok(home.includes('href="./start.html#sample"'));
  assert.match(guide, /id="sample"[\s\S]*?href="\.\/samples\/wo-bu-nan-guo-li-ronghao\.xianpu\.zip" download/);
});

const home = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const player = readFileSync(new URL('../practice-player.js', import.meta.url), 'utf8');
const pack = readFileSync(new URL('../samples/wo-bu-nan-guo-li-ronghao.xianpu.zip', import.meta.url));

function entry(pos, name, method) {
  assert.equal(pack.readUInt32LE(pos), 0x04034b50);
  assert.equal(pack.readUInt16LE(pos + 8), method);
  const size = pack.readUInt32LE(pos + 18);
  const nameEnd = pos + 30 + pack.readUInt16LE(pos + 26);
  assert.equal(pack.toString('utf8', pos + 30, nameEnd), name);
  const start = nameEnd + pack.readUInt16LE(pos + 28);
  const bytes = pack.subarray(start, start + size);
  assert.equal(bytes.length, size);
  return { data: method === 8 ? inflateRawSync(bytes) : bytes, next: start + size };
}

test('six-bar player: verified public pack, one stored MP3 and no eager audio', () => {
  const score = entry(0, 'song.xianpu.json', 8);
  const settings = entry(score.next, 'backing.json', 8);
  const audio = entry(settings.next, 'audio/backing.mp3', 0);
  const digest = createHash('sha256').update(pack).digest('hex');
  assert.ok(player.includes("const packDigest = '" + digest + "'"));
  assert.ok(player.includes('bytes.length !== ' + pack.length));
  assert.ok(player.includes('const pos = ' + settings.next + ';'));
  assert.ok(player.includes('size !== ' + audio.data.length));
  assert.match(home, /data-pack="\.\/samples\/wo-bu-nan-guo-li-ronghao\.xianpu\.zip"/);
  assert.doesNotMatch(home, /<audio|<source|(?:src|href)="[^"]+\.mp3"/i);
  for (const bpm of [64,48]) {
    const file = readFileSync(new URL('../samples/guide-' + bpm + '.mp3', import.meta.url));
    assert.ok(player.includes(createHash('sha256').update(file).digest('hex')));
  }
  assert.deepEqual([...home.matchAll(/data-track="([a-z]+)"/g)].map(m => m[1]), ['guitar','backing','click']);
  assert.equal([...home.matchAll(/type="range"/g)].length, 3);
  assert.equal([...home.matchAll(/data-seek=/g)].length, 6);
  assert.doesNotMatch(home, /autoplay|local-preview-pack|<source\b/i);
});

test('six-bar player: timing, all 49 note events and the opening slide agree with the pack', () => {
  const score = entry(0, 'song.xianpu.json', 8);
  const meta = JSON.parse(entry(score.next, 'backing.json', 8).data);
  const bars = JSON.parse(score.data).TabSections[0].Bars;
  const viaCode = JSON.parse(gunzipSync(Buffer.from(samples[0].split('/').at(-1), 'base64url')));
  assert.equal(bars.length, 17);
  assert.deepEqual(bars.slice(0, 6), viaCode.TabSections[0].Bars.slice(0, 6));
  assert.equal(meta.BaseBpm, 64);
  assert.equal(meta.SyncOffsetSec, 1.94);
  assert.equal(meta.LoopASec, null);
  assert.equal(meta.LoopBSec, null);
  const durations = { Quarter: 1, Eighth: 0.5, Sixteenth: 0.25, ThirtySecond: 0.125 };
  let cursor = meta.SyncOffsetSec;
  const times = bars.slice(0, 6).map((bar, i) => {
    assert.equal(bar.ColumnCount, i < 4 ? 16 : 32);
    const beats = bar.ColumnMetas.reduce((sum, m) => sum + durations[m.Duration] * (m.Dotted ? 1.5 : 1), 0);
    assert.equal(beats, 4);
    cursor += beats * 60 / meta.BaseBpm;
    return Number(cursor.toFixed(3));
  });
  assert.deepEqual(times, [5.69, 9.44, 13.19, 16.94, 20.69, 24.44]);
  assert.match(player, /secondsPerBar = 4 \* 60 \/ 64;/);
  assert.match(player, /from = 1\.94;/);
  assert.match(player, /length = 6 \* secondsPerBar;/);
  assert.equal(bars[1].Notes[0].LinkToNext, 'Slide');
  assert.equal(bars[0].Notes[0].Column, 15);
  assert.equal(bars[4].Notes.some(n => n.LinkToNext === 'HammerOn'), true);
  assert.equal(bars[5].Notes.some(n => n.LinkToNext === 'PullOff'), true);
  const flatten = list => list.flatMap(b => b.Notes.map(n => [n.Column, n.StringIndex, n.Fret].join(',')));
  assert.equal(flatten(bars.slice(0, 6)).length, 49);
  for (const html of [home, readFileSync(new URL('../start.html', import.meta.url), 'utf8')]) {
    const notes = flatten(html === home ? bars.slice(0, 6) : bars.slice(1, 3));
    assert.deepEqual([...html.matchAll(/data-note="([^"]+)"/g)].map(m => m[1]), notes);
  }
});

test('key switch starts from the published first vocal line, not sample placeholders', () => {
  const vocal = JSON.parse(gunzipSync(Buffer.from(samples[1].split('/').at(-1), 'base64url')));
  const firstLine = vocal.Lines[0].Chords.map(c => c.Name);
  assert.deepEqual(firstLine, ['Gadd9','Bm','Em7','Am7','Am7','D']);
  const explore = readFileSync(new URL('../explore.html', import.meta.url), 'utf8');
  assert.ok(explore.includes(firstLine.map(name => '<span>' + name + '</span>').join('')));
});

test('website documentation is generated from the public guide and is readable without scripting', () => {
  const html = readFileSync(new URL('../manual.html', import.meta.url), 'utf8').replace(/\r/g, '');
  assert.equal(html, renderManual());
  const chapters = [...html.matchAll(/<section class="guide-chapter" id="([a-z-]+)"[^>]*>/g)];
  assert.deepEqual(chapters.map(m => m[1]), ['first', 'install', 'compose', 'tab', 'exchange', 'practice', 'learn', 'listening', 'share', 'troubleshoot']);
  assert.ok(chapters.every(m => !/\bhidden\b/.test(m[0])));
  assert.equal([...html.matchAll(/class="guide-section"/g)].length, 42);
  assert.doesNotMatch(html, /href="[^"]+\.md(?:#|")/);
  assert.equal([...html.matchAll(/data-guide-nav href=/g)].length, chapters.length);
  for (const id of ['web-demo', 'capo', 'chord-fingering', 'alignment', 'tab-first', 'key-detect', 'snapshot', 'platform']) {
    assert.ok(html.includes('id="' + id + '"'));
  }
  for (const [, hash] of html.matchAll(/\shref="#([a-z-]+)"/g)) assert.ok(html.includes('id="' + hash + '"'), hash);
  assert.ok(html.includes('id="manual-index" open'));
  assert.ok(html.includes('Windows 2.0.12、Android 2.0.12、macOS 2.0.12 Beta'));
});

test('home and function walkthrough provide stable anchors to the relevant application operations', () => {
  const explore = readFileSync(new URL('../explore.html', import.meta.url), 'utf8');
  for (const section of ['transpose','chord-fingering','loop','fretboard','lan']) {
    assert.ok(explore.includes('href="./manual.html#' + section + '"'), section);
  }
  assert.ok(home.includes('class="read-manual" href="./manual.html#workspaces"'));
  for (const n of ['index','explore','start','download','resources','manual']) {
    const html = readFileSync(new URL('../' + n + '.html', import.meta.url), 'utf8');
    assert.match(html, /<nav aria-label="主导航">[^]*?href="\.\/manual\.html"/);
  }
});

test('web DSP preserves pitch through slow practice and places each downbeat exactly', () => {
  // Run the actual PCM routines with only the AudioBuffer methods they use.
  const ctx = { createBuffer(numberOfChannels, length) {
    const data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    return { numberOfChannels, length, getChannelData: c => data[c] };
  }};
  const hz = 48000;
  const dsp = player.slice(player.indexOf('function fadeEdges'), player.indexOf('async function prepare'));
  const { slowBacking, woodblock } = vm.runInNewContext(dsp + '\n({ slowBacking, woodblock })', { hz, ctx });
  const stereo = ctx.createBuffer(2, hz * 22.5);
  for (let c = 0; c < 2; c++) {
    const x = stereo.getChannelData(c);
    for (let n = 0; n < x.length; n++) x[n] = Math.sin(2 * Math.PI * 440 * n / hz) / (c + 1);
  }
  const slow = slowBacking(stereo);
  assert.equal(slow.length, hz * 30);
  const l = slow.getChannelData(0), r = slow.getChannelData(1);
  let crossings = 0;
  for (let n = 1; n < slow.length; n++) {
    if (l[n] > 0 && l[n - 1] <= 0) crossings++;
    assert.equal(l[n], r[n] * 2);
  }
  assert.ok(Math.abs(crossings / 30 - 440) < 1, 'slower must not mean transposed');
  for (const bpm of [64,48]) {
    const block = woodblock(bpm).getChannelData(0);
    const samples = hz * 60 / bpm;
    assert.equal(block.length, samples * 24);
    for (let n = 0; n < 24; n++) {
      const start = samples * n;
      assert.notEqual(block[start + 1], 0);
      assert.equal(block[start + 1], block[(n % 4 ? samples : 0) + 1]);
      assert.ok(block.subarray(start + hz * .048, start + samples).every(v => v === 0));
    }
    assert.notEqual(block[1], block[samples + 1]);
  }
});

test('legacy feature routes retain their archive anchors', () => {
  const archive = readFileSync(new URL('../explore-archive.html', import.meta.url), 'utf8');
  for (const id of ['studio','catalog','architecture','shortcuts','ai-workflow']) {
    assert.ok(source.includes("'#" + id + "'") && archive.includes('id="' + id + '"'), id);
  }
});

test('one score strip: unbroken strings, one barline per boundary and exact bar rhythm', () => {
  const staff = /<g class="staff-rails">([^]*?)<\/g>/.exec(home)[1];
  const lines = [...staff.matchAll(/<path d="M10 (\d+)H(\d+)"\/>/g)];
  assert.deepEqual(lines.map(m => Number(m[1])), [44,60,76,92,108,124]);
  assert.ok(lines.every(m => Number(m[2]) === 2182));
  const commands = [...staff.matchAll(/M(\d+) 44v80/g)].map(m => Number(m[1]));
  assert.deepEqual(commands, [10,372,734,1096,1458,1820,2182]);
  const chunks = [...home.matchAll(/data-bar="(\d+)"[^>]*>([\s\S]*?)<!-- \/measure -->/g)];
  assert.equal(chunks.length, 6);
  for (const [, id, content] of chunks) {
    const part = [...content.matchAll(/data-quarter-beats="([^"]+)"/g)];
    assert.equal(part.reduce((sum, m) => sum + Number(m[1]), 0), 4, 'bar ' + id);
  }
  assert.doesNotMatch(home, /class="sheet"/);
  assert.doesNotMatch(player, /classList.toggle\('pair'/);
  assert.match(home, /id="score-window" tabindex="0"/);
});
