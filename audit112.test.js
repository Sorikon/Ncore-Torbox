// Önálló próbák a v1.1.2 tesztkörnyezetével. Kizárólag helyi szimuláció.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handle } from '../lib/router.js';
import { myList, queuedHashes } from '../lib/torbox.js';
import { timestamp, _resetObservations } from '../lib/status.js';
import { parseHitAndRun, durationOf, _reset as resetNcore } from '../lib/ncore.js';
import { _reset as resetLibrary } from '../lib/library.js';
import { _resetPlayed } from '../lib/cleanup.js';
import { itemName } from '../lib/proof.js';
import { clock } from '../lib/net.js';
import { selectFile, episodesIn, matchesEpisode, parseEpisodeInfo } from '../lib/media.js';

const TOKEN = 'proba-token-0123456789', CRON = 'proba-cron-titok', KEY = 'aabbccddeeff00112233445566778899';
const info = id => `d6:lengthi1e4:name${String(id).length}:${id}e`;
const hashFor = id => createHash('sha1').update(info(id)).digest('hex');
const HOUR = 3600e3, T0 = Date.parse('2027-01-01T12:00:00Z');
const at = hoursAgo => new Date(clock.now() - hoursAgo * HOUR).toISOString();
const S03 = [1, 2].map(n => ({ id: n - 1, name: `Show/S03/Show.S03E0${n}.mkv`, size: 5000 }));
const ready = (id, over = {}) => ({ id: id + 5000, name: itemName(id, hashFor(id)), hash: hashFor(id), size: 9000, progress: 1, files: S03,
  download_finished: true, download_present: true, download_state: 'cached', created_at: at(100), ...over });
const waiting = (id, state, over = {}) => ready(id, { files: null, progress: 0, download_finished: false, download_present: false, download_state: state, ...over });
const result = (id, over = {}) => ({ torrent_id: id, release_name: `Show.S03.${id}`, category: 'hdser_hun', size: 9000, seeders: 50, ...over });
const ok = (data, status = 200, headers = {}, extra = {}) => Response.json({ success: status < 400, data, ...extra }, { status, headers });

let w, logs, realConsole, realClock;
const count = (...ops) => w.calls.filter(c => ops.includes(c)).length;
const WRITES = ['createtorrent', 'controltorrent'];

beforeEach(() => {
  for (const k of Object.keys(process.env)) if (/^(NCORE_|TORBOX_|HNR_|KEEP_|AUTO_|MAX_RES|PLAY_|BLOCKED|CLEANUP_|STALL_|VERCEL)/.test(k)) delete process.env[k];
  Object.assign(process.env, { ADDON_TOKEN: TOKEN, CRON_SECRET: CRON, NCORE_USERNAME: 'probanev', NCORE_PASSWORD: 'probajelszo', TORBOX_API_KEY: 'probakulcs-1',
    NCORE_URL: 'https://tracker.invalid', NCORE_PASSKEY: KEY, PLAY_WAIT_SECONDS: '0' });
  realClock = { ...clock };
  let now = T0;
  clock.now = () => now;
  clock.sleep = async ms => { w.slept += ms; now += ms; await new Promise(setImmediate); };
  resetLibrary(); resetNcore(); _resetObservations(); _resetPlayed();
  w = { calls: [], items: [], results: [], queued: [], hnr: '', slept: 0, added: [], link: 'https://cdn.invalid/f.mkv?sig=alairt', advance: ms => { now += ms; } };
  logs = []; realConsole = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(realConsole)) console[k] = (...a) => logs.push(a.map(String).join(' '));
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url), q = u.searchParams;
    assert.ok(['tracker.invalid', 'api.torbox.app'].includes(u.hostname), 'nem szimulált hívás');
    const op = u.pathname === '/torrents.php' ? (q.get('action') || 'search') : u.pathname.split('/').pop();
    w.calls.push(op);
    const custom = await w.on?.(op, q, opts);
    if (custom) return custom;
    if (op === 'login.php') return opts.method === 'POST' ? new Response(null, { status: 302, headers: { location: 'index.php' } }) : new Response('');
    if (op === 'search') return Response.json({ results: w.results, perpage: 50 });
    if (op === 'download') { assert.equal(q.get('key'), KEY); return new Response(`d4:info${info(q.get('id'))}e`); }
    if (op === 'hitnrun.php') return new Response(w.hnr);
    if (op === 'mylist') return ok(w.items.slice(+q.get('offset'), +q.get('offset') + +q.get('limit')));
    if (op === 'getqueued') return ok(w.queued);
    if (op === 'myitem') { const t = w.fresh !== undefined ? w.fresh : w.items.find(x => String(x?.id) === q.get('id')); return ok(t ?? null, t ? 200 : 404); }
    if (op === 'requestdl') { w.picked = [Number(q.get('torrent_id')), Number(q.get('file_id'))]; return ok(w.link); }
    if (op === 'createtorrent') {
      const name = opts.body.get('name'), id = Number(name.match(/^ncore-(\d+)/)[1]);
      w.added.push([name, opts.body.get('seed')]); w.items.push(ready(id, { created_at: at(0) })); return ok({ torrent_id: id + 5000, hash: hashFor(id) });
    }
    if (op === 'controltorrent') { const b = JSON.parse(opts.body); assert.equal(b.operation, 'delete'); w.items = w.items.filter(t => t.id !== b.torrent_id); return ok(null); }
    throw new Error('Váratlan kérés: ' + op);
  };
});
afterEach(() => { Object.assign(console, realConsole); Object.assign(clock, realClock); });

