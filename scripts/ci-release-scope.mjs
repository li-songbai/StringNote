import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const staticFiles = new Set([
  // Public Pages output and inputs. No docs/**, .js or .rs catch-all:
  // docs/scripts/render-practice.rs is an offline site-only renderer, not a Cargo target.
  'docs/.nojekyll', 'docs/index.html', 'docs/download.html', 'docs/start.html',
  'docs/faq.html', 'docs/explore.html', 'docs/explore-archive.html', 'docs/manual.html', 'docs/resources.html',
  'docs/site.css', 'docs/catalog.css', 'docs/home-refresh.css', 'docs/feature-refresh.css', 'docs/manual.css', 'docs/styles.css',
  'docs/site.js', 'docs/app.js', 'docs/manual.js', 'docs/practice-player.js', 'docs/resources.js', 'docs/score-demo.js',
  'docs/favicon.png', 'docs/logo.png', 'docs/images/studio-guitar.svg',
  'docs/images/01-editor-workspace.png', 'docs/images/02-chord-voicing-picker.png',
  'docs/images/03-harmony-assistant.png', 'docs/images/04-tab-editor.png',
  'docs/images/05-ai-import-score.png', 'docs/images/06-ai-arrange-solo.png',
  'docs/images/07-share-card-dialog.png', 'docs/images/07b-share-card-raw.png',
  'docs/images/08-practice-mode.png', 'docs/images/09-daily-gym-drill.png', 'docs/images/10-daily-gym-ear.png',
  'docs/images/11-transcribe-audio-deck.png', 'docs/images/12-theory-caged-lessons.png',
  'docs/images/13-theory-chord-anatomy.png', 'docs/images/14-theory-progression-groove.png',
  'docs/images/15-tuner-dialog.png', 'docs/images/16-settings-dialog.png',
  'docs/images/current/android-2.0.4-fretboard.png', 'docs/images/current/android-2.0.4-mixer.png',
  'docs/images/current/macos-2.0.3-workspace.png',
  'docs/resources-catalog.json', 'docs/updates/android.json', 'docs/updates/macos.json',
  'docs/samples/guide-48.mp3', 'docs/samples/guide-64.mp3',
  'docs/samples/morning-window-share.txt', 'docs/samples/morning-window.xianpu.json',
  'docs/samples/wo-bu-nan-guo-li-ronghao-share.txt', 'docs/samples/wo-bu-nan-guo-li-ronghao.xianpu.zip',
  'docs/samples/wo-bu-nan-guo-stefanie-sun-share.txt',
  'docs/scripts/build-user-manual.mjs', 'docs/scripts/site-clipboard.test.mjs',
  'docs/scripts/score-demo.ts', 'docs/scripts/build-sample.ts', 'docs/scripts/render-practice.rs',
  'docs/scripts/manage-resources.mjs', 'docs/scripts/manage-resources.test.mjs',
  'scripts/check-site-release.mjs', 'scripts/check-site-release.test.mjs',
  'scripts/check-app-update-manifests.mjs', 'scripts/check-app-update-manifests.test.mjs',
  'scripts/prepare-app-update-manifest.mjs',
  'scripts/sync-gitee-release.mjs', 'scripts/sync-gitee-release.test.mjs',
  '.github/workflows/gitee-release-mirror.yml',
]);
const platforms = ['windows', 'android', 'macos'];
const platformOnly = {
  windows: [
    /^app\/Xianpu\.Tauri\/src-tauri\/(?:src\/platform\/windows|windows)\//,
    /^\.github\/workflows\/advance-windows-stable-update\.yml$/,
    /^scripts\/(?:check-windows-update-manifest(?:\.test)?\.mjs|Verify-RustMigration\.ps1|Test-WindowsUpgradeShortcuts\.ps1|windows-upgrade-shortcuts-fixture\.nsi)$/,
  ],
  android: [
    /^app\/Xianpu\.Tauri\/src-tauri\/(gen\/android\/|src\/platform\/android\/|tauri\.android\.conf\.json$)/,
    /^app\/Xianpu\.Tauri\/src\/(platform\/android(?:[.-]|\/)|android-update\.ts$|components\/android-update-card\.tsx$)/,
    /^app\/Xianpu\.Tauri\/tests\/android[-.]/,
    /^\.github\/workflows\/android-core\.yml$/,
  ],
  macos: [
    /^app\/Xianpu\.Tauri\/src-tauri\/(src\/platform\/macos\.rs$|tauri\.macos\.conf\.json$|Entitlements\.macos\.plist$)/,
    /^app\/Xianpu\.Tauri\/src\/(platform\/macos[.-]|components\/macos-update-controls\.tsx$)/,
    /^app\/Xianpu\.Tauri\/tests\/macos[-.]/,
    /^\.github\/workflows\/macos-(?:ci|package-qa)\.yml$/,
    /^scripts\/(?:verify-macos-(?:qa-package|release)\.sh|check-macos-document-types\.mjs|macos-qa-window\.swift)$/,
  ],
};

export function releaseScope(paths) {
  const full = { windows: true, android: true, macos: true };
  if (!Array.isArray(paths) || paths.length === 0) return full;
  const result = { windows: false, android: false, macos: false };
  for (const path of paths) {
    if (typeof path !== 'string' || /[\\\u0000-\u001f\u007f]/.test(path) ||
        path.split('/').some((part) => !part || part === '.' || part === '..')) return full;
    if (staticFiles.has(path) || /^(?:(?:docs\/)[\w./-]+|AGENTS|README|CHANGELOG)\.md$/.test(path)) continue;
    const platform = platforms.find((entry) => platformOnly[entry].some((rule) => rule.test(path)));
    if (!platform) return full;
    result[platform] = true;
  }
  return result;
}

function checkoutDiff() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
  const [, parent, second] = git('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(/\s+/);
  const event = process.env.GITHUB_EVENT_NAME;
  const knownBase = event === 'pull_request' && second ||
    event === 'push' && parent === process.env.BEFORE;
  if (!parent || !knownBase) return null;
  return git('diff', '--name-only', '--no-renames', '-z', parent, 'HEAD', '--').split('\0').filter(Boolean);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let paths = null;
  try { paths = checkoutDiff(); } catch { /* Unknown history: run all relevant tests. */ }
  const lines = Object.entries(releaseScope(paths)).map(([platform, run]) => platform + '=' + run).join('\n') + '\n';
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines);
  process.stdout.write(lines);
}
