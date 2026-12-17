
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { gunzipSync } from 'node:zlib';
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
test('homepage A/B excerpt matches the fret positions in the published electric score', () => {
  const rawScore = JSON.parse(gunzipSync(Buffer.from(token.split('/').at(-1), 'base64url')));
  const home = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const guide = readFileSync(new URL('../start.html', import.meta.url), 'utf8');
  const excerpts = [...home.matchAll(/data-bar="(\d+)">([\s\S]*?)<\/svg>/g)];
  assert.deepEqual(excerpts.map(match => Number(match[1])), [2, 3]);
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