async function call(path, { method = 'GET', headers = {}, root = '/' + TOKEN, vercel = false } = {}) {
  const out = {}, [p, q] = (root + path).split('?');
  await handle({ method, url: vercel ? `/api/index?__path=${p}${q ? '&' + q : ''}` : root + path, headers: { host: 'x.invalid', ...headers } },
    { writeHead(s, h) { out.status = s; out.headers = h; }, end(b) { out.body = b; } });
  return out;
}
const play = (id, s = 3, e = 1, more = '') => call(`/play/${id}?i=tt1&s=${s}&e=${e}${more}`);
const streams = async (ep = '3:1', type = 'series') => JSON.parse((await call(`/stream/${type}/tt1${ep ? ':' + ep : ''}.json`)).body).streams;
const idOf = s => Number(s.url.match(/play\/(\d+)/)[1]);
const bearer = { authorization: `Bearer ${CRON}` };
const live = async () => JSON.parse((await call('/cleanup', { method: 'POST', headers: bearer })).body);
const preview = async () => JSON.parse((await call('/cleanup')).body);
const hnrRow = (id, left) => `<div class="hnr_all"><div class="hnr_tname"><a href="torrents.php?action=details&amp;id=${id}">x</a></div><div class="hnr_ttimespent">${left}</div></div>`;
const hnrPage = (...rows) => `<html><body>${rows.join('\n')}</body></html>\n`;

// Egy fájllista a listában és a lejátszásban. Visszaad: a lista sora, a lejátszás állapota és a kiadott műveletek.
async function both(files, s, e, { name = 'Show.S03', more = '' } = {}) {
  resetLibrary(); w.calls = []; w.picked = null;
  w.results = [result(1, { release_name: name })];
  w.items = [ready(1, { files: files.map((f, id) => (typeof f === 'string' ? { id, name: f, size: 9e8 - id } : f)) })];
  const rows = await streams(`${s}:${e}`);
  const row = rows[0], url = row && new URL(row.url);
  const r = url ? await call('/play/1' + url.search + more) : await play(1, s, e);
  return { rows, bolt: rows.some(x => /⚡/.test(x.name)), binge: rows.some(x => x.behaviorHints.bingeGroup), title: row?.title ?? '', status: r.status, body: r.body,
    file: r.status === 302 ? w.picked[1] : null, links: count('requestdl'), writes: count(...WRITES) };
}
const refused = (r, why, label) => {
  assert.deepEqual([r.bolt, r.binge, r.status === 302, r.links, r.writes], [false, false, false, 0, 0], label);
  assert.match(r.title, why, label + ' (lista)'); assert.match(r.body, why, label + ' (lejátszás)');
};
const plays = (r, id, label) => assert.deepEqual([r.bolt, r.status, r.file, r.links, r.writes], [true, 302, id, 1, 0], label);

const pack = 'Demo_Show_Seven_Seasons_S01-S07_HUN_ENG_subs_HUN_ENG';
const sdr = 'Demo.Show.Season.Three.S03.1080p.BluRay.x264.Eng.Hun-SDR';
const exampleHash = '0123456789abcdef0123456789abcdef01234567';
const stop = r => assert.deepEqual([r.bolt,r.binge,r.status===302,r.links,r.writes],[false,false,false,0,0]);

