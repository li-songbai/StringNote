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
  function bindTokenCards(){
  for (const card of document.querySelectorAll('[data-token-card]')) {
    if (card.dataset.tokenBound) continue;
    const button=card.querySelector('[data-copy-token],[data-token-inline]');
    const status=card.querySelector('[data-token-status]'),manual=card.querySelector('[data-token-manual]'),field=card.querySelector('[data-token-field]');
    if(!button||!status||!manual||!field)continue;
    card.dataset.tokenBound='true';
    let pending,token=button.dataset.tokenInline;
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
          await navigator.clipboard.writeText(token);
        } else if(typeof ClipboardItem==='function'&&typeof navigator.clipboard.write==='function'){
          // Register the clipboard write inside the gesture, even on a cold cache.
          const content=ready.then(value=>new Blob([value],{type:'text/plain'}));
          content.catch(()=>{});
          await navigator.clipboard.write([new ClipboardItem({'text/plain':content})]);
        } else {
          throw Error('clipboard requires a second gesture');
        }
        status.textContent='已复制，回到弦笺粘贴导入即可。';
      } catch {
        manual.open=true;
        status.textContent=token?'未能自动复制，已展开手动复制。':'正在加载口令，也可打开下方的纯文本口令。';
        try {
          field.value=await ready;
          field.hidden=false;
          status.textContent='请手动复制下方整条口令。';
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
