// Csak szimulált adatok. A fetch minden hívást helyben fog el.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../lib/router.js';
import { isReady } from '../lib/torbox.js';
import { matchesEpisode, pickFile } from '../lib/media.js';
import { cleanup } from '../lib/cleanup.js';
import { itemName } from '../lib/proof.js';
process.env.ADDON_TOKEN='local';
const pack='Demo_Show_Seven_Seasons_S01-S07_HUN_ENG_subs_HUN_ENG';
const file={id:0,name:'Show/S03/Show.S03E01.mkv',size:5000};
const hash='f'.repeat(40);
// A puszta ncore-321 név már nem bizonyíték, ezért a tétel aláírt nevet kap.
const item={id:12,name:itemName('321',hash),hash,progress:1,files:[file,{...file,id:1,name:'Show.S03E02.mkv'}],download_finished:true,download_present:true,created_at:'2020-01-01T00:00:00Z'};
let current,calls,control,link,hnr;
const response=(data,status=200)=>Response.json({success:status<400||status===404,data},{status,headers:{'retry-after':'44'}});
beforeEach(()=>{
  Object.assign(process.env,{ADDON_TOKEN:'local',NCORE_USERNAME:'test',NCORE_PASSWORD:'test',NCORE_URL:'https://test.invalid',TORBOX_API_KEY:'local',
    PLAY_WAIT_SECONDS:'0',BLOCKED_EPISODES:'',AUTO_DELETE:'off',KEEP_HOURS:'24',HNR_RESCUE:'0',HNR_RESCUE_MAX:'2',HNR_DELETE_UNLISTED:'0'});
  current={...item};calls=[];control=[];link='https://test.invalid/movie';hnr='';
  globalThis.fetch=async (url,opts={})=>{
    const u=new URL(url),op=u.pathname.split('/').pop();calls.push(op);
    if(op==='mylist') return response(u.searchParams.has('id')? current:[item]);
    if(op==='myitem'){
      assert.equal(u.searchParams.get('id'),'12');
      assert.equal(u.searchParams.get('bypass_cache'),'true');
      return current instanceof Response ? current : response(Array.isArray(current) ? current.shift() : current,current?200:404);
    }
    if(op==='requestdl')return response(link);
    if(op==='controltorrent'){control.push(JSON.parse(opts.body));return response(null)}
    if(op==='login.php')return opts.method==='POST'?new Response(null,{status:302,headers:{location:'index.php'}}):new Response('');
    if(op==='hitnrun.php')return new Response(hnr);
    if(op==='torrents.php'&&u.searchParams.get('jsons'))return Response.json({results:[{id:321,name:pack}],perpage:20});
    throw Error('Váratlan offline kérés '+op);
  };
});
async function call(route='play/321?s=3&e=1'){
  let result={};
  await handle({method:'GET',url:'/local/'+route,headers:{host:'test.invalid'}},{
    writeHead(status,headers){result={status,headers}},end(body){result.body=body}
  });
  return result;
}
test('A teljes sorozat az 1–7. évadokra érvényes',()=>{
  assert.equal(matchesEpisode(pack,3,1),true);
  assert.equal(matchesEpisode(pack,8,1),false);
});
test('NFO nem lejátszható',()=>assert.equal(pickFile([{id:0,name:'file.nfo'}],3,1),null));
test('Sample nem epizód',()=>assert.equal(pickFile([{id:0,name:'sample.mkv'}],3,1),null));
test('Egyetlen más sorszámú fájl sem helyettesíti a hiányzó részt',()=>assert.equal(pickFile([{id:0,name:'Show/S03/02.mkv'}],3,1),null));
test('0 bájtos videó kizárása',()=>assert.equal(pickFile([{...file,size:0}],3,1),null));
test('A nulla fájlazonosító használható',()=>assert.equal(pickFile([file],3,1).id,0));
test('A befejezett, de még nem elérhető fájlból nem lesz link',async()=>{
  current.download_present=false;
  const r=await call();
  assert.equal(calls.includes('requestdl'),false);assert.equal(r.status,503);
});
test('A befejezetlen állapot sem kész',()=>assert.equal(isReady({...item,download_finished:false}),false));
test('CheckingResumeData normál várakozás, külön visszajelzéssel',async()=>{
  current={...item,files:null,progress:0,download_finished:false,download_present:false,download_state:'checkingResumeData',seeds:0,peers:0};
  const r=await call();assert.equal(r.status,503);assert.match(r.body,/ellenőrzés/);assert.doesNotMatch(r.body,/seeds/);assert.equal(control.length,0);
});
test('Stalled állapot és peer-adatok',async()=>{
  current={...item,files:null,progress:0,download_finished:false,download_present:false,download_state:'stalled (no seeds)',seeds:0,peers:1};
  const r=await call();assert.match(r.body,/Elakadt.*seeds 0.*peers 1/);assert.equal(control.length,0);
});
test('Sikertelen torrentből nem készül link',async()=>{
  current.download_state='failed (uploading)';assert.equal((await call()).status,409);assert.ok(!calls.includes('requestdl'));
});
test('Kéréskorlátnál a Retry-After értéke megmarad',async()=>{
  current=response(null,429);const r=await call();assert.equal(r.status,503);assert.equal(r.headers['retry-after'],'44');
});
test('Nem érkezik átirányítás, ha nincs letöltési URL',async()=>{
  link=null;assert.equal((await call()).status,502);
});
test('Kizárás hash alapján csak az érintett epizódra',async()=>{
  process.env.BLOCKED_EPISODES=hash+':3:1';
  assert.equal((await call()).status,409);assert.ok(!calls.includes('requestdl'));
  assert.equal((await call('play/321?s=3&e=2')).status,302);
});
test('A kizárt nCore-azonosító már a találatoknál kiesik',async()=>{
  process.env.BLOCKED_EPISODES='ncore-321:3:1';
  const r=await call('stream/series/tt12345:3:1.json');
  assert.deepEqual(JSON.parse(r.body).streams,[]);
});
test('Ismeretlen takarítási mód esetén nincs törlés',async()=>{
  process.env.AUTO_DELETE='hnrr';await cleanup({force:true}).catch(()=>{});assert.equal(control.length,0);
});
test('Hibás megőrzési idővel nincs törlés',async()=>{
  process.env.AUTO_DELETE='always';process.env.KEEP_HOURS='x';await cleanup({force:true}).catch(()=>{});assert.equal(control.length,0);
});
test('Üres HnR-válasz nem ad törlési engedélyt',async()=>{
  process.env.AUTO_DELETE='hnr';process.env.HNR_DELETE_UNLISTED='1';
  await cleanup({force:true});assert.equal(control.length,0);
});
test('A lezárt, átmenetileg hiányzó fájlt az új lekérés után játssza le',async()=>{
  current=[{...item,download_present:false},item];
  process.env.PLAY_WAIT_SECONDS='8';
  const r=await call();
  assert.equal(r.status,302);
  assert.deepEqual(calls,['mylist','myitem','myitem','requestdl']);
});
test('404 és null adat után egyszer még ellenőriz, nem töröl vagy hoz létre',async()=>{
  process.env.PLAY_WAIT_SECONDS='8';current=null;
  const r=await call();
  assert.equal(r.status,404);
  assert.deepEqual(calls,['mylist','myitem','myitem']);
});
