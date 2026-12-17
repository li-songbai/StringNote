import { renderManual } from '../docs/scripts/build-user-manual.mjs';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const repo = 'https://github.com/li-songbai/StringNote/releases';
const mirrorRepo = 'https://gitee.com/li-songbai/stringnote/releases/download/';
const readUrls = (html) => [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
const platforms = ['windows', 'android', 'macos'];

function platformTag(id, version, tag) {
  return tag === 'v' + version || (id !== 'windows' && tag === id + '-v' + version);
}

function releaseCard(download, id) {
    const card = new RegExp('<article\\b[^>]*\\bid="' + id + '"[^>]*>([\\s\\S]*?)</article>').exec(download)?.[1];
    if (!card) throw new Error('Missing download card: ' + id);
    const version = (id === 'macos'
      ? /<span class="badge badge-beta">(\d+\.\d+\.\d+) Beta<\/span>/
      : /<span class="badge">正式版 · (\d+\.\d+\.\d+)<\/span>/).exec(card)?.[1];
    if (!version) throw new Error(id === 'macos' ? 'macOS must remain marked Beta' : 'Missing platform version: ' + id);
    return { card, version };
}

export function verifySiteRelease(home, download) {
  const versions = {};
  const approvedUrls = [];
  for (const id of platforms) {
    const { card, version } = releaseCard(download, id);
    versions[id] = version;
    const files = {
      windows: ['StringNote-Setup-' + version + '-x64.exe', 'StringNote-Portable-win-x64-' + version + '.zip'],
      android: ['StringNote-Android-' + version + '-arm64.apk'],
      macos: ['StringNote-macOS-' + version + '-arm64.dmg', 'StringNote-macOS-' + version + '-x86_64.dmg'],
    }[id];
    const urls = readUrls(card);
    const official = urls.filter((link) => link.startsWith(repo + '/download/'));
    const tag = official[0]?.slice((repo + '/download/').length).split('/')[0];
    const prefix = repo + '/download/' + tag + '/';
    if (!platformTag(id, version, tag) || files.length !== official.length || files.some((file) => !official.includes(prefix + file))) {
      throw new Error('Expected the matching five platform downloads across the three platform cards (' + id + ')');
    }
    const mirrorPrefix = mirrorRepo + tag + '/';
    const mirrors = urls.filter((link) => link.startsWith(mirrorRepo));
    const eligible = new Set(files.filter((file) => !file.endsWith('.zip')));
    if (new Set(mirrors).size !== mirrors.length || mirrors.some((link) => {
      const file = link.slice(mirrorPrefix.length);
      return !link.startsWith(mirrorPrefix) || !eligible.has(file) ||
        urls.indexOf(link) > urls.indexOf(prefix + file);
    })) {
      throw new Error('Gitee mirror entries must be unique, match the version and architecture, and precede the corresponding GitHub fallback');
    }
    const notes = urls.filter((link) => link.startsWith(repo + '/tag/'));
    if (notes.length !== 1 || notes[0] !== repo + '/tag/' + tag) {
      throw new Error('Release notes links must match the download version');
    }
    approvedUrls.push(...official, ...mirrors, ...notes);
  }
  const allReleaseLinks = readUrls(download).filter((link) =>
    link.startsWith(repo + '/download/') || link.startsWith(repo + '/tag/') || link.startsWith(mirrorRepo));
  if (allReleaseLinks.length !== approvedUrls.length) throw new Error('Unexpected release link outside the platform cards');

  const unique = new Set(Object.values(versions));
  if (unique.size === 1) {
    if (!home.includes('id="platform-summary">v' + versions.windows + ' ') ||
        !download.includes('<h1>下载弦笺 ' + versions.windows + '</h1>')) {
      throw new Error('Homepage and download heading must show the same stable version');
    }
    return versions.windows;
  }
  const summary = 'Windows v' + versions.windows + ' · Android v' + versions.android + ' · macOS v' + versions.macos + ' Beta';
  if (!home.includes('id="platform-summary">' + summary + '</p>') ||
      !download.includes('<h1>下载弦笺</h1>') || /统一至\s*\d/.test(download)) {
    throw new Error('A split platform release must show each version on the homepage and avoid a unified version on the download page');
  }
  return summary;
}

// Keep the public entry documents tied to the same per-platform download cards.
export function verifyPublicDocs(download, documents) {
  const labels = Object.fromEntries(platforms.map(id => {
    const { version } = releaseCard(download, id);
    return [id, version];
  }));
  for (const [name, contents] of Object.entries(documents)) {
    for (const [id, label] of [['windows', 'Windows'], ['android', 'Android'], ['macos', 'macOS']]) {
      const version = labels[id].replaceAll('.', '\\.');
      if (!new RegExp(label + ' ' + version + (id === 'macos' ? ' Beta' : '(?![0-9.])')).test(contents)) {
        throw new Error(name + ': stale or missing ' + label + ' public version');
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const home = readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
  const download = readFileSync(new URL('../docs/download.html', import.meta.url), 'utf8');
  console.log('Official site release links agree: ' + verifySiteRelease(home, download));
  const paths = ['README.md', 'docs/FEATURES.md', 'docs/USER_GUIDE.md', 'docs/manual.html'];
  verifyPublicDocs(download, Object.fromEntries(paths.map(path =>
    [path, readFileSync(new URL('../' + path, import.meta.url), 'utf8')])));
  const manual = readFileSync(new URL('../docs/manual.html', import.meta.url), 'utf8').replace(/\r/g,'');
  if (manual !== renderManual()) throw new Error('Stale website manual: run node docs/scripts/build-user-manual.mjs');
  console.log('Public README, feature matrix and both manual formats match the download versions.');
}
