import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const docs = new URL('../', import.meta.url);
const canonical = 'https://li-songbai.github.io/StringNote/';
const read = name => readFileSync(new URL(name, docs), 'utf8').replace(/^\uFEFF/, '').replace(/\r/g, '');
const escape = s => s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const githubId = s => s.toLowerCase().replace(/[^a-z0-9\p{L}\p{N} -]/gu, '').replace(/ /g, '-');
const friendly = {
  first: '先导入一份能弹的谱', install: '安装与升级', compose: '弹唱与移调', tab: '六线谱', exchange: '导入与交谱', practice: '伴奏与循环',
  learn: '练功与指板', listening: '录音扒谱', share: '分享与换机', troubleshoot: '设置和排错'
};
const groups = [
  ['入门', ['first','install']],
  ['工作区', ['compose','tab','exchange','practice','learn','listening']],
  ['曲库与设备', ['share','troubleshoot']]
];

function parse(source) {
  const chapters = [];
  const allIds = new Set(['main','manual-top','manual-index']);
  const aliases = new Map();
  let chapter, section = { lines: [] };
  const rows = source.trim().split('\n');
  if (rows.shift()?.startsWith('# ') !== true) throw Error('Missing manual title');
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const heading = /^(##|###) (.+)$/.exec(row);
    if (!heading) { section.lines.push(row); continue; }
    const [, level, title] = heading;
    const annotation = level === '##' ? 'manual' : 'section';
    const match = /^<!-- (manual|section): ([a-z][a-z0-9-]*) \| ([^<>]+) -->$/.exec(rows[++i] ?? '');
    if (!match || match[1] !== annotation) throw Error('Add a manual id and search aliases after: ' + row);
    const [, , id, terms] = match;
    if (allIds.has(id)) throw Error('Duplicate manual id: ' + id);
    allIds.add(id);
    aliases.set(githubId(title), id);
    const item = { id, title, terms, lines: [] };
    if (level === '##') {
      chapter = { ...item, sections: [] };
      chapters.push(chapter);
      section = chapter;
    } else {
      if (!chapter) throw Error('Section must be inside a chapter');
      chapter.sections.push(item);
      section = item;
    }
  }
  if (!chapters.length || chapters.some(c => !friendly[c.id] || !c.sections.length)) throw Error('Incomplete chapters');
  return { chapters, aliases, allIds };
}

