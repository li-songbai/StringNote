(() => {
  "use strict";
  const target=document.querySelector("#resource-catalog");
  if(!target)return;
  const remote="https://raw.githubusercontent.com/li-songbai/StringNote/score-resources-data/catalog.json";
  const local="/StringNote/";
  const text=(tag,value,cls)=>{const el=document.createElement(tag);el.textContent=value;if(cls)el.className=cls;return el;};
  const typeNames={vocal:"弹唱谱",electric:"电吉他谱",pack:"整合练琴包"};
  const tokenPattern=/^XIANPU:\/\/gz\/[A-Za-z0-9_-]{12,48000}$/;
  const localToken=/^\.\/samples\/[a-z0-9-]+-share\.txt$/;
  const localPack=/^\.\/samples\/[a-z0-9-]+\.xianpu\.zip$/;
  const publicPack=/^https:\/\/github\.com\/li-songbai\/StringNote\/releases\/download\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.xianpu\.zip$/;
  const safeString=(s,min,max)=>typeof s==="string"&&s.length>=min&&s.length<=max;
  function valid(data){
    return data?.version===1&&Array.isArray(data.songs)&&data.songs.length<=120&&
      data.songs.every(song=>/^[a-z0-9-]{1,50}$/.test(song?.id??"")&&safeString(song.title,1,100)&&safeString(song.description??"",0,300)&&
        Array.isArray(song.items)&&song.items.length>0&&song.items.length<=3&&song.items.every(item=>
          Object.hasOwn(typeNames,item?.kind)&&safeString(item.title,1,120)&&safeString(item.note??"",0,300)&&
          (item.kind==="pack"?(localPack.test(item.url)||publicPack.test(item.url)):(tokenPattern.test(item.token)||localToken.test(item.tokenPath)))));
  }
  function itemCard(item){
    const card=text("article","","platform-card token-card");
    const header=text("div","","platform-title");
    header.append(text("h3",item.title),text("span",item.kind==="pack"?"ZIP":"口令","badge"));
    card.append(header);
    if(item.note)card.append(text("p",item.note));
    const actions=text("div","","actions");
    if(item.kind==="pack"){
      const link=text("a","下载练琴包 ↓","button primary");
      link.href=item.url;
      if(localPack.test(item.url))link.download="";
      actions.append(link);card.append(actions);return card;
    }
    card.dataset.tokenCard="";
    const btn=text("button","复制"+typeNames[item.kind]+"口令","button primary");btn.type="button";
    if(item.token)btn.dataset.tokenInline=item.token;
    if(item.tokenPath)btn.dataset.copyToken=item.tokenPath;
    actions.append(btn);card.append(actions);
    const status=text("p","","sample-status");status.setAttribute("role","status");status.dataset.tokenStatus="";
    const manual=text("details","","sample-manual");manual.dataset.tokenManual="";
    manual.append(text("summary","查看纯文本口令"));
    const field=text("textarea","");field.readOnly=true;field.rows=3;field.spellcheck=false;field.dataset.tokenField="";
    field.setAttribute("aria-label",item.title+"口令");
    if(item.token)field.value=item.token;
    else {
      field.hidden=true;
      const link=text("a","打开纯文本口令");link.href=item.tokenPath;
      const p=text("p","");p.append(link);manual.append(p);
    }
    manual.append(field);card.append(status,manual);return card;
  }
  function render(data){
    const f=document.createDocumentFragment();
    if(data.songs.length===0) f.append(text("p","暂无曲谱资源。先到快速上手试试原创练习谱。","micro"));
    for(const song of data.songs){
      const section=text("section","","song-examples");
      section.id=song.id==="wo-bu-nan-guo"?"song-examples":"score-"+song.id;
      section.append(text("h2",song.title));
      if(song.description)section.append(text("p",song.description));
      const grid=text("div","","song-grid");grid.append(...song.items.map(itemCard));section.append(grid);f.append(section);
    }
    target.replaceChildren(f);
    document.dispatchEvent(new Event("stringnote:resources-ready"));
    if(/^#score-[a-z0-9-]+$/.test(location.hash))document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }
  const path=target.dataset.catalog;
  // Only the data branch is read from GitHub. No login or secret is used here.
  const requested=location.pathname.startsWith(local)?remote:null;
  const read=async (url)=>{
    const response=await fetch(url,{cache:"no-cache",signal:AbortSignal.timeout(3500)});
    if(!response.ok)throw Error("Catalog not available");
    const payload=await response.text();
    if(payload.length>2000000)throw Error("Catalog exceeds site limit");
    const data=JSON.parse(payload);
    if(!valid(data))throw Error("Catalog schema mismatch");
    return data;
  };
  (async()=>{
    try{
      if(!requested)throw Error("Offline preview");
      render(await read(requested));
    } catch {
      try {render(await read(path));} catch {/* Keep the static fallback. */}
    }
  })();
})();
