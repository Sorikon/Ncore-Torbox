// Elfogadási próbák. Minden szolgáltatásválasz szimulált, a teszt nem használ hálózatot.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handle } from '../lib/router.js';
import { classify, describe, advice, blockList } from '../lib/status.js';
import { myList } from '../lib/torbox.js';
import { redact } from '../lib/redact.js';
import { retryAfter, withBudget, timedFetch } from '../lib/net.js';
import { _reset as resetLibrary } from '../lib/library.js';
import { _reset as resetNcore } from '../lib/ncore.js';
import { itemName } from '../lib/proof.js';
import { _resetPlayed } from '../lib/cleanup.js';

const SECRETS = { ADDON_TOKEN: 'addontoken-0123456789', NCORE_USERNAME: 'titkosnev', NCORE_PASSWORD: 'titkosjelszo',
  TORBOX_API_KEY: 'torboxkulcs-999', CRON_SECRET: 'crontitok-123' };
const PASSKEY = 'abcdef0123456789abcdef0123456789';
const PACK = 'Show_S01-S07_HUN';
const info = id => `d6:lengthi1e4:name${String(id).length}:${id}e`;
const hashFor = id => createHash('sha1').update(info(id)).digest('hex');
const S03 = [{ id: 0, name: 'Show/S03/Show.S03E01.mkv', size: 5000 }, { id: 1, name: 'Show/S03/Show.S03E02.mkv', size: 5000 }];
const ready = (id, over = {}) => ({ id, name: itemName(id, hashFor(id)), hash: hashFor(id), size: 9000, progress: 1, files: S03,
  download_finished: true, download_present: true, created_at: '2020-01-01T00:00:00Z', ...over });

let w, logs, real;
const ok = (data, status = 200, headers = {}) => Response.json({ success: status < 400, data }, { status, headers });
const count = op => w.calls.filter(c => c === op).length;

beforeEach(() => {
  for (const k of ['NCORE_PASSKEY', 'VERCEL', 'MAX_RESULTS', 'HNR_RESCUE_MAX', 'TORBOX_SEED']) delete process.env[k];
  Object.assign(process.env, SECRETS, { NCORE_URL: 'https://tracker.invalid', PLAY_WAIT_SECONDS: '0', BLOCKED_EPISODES: '',
    AUTO_DELETE: 'off', KEEP_HOURS: '24', HNR_RESCUE: '0', HNR_DELETE_UNLISTED: '0' });
  resetLibrary(); resetNcore(); _resetPlayed();
  w = { calls: [], items: [], results: [], hnr: '', deleted: [], added: [], link: 'https://cdn.invalid/f.mkv?signature=alairt-titok' };
  logs = []; real = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(real)) console[k] = (...a) => logs.push(a.map(String).join(' '));
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url), q = u.searchParams;
    const op = u.pathname === '/torrents.php' ? (q.get('action') || 'search') : u.pathname.split('/').pop();
    w.calls.push(op);
    const custom = await w.on?.(op, q, opts);
    if (custom) return custom;
    if (op === 'login.php') return opts.method === 'POST' ? new Response(null, { status: 302, headers: { location: 'index.php', 'set-cookie': 'nick=sutititok' } }) : new Response('');
    if (op === 'search') return Response.json({ results: w.results, perpage: 50 });
    if (op === 'details') return new Response(`<a href="torrents.php?action=download&amp;id=${q.get('id')}&amp;key=${PASSKEY}">Letöltés</a>`);
    if (op === 'download') { assert.equal(q.get('key'), process.env.NCORE_PASSKEY || PASSKEY); return new Response(`d4:info${info(q.get('id'))}e`); }
    if (op === 'hitnrun.php') return new Response(w.hnr);
    if (op === 'mylist') return ok(w.items.slice(Number(q.get('offset')), Number(q.get('offset')) + Number(q.get('limit'))));
    if (op === 'myitem') { const t = w.items.find(x => String(x.id) === q.get('id')); return ok(t ?? null, t ? 200 : 404); }
    if (op === 'requestdl') { w.fileId = q.get('file_id'); w.linkFor = q.get('torrent_id'); return ok(w.link); }
    if (op === 'getqueued') return ok([]);
    if (op === 'createtorrent') {
      const name = opts.body.get('name'), id = Number(name.match(/^ncore-(\d+)-/)[1]);
      w.added.push(name); w.items.push(ready(id)); return ok({ torrent_id: id });
    }
    if (op === 'controltorrent') { w.deleted.push(JSON.parse(opts.body).torrent_id); return ok(null); }
    throw new Error('Váratlan kérés: ' + op);
  };
});
afterEach(() => Object.assign(console, real));

