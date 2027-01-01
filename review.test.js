// Offline kiegészítő próbák a v1.1.0 változathoz. Csak szimulált válaszok.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handle } from '../lib/router.js';
import { _reset as resetLibrary } from '../lib/library.js';
import { _reset as resetNcore } from '../lib/ncore.js';
import { pickFile } from '../lib/media.js';
import { myList } from '../lib/torbox.js';
import { cleanup } from '../lib/cleanup.js';
const original = globalThis.fetch;
const info = 'd6:lengthi1e4:name3:321e';
const hash = createHash('sha1').update(info).digest('hex');
const good = {id: 12, name:'ncore-321', hash, size:9000, download_present:true, download_finished:true, progress:1,
  files:[{id:0,name:'Show/S03/Show.S03E01.mkv',size:9000}], created_at:'2020-01-01T00:00:00Z'};
const mock = data=>Response.json({success:true,data});
let items, calls, fresh;
beforeEach(()=>{
  resetNcore();resetLibrary();
  Object.assign(process.env,{NCORE_USERNAME:'user',NCORE_PASSWORD:'test',NCORE_PASSKEY:'FAKEKEY',NCORE_URL:'https://test.invalid',
    TORBOX_API_KEY:'fake',ADDON_TOKEN:'localtestplaceholder',AUTO_DELETE:'off',HNR_RESCUE:'0',HNR_RESCUE_MAX:'2',HNR_DELETE_UNLISTED:'0',
    PLAY_WAIT_SECONDS:'0',KEEP_HOURS:'24',BLOCKED_EPISODES:''});
  items=[structuredClone(good)];calls=[];fresh=null;
  globalThis.fetch=async (url,opts={})=>{
    const u=new URL(url);
    const op=u.searchParams.get('action')||u.pathname.split('/').pop();
    calls.push(op);
    if(op==='mylist')return mock(items);
    if(op==='myitem')return mock(fresh||items.find(t=>t?.id===Number(u.searchParams.get('id'))));
    if(op==='requestdl')return mock('https://cdn.invalid/file');
    if(op==='controltorrent')return mock(null);
    if(op==='createtorrent')return mock({torrent_id:77});
    if(op==='login.php')return opts.method==='POST'?new Response(null,{status:302,headers:{location:'index.php'}}):new Response('');
    if(op==='download')return new Response('d4:info'+info+'e');
    if(op==='torrents.php')return Response.json({results:[{torrent_id:321,release_name:'Show_S01-S07_HUN',size:9000}],perpage:20});
    throw Error('Váratlan helyi teszthívás: '+op);
  };
});
afterEach(()=>{globalThis.fetch=original});
async function call(path){
  const out={};
  await handle({method:'GET',url:'/localtestplaceholder'+path,headers:{host:'test.invalid'}},
    {writeHead(s){out.status=s},end(body){out.body=body}});
  return out;
}
test('A1 – Kézi névcímke nem elég az eltérő hash-ű tétel igazolásához',async()=>{
  items[0].hash='b'.repeat(40);
  process.env.BLOCKED_EPISODES=hash+':3:1';
  const r=await call('/play/321?s=3&e=1');
  assert.equal(calls.includes('requestdl'),false,'Idegen tételhez kér linket, HTTP '+r.status);
  assert.equal(calls.includes('createtorrent'),false);
});
test('A2 – Egyetlen név- és méretegyezés ne rejtsen el egy másik kiadást',async()=>{
  items[0].name='Show_S01-S07_HUN';items[0].hash='b'.repeat(40);
  process.env.BLOCKED_EPISODES=items[0].hash+':3:1';
  const r=JSON.parse((await call('/stream/series/tt1:3:1.json')).body);
  assert.equal(r.streams.length,1);assert.doesNotMatch(r.streams[0].name,/⚡/);
});
test('A3 – Sorozat mappába rendezett 01.mkv nevű kizárt részét ne válassza automatikusan',async()=>{
  process.env.BLOCKED_EPISODES=hash+':3:1';
  items[0].files=[{id:0,name:'Show/S03/01.mkv',size:5000},{id:1,name:'Show/S03/02.mkv',size:4000}];
  const r=await call('/play/321');
  assert.equal(calls.includes('requestdl'),false,'A hiányzó részsorszám mellett rossz fájlt választ, HTTP '+r.status);
  assert.equal(calls.includes('createtorrent'),false);
});
test('A4 – Epizód nélkül ismerten sorozathoz tartozó kizárt forrás se okozzon hozzáadást',async()=>{
  items=[];process.env.BLOCKED_EPISODES='ncore-321:3:1';
  await call('/play/321');
  assert.equal(calls.includes('createtorrent'),false);
});
test('B1 – A III. évad 1. részét ne helyettesítse Show.02.mkv',()=>{
  assert.equal(pickFile([{id:0,name:'Show/S03/Show.02.mkv',size:100}],3,1),null);
});
test('B2 – Több évad azonos fájlneveiből a helyes részt válassza',()=>{
  const files=[{id:0,name:'Show/S02/01.mkv',size:100},{id:1,name:'Show/S03/01.mkv',size:99}];
  assert.equal(pickFile(files,3,1)?.id,1);
});
test('C1 – Hibás elemsor mellett a lista hiányos',async()=>{
  items.push(null);
  assert.equal((await myList()).complete,false);
});
test('C2 – Kétszer megkapott azonos ID mellett a lista teljessége nem garantált',async()=>{
  items.push({...items[0]});
  assert.equal((await myList()).complete,false);
});
test('C3 – Hibás elemsor mellett nincs automatikus törlési kérés',async()=>{
  process.env.AUTO_DELETE='always'; items.push({name:'ID nélkül'});
  await cleanup();assert.equal(calls.includes('controltorrent'),false);
});
test('C4 – Csupa szóköz nem jelenthet nullaórás megőrzést',async()=>{
  process.env.AUTO_DELETE='always';process.env.KEEP_HOURS='   ';items[0].created_at=new Date(Date.now()-60000).toISOString();
  await cleanup().catch(()=>{});assert.equal(calls.includes('controltorrent'),false);
});
test('C5 – A friss ellenőrzéskor fiatalabb tételt meg kell tartani',async()=>{
  process.env.AUTO_DELETE='always';fresh={...items[0],created_at:new Date().toISOString()};
  await cleanup();assert.equal(calls.includes('controltorrent'),false);
});
test('D1 – A képernyőképen látható kezdeti ellenőrzés csak olvasó diagnózist kap',async()=>{
  items[0]={...items[0],download_state:'checkingResumeData',progress:0,seeds:0,peers:0,files:null,download_finished:false,download_present:false,created_at:new Date(Date.now()-120000).toISOString()};
  const row=JSON.parse((await call('/status?format=json')).body).items[0];
  assert.equal(row.phase,'checking');assert.deepEqual(calls,['mylist']);
});
