import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const staticFiles = new Set([
  'docs/index.html', 'docs/download.html', 'docs/start.html', 'docs/faq.html', 'docs/explore.html',
  'docs/resources.html', 'docs/site.css', 'docs/site.js',
  'docs/updates/android.json', 'docs/updates/macos.json',
]);
const platforms = ['windows', 'android', 'macos'];
const platformOnly = {
  windows: [
    /^app\/Xianpu\.Tauri\/src-tauri\/src\/platform\/windows\//,
    /^\.github\/workflows\/advance-windows-stable-update\.yml$/,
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
  ],
};

export function releaseScope(paths) {
  const full = { windows: true, android: true, macos: true };
  if (!Array.isArray(paths) || paths.length === 0) return full;
  const result = { windows: false, android: false, macos: false };
  for (const path of paths) {
    if (typeof path !== 'string' || path.length === 0 || path.startsWith('/') || path.includes('\\')) return full;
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