async function call(path, { method = 'GET', headers = {}, root = '/' + process.env.ADDON_TOKEN, socket } = {}) {
  const out = {};
  await handle({ method, url: root + path, headers: { host: 'x.invalid', ...headers }, socket },
    { writeHead(s, h) { out.status = s; out.headers = h; }, end(b) { out.body = b; } });
  return out;
}
// Éles takarítás: külön hitelesített POST. A GET ?run=1 csak előnézet.
const live = (path = '/cleanup') => call(path, { method: 'POST', headers: { authorization: `Bearer ${SECRETS.CRON_SECRET}` } });
const play = (id, s = 3, e = 1) => call(`/play/${id}?i=tt1&s=${s}&e=${e}`);
const list = async (ep = '3:1') => JSON.parse((await call(`/stream/series/tt1:${ep}.json`)).body).streams;
const result = (id, over = {}) => ({ torrent_id: id, release_name: PACK, category: 'hdser_hun', size: 9000, seeders: 50,
  download_url: `https://tracker.invalid/torrents.php?action=download&id=${id}&key=${PASSKEY}`, ...over });

// ---------- A. kizárás ----------

test('Kizárás: lista és közvetlen hívás is tilt, a 2. rész és a másik kiadás 1. része megmarad', async () => {
  w.results = [result(321), result(322, { release_name: 'Show.S03.1080p' })];
  w.items = [ready(321), ready(322)];
  process.env.BLOCKED_EPISODES = `${hashFor(321)}:3:1`;
  assert.deepEqual((await list()).map(s => s.url.match(/play\/(\d+)/)[1]), ['322']);
  assert.equal((await play(321)).status, 409);
  assert.equal(count('requestdl'), 0);
  assert.equal((await list('3:2')).length, 2);
  assert.equal((await play(321, 3, 2)).status, 302);
  assert.equal((await play(322)).status, 302);
});

test('Kizárás visszavonása: üres beállítással a rész újra választható', async () => {
  w.results = [result(321)]; w.items = [ready(321)];
  process.env.BLOCKED_EPISODES = 'ncore-321:3:1';
  assert.equal((await list()).length, 0);
  process.env.BLOCKED_EPISODES = '';
  assert.match((await list())[0].name, /⚡/);
  assert.equal((await play(321)).status, 302);
});

test('Kizárt epizód miatt nem kerül új torrent a TorBoxba', async () => {
  process.env.BLOCKED_EPISODES = `${hashFor(321)}:3:1`;
  assert.equal((await play(321)).status, 409);
  assert.equal(count('createtorrent'), 0);
  // a letöltött .torrent hash-e után már a lista is elrejti
  w.results = [result(321)];
  assert.equal((await list()).length, 0);
});

test('Kizárás nem kerülhető meg hibás vagy hiányzó epizódszámmal', async () => {
  w.items = [ready(321, { files: [S03[0]] })];
  process.env.BLOCKED_EPISODES = 'ncore-321:03:01';
  for (const q of ['?s=3&e=x', '?s=3', '?e=1', '?s=3&e=1.0']) assert.equal((await call('/play/321' + q)).status, 400, q);
  assert.equal((await call('/play/0321?s=3&e=1')).status, 400);
  assert.equal((await call('/play/321?s=03&e=01')).status, 409);
  assert.equal((await call('/play/321')).status, 409);
});

test('Hibás BLOCKED_EPISODES bejegyzés látszik, a jó bejegyzés érvényes marad', async () => {
  process.env.BLOCKED_EPISODES = 'ncore-1:1:1, rossz:3:1, 123:1:1';
  assert.deepEqual(blockList().invalid, [2, 3]); // sorszám, az érték nélkül
  assert.match((await call('/')).body, /HIBÁS BLOCKED_EPISODES/);
});

