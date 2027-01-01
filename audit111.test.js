// Önálló offline audit a v1.1.1 szimulált környezetével. A live() is csak a lenti tesztadatokon dolgozik.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once as event } from 'node:events';
import http from 'node:http';
import { handle } from '../lib/router.js';
import { myList } from '../lib/torbox.js';
import { cfg, configProblems, cleanupConfig } from '../lib/config.js';
import { classify, timestamp, _resetObservations } from '../lib/status.js';
import { parseHitAndRun, _reset as resetNcore } from '../lib/ncore.js';
import { _reset as resetLibrary } from '../lib/library.js';
import { _resetPlayed } from '../lib/cleanup.js';
import { itemName, isSigned } from '../lib/proof.js';
import { infoHash } from '../lib/bencode.js';
import { clock, once, withBudget, sleep, TtlMap } from '../lib/net.js';
import { selectFile, matchesEpisode, parseEpisodeInfo, playable } from '../lib/media.js';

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
const film = (name, id=0) => ({ id, name, size: 600000000 });
const setup = (...files) => { w.items = [ready(1, { files })]; w.results=[result(1)]; };
const noLink = r => assert.deepEqual([r.status === 302, count('requestdl'), count(...WRITES)], [false, 0, 0]);
test('F1 – Az explicit fájlválasztás eltűnését nem írhatja felül az egyetlen megmaradt jelölt', async()=>{
  const a=film('Show.S03E01.HUN.mkv',0), b=film('Show.S03E01.ENG.mkv',1);
  setup(a,b);
  const chosen=(await streams()).find(x=>new URL(x.url).searchParams.get('f')==='0');
  assert.ok(chosen);
  const url = new URL(chosen.url);
  w.fresh=ready(1,{files:[b]});
  noLink(await call('/play/1'+url.search));
});
test('F2 – Évadot nem jelölő E01-E02 közös fájlban az első rész kizárt', async()=>{
  process.env.BLOCKED_EPISODES=hashFor(1)+':3:1';
  setup(film('Show.E01-E02.mkv'));
  noLink(await play(1,3,2));
});
test('F3 – Ellentmondás az epizódszámos mappa és számozott fájl között', async()=>{
  setup(film('Show.S03E01/02.mkv'));
  noLink(await play(1,3,2));
});
test('F4 – Az S03E01-10bit nem a harmadik epizód', async()=>{
  setup(film('Show.S03E01-10bit.mkv'));
  noLink(await play(1,3,3));
});
test('F5 – A több évadot tartalmazó mappa tartománya az E01-et is korlátozza', async()=>{
  setup(film('Show.S01-S07/E01.mkv'));
  noLink(await play(1,8,1));
});
test('K1 – A megmaradt explicit választás helyes, a 0 érvényes fájlazonosító',async()=>{
  setup(film('Show.S03E01.HUN.mkv',0),film('Show.S03E01.ENG.mkv',1));
  assert.equal((await play(1,3,1,'&f=0')).status,302);
  assert.deepEqual(w.picked,[5001,0]);
});
test('K2 – Valódi dupla rész mehet, ha nincs kizárás',async()=>{
  setup(film('Show.S03E01-02.mkv'));
  assert.equal((await play(1,3,2)).status,302);
  assert.deepEqual(w.picked,[5001,0]);
});
test('K3 – Külön fájlban az E02 elindul a tiltott E01 mellett',async()=>{
  process.env.BLOCKED_EPISODES=hashFor(1)+':3:1'; setup(...S03);
  noLink(await play(1)); assert.equal((await play(1,3,2)).status,302); assert.deepEqual(w.picked,[5001,1]);
});
test('D1 – A nem létező február 30. nem indokol törlést',async()=>{
  process.env.AUTO_DELETE='always';w.items=[ready(1,{created_at:'2026-02-30T12:00:00Z'})];
  const r=await live();
  assert.deepEqual([count('controltorrent'),r.deleted.length],[0,0]);
});
test('D2 – Számjegyet tartalmazó hibaüzenet nem hiteles HnR időmező',async()=>{
  process.env.AUTO_DELETE='hnr';w.items=[ready(1)];
  w.hnr=hnrPage(hnrRow(1,'-'),hnrRow(2,'HTTP 500'));
  const r=await live();
  assert.deepEqual([count('controltorrent'),r.deleted.length],[0,0]);
});
test('D3 – A lapváltásnál ugyanaz az ID eltérő hash-sel nem igazol teljes listát',async()=>{
  process.env.AUTO_DELETE='always';
  w.items=[ready(1),...Array.from({length:999},(_,i)=>({id:i+1,hash:hashFor(100+i)}))];
  w.on=(op,q)=>op==='mylist' && q.get('offset')==='999' && ok([{id:999,hash:hashFor(9876)}]);
  const l=await myList(), r=await live();
  assert.deepEqual([l.complete,count('controltorrent'),r.deleted.length],[false,0,0]);
});
test('K4 – Érvényes szökőnap, rendben lévő HnR és jóváhagyott tétel törölhető',async()=>{
  process.env.AUTO_DELETE='hnr';w.items=[ready(1,{created_at:'2024-02-29T12:00:00Z'})];
  process.env.CLEANUP_ALLOW='5001:'+hashFor(1);
  w.hnr=hnrPage(hnrRow(1,'-'));
  const r=await live(); assert.deepEqual([count('controltorrent'),r.deleted.length],[1,1]);
});
test('U1 – Bizonytalan létrehozás után olvashatatlan várólistasor nem jelent üres sort',async()=>{
  w.on=op=>op==='createtorrent' && new Response('{"success":tr');
  assert.equal((await play(1)).status,503); assert.equal(count('createtorrent'),1);
  w.advance(61000); w.on=null; w.queued=[null];
  const r=await play(1);
  assert.deepEqual([count('createtorrent'),r.status===302],[1,false]);
});
test('K5 – Olvasható üres várólistával az új tétel egyszer jön létre',async()=>{
  assert.equal((await play(1)).status,302);assert.equal(count('createtorrent'),1);assert.deepEqual(w.picked,[5001,0]);
});