test('E1 – Az SDR-próba csak a megadott kiadás első részét érinti',async()=>{
  process.env.BLOCKED_EPISODES=exampleHash+':3:1';
  const files=[1,2].map(n=>({id:n-1,name:sdr.replace('S03','S03E0'+n)+'.mkv',size:900000000}));
  w.results=[result(1,{release_name:sdr}),result(2,{release_name:sdr})];
  w.items=[ready(1,{files, hash:exampleHash,name:itemName(1,exampleHash)}),ready(2,{files})];
  const rows=await streams(); assert.deepEqual(rows.map(idOf),[2]);
  assert.notEqual((await play(1)).status,302); assert.equal(count('requestdl',...WRITES),0);
  assert.equal((await play(1,3,2)).status,302);assert.deepEqual(w.picked,[5001,1]);
  assert.equal((await play(2,3,1)).status,302);assert.deepEqual(w.picked,[5002,0]);
  assert.equal(count(...WRITES),0);
});
test('E2 – Hét évad, évadonként ugyanaz a két sorszám, változó sorrend',async()=>{
  const files=Array.from({length:7},(_,i)=>[1,2].map(n=>pack+'/S0'+(i+1)+'/0'+n+'.mkv')).flat();
  for(const a of [files,files.slice().reverse()]) plays(await both(a,3,1,{name:pack}),a.indexOf(pack+'/S03/01.mkv'),'S03E01');
});
test('E3 – A CheckingResumeData kétperces és 31 perccel későbbi állapota is csak olvasható',async()=>{
  w.items=[waiting(1,'CheckingResumeData',{name:pack,size:86*1024**3,created_at:at(2/60),seeds:0,peers:0,download_speed:0,eta:7776000})];
  const read=async()=>JSON.parse((await call('/status?tid=5001&format=json')).body).items[0];
  const first=await read(); assert.equal(first.phase,'checking'); assert.equal(first.createdMinutesAgo,2);
  assert.equal(first.observed.minutes,0); assert.equal(first.etaSeconds,null); assert.doesNotMatch(first.advice,/ügyfélszolgálat/);
  w.advance(31*60000);const later=await read();assert.equal(later.observed.unchangedMinutes,31);
  assert.match(later.advice,/ügyfélszolgálat/);assert.deepEqual(w.calls,['myitem','myitem']);
});
test('P1 – A kizárt közös fájl mellett a külön E02 ugyanabban az évadmappában használható',async()=>{
  process.env.BLOCKED_EPISODES=hashFor(1)+':3:1';
  plays(await both(['Show/S03/Show.S03E01-E02.mkv','Show/S03/E02.mkv'],3,2),1,'a külön E02');
});
test('P2 – Az explicit S03E01+S03E03 párosból nem következik az E02 jelenléte',async()=>{
  stop(await both(['Show.S03E01+S03E03.mkv'],3,2));
});
test('P3 – Ugyanaz a fájlazonosító eltérő epizódoknál nem egyértelmű',async()=>{
  stop(await both(S03.map(x=>({...x,id:0})),3,2));
});
test('P4 – Az összevont fájlt az eltérő jelölési erősségű önálló fájl nélkül is tiltja',async()=>{
  process.env.BLOCKED_EPISODES='ncore-1:3:1';stop(await both(['Show/S03/Show.S03E01-E02.mkv'],3,2));
});
test('U2 – Bizonytalan létrehozás után az azonos nevű, még hash nélküli tétel nem igazol hiányt',async()=>{
  w.on=op=>op==='createtorrent' && new Response('{"success":tr');
  assert.equal((await play(1)).status,503);assert.equal(count('createtorrent'),1);
  w.advance(61000); w.on=null;w.queued=[]; w.items=[waiting(1,'checkingResumeData',{hash:null})];
  const r=await play(1); assert.deepEqual([count('createtorrent'),count('requestdl'),r.status===302],[1,0,false]);
});
test('U3 – Bizonytalan hozzáadás után megjelenő ismert hash esetén nincs ismétlés',async()=>{
  w.on=op=>op==='createtorrent' && new Response('{"success":tr');
  assert.equal((await play(1)).status,503);w.advance(61000);w.on=null; w.items=[ready(1)];
  assert.equal((await play(1)).status,302); assert.equal(count('createtorrent'),1);
});
test('S1 – Az nCore ID-alapú állapot nem igazolhat eltérő friss hash-t',async()=>{
  w.items=[ready(1)]; w.fresh=ready(1,{hash:hashFor(2)});
  const r=await call('/status?id=1&format=json');
  if (r.status===200) assert.doesNotMatch(JSON.parse(r.body).note,/^Igazolt egyezés/i);
  assert.equal(count(...WRITES),0);
});
test('S2 – Az azonos tartalmú friss állapot megmarad igazoltnak',async()=>{
  w.items=[ready(1)]; const r=await call('/status?id=1&format=json');
  assert.equal(r.status,200);assert.equal(JSON.parse(r.body).items[0].hash,hashFor(1));assert.equal(count(...WRITES),0);
});
test('C1 – A kézi engedélyezés és a HnR-kötelezettség együtt is érvényes',async()=>{
  Object.assign(process.env,{AUTO_DELETE:'hnr',CLEANUP_ONLY_ALLOWED:'1',CLEANUP_ALLOW:'5001:'+hashFor(1)});
  w.items=[ready(1),ready(2)];w.hnr=hnrPage(hnrRow(1,'36ó 5p'),hnrRow(2,'-'));
  assert.equal((await live()).deleted.length,0); assert.equal(count(...WRITES),0);
  w.hnr=hnrPage(hnrRow(1,'-'),hnrRow(2,'-'));
  assert.equal((await preview()).planned.length,1); assert.equal(count(...WRITES),0);
  assert.deepEqual((await live()).deleted.map(t=>t.torboxId),[5001]);assert.equal(count('controltorrent'),1);
});