test('Azonos név, eltérő hash: nincs villám, indításkor a hash dönt', async () => {
  w.results = [result(321)];
  w.items = [ready(77, { name: PACK, hash: hashFor(999) }), ready(78, { name: PACK, hash: hashFor(321) })];
  const [s] = await list();
  assert.doesNotMatch(s.name, /⚡/);
  assert.match(s.title, /Több azonos nevű/);
  assert.equal((await play(321)).status, 302);
  assert.equal(w.linkFor, '78');
  assert.equal(count('createtorrent'), 0);
});

test('Azonos név, egyik kizárt: a másik kiadás nem tűnik el, de villámot sem kap', async () => {
  w.results = [result(321), result(322)];
  w.items = [ready(77, { name: PACK, hash: hashFor(321) })];
  process.env.BLOCKED_EPISODES = `${hashFor(321)}:3:1`;
  const rows = await list();
  assert.equal(rows.length, 2);
  for (const r of rows) { assert.doesNotMatch(r.name, /⚡/); assert.match(r.title, /kizárt/); }
  assert.equal((await play(321)).status, 409);
});

test('Azonos név, eltérő méret: a TorBox-tétel nem tartozik a találathoz', async () => {
  w.results = [result(321, { size: 9000 })];
  w.items = [ready(77, { name: PACK, hash: hashFor(999), size: 20000 })];
  assert.doesNotMatch((await list())[0].title, /TorBoxban/);
});

test('Két eltérő tétel azonos ncore-azonosítóval: a hash dönt, nCore-hibánál érthető üzenet', async () => {
  w.items = [ready(50, { name: 'ncore-321', hash: hashFor(999) }), ready(51, { name: 'ncore-321', hash: hashFor(321) })];
  w.on = op => op === 'download' && new Response('hiba', { status: 500 });
  const bad = await play(321);
  assert.equal(bad.status, 409); assert.match(bad.body, /Több eltérő/);
  w.on = null;
  assert.equal((await play(321)).status, 302);
  assert.equal(w.linkFor, '51');
});

// ---------- B. állapotok ----------

test('Állapotok külön felismerése', () => {
  const base = { files: null, progress: 0.2, download_finished: false, download_present: false };
  const cases = { checkingResumeData: 'checking', checkingDL: 'checking', downloading: 'downloading', forcedDL: 'downloading',
    'stalled (no seeds)': 'stalled', stalledDL: 'stalled', paused: 'paused', stoppedDL: 'paused', metaDL: 'metadata', queuedDL: 'queued',
    processing: 'processing', completed: 'processing', stalledUP: 'processing', failed: 'failed', error: 'failed', missingFiles: 'failed', valami: 'unknown' };
  for (const [state, phase] of Object.entries(cases)) assert.equal(classify({ ...base, download_state: state }), phase, state);
  assert.equal(classify({ ...ready(1), download_state: 'checkingResumeData' }), 'available');
  assert.equal(classify({ ...ready(1), download_present: false, download_state: 'paused' }), 'paused');
});

test('CheckingResumeData: a 0 peer nem hiba, hosszú ellenőrzésnél konkrét útmutató', () => {
  const t = min => ({ download_state: 'checkingResumeData', seeds: 0, peers: 0, progress: 0, created_at: new Date(Date.now() - min * 60e3).toISOString() });
  assert.match(advice(t(2)), /nem trackerhiba/);
  assert.doesNotMatch(describe(t(2)), /seeds|peers/);
  // A létrehozás ideje önmagában nem az állapot időtartama. Csak a megfigyelt változatlanság számít.
  assert.doesNotMatch(advice(t(95)), /95 perce/);
  assert.match(advice(t(95), { samples: 5, unchangedMinutes: 40 }), /Ne töröld és ne add hozzá újra.*40 perce ugyanezt látom/);
});

test('A lista külön mutatja az nCore seedereit, a TorBox kapcsolatait és az állapotot', async () => {
  w.results = [result(321), result(322, { release_name: 'Show.S03' })];
  const waiting = { files: null, progress: 0, download_finished: false, download_present: false, seeds: 0, peers: 1 };
  w.items = [ready(321, { ...waiting, download_state: 'stalled (no seeds)' }), ready(322, { ...waiting, download_state: 'checkingResumeData' })];
  const rows = await list(), a = rows.find(x => /play\/321/.test(x.url)), b = rows.find(x => /play\/322/.test(x.url));
  assert.match(a.title, /nCore seed: 50/); assert.match(a.title, /Elakadt.*TorBox: seeds 0, peers 1/);
  assert.match(b.title, /ellenőrzés folyamatban/);
  assert.equal(count('createtorrent') + count('controltorrent'), 0);
});