function textHtml(source, { aliases, allIds }) {
  const url = s => {
    if (s.startsWith('#')) {
      const id = aliases.get(s.slice(1)) ?? s.slice(1);
      if (!allIds.has(id)) throw Error('Unknown manual anchor: ' + s);
      return '#' + id;
    }
    if (s.startsWith(canonical)) return './' + (s.slice(canonical.length).startsWith('#') || s === canonical ? 'index.html' : '') + s.slice(canonical.length);
    if (/^[a-zA-Z0-9_-]+\.md$/.test(s)) throw Error('Use a local manual heading instead of repository Markdown: ' + s);
    if (s.startsWith('https://')) return s;
    throw Error('Unrecognized manual link: ' + s);
  };
  const inline = s => s.split(/(\x60[^\x60]+\x60|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g).map(v => {
    if (v.startsWith('**') && v.endsWith('**')) return '<strong>' + escape(v.slice(2, -2)) + '</strong>';
    if (v.startsWith('\x60') && v.endsWith('\x60')) return '<code>' + escape(v.slice(1, -1)) + '</code>';
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(v);
    if (link) return '<a href="' + escape(url(link[2])) + '">' + escape(link[1]) + '</a>';
    return escape(v).replace(/(「[^」]+」)/g, '<span class="ui-term">$1</span>');
  }).join('');
  const cells = s => s.slice(1, -1).split('|').map(h => inline(h.trim()));
  return source.trim().split(/\n{2,}/).filter(Boolean).map(block => {
    const ps = block.split('\n');
    if (block === '<a id="4-分享导出与备份"></a>') return '';
    const image = /^!\[([^\]]+)\]\((images\/current\/android-2\.0\.4-(mixer|fretboard)\.png)\)$/.exec(block);
    if (image) {
      const [, alt, file, type] = image;
      return '<figure class="guide-evidence ' + type + '"><a href="./' + file + '" aria-label="查看完整截图：' + escape(alt) + '">' +
        '<img width="1440" height="3168" loading="lazy" src="./' + file + '" alt="' + escape(alt) + '"></a><figcaption>' + escape(alt) + '</figcaption></figure>';
    }
    if (ps.every(s => s.startsWith('|') && s.endsWith('|'))) {
      if (!/^\|(?:\s*:?-+:?\s*\|)+$/.test(ps[1])) throw Error('Invalid manual table');
      return '<table><thead><tr>' + cells(ps[0]).map(c => '<th scope="col">' + c + '</th>').join('') +
        '</tr></thead><tbody>' + ps.slice(2).map(s => '<tr>' + cells(s).map(c => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
    }
    if (ps.every(s => /^(?:\d+\. |\- )/.test(s))) {
      const tag = /^\d/.test(ps[0]) ? 'ol' : 'ul';
      return '<' + tag + '>' + ps.map(row => '<li>' + inline(row.replace(/^(?:\d+\. |\- )/, '')) + '</li>').join('') + '</' + tag + '>';
    }
    if (block.startsWith('> ')) return '<aside class="guide-note">' + inline(block.slice(2)) + '</aside>';
    if (ps.some(s => /^[-|>] |^!\[|^<!-- /.test(s))) throw Error('Unsupported manual block: ' + block.slice(0, 70));
    return '<p>' + inline(ps.join(' ')) + '</p>';
  }).join('\n');
}

export function renderManual() {
  const { chapters, aliases, allIds } = parse(read('USER_GUIDE.md'));
  const data = { aliases, allIds };
  const navItem = (c, pos) => '<li><a data-guide-nav href="#' + c.id + '"><span>' + String(pos + 1).padStart(2,'0') + '</span>' + escape(friendly[c.id]) + '</a></li>';
  const directory = groups.map(([title, ids]) => '<div class="guide-nav-group"><p>' + title + '</p><ul>' +
    ids.map(id => { const n = chapters.findIndex(c => c.id === id); if(n < 0) throw Error('Unknown chapter: ' + id); return navItem(chapters[n],n); }).join('') + '</ul></div>').join('');
  const chapterMarkup = chapters.map((c, i) => {
    const number = String(i + 1).padStart(2, '0');
    const prev = i > 0 ? chapters[i - 1] : null;
    const next = chapters[i + 1];
    const index = '<nav class="inline-index" aria-label="本章小节"><p>本章小节</p><ul>' +
      c.sections.map(s => '<li><a href="#' + s.id + '">' + escape(s.title) + '</a></li>').join('') + '</ul></nav>';
    return '<section class="guide-chapter" id="' + c.id + '" data-terms="' + escape(c.terms) + '" aria-labelledby="' + c.id + '-title">' +
      '<p class="guide-kicker"><span>' + number + '</span> / ' + groups.find(([, ids]) => ids.includes(c.id))[0] + '</p>' +
      '<h2 id="' + c.id + '-title" tabindex="-1">' + escape(c.title) + '</h2>\n' + textHtml(c.lines.join('\n'), data) +
      index + '\n' + c.sections.map(s => '<section class="guide-section" id="' + s.id + '" data-terms="' + escape(s.terms) + '">' +
        '<h3 tabindex="-1">' + escape(s.title) + '<a class="section-anchor" href="#' + s.id + '" aria-label="' + escape(s.title) + '的链接">#</a></h3>\n' +
        textHtml(s.lines.join('\n'), data) + '\n</section>').join('\n') +
      '<nav class="guide-pager" aria-label="相邻章"><a href="' + (prev ? '#' + prev.id : './explore.html') + '"><small>' +
      (prev ? '上一章' : '回到官网') + '</small>' + (prev ? escape(friendly[prev.id]) : '功能展示') + '</a>' +
      '<a href="' + (next ? '#' + next.id : '#first') + '"><small>' + (next ? '下一章' : '返回开头') + '</small>' +
      (next ? escape(friendly[next.id]) : '从一首歌开始') + '</a></nav></section>';
  }).join('\n');
  const source = read('index.html');
  const header = source.match(/<header class="mast"><div class="wrap nav">[^]*?<\/header>/)?.[0];
  const footer = source.match(/<footer class="foot">[^]*?<\/footer>/)?.[0];
  if (!header || !footer || !header.includes('manual.html')) throw Error('The shared navigation must link to the manual');
  const release = read('USER_GUIDE.md').split('\n').find(l => l.startsWith('适用于当前公开版本：'))?.match(/Windows [0-9.]+、Android [0-9.]+、macOS [0-9.]+ Beta/)?.[0];
  if (!release) throw Error('Missing release line in the Markdown source');
  return '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="theme-color" content="#f7f5ee">\n' +
    '<meta name="description" content="弦笺用户操作手册：安装、写谱、伴奏循环、指板、扒谱、分享、备份与故障排查。">\n<title>使用文档 · 弦笺 StringNote</title>\n' +
    '<link rel="canonical" href="' + canonical + 'manual.html">\n<link rel="icon" href="./favicon.png">\n<link rel="stylesheet" href="./site.css">\n<link rel="stylesheet" href="./manual.css">\n' +
    '<script defer src="./manual.js"></script>\n</head>\n<body data-page="manual">\n<!-- Generated from USER_GUIDE.md. Run node docs/scripts/build-user-manual.mjs. -->\n<a class="skip" href="#main">跳到正文</a>\n' +
    header.replace('href="./manual.html"','href="./manual.html" aria-current="page"') +
    '\n<div class="manual-toolbar" id="manual-top"><div class="manual-bar wrap"><div><h1>使用文档</h1><p class="guide-versions">' + escape(release) + '</p></div>\n' +
    '<form class="manual-search" role="search" id="manual-search" hidden><label for="manual-query">搜索操作</label><div class="search-input"><svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5l5 5"/></svg><input type="search" id="manual-query" placeholder="试试「伴奏对不齐」" autocomplete="off" aria-describedby="manual-hint"><kbd aria-hidden="true">/</kbd></div>' +
    '<span id="manual-hint" class="visually-hidden">按斜杠打开搜索，按 Escape 关闭。搜索只在本页进行。</span><div class="search-results" id="manual-results" hidden><p class="search-status" role="status"></p><ol></ol></div></form></div></div>\n' +
    '<div class="manual-layout wrap"><aside class="guide-side" aria-label="文档章节"><details id="manual-index" open><summary>章节目录</summary><nav class="guide-nav" aria-label="全部章节">' + directory + '</nav></details></aside>\n' +
    '<main id="main" class="manual-body" tabindex="-1">' + chapterMarkup + '</main>\n' +
    '<aside class="guide-aside" aria-label="章内导航" hidden><nav class="guide-on-page" aria-label="本章小节"><p>本章小节</p><ul></ul></nav><a class="guide-top" href="#manual-top">回到文档顶部 ↑</a></aside></div>\n' + footer + '\n</body>\n</html>\n';
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const output = renderManual();
  if (process.argv.includes('--check')) {
    if (read('manual.html') !== output) throw Error('manual.html is stale; run node docs/scripts/build-user-manual.mjs');
    console.log('Browser manual matches USER_GUIDE.md.');
  } else writeFileSync(new URL('manual.html', docs), output);
}
