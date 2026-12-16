import assert from 'node:assert/strict';
import test from 'node:test';
import { releaseScope } from './ci-release-scope.mjs';

const all = { windows: true, android: true, macos: true };
const docs = { windows: false, android: false, macos: false };
test('shared Core, common settings and unknown history run all platforms', () => {
  for (const files of [null, [], ['crates/library/src/lib.rs'], ['app/Xianpu.Tauri/src/components/settings-panel.tsx'], ['unknown.bin'], ['.github/workflows/release.yml']]) {
    assert.deepEqual(releaseScope(files), all);
  }
});
test('platform-only paths need only their target, combined paths take the union', () => {
  const android = 'app/Xianpu.Tauri/src-tauri/gen/android/app/src/main/java/app/stringnote/desktop/PracticePlugin.kt';
  const macos = 'app/Xianpu.Tauri/src-tauri/tauri.macos.conf.json';
  const windows = 'app/Xianpu.Tauri/src-tauri/src/platform/windows/mod.rs';
  assert.deepEqual(releaseScope([android]), { ...docs, android: true });
  assert.deepEqual(releaseScope([macos]), { ...docs, macos: true });
  assert.deepEqual(releaseScope([windows]), { ...docs, windows: true });
  assert.deepEqual(releaseScope([android, macos]), { ...docs, android: true, macos: true });
});
test('docs and site declarations use light checks without bypassing mixed changes', () => {
  assert.deepEqual(releaseScope(['AGENTS.md', 'docs/RELEASING.md', 'docs/download.html', 'docs/updates/android.json']), docs);
  assert.deepEqual(releaseScope(['docs/download.html', 'Cargo.lock']), all);
});
