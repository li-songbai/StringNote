
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const source = readFileSync(new URL('../site.js', import.meta.url), 'utf8');
const token = 'XIANPU://gz/fixture';

function mount({ clipboard, cold = false, missing = false, inline = false, secure = true } = {}) {
  let finish;
  let fetches = 0;
  const pending = new Promise(resolve => { finish = resolve; });
  const response = { ok: !missing, text: async () => token };
  const events = {};
  const status = { textContent: '' };
  const manual = { open: false };
  const field = { hidden: true, focus() { this.focused = true; }, select() { this.selected = true; } };
  const button = {
    hidden: true, dataset: inline ? { tokenInline: token } : { copyToken: './test.txt' },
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
    location: { protocol: 'https:' }, Blob, ClipboardItem: class { constructor(data) { this.data = data; } },
    fetch: () => { fetches++; return cold ? pending : Promise.resolve(response); },
  });
  return { click: events.click, finish: () => finish(response), status, manual, field, fetches: () => fetches };
}

test('inline token copies immediately without a fetch', async () => {
  let value;
  const ui = mount({ inline: true, clipboard: { writeText: async text => { value = text; } } });
  await ui.click();
  assert.equal(value, token);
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
  assert.equal(value, token);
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
