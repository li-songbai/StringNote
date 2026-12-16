import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyChange, run, BRANCH } from "./manage-resources.mjs";

const initial=JSON.parse(await readFile("docs/resources-catalog.json","utf8"));
const vocal=(await readFile("docs/samples/wo-bu-nan-guo-stefanie-sun-share.txt","utf8")).trim();
const electric=(await readFile("docs/samples/wo-bu-nan-guo-li-ronghao-share.txt","utf8")).trim();
const input={id:"new-score",operation:"upsert",title:"新练习曲",description:"独立更新",confirm_public:true,vocal_code:vocal,electric_code:electric};
const pack="https://github.com/li-songbai/StringNote/releases/download/sample-files/new-score.xianpu.zip";
test("adds a song with valid production tokens and leaves seed unchanged",()=>{
  const next=applyChange(initial,{...input,pack_url:pack});
  assert.deepEqual(next.songs[0].items.map(x=>x.kind),["vocal","electric","pack"]);
  assert.equal(next.songs[1].id,"wo-bu-nan-guo");
  assert.equal(initial.songs.length,1);
});
test("recognizes a separate fingerstyle card and requires tablature",()=>{
  const next=applyChange(initial,{...input,vocal_code:"",electric_code:"",fingerstyle_code:electric});
  assert.deepEqual(next.songs[0].items.map(x=>[x.kind,x.title]),[["fingerstyle","指弹谱"]]);
  assert.throws(()=>applyChange(initial,{...input,fingerstyle_code:vocal}),/六线谱/);
});
test("updates by ID and preserves blank fields; explicit dash removes one format",()=>{
  const next=applyChange(initial,input);
  const changed=applyChange(next,{...input,title:"新标题",vocal_code:"",electric_code:"-"});
  assert.equal(changed.songs.length,2);
  assert.equal(changed.songs[0].title,"新标题");
  assert.deepEqual(changed.songs[0].items.map(x=>x.kind),["vocal"]);
  assert.equal(changed.songs[0].items[0].token,vocal);
});
test("remove unlists rather than rewriting existing assets",()=>{
  assert.equal(applyChange(initial,{id:"wo-bu-nan-guo",operation:"remove"}).songs.length,0);
  assert.throws(()=>applyChange(initial,{id:"missing",operation:"remove"}),/找不到/);
});
test("refuses unsafe locations, invalid archive tokens and unconfirmed public content",()=>{
  for(const bad of ["javascript:alert(1)","https://evil.test/files/a.xianpu.zip","https://github.com/li-songbai/StringNote/releases/download/sample-files/a.exe"]){
    assert.throws(()=>applyChange(initial,{...input,pack_url:bad}),/本仓库/);
  }
  assert.throws(()=>applyChange(initial,{...input,confirm_public:false}),/可以公开/);
  assert.throws(()=>applyChange(initial,{...input,vocal_code:"XIANPU://gz/aaaaabbbbbcccccccc"}),/无法解码/);
  assert.throws(()=>applyChange(initial,{...input,id:"../main"}),/ID/);
});
const fixture=join(await mkdtemp(join(tmpdir(),"stringnote-scores-")),"event.json");
await writeFile(fixture,JSON.stringify({inputs:{...input,confirm_public:"true"}}));
const env={GITHUB_EVENT_PATH:fixture,GITHUB_ACTOR:"li-songbai",GITHUB_TRIGGERING_ACTOR:"li-songbai",GITHUB_REPOSITORY:"li-songbai/StringNote",GITHUB_REF:"refs/heads/main",GITHUB_SHA:"abcdef1234".repeat(4),GH_TOKEN:"local-test-not-a-token"};
test("rejects different account or ref before any API access",async()=>{
  for(const overrides of [{GITHUB_ACTOR:"other"},{GITHUB_TRIGGERING_ACTOR:"other"},{GITHUB_REF:"refs/heads/untrusted"}]){
    await assert.rejects(run({...env,...overrides},()=>assert.fail("network must not run")),/只有仓库所有者/);
  }
});
test("bootstrap only writes separate data branch and catalog.json",async()=>{
  const calls=[];
  await run(env,async(url,options)=>{
    calls.push([url,options]);
    const method=options.method??"GET";
    return new Response(null,{status:method==="PUT" ? 201 : method==="POST"?201:404});
  });
  assert.equal(calls.length,4);
  assert(calls[0][0].endsWith("/contents/catalog.json?ref="+BRANCH));
  assert.deepEqual(JSON.parse(calls[2][1].body),{ref:"refs/heads/"+BRANCH,sha:env.GITHUB_SHA});
  const last=JSON.parse(calls[3][1].body);
  assert.equal(last.branch,BRANCH);
  assert.equal(JSON.parse(Buffer.from(last.content,"base64")).songs[0].id,"new-score");
});
test("existing catalog updates with optimistic file SHA, not an overwrite on API failure",async()=>{
  const item={sha:"old-file",encoding:"base64",content:Buffer.from(JSON.stringify(initial)).toString("base64")};
  const calls=[];
  await run(env,async(url,o)=>{calls.push([url,o]); return o.method?new Response(null,{status:200}):Response.json(item);});
  assert.equal(calls.length,2);
  assert.equal(JSON.parse(calls[1][1].body).sha,"old-file");
  let total=0;
  await assert.rejects(run(env,async()=>{total++;return new Response(null,{status:403});}),/无法读取/);
  assert.equal(total,1);
});
