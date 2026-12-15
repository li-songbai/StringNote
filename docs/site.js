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
})();
