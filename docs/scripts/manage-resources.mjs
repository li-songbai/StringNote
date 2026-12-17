import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";

export const BRANCH="score-resources-data";
const REPO="li-songbai/StringNote";
const PACK=/^https:\/\/github\.com\/li-songbai\/StringNote\/releases\/download\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.xianpu\.zip$/;
const ID=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const kindOrder=["vocal","fingerstyle","electric","pack"];
function requireThat(ok, reason){if(!ok)throw Error(reason);}
function clean(value,limit){
  const s=String(value??"").trim();
  requireThat(s.length<=limit&&!/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(s),"名称或说明过长，或含不支持的字符。");
  return s;
}
function checkedToken(token,kind){
  requireThat(/^XIANPU:\/\/gz\/[A-Za-z0-9_-]{12,48000}$/.test(token),"请从弦笺复制可见的 XIANPU://gz/ 口令。");
  let parsed;
  try{parsed=JSON.parse(gunzipSync(Buffer.from(token.slice(12),"base64url"),{maxOutputLength:8*1024*1024}).toString("utf8"));}
  catch{throw Error("口令无法解码，请重新从弦笺复制。");}
  const bars=Array.isArray(parsed?.TabSections)&&parsed.TabSections.some(t=>Array.isArray(t?.Bars)&&t.Bars.length>0);
  const lines=Array.isArray(parsed?.Lines)&&parsed.Lines.some(l=>typeof l?.Text==="string"&&l.Text.trim());
  requireThat(typeof parsed?.Title==="string"&&parsed.Title.trim()&&(kind==="vocal"?lines:bars),kind==="vocal"?"弹唱谱口令应包含谱面文字行。":"六线谱口令应包含六线谱小节。");
  return token;
}
export function applyChange(old, input){
  requireThat(old?.version===1&&Array.isArray(old.songs)&&old.songs.length<=120,"旧清单不符合格式，没有覆盖。");
  const id=clean(input.id,50);
  requireThat(ID.test(id),"曲目 ID 必须是小写英文字母、数字或短横线。");
  requireThat(["upsert","remove"].includes(input.operation),"操作无效。");
  const previous=old.songs.find(song=>song.id===id), others=old.songs.filter(song=>song.id!==id);
  if(input.operation==="remove"){
    requireThat(previous,"找不到要移除的曲目 ID。");
    return {...old,songs:others};
  }
  requireThat(input.confirm_public===true,"发布前请确认这些谱件和伴奏可以公开分享。");
  const title=clean(input.title,100)||previous?.title;
  requireThat(title,"新增曲目时须填写标题。");
  const description=clean(input.description,300)||previous?.description||"";
  const items=new Map((previous?.items??[]).map(item=>[item.kind,item]));
  for(const [kind, raw, label] of [
    ["vocal",input.vocal_code,"弹唱谱"],
    ["fingerstyle",input.fingerstyle_code,"指弹谱"],
    ["electric",input.electric_code,"电吉他谱"],
    ["pack",input.pack_url,"整合练琴包"],
  ]){
    const value=clean(raw,kind==="pack"?600:48012);
    if(!value)continue;
    if(value==="-"){items.delete(kind);continue;}
    if(kind==="pack"){
      requireThat(PACK.test(value),"ZIP 须是本仓库 GitHub Release 上的 .xianpu.zip 下载地址。");
      items.set(kind,{kind,title:label,note:"不解压，在弦笺中直接导入。",url:value});
    } else {
      items.set(kind,{kind,title:label,token:checkedToken(value,kind)});
    }
  }
  requireThat(items.size>0,"至少保留一个口令或练琴包；整首下架请用 remove。");
  const data={version:1,songs:[{id,title,description,items:kindOrder.flatMap(key=>items.has(key)?[items.get(key)]:[])},...others]};
  requireThat(data.songs.length<=120&&Buffer.byteLength(JSON.stringify(data))<=700000,"清单超过当前容量；请先下架不再使用的曲目。");
  return data;
}
export async function run(env=process.env, request=fetch){
  const event=JSON.parse(await readFile(env.GITHUB_EVENT_PATH,"utf8"));
  const owner=env.GITHUB_ACTOR?.toLowerCase()==="li-songbai"&&env.GITHUB_TRIGGERING_ACTOR?.toLowerCase()==="li-songbai";
  requireThat(env.GITHUB_REPOSITORY?.toLowerCase()===REPO.toLowerCase()&&env.GITHUB_REF==="refs/heads/main"&&owner,"只有仓库所有者可从 main 运行此表单。");
  requireThat(env.GH_TOKEN&&/^[a-f0-9]{40}$/i.test(env.GITHUB_SHA??""),"运行环境缺少仓库凭证或提交。");
  const base="https://api.github.com/repos/"+REPO;
  const headers={Authorization:"Bearer "+env.GH_TOKEN,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","Content-Type":"application/json"};
  const api=(path,options={})=>request(base+path,{...options,headers,signal:AbortSignal.timeout(12000)});
  const file="/contents/catalog.json";
  const before=await api(file+"?ref="+BRANCH);
  requireThat(before.ok||before.status===404,"无法读取线上清单，未尝试覆盖。");
  let current,sha;
  if(before.ok){
    const data=await before.json();
    requireThat(data.encoding==="base64"&&typeof data.sha==="string","线上清单格式不支持，未覆盖。");
    current=JSON.parse(Buffer.from(data.content,"base64").toString("utf8"));
    sha=data.sha;
  }else current=JSON.parse(await readFile("docs/resources-catalog.json","utf8"));
  const input={...event.inputs,confirm_public:event.inputs?.confirm_public===true||event.inputs?.confirm_public==="true"};
  const data=applyChange(current,input);
  if(input.operation==="upsert"&&input.pack_url?.trim()&&input.pack_url.trim()!=="-"){
    const check=await request(input.pack_url.trim(),{method:"HEAD",redirect:"follow",signal:AbortSignal.timeout(20000)});
    requireThat(check.ok&&Number(check.headers.get("content-length"))<=64*1024*1024,"ZIP 链接不能公开访问或超过 64 MiB。");
  }
  if(before.status===404){
    const ref=await api("/git/ref/heads/"+BRANCH);
    if(ref.status===404){
      const created=await api("/git/refs",{method:"POST",body:JSON.stringify({ref:"refs/heads/"+BRANCH,sha:env.GITHUB_SHA})});
      requireThat(created.ok,"内容分支未能初始化，未写入清单。");
    }else requireThat(ref.ok,"无法核对内容分支，未写入清单。");
  }
  const reply=await api(file,{method:"PUT",body:JSON.stringify({message:"Update website score catalog",branch:BRANCH,sha,content:Buffer.from(JSON.stringify(data,null,2)+"\n").toString("base64")})});
  requireThat(reply.ok,"写入清单失败（HTTP "+reply.status+"）。请检查权限或重新运行。");
  console.log("曲谱清单已保存。公开页面可能需要几分钟刷新缓存。");
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  run().catch(error=>{console.error(error.message);process.exitCode=1;});
}