test('Állapotnézet: hitelesített, csak olvas, titkot nem ad ki', async () => {
  w.items = [ready(321, { files: null, progress: 0, download_finished: false, download_present: false, download_state: 'checkingResumeData', seeds: 0, peers: 0 }), ready(5)];
  assert.equal((await call('/status', { root: '/rossz' })).status, 401);
  const text = (await call('/status')).body;
  assert.match(text, /checkingResumeData/); assert.match(text, /TorBox ID: 321/); assert.doesNotMatch(text, /ncore-5/);
  const json = JSON.parse((await call('/status?id=321&format=json')).body);
  assert.equal(json.items[0].phase, 'checking');
  assert.deepEqual([...new Set(w.calls)].sort(), ['myitem', 'mylist']);
});

// ---------- lejátszás és TorBox-hívások ----------

test('A 0-s fájlazonosító eljut a linkkérésig', async () => {
  w.items = [ready(321)];
  const r = await play(321);
  assert.equal(r.status, 302); assert.equal(w.fileId, '0'); assert.equal(r.headers.location, w.link);
});

test('Két párhuzamos /play egyetlen hozzáadást indít, és a kizárás epizódonként érvényes', async () => {
  process.env.BLOCKED_EPISODES = `${hashFor(321)}:3:1`;
  const [a, b, c] = await Promise.all([play(321, 3, 1), play(321, 3, 2), play(321, 3, 2)]);
  assert.deepEqual([a.status, b.status, c.status], [409, 302, 302]);
  assert.equal(count('createtorrent'), 1); assert.equal(count('download'), 1);
});

test('Bizonytalan kimenetelű hozzáadás: előbb a listát nézi, nem küldi újra', async () => {
  w.on = (op, q, o) => {
    if (op !== 'createtorrent') return null;
    w.items.push(ready(321)); // a TorBoxban létrejött, de a válasz elveszett
    throw new TypeError('fetch failed');
  };
  assert.equal((await play(321)).status, 302);
  assert.equal(count('createtorrent'), 1);
});

test('Bizonytalan hozzáadás eredmény nélkül: 503, és az azonnali újrapróba sem küld új POST-ot', async () => {
  w.on = op => op === 'createtorrent' && ok(null, 503, { 'retry-after': '90' });
  const r = await play(321);
  assert.equal(r.status, 503); assert.equal(r.headers['retry-after'], '90');
  assert.equal((await play(321)).status, 503);
  assert.equal(count('createtorrent'), 1);
});

test('429 hozzáadáskor: nincs ismétlés, a várakozási idő megmarad', async () => {
  w.on = op => op === 'createtorrent' && ok(null, 429, { 'retry-after': '77' });
  const r = await play(321);
  assert.equal(r.status, 503); assert.equal(r.headers['retry-after'], '77'); assert.equal(count('createtorrent'), 1);
});

test('Állapotlekérés közbeni 429 után a kért idő elteltével folytatja', async () => {
  process.env.PLAY_WAIT_SECONDS = '8'; w.items = [ready(321)];
  let n = 0;
  w.on = op => op === 'myitem' && n++ === 0 && ok(null, 429, { 'retry-after': '1' });
  assert.equal((await play(321)).status, 302);
});

test('Lapozás: az 1000 feletti tétel is megvan', async () => {
  w.items = [...Array.from({ length: 1000 }, (_, i) => ready(10000 + i, { files: [] })), ready(321)];
  assert.equal((await myList()).items.length, 1001);
  assert.equal((await play(321)).status, 302); assert.equal(count('createtorrent'), 0);
});

test('Hiányos második listaoldal: nincs hozzáadás, törlés és visszatöltés', async () => {
  w.items = Array.from({ length: 1000 }, (_, i) => ready(10000 + i));
  w.on = (op, q) => op === 'mylist' && q.get('offset') !== '0' && ok(null, 500);
  assert.equal((await play(321)).status, 503);
  Object.assign(process.env, { AUTO_DELETE: 'always', HNR_RESCUE: '1' });
  assert.match(JSON.parse((await live()).body).skipped, /Hiányos/);
  assert.equal(w.added.length + w.deleted.length, 0);
});

