
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { releaseScope } from './ci-release-scope.mjs';

const all = { windows: true, android: true, macos: true };
const docs = { windows: false, android: false, macos: false };
const android = 'app/Xianpu.Tauri/src-tauri/gen/android/app/src/main/java/app/stringnote/desktop/PracticePlugin.kt';
const macos = 'app/Xianpu.Tauri/src-tauri/tauri.macos.conf.json';
const windows = 'app/Xianpu.Tauri/src-tauri/src/platform/windows/mod.rs';

test('shared Core, common settings and unknown paths or history run all platforms', () => {
  const unknown = [
    'crates/library/src/lib.rs', 'app/Xianpu.Tauri/src/components/settings-panel.tsx',
    'Cargo.lock', '.cargo/config.toml', 'assets/SoundFonts/builtin.sf2',
    '.github/workflows/ci.yml', '.github/workflows/release.yml', 'scripts/ci-release-scope.mjs',
    'scripts/verify-ui-browser.mjs',
    'scripts/new-site-compile.mjs', 'tools/build.rs', 'unknown.bin',
    'docs/scripts/build.rs', 'docs/scripts/render-practice.rs.bak',
    'docs/samples/unreviewed.mp3', 'docs/images/current/unreviewed.png',
    'docs/updates/windows.json', 'docs/site.js/unknown',
  ];
  for (const files of [null, [], ...unknown.map(path => [path])]) {
    assert.deepEqual(releaseScope(files), all, JSON.stringify(files));
  }
});

test('malformed paths fail closed rather than matching a platform or markdown pattern', () => {
  for (const path of [null, '', '../README.md', 'docs/../app.md', 'docs//README.md', '/docs/README.md',
    windows.replaceAll('/', '\\'), windows + '\u0000', android + '\n', 'docs/./README.md']) {
    assert.deepEqual(releaseScope([path]), all, JSON.stringify(path));
  }
});

test('platform-only paths need only their target, combined paths take the union', () => {
  assert.deepEqual(releaseScope([android, '.github/workflows/android-core.yml']), { ...docs, android: true });
  assert.deepEqual(releaseScope([
    macos,
    'scripts/verify-macos-qa-package.sh',
    'scripts/verify-macos-release.sh',
    'scripts/check-macos-document-types.mjs',
    'scripts/macos-qa-window.swift',
  ]), { ...docs, macos: true });
  assert.deepEqual(releaseScope([
    windows,
    'app/Xianpu.Tauri/src-tauri/windows/windows-upgrade-shortcuts.nsh',
    'scripts/check-windows-update-manifest.mjs',
    'scripts/check-windows-update-manifest.test.mjs',
    'scripts/Verify-RustMigration.ps1',
    'scripts/Test-WindowsUpgradeShortcuts.ps1',
    'scripts/windows-upgrade-shortcuts-fixture.nsi',
  ]), { ...docs, windows: true });
  assert.deepEqual(releaseScope([android, macos]), { ...docs, android: true, macos: true });
});

test('known browser manual, resource catalog, clips, screenshots and generators run light checks', () => {
  const site = [
    'AGENTS.md', 'README.md', 'docs/RELEASING.md', 'docs/.nojekyll',
    'docs/download.html', 'docs/explore-archive.html', 'docs/home-refresh.css',
    'docs/manual.html', 'docs/manual.js', 'docs/manual.css', 'docs/practice-player.js',
    'docs/images/studio-guitar.svg', 'docs/images/current/android-2.0.4-mixer.png',
    'docs/samples/guide-48.mp3', 'docs/samples/guide-64.mp3',
    'docs/samples/wo-bu-nan-guo-li-ronghao.xianpu.zip',
    'docs/resources-catalog.json', 'docs/resources.js', 'docs/updates/android.json',
    'docs/scripts/build-user-manual.mjs', 'docs/scripts/site-clipboard.test.mjs',
    'docs/scripts/render-practice.rs', 'docs/scripts/manage-resources.test.mjs',
    'scripts/check-site-release.mjs', 'scripts/check-site-release.test.mjs',
    'scripts/check-app-update-manifests.mjs', 'scripts/check-app-update-manifests.test.mjs',
    'scripts/prepare-app-update-manifest.mjs',
    'scripts/sync-gitee-release.mjs', 'scripts/sync-gitee-release.test.mjs',
    '.github/workflows/gitee-release-mirror.yml',
  ];
  assert.deepEqual(releaseScope(site), docs);
  assert.deepEqual(releaseScope([...site, android, macos]), { ...docs, android: true, macos: true });
  assert.deepEqual(releaseScope([...site, 'crates/audio/src/lib.rs']), all);
  assert.deepEqual(releaseScope([...site, '.github/workflows/ci.yml']), all);
  assert.deepEqual(releaseScope([...site, 'scripts/verify-ui-browser.mjs']), all);
});

test('CLI classifies full merge diff, real push diff, and unknown history conservatively', (t) => {
  const parent = resolve(tmpdir());
  const dir = mkdtempSync(join(parent, 'stringnote-release-scope-'));
  t.after(() => {
    assert.equal(dirname(dir), parent);
    assert.ok(dir.startsWith(join(parent, 'stringnote-release-scope-')));
    rmSync(dir, { recursive: true, force: true });
  });
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'empty-config') };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'BEFORE', 'GITHUB_EVENT_NAME', 'GITHUB_OUTPUT']) delete env[key];
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (name, contents) => {
    const target = join(dir, ...name.split('/'));
    assert.ok(target.startsWith(dir + sep));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents);
  };
  const script = fileURLToPath(new URL('./ci-release-scope.mjs', import.meta.url));
  const scope = (event, before='') => Object.fromEntries(
    execFileSync(process.execPath, [script], {
      cwd: dir, env: { ...env, GITHUB_EVENT_NAME: event, BEFORE: before }, encoding: 'utf8'
    }).trim().split(/\r?\n/).map(line => { const [key, value] = line.split('='); return [key, value === 'true']; })
  );
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'StringNote CI test');
  git('config', 'user.email', 'scope@example.invalid');
  put('README.md', 'base');
  put('tools/build.rs', '// shared');
  git('add', '.'); git('commit', '-qm', 'base');
  const before = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'site');
  put('docs/manual.html', '<main>Docs</main>');
  git('add', '.'); git('commit', '-qm', 'site changes');
  git('checkout', '-q', 'main'); git('merge', '-q', '--no-ff', '--no-edit', 'site');
  assert.deepEqual(scope('pull_request'), docs);
  assert.deepEqual(scope('push', before), docs);
  assert.deepEqual(scope('push', 'unexpected-base'), all);
  assert.deepEqual(scope('workflow_dispatch'), all);

  git('checkout', '-qb', 'moved-build-input');
  mkdirSync(join(dir, 'docs', 'scripts'), { recursive: true });
  // An exact site allowlist entry cannot hide deletion of an unknown build input.
  git('mv', 'tools/build.rs', 'docs/scripts/render-practice.rs');
  git('commit', '-qm', 'move compile input');
  assert.deepEqual(scope('pull_request'), all); // Not a merge checkout.
  git('checkout', '-q', 'main'); git('merge', '-q', '--no-ff', '--no-edit', 'moved-build-input');
  assert.deepEqual(scope('pull_request'), all);
});
