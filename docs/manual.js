(() => {
  'use strict';
  const chapters = [...document.querySelectorAll('.guide-chapter')];
  if (!chapters.length || chapters.some(c => !c.querySelector('.inline-index'))) return;
  const layout = document.querySelector('.manual-layout');
  const panel = document.querySelector('.guide-aside');
  const toc = panel.querySelector('ul');
  const index = document.getElementById('manual-index');
  const search = document.getElementById('manual-search');
  const input = document.getElementById('manual-query');
  const popup = document.getElementById('manual-results');
  const list = popup.querySelector('ol');
  const status = popup.querySelector('[role=status]');
  const mobile = matchMedia('(max-width: 845px)');
  const compress = s => s.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'');
  const indexItems = chapters.flatMap(c => {
    const chapterName = c.querySelector('h2').textContent.trim();
    return [...c.querySelectorAll('.guide-section')].map(s => {
      const title = s.querySelector('h3').childNodes[0].textContent.trim();
      const excerpt = s.querySelector('p, li, td')?.textContent.trim() ?? '';
      return { id:s.id, chapterName, title, excerpt, terms:compress(s.dataset.terms),
               topic:compress(chapterName+' '+c.dataset.terms), body:compress(s.textContent) };
    });
  });
  let activeChapter;
  let lastAnchor = '';
  let jumpFrame = 0;
  const activeSub = id => toc.querySelectorAll('a').forEach(a => {
    if (a.hash === '#' + id) a.setAttribute('aria-current', 'location');
    else a.removeAttribute('aria-current');
  });
  function readHash() {
    try { return decodeURIComponent(location.hash.slice(1)); } catch { return ''; }
  }
  function render(id, { scroll = true, focus = true } = {}) {
    cancelAnimationFrame(jumpFrame);
    const target = document.getElementById(id);
    const chapter = target?.closest('.guide-chapter') || (id ? activeChapter : null) || chapters[0];
    if (activeChapter !== chapter) {
      chapters.forEach(c => { c.hidden = c !== chapter; });
      toc.replaceChildren(...[...chapter.querySelector('.inline-index ul').children].map(li => li.cloneNode(true)));
      document.querySelectorAll('[data-guide-nav]').forEach(a => {
        if (a.hash === '#' + chapter.id) a.setAttribute('aria-current','location');
        else a.removeAttribute('aria-current');
      });
      index.querySelector('summary').textContent = '章节目录 · ' + document.querySelector('[data-guide-nav][aria-current]').lastChild.textContent.trim();
      activeChapter = chapter;
    }
    activeSub(id);
    if (scroll && target) {
      // Hash selection may have occurred while the chapter was hidden.
      jumpFrame = requestAnimationFrame(() => {
        const heading = target.querySelector(':scope > h2, :scope > h3');
        if (focus && heading) heading.focus({preventScroll:true});
        target.scrollIntoView({block:'start', behavior:'instant'});
      });
    } else if (scroll && !id) window.scrollTo(0, 0);
    lastAnchor = id;
  }
  function hideSearch(clear = false) {
    popup.hidden = true;
    if (clear) input.value = '';
  }
  function find() {
    const q = compress(input.value.trim());
    if (!q) { hideSearch(); return; }
    const words = input.value.trim().split(/\s+/u).map(compress).filter(Boolean);
    const results = indexItems.map(item => {
      const title = compress(item.title);
      const score = words.reduce((sum, word) => {
        const score = title.includes(word) ? 10 : item.terms.includes(word) ? 9 :
                      item.body.includes(word) ? 4 : item.topic.includes(word) ? 1 : 0;
        return sum + (score || -100);
      }, 0);
      return { item, score };
    }).filter(r => r.score > 0).sort((a,b) => b.score - a.score);
    list.replaceChildren();
    for (const {item} of results.slice(0, 7)) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = '#' + item.id;
      const name = document.createElement('strong'); name.textContent = item.title;
      const context = document.createElement('small'); context.textContent = item.chapterName;
      a.append(name, context);
      li.append(a); list.append(li);
    }
    status.textContent = results.length ? (results.length > 7 ? '显示前 7 项，共 ' + results.length + ' 项' : results.length + ' 项操作') :
      '没有找到。试试「换手机」「升降调」或「扒谱」。';
    popup.hidden = false;
  }
  input.addEventListener('input', find);
  input.addEventListener('focus', find);
  search.addEventListener('submit', e => { e.preventDefault(); list.querySelector('a')?.click(); });
  document.addEventListener('pointerdown', e => { if (!search.contains(e.target)) hideSearch(); });
  search.addEventListener('focusout', e => { if (!search.contains(e.relatedTarget)) hideSearch(); });
  document.addEventListener('keydown', e => {
    const editable = e.target instanceof Element && !!e.target.closest('input, textarea, select, [contenteditable]');
    if (e.key === '/' && !editable && !e.altKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); input.focus(); return; }
    if (!search.contains(e.target) || popup.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); input.focus(); hideSearch(true); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const links = [...list.querySelectorAll('a')];
      if (!links.length || (e.target === input && e.key === 'ArrowUp')) return;
      e.preventDefault();
      const n = links.indexOf(e.target);
      (e.key === 'ArrowUp' && n === 0 ? input : links[Math.min(links.length - 1, Math.max(0,n + (e.key === 'ArrowDown' ? 1 : -1)))])?.focus();
    }
  });
  // Let native same-document links handle history. Reapply the content
  // when the hash belongs to a chapter that was hidden.
  document.addEventListener('click', e => {
    const link = e.target.closest('a[href^="#"]');
    if (!link) return;
    if (search.contains(link)) hideSearch(true);
    if (mobile.matches && index.contains(link)) index.open = false;
    if (link.hash === location.hash) render(readHash());
  });
  window.addEventListener('hashchange', () => render(readHash()));
  window.addEventListener('pageshow', e => { if (e.persisted && lastAnchor !== readHash()) render(readHash(), {focus:false}); });
  mobile.addEventListener('change', e => { index.open = !e.matches; });
  index.open = !mobile.matches;
  layout.classList.add('guide-enhanced');
  panel.hidden = search.hidden = false;
  render(readHash(), {focus:false});
})();
