(() => {
  'use strict';
  if (document.body.dataset.page === 'home') {
    const legacySections=['#screenshots','#studio','#features','#catalog','#architecture','#shortcuts','#ai-workflow'];
    if (location.hash==='#download') {location.replace('./download.html');return;}
    if (legacySections.includes(location.hash)) {location.replace('./explore.html'+location.hash);return;}
  }
  const agent = navigator.userAgent;
  const platforms = /Android/i.test(agent) ? ['android','下载 Android APK','Android 2.0.1 正式版 · ARM64'] : /Windows/i.test(agent) ? ['windows','下载 Windows 安装程序','Windows 2.0.0 正式版 · x64'] : /iPhone|iPad|iPod/i.test(agent) || (/Macintosh/i.test(agent) && navigator.maxTouchPoints > 1) ? null : /Macintosh/i.test(agent) ? ['macos','查看 macOS Beta','macOS Beta · Apple 芯片 / Intel'] : null;
  if (platforms) {
    const [id,label,summary]=platforms;
    const primary=document.querySelector('#primary-download');
    if(primary){const direct={android:'https://github.com/li-songbai/StringNote/releases/download/android-v2.0.1/StringNote-Android-2.0.1-arm64.apk',windows:'https://github.com/li-songbai/StringNote/releases/download/v2.0.0/StringNote-Setup-2.0.0-x64.exe'};primary.href=direct[id]??'./download.html#'+id; primary.firstChild.textContent=label+' ';}
    const meta=document.querySelector('#platform-summary');
    if(meta) meta.textContent=summary;
    const rec=document.querySelector('#download-rec');
    if(rec){const link=document.createElement('a');link.href='#'+id;link.textContent=label+' →';rec.append('按当前设备推荐：'+summary,link);rec.hidden=false;}
  }
  const bars=document.querySelector('#bars');
  if(!bars)return;
  const NS='http://www.w3.org/2000/svg';
  const names={G:['G','D','Em','C'],A:['A','E','F♯m','D']};
  const frets={G:[3,2,0,0,0,3],D:[-1,-1,0,2,3,2],Em:[0,2,2,0,0,0],C:[-1,3,2,0,1,0],A:[-1,0,2,2,2,0],E:[0,2,2,1,0,0],'F♯m':[2,4,4,2,2,2]};
  const lyrics=['把晚风','留在窗边','这一小段','慢慢弹'];
  const degrees=['I','V','vi','IV'];
  const svgEl=(name,attrs)=>{const el=document.createElementNS(NS,name);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);return el;};
  function diagram(chord){
    const svg=svgEl('svg',{viewBox:'0 0 54 63','aria-hidden':'true',focusable:'false'});
    const line=(x1,y1,x2,y2,w=1)=>svg.append(svgEl('line',{x1,y1,x2,y2,stroke:'currentColor','stroke-width':w,opacity:'.7'}));
    for(let s=0;s<6;s++){const x=8+7.5*s;line(x,13,x,57);const fret=frets[chord][s];
      if(fret===0) svg.append(svgEl('circle',{cx:x,cy:8,r:2,fill:'none',stroke:'currentColor'}));
      else if(fret<0){line(x-1.8,6.2,x+1.8,9.8);line(x+1.8,6.2,x-1.8,9.8);}
      else svg.append(svgEl('circle',{cx:x,cy:7.5+11*fret,r:3.15,fill:'currentColor'}));}
    for(let f=0;f<5;f++)line(8,13+11*f,45.5,13+11*f,f===0?2:1);
    return svg;
  }
  const modes=document.querySelectorAll('[data-mode][type=button]');
  const toggle=document.querySelector('#transpose');
  let key='G',mode='diagram';
  function render(){
    bars.dataset.mode=mode;bars.replaceChildren();
    names[key].forEach((chord,i)=>{
      const cell=document.createElement('div'),name=document.createElement('strong'),lyric=document.createElement('span');
      name.textContent=mode==='degree'?degrees[i]:chord;lyric.textContent=lyrics[i];
      cell.append(name);
      if(mode==='diagram'||mode==='first')cell.append(diagram(chord));
      if(mode!=='first')cell.append(lyric);bars.append(cell);
    });
    if(mode==='first'){const lyricRow=document.createElement('p');lyricRow.className='head-lyrics';lyricRow.textContent=lyrics.join('，');bars.append(lyricRow);}
    document.querySelector('#demo-key').textContent=key+' 调';
    const chosen=[...modes].find(btn=>btn.dataset.mode===mode);
    document.querySelector('#demo-status').textContent=(key==='G'?'原调 G':'已转到 A 调')+' · '+chosen.textContent;
    toggle.textContent=key==='G'?'转到 A 调':'回原调 G';
    toggle.setAttribute('aria-pressed',String(key==='A'));
    modes.forEach(btn=>btn.setAttribute('aria-pressed',String(btn.dataset.mode===mode)));
  }
  modes.forEach(btn=>btn.addEventListener('click',()=>{mode=btn.dataset.mode;render();}));
  toggle.addEventListener('click',()=>{key=key==='G'?'A':'G';render();});
  render();
})();