test('R1 – A kötőjeles tartomány belsejében található rész lejátszható',async()=>{
  plays(await both(['S03E01-E03.mkv'],3,2),0,'középső rész');
  process.env.BLOCKED_EPISODES='ncore-1:3:2';
  stop(await both(['S03E01-E03.mkv'],3,1));
});
test('R2 – A felsorolásban kihagyott tiltott rész nem zárja ki a tényleges tagokat',async()=>{
  for(const name of ['S03E01+S03E03.mkv','S03E01&E03.mkv','E01+03.mkv','S03E01+03+05.mkv','01+03. rész.mkv']){
    process.env.BLOCKED_EPISODES='ncore-1:3:2';
    plays(await both([name],3,1),0,name);plays(await both([name],3,3),0,name);
    process.env.BLOCKED_EPISODES='ncore-1:3:3';stop(await both([name],3,1));
  }
});
test('R3 – A felsorolás a kiadás szűrésében sem tartomány',()=>{
  for(const name of ['Show.S03E01+S03E03','3x01&3x03','Show.S03E01E03','Show.S03E01+03+05']){
    assert.ok(matchesEpisode(name,3,1));assert.ok(matchesEpisode(name,3,3));
    assert.ok(!matchesEpisode(name,3,2));assert.ok(!matchesEpisode(name,3,4));
  }
});
test('R4 – Két külön megfelelő E02 esetén választható fájlok, a tiltott f=0 továbbra sem kér linket',async()=>{
  process.env.BLOCKED_EPISODES='ncore-1:3:1';
  const r=await both(['S03/S03E01-E02.mkv','S03/E02.HUN.mkv','S03/E02.ENG.mkv'],3,2);
  assert.deepEqual(r.rows.map(x=>new URL(x.url).searchParams.get('f')),['1','2']);
  assert.ok(r.rows.every(x=>!x.behaviorHints.bingeGroup));
  w.calls=[]; assert.equal((await play(1,3,2,'&f=0')).status,409);assert.equal(count('requestdl'),0);
  assert.equal((await play(1,3,2,'&f=2')).status,302);assert.deepEqual(w.picked,[5001,2]);
});
test('R5 – Eltűnt vagy hiányos friss adat nem igazolt egyezés',async()=>{
  w.items=[ready(1)];
  for(const item of [null,ready(1,{hash:null})]){
    w.fresh=item; const d=JSON.parse((await call('/status?id=1&format=json')).body);
    assert.deepEqual(d.items,[]);assert.doesNotMatch(d.note,/^Igazolt egyezés/);
  }
  assert.equal(count(...WRITES),0);
});
test('R6 – A hiányzó hash pótlása után ugyanazt a tételt használja',async()=>{
  w.on=op=>op==='createtorrent' && new Response('{"success":tr');
  assert.equal((await play(1)).status,503); w.advance(61000); w.on=null;
  w.items=[ready(1,{hash:null})];assert.equal((await play(1)).status,503);
  w.items=[ready(1)]; assert.equal((await play(1)).status,302);
  assert.deepEqual([count('createtorrent'),count('requestdl')],[1,1]);
});
test('R7 – Az ütköző fájlazonosító csak a friss válaszban látszik',async()=>{
  w.items=[ready(1)];w.fresh=ready(1,{files:S03.map(x=>({...x,id:0}))});
  assert.equal((await play(1,3,2,'&f=0')).status,409);assert.equal(count('requestdl'),0);
});