test('Hatástalan offset esetén a lista hiányosnak számít, és nem lesz végtelen ciklus', async () => {
  const page = Array.from({ length: 1000 }, (_, i) => ready(10000 + i));
  w.on = op => op === 'mylist' && ok(page);
  assert.equal((await myList()).complete, false); assert.equal(count('mylist'), 2);
});

test('Hálózati hiba: az olvasás egyszer ismétlődik', async () => {
  w.items = [ready(321)]; let n = 0;
  w.on = op => { if (op === 'mylist' && n++ === 0) throw new TypeError('fetch failed'); };
  assert.equal((await play(321)).status, 302);
});

test('A teljes időkeret minden hívásra közösen érvényes', async () => {
  globalThis.fetch = (u, o) => new Promise((_, no) => o.signal.addEventListener('abort', () => no(o.signal.reason)));
  const alive = setInterval(() => {}, 50), t0 = Date.now();
  await withBudget(400, async () => {
    await assert.rejects(timedFetch('https://a.invalid'), { name: 'TimeoutError' });
    await assert.rejects(timedFetch('https://b.invalid'), { name: 'TimeoutError' });
  });
  clearInterval(alive);
  assert.ok(Date.now() - t0 < 1000);
});

test('Retry-After másodpercként és dátumként', () => {
  const h = v => new Headers({ 'retry-after': v });
  assert.equal(retryAfter(h('12')), 12); assert.equal(retryAfter(h('x')), undefined);
  const n = retryAfter(h(new Date(Date.now() + 60e3).toUTCString())); assert.ok(n >= 58 && n <= 61);
});

// ---------- titkok ----------

test('Érzékeny adat nem kerül a listába, a hibákba és a naplóba', async () => {
  w.results = [result(321)]; w.items = [ready(321)];
  const out = [(await call('/stream/series/tt1:3:1.json')).body, (await call('/status')).body];
  w.on = op => {
    if (op === 'requestdl') return Response.json({ success: false, detail: `bad token=${SECRETS.TORBOX_API_KEY} https://cdn.invalid/a?signature=alairt-titok` }, { status: 400 });
    if (op === 'search') throw new Error(`hiba: https://tracker.invalid/torrents.php?key=${PASSKEY} nick=sutititok ${SECRETS.NCORE_PASSWORD}`);
  };
  const p = await play(321); assert.equal(p.status, 500); out.push(p.body);
  out.push((await call('/stream/series/tt1:3:1.json')).body, logs.join('\n'));
  assert.ok(logs.length);
  const all = out.join('\n').replaceAll(`http://x.invalid/${SECRETS.ADDON_TOKEN}/play/`, ''); // a saját lejátszási cím része a token
  for (const s of [...Object.values(SECRETS), PASSKEY, 'alairt-titok']) assert.ok(!all.includes(s), `kiszivárgott: ${s.slice(0, 4)}…`);
  assert.doesNotMatch(out[0], /[?&]k=/);
});

test('Hidegindítás: kulcs nélküli linkből is működik, a kulcsot a szerver szerzi meg', async () => {
  assert.equal((await play(321)).status, 302);
  assert.equal(count('details'), 1);
});

test('NCORE_PASSKEY mellett nincs külön kulcskeresés', async () => {
  process.env.NCORE_PASSKEY = 'sajatkulcs123';
  assert.equal((await play(321)).status, 302);
  assert.equal(count('details') + count('search'), 0);
});

test('Más kiszolgálóra mutató letöltési linkből nem veszi át a kulcsot', async () => {
  w.results = [result(321, { download_url: 'https://rossz.invalid/?key=HAMISKULCS' })];
  await list(); w.results = [];
  assert.equal((await play(321)).status, 302); // a download ág a valódi kulcsot várja
});

test('A redact a teljes privát URL-t és a sütit is eltünteti', () => {
  const s = redact(`https://u:p@t.invalid/announce/${PASSKEY}?x=1 PHPSESSID=abc; Bearer xyz`);
  assert.equal(s, 'https://t.invalid/… PHPSESSID=***; Bearer ***');
});

