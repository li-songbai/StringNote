(() => {
  "use strict";
  const target=document.querySelector("#resource-catalog");
  if(!target)return;
  const remote="https://raw.githubusercontent.com/li-songbai/StringNote/score-resources-data/catalog.json";
  const local="/StringNote/";
  const text=(tag,value,cls)=>{const el=document.createElement(tag);el.textContent=value;if(cls)el.className=cls;return el;};
  const typeNames={vocal:"弹唱谱",fingerstyle:"指弹谱",electric:"电吉他谱",pack:"整合练琴包"};
  const tokenPattern=/^XIANPU:\/\/gz\/[A-Za-z0-9_-]{12,48000}$/;
  const localToken=/^\.\/samples\/[a-z0-9-]+-share\.txt$/;
  const localPack=/^\.\/samples\/[a-z0-9-]+\.xianpu\.zip$/;
  const publicPack=/^https:\/\/github\.com\/li-songbai\/StringNote\/releases\/download\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.xianpu\.zip$/;
  const safeString=(s,min,max)=>typeof s==="string"&&s.length>=min&&s.length<=max;
  function valid(data){
    return data?.version===1&&Array.isArray(data.songs)&&data.songs.length<=120&&
      data.songs.every(song=>/^[a-z0-9-]{1,50}$/.test(song?.id??"")&&safeString(song.title,1,100)&&safeString(song.description??"",0,300)&&validMeta(song)&&
        Array.isArray(song.items)&&song.items.length>0&&song.items.length<=4&&song.items.every(item=>
          Object.hasOwn(typeNames,item?.kind)&&safeString(item.title,1,120)&&safeString(item.note??"",0,300)&&
          (item.kind==="pack"?(localPack.test(item.url)||publicPack.test(item.url)):(tokenPattern.test(item.token)||localToken.test(item.tokenPath)))));
  }
  function itemCard(item,songTitle){
    const card=text("article","","catalog-item");
    const header=text("div","","platform-title");
    header.append(text("h3",item.title),text("span",item.kind==="pack"?"ZIP":(item.title.includes(typeNames[item.kind])?"口令":typeNames[item.kind]),"badge"));
    card.append(header);
    if(item.note)card.append(text("p",item.note));
    const actions=text("div","","actions");
    if(item.kind==="pack"){
      const link=text("a","下载练琴包","button primary");
      link.href=item.url;
      if(localPack.test(item.url))link.download="";
      actions.append(link);card.append(actions);return card;
    }
    card.dataset.tokenCard="";
    const btn=text("button","复制两行隐形口令","button primary");btn.type="button";
    btn.dataset.stealthCaption=songTitle+" · "+item.title;
    btn.setAttribute("aria-label",item.title+"：复制两行隐形口令");
    if(item.token)btn.dataset.tokenInline=item.token;
    if(item.tokenPath)btn.dataset.copyToken=item.tokenPath;
    actions.append(btn);card.append(actions);
    const status=text("p","","sample-status");status.setAttribute("role","status");status.dataset.tokenStatus="";
    const manual=text("details","","sample-manual");manual.dataset.tokenManual="";
    manual.append(text("summary","查看纯文本口令"));
    const field=text("textarea","");field.readOnly=true;field.rows=3;field.spellcheck=false;field.dataset.tokenField="";
    field.setAttribute("aria-label",item.title+"口令");
    if(item.token)manual.addEventListener("toggle",()=>{if(manual.open&&!field.value)field.value=item.token;});
    else {
      field.hidden=true;
      const link=text("a","打开纯文本口令");link.href=item.tokenPath;
      const p=text("p","");p.append(link);manual.append(p);
    }
    manual.append(field);card.append(status,manual);return card;
  }

  const search=document.querySelector("#catalog-search");
  const filters=document.querySelector("#catalog-filters");
  const count=document.querySelector("#catalog-count");
  const controls=document.querySelector("#catalog-controls");
  const clear=document.querySelector("#catalog-clear");
  const normalize=value=>value.normalize("NFKC").toLowerCase().trim();
  const validMeta=song=>(song.artist==null||safeString(song.artist,0,120))&&
    (song.aliases==null||(Array.isArray(song.aliases)&&song.aliases.length<=12&&song.aliases.every(alias=>safeString(alias,1,80))));
  function render(data){
    let kind="";
    const buttons=new Map();
    const available=new Set(data.songs.flatMap(song=>song.items.map(item=>item.kind)));
    function select(next){
      kind=next;
      for(const [key,button] of buttons)button.setAttribute("aria-pressed",String(key===kind));
    }
    for(const [key,label] of [["","全部"],...Object.entries(typeNames)]){
      if(key&&!available.has(key))continue;
      const button=text("button",label,"catalog-filter");
      button.type="button";button.addEventListener("click",()=>{select(key);paint();});
      buttons.set(key,button);filters.append(button);
    }
    filters.hidden=available.size<2;
    controls.hidden=data.songs.length===0;
    select("");
    function paint(){
      const words=normalize(search.value).split(/\s+/).filter(Boolean);
      clear.hidden=search.value.length===0;
      const f=document.createDocumentFragment();
      let matches=0;
      for(const song of data.songs){
        const eligible=song.items.filter(item=>!kind||item.kind===kind);
        if(!eligible.length)continue;
        const haystack=normalize([song.title,song.artist,...(song.aliases??[]),...eligible.map(item=>item.title)].filter(Boolean).join(" "));
        if(!words.every(word=>haystack.includes(word)))continue;
        const section=text("section","","catalog-song");
        section.id="score-"+song.id;
        const heading=text("h2",song.title);heading.id="title-"+song.id;
        section.setAttribute("aria-labelledby",heading.id);
        section.append(heading);
        if(song.id==="wo-bu-nan-guo") {
          const alias=text("span","","catalog-anchor");alias.id="song-examples";section.prepend(alias);
        }
        if(song.artist)section.append(text("p",song.artist,"catalog-artist"));
        if(song.description)section.append(text("p",song.description,"catalog-description"));
        const list=text("div","","catalog-items");list.append(...eligible.map(item=>itemCard(item,song.title)));
        section.append(list);f.append(section);matches++;
      }
      if(!matches)f.append(text("p",data.songs.length?"没有找到符合条件的曲谱。试试其他关键词或切回「全部」。":"暂无曲谱资源。可到快速上手查看《我不难过》的导入步骤。","catalog-empty"));
      count.textContent=data.songs.length?matches+" 首曲谱":"";
      target.classList.add("catalog-grid");target.replaceChildren(f);
      document.dispatchEvent(new Event("stringnote:resources-ready"));
    }
    function followAnchor(){
      const id=location.hash.slice(1);
      if(id!=="song-examples"&&!/^score-[a-z0-9-]+$/.test(id))return;
      const requested=id==="song-examples"?"wo-bu-nan-guo":id.slice(6);
      if(!data.songs.some(song=>song.id===requested))return;
      if(!document.getElementById(id)){search.value="";select("");paint();}
      document.getElementById(id)?.scrollIntoView();
    }
    search.addEventListener("input",paint);
    clear.addEventListener("click",()=>{search.value="";paint();search.focus();});
    window.addEventListener("hashchange",followAnchor);
    paint();followAnchor();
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
