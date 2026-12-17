(() => {
  'use strict';
  if (document.body.dataset.page === 'home') {
    const legacy=['#studio','#catalog','#architecture','#shortcuts','#ai-workflow'];
    if (location.hash==='#download') {location.replace('./download.html');return;}
    if (location.hash==='#features') {location.replace('./explore.html');return;}
    if (location.hash==='#screenshots') {location.replace('./explore.html#current-screenshots');return;}
    if (legacy.includes(location.hash)) {location.replace('./explore-archive.html'+location.hash);return;}
  }
  if (document.body.dataset.page === 'explore' && ['#studio','#catalog','#architecture','#shortcuts','#ai-workflow'].includes(location.hash)) {location.replace('./explore-archive.html'+location.hash);return;}
  if (document.body.dataset.page === 'start') {
    const openLanHelp = () => {
      if (location.hash === '#lan-share') {
        const help = document.querySelector('details#lan-share');
        if (help) help.open = true;
      }
    };
    openLanHelp();
    window.addEventListener('hashchange', openLanHelp);
  }
  const agent=navigator.userAgent;
  const isIPad=/Macintosh/i.test(agent)&&navigator.maxTouchPoints>1;
  const platform=/Android/i.test(agent)?['android','Android']:/Windows/i.test(agent)?['windows','Windows']:!isIPad&&/Macintosh/i.test(agent)?['macos','macOS']:null;
  if(platform){
    const [id,label]=platform;
    const primary=document.querySelector('#primary-download');
    if(primary){primary.href='./download.html#'+id;primary.firstChild.textContent=(id==='macos'?'查看 macOS Beta':'下载 '+label)+' ';}
    const rec=document.querySelector('#download-rec');
    if(rec){const link=document.createElement('a');link.href='#'+id;link.textContent='查看 '+label+' 安装包 →';rec.append('按当前设备推荐：'+label,link);rec.hidden=false;}
  }
  // Use the app's variation-selector envelope without recompressing the score.
  function stealthMessage(token,caption){
    const bytes=atob(token.slice('XIANPU://gz/'.length).replace(/-/g,'+').replace(/_/g,'/'));
    if(bytes.length<18||bytes.charCodeAt(0)!==31||bytes.charCodeAt(1)!==139||bytes.charCodeAt(2)!==8)throw Error('invalid gzip token');
    let hidden='';
    for(let i=0;i<bytes.length;i++){
      const b=bytes.charCodeAt(i);
      hidden+=String.fromCodePoint(b<16?0xfe00+b:0xe0100+b-16);
    }
    const title=caption.replace(/[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu,'').replace(/\s+/gu,' ').trim()||'弦笺曲谱';
    return '🎸'+hidden+title+'\n复制整条消息，打开弦笺「导入好友分享」粘贴即可。';
  }
  function bindTokenCards(){
  for (const card of document.querySelectorAll('[data-token-card]')) {
    if (card.dataset.tokenBound) continue;
    const button=card.querySelector('[data-copy-token],[data-token-inline]');
    const status=card.querySelector('[data-token-status]'),manual=card.querySelector('[data-token-manual]'),field=card.querySelector('[data-token-field]');
    if(!button||!status||!manual||!field)continue;
    card.dataset.tokenBound='true';
    let pending,token=button.dataset.tokenInline;
    const asMessage=value=>stealthMessage(value,button.dataset.stealthCaption??'弦笺曲谱');
    const get=()=>token?Promise.resolve(token):pending??=fetch(button.dataset.copyToken).then(async response=>{
      if(!response.ok)throw Error('missing token');
      const value=(await response.text()).trim();
      if(!/^XIANPU:\/\/gz\/[A-Za-z0-9_-]+$/.test(value))throw Error('invalid token');
      return value;
    }).catch(error=>{pending=undefined;throw error;});
    button.hidden=false;
    // Fetch before the click so clipboard access can keep the user gesture.
    for(const event of ['pointerenter','focus'])button.addEventListener(event,()=>void get().then(v=>{token=v;}).catch(()=>{}),{once:true});
    if(location.protocol!=='file:')void get().then(value=>{token=value;}).catch(()=>{});
    button.addEventListener('click',async()=>{
      const ready=get().then(value=>{token=value;return value;});
      try {
        if(!navigator.clipboard||!window.isSecureContext)throw Error('clipboard unavailable');
        if(token){
          await navigator.clipboard.writeText(asMessage(token));
        } else if(typeof ClipboardItem==='function'&&typeof navigator.clipboard.write==='function'){
          // Register the clipboard write inside the gesture, even on a cold cache.
          const content=ready.then(value=>new Blob([asMessage(value)],{type:'text/plain'}));
          content.catch(()=>{});
          await navigator.clipboard.write([new ClipboardItem({'text/plain':content})]);
        } else {
          throw Error('clipboard requires a second gesture');
        }
        status.textContent='已复制两行隐形口令，可整条转发或粘贴到弦笺。';
      } catch {
        manual.open=true;
        status.textContent=token?'未能自动复制，已展开纯文本备用口令。':'正在加载口令，也可打开下方的纯文本口令。';
        try {
          field.value=await ready;
          field.hidden=false;
          status.textContent='请手动复制下方整条纯文本备用口令。';
          if(document.activeElement===button){field.focus();field.select();}
        } catch {
          status.textContent='口令暂时加载不到，请打开下方的纯文本口令。';
        }
      }
    });
  }  }
  bindTokenCards();
  document.addEventListener('stringnote:resources-ready',bindTokenCards);
})();