test('ADDON_TOKEN nélkül nyilvánosan leáll, helyben használható', async () => {
  process.env.ADDON_TOKEN = '';
  const at = o => call('/manifest.json', { root: '', ...o });
  assert.equal((await at({ socket: { remoteAddress: '127.0.0.1' } })).status, 200);
  assert.equal((await at({ socket: { remoteAddress: '203.0.113.5' } })).status, 503);
  assert.equal((await at({ headers: { 'x-forwarded-for': '203.0.113.5' } })).status, 503);
  process.env.VERCEL = '1';
  assert.equal((await at()).status, 503);
});

// ---------- takarítás ----------

const row = (id, left) => `<div class="hnr_all"><div class="hnr_tname"><a href="torrents.php?action=details&id=${id}">x</a></div><div class="hnr_ttimespent">${left}</div></div>`;
const page = (...rows) => `<html>${rows.join('')}</html>`;

test('A forráskeresés nem indít takarítást', async () => {
  process.env.AUTO_DELETE = 'always'; w.items = [ready(321)];
  await list();
  assert.equal(count('controltorrent') + count('hitnrun.php'), 0);
});

test('A /cleanup megnyitása csak előnézet, éles futás külön kéréssel', async () => {
  process.env.AUTO_DELETE = 'always'; w.items = [ready(321)];
  assert.equal(JSON.parse((await call('/cleanup')).body).dryRun, true);
  assert.equal(JSON.parse((await call('/cleanup?run=1')).body).dryRun, true);
  assert.equal(JSON.parse((await live('/cleanup?dry=1')).body).dryRun, true);
  assert.equal((await call('/cleanup', { method: 'POST' })).status, 401);
  assert.deepEqual(w.deleted, []);
  await live();
  assert.deepEqual(w.deleted, [321]);
});

test('Az előnézet nem csatlakozik futó éles művelethez', async () => {
  process.env.AUTO_DELETE = 'always'; w.items = [ready(321)];
  const [run, dry] = await Promise.all([live(), call('/cleanup?dry=1')]);
  assert.equal(JSON.parse(run.body).dryRun, false); assert.equal(JSON.parse(dry.body).dryRun, true);
  assert.deepEqual(w.deleted, [321]);
});

test('Hibás vagy csonka HnR-oldalnál nincs törlés és visszatöltés', async () => {
  Object.assign(process.env, { AUTO_DELETE: 'hnr', HNR_RESCUE: '1', HNR_DELETE_UNLISTED: '1' });
  w.items = [ready(321)];
  const bad = { üres: '', csonka: page(row(321, '-'), row(5, '3 óra')).slice(0, -7), 'hibás sor': page(row(321, '-'), '<div class="hnr_all">?</div>'), 'hiányzó idő': page(row(321, '')) };
  for (const [name, html] of Object.entries(bad)) {
    w.hnr = html;
    assert.match(JSON.parse((await live()).body).skipped, /HnR/, name);
  }
  assert.equal(w.deleted.length + w.added.length, 0);
  w.hnr = page(row(321, '-'));
  await live();
  assert.deepEqual(w.deleted, [321]);
});

test('A névelőtag nem elég: eltérő vagy hiányzó hash-nél nincs törlés', async () => {
  process.env.AUTO_DELETE = 'always';
  w.items = [ready(321, { hash: hashFor(999) }), ready(322, { hash: null })];
  const r = JSON.parse((await live()).body);
  assert.equal(r.deleted.length, 0); assert.equal(r.kept.length, 2); assert.deepEqual(w.deleted, []);
});

test('Közben megváltozott tételt nem töröl', async () => {
  process.env.AUTO_DELETE = 'always'; w.items = [ready(321)];
  w.on = op => op === 'myitem' && ok(ready(321, { name: 'atnevezve' }));
  await live();
  assert.deepEqual(w.deleted, []);
});

test('Hibás kapcsolóértéknél nincs törlés', async () => {
  w.items = [ready(321)];
  for (const [k, v] of [['HNR_DELETE_UNLISTED', 'igen'], ['HNR_RESCUE', 'true'], ['HNR_RESCUE_MAX', 'x'], ['KEEP_HOURS', '-1']]) {
    process.env.AUTO_DELETE = 'always';
    const old = process.env[k]; process.env[k] = v;
    assert.equal((await live()).status, 500, k);
    if (old == null) delete process.env[k]; else process.env[k] = old;
  }
  assert.deepEqual(w.deleted, []);
});
