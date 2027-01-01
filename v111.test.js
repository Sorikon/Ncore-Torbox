// Az 1.1.1 regressziós próbái. Minden külső válasz szimulált, az óra kiszámítható, a teszt nem használ hálózatot.
// A tiltó próbák mellett mindig van pozitív kontroll: egyetlen feltétel megváltoztatására a művelet végbemegy.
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

// ---------- 4.1 lista ----------

test('Lista: 0, 1, 999, 1000, 1001, 1999 és 2000 elem is hiánytalan', async () => {
  for (const n of [0, 1, 999, 1000, 1001, 1999, 2000]) {
    w.items = Array.from({ length: n }, (_, i) => ({ id: i + 1, hash: hashFor(i) }));
    const l = await myList();
    assert.deepEqual([l.items.length, l.complete, l.reason], [n, true, null], String(n));
  }
});

test('Lista: minden hiányosság külön okkal jelenik meg, a lapozás véges', async () => {
  const many = Array.from({ length: 1500 }, (_, i) => ({ id: i + 1, hash: hashFor(1) }));
  const cases = {
    'null sor': [() => ok([many[0], null]), 'row'], 'azonosító nélküli sor': [() => ok([many[0], { name: 'x' }]), 'row'],
    'szöveges azonosító': [() => ok([{ id: '7' }]), 'row'], 'ismétlődés egy oldalon': [() => ok([many[0], { ...many[0], hash: hashFor(2) }]), 'duplicate'],
    null: [() => ok(null), 'null'], 'ismeretlen forma': [() => ok({ torrents: [] }), 'schema'],
    'hibás 2. oldal': [q => (q.get('offset') === '0' ? null : ok(null, 500)), 'page'], 'null 2. oldal': [q => (q.get('offset') === '0' ? null : ok(null)), 'page'],
    'hatástalan offset': [() => ok(many.slice(0, 1000)), 'stuck'], 'figyelmen kívül hagyott limit': [() => ok(many), 'schema'],
    'tartós elcsúszás': [q => (q.get('offset') === '0' ? null : ok(many.slice(1100, 1300))), 'shifted'],
    'végtelen lista': [q => ok(Array.from({ length: 1000 }, (_, i) => ({ id: +q.get('offset') + i + 1 }))), 'limit'],
  };
  for (const [name, [reply, reason]] of Object.entries(cases)) {
    w.items = many; w.calls = []; w.on = (op, q) => op === 'mylist' && reply(q);
    const l = await myList();
    assert.deepEqual([l.complete, l.reason], [false, reason], name);
    assert.ok(w.calls.length <= 20, name);
  }
});

test('Lista: az egyszeri elcsúszást és ismétlődést az újraolvasás rendezi', async () => {
  w.items = Array.from({ length: 1500 }, (_, i) => ({ id: i + 1, hash: hashFor(1) }));
  let n = 0;
  w.on = (op, q) => op === 'mylist' && q.get('offset') !== '0' && n++ === 0 && ok(w.items.slice(990));
  const l = await myList();
  assert.deepEqual([l.complete, l.items.length, count('mylist')], [true, 1500, 4]);
});

test('Hiányos lista mellett nincs hiányra alapozott hozzáadás, hiánytalannál van', async () => {
  for (const bad of [() => ok(null), () => ok([null]), () => ok({})]) {
    w.on = op => op === 'mylist' && bad();
    const r = await play(321);
    assert.equal(r.status, 503); assert.match(r.body, /hiányos/); assert.equal(count(...WRITES), 0);
  }
  w.on = null;
  assert.equal((await play(321)).status, 302); assert.equal(count('createtorrent'), 1);
});

test('Hiányos listában is indítható az igazoltan megtalált tétel', async () => {
  w.items = [ready(321), null];
  assert.equal((await play(321)).status, 302); assert.equal(count(...WRITES), 0);
});

// ---------- 4.1 konfiguráció ----------

test('Konfiguráció: hiányzó, üres, szóközös, hibás és explicit nulla érték', () => {
  const cases = [['KEEP_HOURS', undefined, 24], ['KEEP_HOURS', '', 24], ['KEEP_HOURS', '0', 0], ['KEEP_HOURS', ' 48 ', 48], ['KEEP_HOURS', '1.5', 1.5]];
  for (const [k, v, want] of cases) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
    assert.equal(cleanupConfig().keepHours, want, String(v)); assert.deepEqual(configProblems(), []);
  }
  delete process.env.KEEP_HOURS;
  const bad = { KEEP_HOURS: ['   ', '-1', '1e3', '0x10', 'NaN', 'Infinity', '24h'], AUTO_DELETE: [' ', 'hnrr', 'igen'], HNR_RESCUE: [' ', 'true', '2'],
    HNR_RESCUE_MAX: [' ', '0', '-1', '1.5', '999'], HNR_DELETE_UNLISTED: [' ', 'yes'], CLEANUP_ALLOW: ['12', `12:${'g'.repeat(40)}`, `12:${hashFor(1)},rossz`] };
  for (const [k, list] of Object.entries(bad)) for (const v of list) {
    process.env[k] = v;
    assert.throws(cleanupConfig, e => e.message.includes(k) && (v.trim() === '' || !e.message.includes(v.trim()) || k === 'AUTO_DELETE' || v.trim().length < 3), `${k}=${v}`);
    delete process.env[k];
  }
  const soft = { TORBOX_SEED: ['4', ' ', 'x', 2, 'seed'], MAX_RESULTS: ['0', ' ', '-5', 25, 'maxResults'], PLAY_WAIT_SECONDS: ['-1', ' ', '999', 240, 'playWait'], STALL_WARN_MINUTES: ['0', ' ', 'x', 30, 'stallMinutes'] };
  for (const [k, [a, b, c, want, prop]] of Object.entries(soft)) for (const v of [a, b, c]) {
    process.env[k] = v; assert.equal(cfg[prop], want, `${k}=${v}`); assert.equal(configProblems()[0].name, k); delete process.env[k];
  }
});

test('KEEP_HOURS=0 megőrzés nélkül töröl, minden más értéknél a friss tétel marad', async () => {
  process.env.AUTO_DELETE = 'always';
  w.items = [ready(321, { created_at: at(1 / 60) })];
  for (const v of ['24', '', '1']) { process.env.KEEP_HOURS = v; assert.match((await live()).kept[0].reason, /megtartva/); }
  process.env.KEEP_HOURS = '   '; assert.equal((await call('/cleanup', { method: 'POST', headers: bearer })).status, 500);
  assert.equal(count('controltorrent'), 0);
  process.env.KEEP_HOURS = '0'; assert.equal((await live()).deleted.length, 1);
});

// ---------- 4.2 törlés ----------

test('Törlés: a jogosult tétel pontosan egyszer törlődik', async () => {
  process.env.AUTO_DELETE = 'always'; w.items = [ready(321)];
  const p = await preview();
  assert.deepEqual([p.planned.length, p.deleted.length, count('controltorrent')], [1, 0, 0]);
  const r = await live();
  assert.deepEqual([r.planned.length, r.deleted.length, r.uncertain.length, count('controltorrent')], [1, 1, 0, 1]);
  assert.equal(r.deleted[0].torboxId, 5321);
  assert.equal((await live()).deleted.length, 0); assert.equal(count('controltorrent'), 1);
});

test('Törlés: bármelyik feltétel sérülésekor nulla törlés és látható ok', async () => {
  const old = () => at(100);
  const cases = {
    'aláírás nélküli név': [{ name: 'ncore-321' }, null, /eredete nem igazolt/],
    'másik torrent aláírása': [{ name: itemName(322, hashFor(322)) }, null, /eredete nem igazolt/],
    'nincs hash': [{ hash: null }, null, /ismeretlen hash/],
    'még tölt': [{ download_present: false }, null, /nem kész/],
    'fiatal': [{ created_at: at(1) }, null, /megtartva/],
    'hiányzó létrehozás, régi frissítés': [{ created_at: undefined, updated_at: old() }, null, /létrehozási idő/],
    'hibás létrehozás': [{ created_at: 'tegnap' }, null, /létrehozási idő/],
    'jövőbeli létrehozás': [{ created_at: at(-2) }, null, /jövőbeli/],
    'frissen fiatal (C5)': [{}, { created_at: at(0) }, /létrehozási ideje közben megváltozott/],
    'frissen másik, de régi idő': [{}, { created_at: at(200) }, /létrehozási ideje közben megváltozott/],
    'frissen hiányzó idő': [{}, { created_at: null }, /létrehozási ideje/],
    'frissen átnevezve': [{}, { name: 'sajat' }, /közben megváltozott/],
    'frissen más hash': [{}, { hash: hashFor(9) }, /közben megváltozott/],
    'frissen nem kész': [{}, { download_finished: false }, /friss adatok szerint/],
    'frissen más azonosító': [{}, { id: 1 }, /friss ellenőrzés nem sikerült/],
  };
  process.env.AUTO_DELETE = 'always';
  for (const [name, [item, fresh, reason]] of Object.entries(cases)) {
    w.items = [ready(321, item)]; w.fresh = fresh ? ready(321, fresh) : undefined;
    const r = await live();
    assert.equal(count('controltorrent'), 0, name); assert.equal(r.deleted.length, 0, name); assert.match(r.kept[0].reason, reason, name);
  }
  w.items = [ready(321)]; w.fresh = null; assert.match((await live()).kept[0].reason, /megváltozott/); w.fresh = undefined;
  w.on = op => op === 'download' && new Response(`d4:info${info(999)}e`); assert.match((await live()).kept[0].reason, /hash nem egyezik/);
  w.on = op => op === 'myitem' && ok(null, 500); assert.match((await live()).kept[0].reason, /friss ellenőrzés nem sikerült/);
  w.on = null; assert.equal(count('controltorrent'), 0);
  assert.equal((await live()).deleted.length, 1); // kontroll: ugyanaz a tétel hiba nélkül törölhető
});

test('Törlés: hibás sor mellett az aláírt, jogosult tétel is marad (C3, valódi ellenpróbával)', async () => {
  process.env.AUTO_DELETE = 'always';
  for (const bad of [null, { name: 'ID nélkül' }, { ...ready(321) }]) {
    w.items = [ready(321), bad];
    const r = await live(); assert.match(r.skipped, /Hiányos/); assert.equal(count('controltorrent'), 0);
  }
  w.items = [ready(321), { id: 9, name: 'mas' }];
  assert.equal((await live()).deleted.length, 1);
});

test('Törlés: a régi nevű tétel pontos engedéllyel törölhető, más azonosítóval vagy hash-sel nem', async () => {
  process.env.AUTO_DELETE = 'always';
  w.items = [ready(321, { name: 'ncore-321' })];
  const entry = (await preview()).kept[0].allowEntry;
  assert.equal(entry, `5321:${hashFor(321)}`);
  for (const v of [`5322:${hashFor(321)}`, `5321:${hashFor(322)}`]) { process.env.CLEANUP_ALLOW = v; assert.equal((await live()).deleted.length, 0); }
  process.env.CLEANUP_ALLOW = entry.toUpperCase(); assert.equal((await live()).deleted.length, 1);
});

test('Törlés: a nemrég lejátszott tétel megmarad, hat óra múlva már törölhető', async () => {
  process.env.AUTO_DELETE = 'always'; w.items = [ready(321)];
  assert.equal((await play(321)).status, 302);
  assert.match((await live()).kept[0].reason, /nemrég lejátszva/);
  w.advance(6 * HOUR); assert.equal((await live()).deleted.length, 1);
});

test('Törlés: bizonytalan kimenetnél nincs ismétlés, és az eredmény külön jelenik meg', async () => {
  process.env.AUTO_DELETE = 'always'; w.items = [ready(321)];
  w.on = op => op === 'controltorrent' && ok(null, 500);
  let r = await live(); assert.deepEqual([r.deleted.length, r.uncertain.length, count('controltorrent')], [0, 1, 1]);
  w.on = op => { if (op === 'controltorrent') { w.items = []; throw new TypeError('fetch failed'); } };
  r = await live(); assert.deepEqual([r.deleted.length, r.uncertain.length, count('controltorrent')], [1, 0, 2]); assert.match(r.deleted[0].note, /már nincs meg/);
  w.items = [ready(321)]; w.on = op => op === 'controltorrent' && ok(null, 403);
  r = await live(); assert.match(r.kept[0].reason, /elutasította/); assert.equal(r.deleted.length, 0);
});

test('Éles takarítás csak hitelesített POST-tal vagy Cronnal indul', async () => {
  process.env.AUTO_DELETE = 'always'; w.items = [ready(321)];
  for (const [path, o, status] of [['/cleanup', {}, 200], ['/cleanup?run=1', {}, 200], ['/cleanup?run=1', { headers: bearer }, 200], ['/cleanup', { method: 'HEAD' }, 200],
    ['/cleanup', { method: 'POST' }, 401], ['/cleanup?run=1', { method: 'POST', headers: { authorization: 'Bearer rossz' } }, 401], ['/cleanup?dry=1', { method: 'POST' }, 200],
    ['/status', {}, 200], ['/', {}, 200], ['/status', { method: 'POST', headers: bearer }, 405], ['/play/321?s=3&e=1', { method: 'POST' }, 405], ['/cleanup', { method: 'DELETE' }, 405]]) {
    assert.equal((await call(path, o)).status, status, path + JSON.stringify(o));
  }
  await streams();
  process.env.CRON_SECRET = ''; assert.equal((await call('/cleanup', { method: 'POST', headers: { authorization: 'Bearer ' } })).status, 403);
  assert.equal((await call('/cron/cleanup', { root: '', headers: { authorization: 'Bearer ' } })).status, 401);
  assert.equal(count('controltorrent'), 0);
  process.env.CRON_SECRET = CRON;
  assert.equal(JSON.parse((await call('/cron/cleanup', { root: '', headers: bearer })).body).deleted.length, 1);
});

// ---------- HnR ----------

test('HnR-oldal: csak a valódi, teljes és egyértelmű lista számít', () => {
  const good = hnrPage(hnrRow(1, '-'), hnrRow(2, '3 nap 4 óra'));
  const p = parseHitAndRun(200, good);
  assert.ok(p.complete); assert.equal(p.status.get('1').done, true); assert.equal(p.status.get('2').done, false);
  const bad = { 'HTTP 500': [500, good], üres: [200, ''], 'sor nélküli': [200, hnrPage()], csonka: [200, good.slice(0, -12)], 'lezárt, de csonka sor': [200, hnrPage(hnrRow(1, '-'), '<div class="hnr_all"><div class="hnr_tname">')],
    belépés: [200, hnrPage('<form><input name="nev"><input name="pass"></form>', hnrRow(1, '-'))], captcha: [200, hnrPage('<div class="g-recaptcha"></div>', hnrRow(1, '-'))],
    lapozott: [200, hnrPage(hnrRow(1, '-'), '<a href="hitnrun.php?showall=true&amp;oldal=2">2</a>')], 'üres idő': [200, hnrPage(hnrRow(1, ''))], 'ismeretlen idő': [200, hnrPage(hnrRow(1, 'n/a'))],
    'két idő egy sorban': [200, hnrPage(hnrRow(1, '-').replace('</div></div>', '</div><div class="hnr_ttimespent">-</div></div>'))],
    'soron kívüli torrent': [200, hnrPage(hnrRow(1, '-').replace('class="hnr_all"', 'class="uj_sor"'), hnrRow(2, '-'))] };
  for (const [name, [s, html]] of Object.entries(bad)) { const r = parseHitAndRun(s, html); assert.equal(r.complete, false, name); assert.equal(r.status.size, 0, name); }
  for (const rows of [[hnrRow(1, '-'), hnrRow(1, '5 óra')], [hnrRow(1, '5 óra'), hnrRow(1, '-')]]) assert.equal(parseHitAndRun(200, hnrPage(...rows)).status.get('1').done, false);
});

test('hnr mód: teljesült, tartozó és nem szereplő tétel', async () => {
  process.env.AUTO_DELETE = 'hnr'; w.items = [ready(1), ready(2), ready(3)]; w.hnr = hnrPage(hnrRow(1, '-'), hnrRow(2, '5 óra'));
  let p = await preview(); assert.deepEqual(p.planned.map(x => x.ncoreId), ['1']);
  process.env.HNR_DELETE_UNLISTED = '1'; p = await preview(); assert.deepEqual(p.planned.map(x => x.ncoreId), ['1', '3']);
  w.hnr = hnrPage(); assert.match((await live()).skipped, /HnR-lista nem megbízható/); assert.equal(count('controltorrent'), 0);
});

test('HnR-mentő: egyszer tölt vissza, a más néven bent lévő tétel helyet foglal', async () => {
  process.env.HNR_RESCUE = '1'; w.hnr = hnrPage(hnrRow(1, '5 óra'), hnrRow(2, '5 óra'), hnrRow(3, '5 óra'), hnrRow(4, '-'));
  w.items = [ready(1, { name: 'Kezi.Nev' })];
  const p = await preview(); assert.equal(count('createtorrent'), 0);
  assert.deepEqual(Object.fromEntries(p.rescue.map(r => [r.ncoreId, r.status])), { 1: 'már a TorBoxban van (más néven)', 2: 'visszatöltené', 3: 'várakozik (korlát: 2 egyszerre)' });
  const r = await live(); assert.deepEqual(w.added, [[itemName(2, hashFor(2)), '2']]); assert.match(r.rescue.find(x => x.ncoreId === '2').status, /még nem igazolt/);
  await live(); assert.equal(count('createtorrent'), 1);
});

test('HnR-mentő: a név szerint egyező, de más tartalmú tétel nem számít bent lévőnek', async () => {
  process.env.HNR_RESCUE = '1'; w.hnr = hnrPage(hnrRow(1, '5 óra')); w.items = [ready(9, { name: 'ncore-1' })];
  await live(); assert.equal(count('createtorrent'), 1);
});

test('HnR-mentő: hibás sor, ismeretlen hash vagy bizonytalan művelet mellett nincs további hozzáadás', async () => {
  process.env.HNR_RESCUE = '1'; process.env.HNR_RESCUE_MAX = '1'; w.hnr = hnrPage(hnrRow(1, '5 óra'), hnrRow(2, '5 óra'));
  w.items = [null]; assert.match((await live()).skipped, /hibás sor/);
  w.items = [{ id: 1, name: 'x', hash: null }]; assert.match((await live()).rescue[0].status, /ismeretlen hash/);
  assert.equal(count('createtorrent'), 0);
  w.items = []; w.on = op => op === 'createtorrent' && ok(null, 500);
  const r = await live(); assert.equal(count('createtorrent'), 1); assert.match(r.rescue[0].status, /bizonytalan/); assert.match(r.rescue[1].status, /várakozik/);
});

test('always + HnR-mentő: nincs törlés-visszatöltés ciklus', async () => {
  Object.assign(process.env, { AUTO_DELETE: 'always', HNR_RESCUE: '1' }); w.hnr = hnrPage(hnrRow(1, '5 óra')); w.items = [ready(1)];
  for (let i = 0; i < 3; i++) { const r = await live(); assert.match(r.kept[0].reason, /seedelni kell/); w.advance(48 * HOUR); }
  assert.equal(count(...WRITES), 0);
  process.env.HNR_RESCUE = '0'; assert.equal((await live()).deleted.length, 1); // always önmagában nem nézi a HnR-t
});

// ---------- 5.1 forrás ----------

test('Aláírt név: csak a saját hash-ével és tokenjével érvényes', () => {
  const t = ready(321); assert.ok(isSigned(t));
  assert.ok(!isSigned({ ...t, hash: hashFor(322) })); assert.ok(!isSigned({ ...t, name: t.name.replace('321', '322') })); assert.ok(!isSigned({ ...t, name: 'ncore-321' }));
  process.env.ADDON_TOKEN = 'masik-token-000000000'; assert.ok(!isSigned(t));
  process.env.ADDON_TOKEN = ''; assert.equal(itemName(321, hashFor(321)), 'ncore-321'); assert.ok(!isSigned({ ...t, name: 'ncore-321' }));
});

test('A1 – Idegen tartalmú ncore-321 tétel sosem indul, a valódi igen', async () => {
  w.items = [ready(999, { id: 40, name: 'ncore-321' })];
  assert.equal((await play(321)).status, 302);
  assert.deepEqual(w.picked, [5321, 0]); assert.equal(w.added.length, 1); // a helyes torrent került be és indult
  resetLibrary(); w.items = [ready(321, { id: 41, name: 'ncore-321' })]; w.calls = [];
  assert.equal((await play(321)).status, 302); assert.deepEqual(w.picked, [41, 0]);
  assert.deepEqual(w.calls, ['mylist', 'download', 'myitem', 'requestdl']);
});

test('Aláírt tétel nCore-hiba alatt is indul, a puszta név alapján megállunk', async () => {
  w.on = op => op === 'download' && new Response('', { status: 502 });
  w.items = [ready(321)]; assert.equal((await play(321)).status, 302);
  w.items = [ready(321, { name: 'ncore-321' })];
  const r = await play(321); assert.equal(r.status, 409); assert.match(r.body, /azonosításhoz/); assert.equal(count('createtorrent'), 0);
});

test('A friss lekérés nem cserélheti ki a kiválasztott torrentet', async () => {
  w.items = [ready(321)];
  for (const [fresh, status] of [[{ hash: hashFor(9) }, 502], [{ hash: null }, 502], [{ id: 1 }, 503]]) {
    w.fresh = ready(321, fresh); assert.equal((await play(321)).status, status, JSON.stringify(fresh));
  }
  assert.equal(count('requestdl'), 0);
  w.fresh = undefined; assert.equal((await play(321)).status, 302);
});

test('E1 – A kizárási táblázat minden sora', async () => {
  w.results = [result(1), result(2, { seeders: 1 })]; w.items = [ready(1), ready(2)];
  process.env.BLOCKED_EPISODES = `${hashFor(1).toUpperCase()}:003:01 , ncore-0077:1:1`;
  assert.deepEqual((await streams()).map(idOf), [2]);
  assert.equal((await play(1)).status, 409); assert.equal(count('requestdl', ...WRITES), 0);
  assert.equal((await play(1, 3, 2)).status, 302); assert.deepEqual(w.picked, [5001, 1]);
  assert.equal((await play(2)).status, 302);
  assert.equal((await play(77, 1, 1)).status, 409);
  process.env.BLOCKED_EPISODES = 'ncore-77:1:1';
  assert.deepEqual((await streams()).map(idOf), [1, 2]); assert.equal((await play(1)).status, 302);
});

test('A3/A4 – Epizódszám nélkül sorozat nem indul, film igen', async () => {
  w.items = [ready(1)]; let r = await call('/play/1'); assert.equal(r.status, 409); assert.match(r.body, /évad és epizód kell/);
  process.env.BLOCKED_EPISODES = `ncore-5:3:1,${hashFor(6)}:3:1`; w.items = [];
  for (const id of [5, 6]) assert.equal((await call('/play/' + id)).status, 409);
  assert.equal(count('requestdl', ...WRITES), 0);
  w.items = [ready(7, { files: [{ id: 3, name: 'Film.2024.1080p.mkv', size: 9e9 }, { id: 4, name: 'Film-sample.mkv', size: 1e7 }] })];
  assert.equal((await call('/play/7?i=tt1')).status, 302); assert.deepEqual(w.picked, [5007, 3]);
});

test('Dupla epizód: a kizárt résszel közös fájl nem indul, és az ok látszik', async () => {
  w.results = [result(1)]; w.items = [ready(1, { files: [{ id: 0, name: 'Show.S03E01E02.mkv', size: 5 }, { id: 1, name: 'Show.S03E03.mkv', size: 5 }] })];
  process.env.BLOCKED_EPISODES = 'ncore-1:3:1';
  const [s] = await streams('3:2'); assert.doesNotMatch(s.name, /⚡/); assert.match(s.title, /kizárt 1\. részt is tartalmazza/); assert.equal(s.behaviorHints.bingeGroup, undefined);
  assert.match((await play(1, 3, 2)).body, /nem választható szét/); assert.equal(count('requestdl'), 0);
  assert.equal((await play(1, 3, 3)).status, 302);
});

test('Több egyforma jelölt: nem méret dönt, hanem a felhasználó választ', async () => {
  w.results = [result(1)];
  w.items = [ready(1, { files: [{ id: 0, name: 'A/Show.S03E01.mkv', size: 9000 }, { id: 5, name: 'B/Show.S03E01.mkv', size: 10 }, { id: 6, name: 'B/Show.S03E02.mkv', size: 10 }] })];
  const rows = await streams(); assert.deepEqual(rows.map(s => new URL(s.url).searchParams.get('f')), ['0', '5']);
  assert.ok(rows.every(s => s.behaviorHints.bingeGroup === undefined));
  const r = await play(1); assert.equal(r.status, 409); assert.match(r.body, /fájlonként választhatsz/);
  assert.equal((await play(1, 3, 1, '&f=5')).status, 302); assert.deepEqual(w.picked, [5001, 5]);
  assert.equal((await play(1, 3, 1, '&f=6')).status, 409); // másik rész nem csempészhető be
  assert.equal((await play(1, 3, 1, '&f=5&f=0')).status, 400);
});

test('Sorrend: igazoltan kész, valószínű, ismeretlen, végül a gyanús források', async () => {
  w.results = [result(1, { seeders: 9 }), result(2, { seeders: 8 }), result(3, { seeders: 1 }), result(4, { seeders: 2 })];
  w.items = [waiting(1, 'stalled (no seeds)'), ready(3), ready(4, { name: 'ncore-4' })];
  const rows = await streams(); assert.deepEqual(rows.map(idOf), [3, 4, 2, 1]);
  assert.deepEqual(rows.map(s => /⚡/.test(s.name)), [true, false, false, false]);
  assert.equal(rows[0].behaviorHints.filename, 'Show.S03E01.mkv'); assert.match(rows[1].title, /Valószínűleg kész/);
});

// ---------- 5.2 fájlnevek ----------

test('Fájlnevek: a kért részt választja, vagy megmondja, miért nem', () => {
  const one = (names, s, e) => { const r = selectFile(names.map((name, id) => ({ id, name, size: 1e9 - id })), s, e); return r.file ? r.file.id : r.reason; };
  const cases = [
    [['x/Show.S03E02.mkv', 'x/Show.S03E01.mkv'], 3, 1, 1], [['Show.3x02.mkv', 'Show.3x01.mkv'], 3, 1, 1], [['Show.S03E01E02.mkv'], 3, 2, 0], [['Show.S03E01-E02.mkv'], 3, 2, 0], [['Show.S03E01-02.mkv'], 3, 3, 'none'],
    [['Season 3/E01.mkv', 'Season 3/E02.mkv'], 3, 1, 0], [['3. évad/EP02.mkv', '3. évad/EP01.mkv'], 3, 1, 1], [['III. évad/01. rész.mkv', 'III. évad/02. rész.mkv'], 3, 2, 1],
    [['Show/301.mkv', 'Show/302.mkv'], 3, 2, 1], [['Show/S03/Show.02.mkv'], 3, 1, 'none'], [['Show\\S02\\01.mkv', 'Show\\S03\\01.mkv'], 3, 1, 1], [['Show_S03/Show_01_HUN.mkv', 'Show_S03/Show_02_HUN.mkv'], 3, 1, 0],
    [['24/S01/24.01.mkv', '24/S01/24.02.mkv'], 1, 2, 1], [['S03/Show.2008.1080p.x264.DD5.1.10bit.mkv'], 3, 10, 0], [['S03/Show.2008.1080p.x264.7.1.02.mkv'], 3, 1, 'none'],
    [['S02/Show.S03E01.mkv'], 3, 1, 'conflict'], [['S03/Show.S00E01.mkv'], 0, 1, 0], [['S01-S07/01.mkv', 'S01-S07/02.mkv'], 3, 1, 'none'], [['S03/Show.S03.mkv'], 3, 1, 'none'], [['valami.mkv'], 3, 1, 0],
    [['Show.S03E02/abc.mkv'], 3, 1, 'none'], [['A/Show.S03E01.mkv', 'B/Show.S03E01.mkv'], 3, 1, 'ambiguous'], [['Show.S03E01.srt', 'Show.S03E01.nfo'], 3, 1, 'none'],
  ];
  for (const [names, s, e, want] of cases) { assert.equal(one(names, s, e), want, `${names} S${s}E${e}`); if (names.length > 1 && typeof want === 'number') assert.equal(one([...names].reverse(), s, e), names.length - 1 - want, 'fordított sorrend: ' + names); }
});

test('Fájlszűrés: a minta és az előzetes kiesik, a hasonló című film nem', () => {
  const keep = names => playable(names.map(([name, size = 9e9], id) => ({ id, name, size }))).map(f => f.id);
  assert.deepEqual(keep([['The.Sample.2012.mkv'], ['Trailer.Park.Boys.S01E01.mkv'], ['Film.mkv'], ['Film-sample.mkv'], ['Sample/film.mkv'], ['trailer.mp4'], ['Extras/x.mkv'], ['f.nfo'], ['f.srt'], ['ures.mkv', 0]]), [0, 1, 2]);
  assert.deepEqual(keep([['Film-sample.mkv', 1e7]]), []); assert.deepEqual(keep([['The.Sample.mkv', 4e9]]), [0]);
  assert.deepEqual(playable([{ id: '0', name: 'a.mkv' }, { id: -1, name: 'a.mkv' }, { name: 'a.mkv' }, null]), []); assert.deepEqual(playable(null), []);
});

test('Film: főfilm, kétlemezes kiadás és válogatás', () => {
  const pick = files => { const r = selectFile(files.map(([name, size], id) => ({ id, name, size })), null, null); return r.file ? r.file.id : r.reason; };
  assert.equal(pick([['bonusz.mkv', 1e8], ['Film.mkv', 8e9]]), 1); assert.equal(pick([['film.cd2.avi', 7.1e8], ['film.cd1.avi', 7e8]]), 1);
  assert.equal(pick([['A.2001.mkv', 8e9], ['B.2003.mkv', 9e9]]), 'ambiguous'); assert.equal(pick([['S03/01.mkv', 8e9], ['S03/02.mkv', 1e8]]), 'episode'); assert.equal(pick([]), 'none');
  assert.equal(pick([['Dune.Part.1.mkv', 8e9], ['Dune.Part.2.mkv', 8e9]]), 'ambiguous');
});

test('E2 – A hét évados csomag az 1–7. évadra találat, a 8.-ra nem', () => {
  const name = 'Demo_Show_Seven_Seasons_S01-S07_HUN_ENG_subs_HUN_ENG';
  for (let s = 0; s <= 9; s++) assert.equal(matchesEpisode(name, s, 1), s >= 1 && s <= 7, String(s));
  for (const n of ['Show.1999.1080p.x264.DD5.1', 'Film.1920x1080.H.265.10bit']) assert.deepEqual(parseEpisodeInfo(n), {}, n);
});

// ---------- 6.1 állapotok ----------

test('Állapotok: eltérő írásmód, ellentmondó jelzők és üres mezők', () => {
  const f = { files: S03 }, c = (state, o = {}) => classify({ download_state: state, ...o });
  for (const [s, want] of Object.entries({ 'Checking Resume Data': 'checking', checking_resume_data: 'checking', CHECKINGDL: 'checking', 'Stalled (No Seeds)': 'stalled', metaDL: 'metadata', 'missing files': 'failed', inactive: 'failed', uploading: 'processing', cached: 'processing', completed: 'processing', queuedDL: 'queued' })) assert.equal(c(s), want, s);
  assert.equal(c('completed', { ...f, progress: 1 }), 'processing'); assert.equal(c('x', { ...f, download_finished: true, download_present: false }), 'processing');
  assert.equal(c('x', { ...f, download_finished: false, download_present: true }), 'unknown'); assert.equal(c('x', { files: [], download_finished: true, download_present: true }), 'processing');
  assert.equal(c('x', { ...f, download_finished: 'true', download_present: 'true' }), 'unknown');
  assert.equal(c('checkingUP', { ...f, download_finished: true, download_present: true }), 'available'); assert.equal(c('missingFiles', { ...f, download_finished: true, download_present: true }), 'failed');
  assert.equal(classify({ download_state: null }), 'unknown'); assert.equal(classify(null), 'unknown');
});

test('Kész torrent a kért videó nélkül: nincs villám és nincs linkkérés', async () => {
  w.results = [result(1)]; w.items = [ready(1, { files: [S03[1]] })];
  const [s] = await streams(); assert.doesNotMatch(s.name, /⚡/); assert.match(s.title, /Nincs benne a kért videó/);
  assert.equal((await play(1)).status, 404); assert.equal(count('requestdl'), 0);
});

test('D1/E2 – Kétperces ellenőrzés: csak olvas, nem jósol, nem állít trackerhibát', async () => {
  w.items = [waiting(1, 'checkingResumeData', { seeds: 0, peers: 0, download_speed: 0, eta: 7776000, created_at: at(2 / 60) })];
  const d = JSON.parse((await call('/status?id=1&format=json')).body), i = d.items[0];
  assert.deepEqual([i.phase, i.etaSeconds, i.createdMinutesAgo, i.observed.samples, i.source], ['checking', null, 2, 1, 'friss']);
  const text = (await call('/status?tid=5001')).body;
  assert.match(text, /nem becsülhető/); assert.match(text, /0 peer ilyenkor még nem trackerhiba/); assert.match(text, /valódi kezdete ismeretlen/);
  assert.equal((await play(1)).status, 503); assert.equal(count('requestdl', ...WRITES), 0);
});

test('Az állapot időtartama megfigyelésből jön, a küszöb beállítható', async () => {
  process.env.STALL_WARN_MINUTES = '20'; w.items = [waiting(1, 'checkingResumeData', { created_at: at(500) })];
  const look = async () => JSON.parse((await call('/status?format=json')).body).items[0];
  let i = await look(); assert.equal(i.observed.minutes, 0); assert.doesNotMatch(i.advice, /ügyfélszolgálat/);
  w.advance(25 * 60e3); i = await look(); assert.deepEqual([i.observed.unchangedMinutes, i.observed.samples], [25, 2]); assert.match(i.advice, /25 perce ugyanezt látom.*ügyfélszolgálat/);
  w.items[0].progress = 0.1; i = await look(); assert.equal(i.observed.unchangedMinutes, 0); assert.doesNotMatch(i.advice, /ügyfélszolgálat/);
  w.items[0].download_state = 'downloading'; assert.equal((await look()).observed.minutes, 0);
});

test('/status: TorBox ID-vel csak egy tételt kér, a hibajelentés név és hash nélküli', async () => {
  w.items = [waiting(1, 'stalledDL', { name: 'Kezi.Csomag', seeds: 0, peers: null })];
  const r = JSON.parse((await call('/status?tid=5001&format=json')).body);
  assert.deepEqual(w.calls, ['myitem']); assert.equal(r.list, null); assert.equal(r.items[0].name, 'Kezi.Csomag'); assert.equal(r.items[0].torboxPeers, null);
  assert.match(r.items[0].report, /TorBox torrent ID: 5001/); assert.ok(!r.items[0].report.includes('Kezi') && !r.items[0].report.includes(hashFor(1)));
  const text = (await call('/status?tid=5001')).body;
  for (const line of r.items[0].report.split('\n').filter(l => !/Checked|Observed/.test(l))) assert.ok(text.includes(line), line);
  assert.equal((await call('/status?tid=1')).status, 200); assert.equal((await call('/status?tid=x')).status, 400); assert.equal((await call('/status?tid=1&id=1')).status, 400);
  assert.match((await call('/status?id=1')).body, /status\?tid=/);
  w.items.push(null); assert.match((await call('/status')).body, /HIÁNYOS \(hibás sor/);
});

test('/status böngészőben: mobilon olvasható, a tartalom nem futtatható', async () => {
  w.items = [waiting(1, 'downloading', { name: '<script>alert(1)</script>' })];
  const r = await call('/status', { headers: { accept: 'text/html,*/*' } });
  assert.match(r.headers['content-type'], /text\/html/); assert.match(r.body, /viewport/); assert.ok(!r.body.includes('<script>')); assert.match(r.headers['content-security-policy'], /default-src 'none'/);
});

test('Hibás beállításba írt titok sehol nem jelenik meg', async () => {
  const leak = 'nagyon-titkos-ertek-987';
  Object.assign(process.env, { BLOCKED_EPISODES: `ncore-1:1:1,${leak}`, KEEP_HOURS: leak, CLEANUP_ALLOW: leak, AUTO_DELETE: leak, TORBOX_SEED: leak });
  const out = [(await call('/')).body, (await call('/status')).body, (await call('/status?format=json')).body, (await call('/cleanup')).body, logs.join('\n')].join('\n');
  assert.ok(!out.includes(leak)); assert.match(out, /HIBÁS BLOCKED_EPISODES bejegyzés sorszáma: 2/); assert.match(out, /HIBÁS BEÁLLÍTÁS: KEEP_HOURS/);
});

// ---------- 6.2 kérések ----------

test('Átmeneti hibák után folytat, tartós hibánál véges időn belül megáll', async () => {
  process.env.PLAY_WAIT_SECONDS = '60'; w.items = [ready(1)];
  const faults = { 404: () => ok(null, 404), null: () => ok(null), 429: () => ok(null, 429, { 'retry-after': '5' }), 502: () => ok(null, 502), 503: () => ok(null, 503, { 'retry-after': new Date(T0 + 1e6).toUTCString() }),
    504: () => ok(null, 504), csonka: () => new Response('{"success":true,"da'), 'nem JSON': () => new Response('<html>'), hálózat: () => { throw new TypeError('fetch failed'); } };
  for (const [name, fault] of Object.entries(faults)) {
    let n = 0; w.on = op => op === 'myitem' && n++ === 0 && fault();
    const r = await play(1); assert.equal(r.status, name === '503' ? 503 : 302, name); // a 503 a határidőn túli várakozást kért
    w.on = op => op === 'myitem' && fault(); w.slept = 0;
    assert.ok([404, 503].includes((await play(1)).status), name); assert.ok(w.slept <= 60e3, name);
  }
  assert.equal(count(...WRITES), 0);
});

test('Félbeszakadt választörzs: hálózati hiba, nem siker', async () => {
  w.items = [ready(1)]; let n = 0;
  w.on = op => op === 'mylist' && n++ === 0 && new Response(new ReadableStream({ pull(c) { c.error(new TypeError('terminated')); } }));
  assert.equal((await play(1)).status, 302); assert.equal(count('mylist'), 2);
});

test('Hibás letöltési linkre soha nincs átirányítás', async () => {
  w.items = [ready(1)];
  for (const link of [null, '', {}, 'nem url', 'http://cdn.invalid/a', 'javascript:alert(1)', 'https://u:p@cdn.invalid/a', 'https://cdn.invalid/a\r\nx: y', 'https://localhost/a', ' https://cdn.invalid/a']) {
    w.link = link; const r = await play(1); assert.equal(r.status, 502, JSON.stringify(link)); assert.equal(r.headers.location, undefined);
  }
  w.link = 'https://cdn.invalid/a?sig=1'; const r = await play(1); assert.equal(r.status, 302); assert.match(r.headers['cache-control'], /no-store/); assert.ok(!logs.join().includes('sig=1'));
});

test('Bizonytalan hozzáadás: csonka siker, már létező tétel és várólista mellett sincs vak ismétlés', async () => {
  w.on = op => op === 'createtorrent' && new Response('{"success":tr');
  assert.equal((await play(1)).status, 503); assert.equal((await play(1)).status, 503); assert.equal(count('createtorrent'), 1);
  w.advance(61e3); w.on = op => (op === 'getqueued' ? ok(null, 500) : null);
  assert.match((await play(1)).body, /várólistája most nem olvasható/); assert.equal(count('createtorrent'), 1);
  w.on = null; w.queued = [{ id: 1, hash: hashFor(1) }]; assert.match((await play(1)).body, /várólistáján/); assert.equal(count('createtorrent'), 1);
  w.queued = []; assert.equal((await play(1)).status, 302); assert.equal(count('createtorrent'), 2); // tiszta helyzetben újra próbálható
});

test('DUPLICATE_ITEM: a késve láthatóvá váló tételt használja', async () => {
  let n = 0;
  w.on = op => {
    if (op === 'createtorrent') return ok(null, 409, {}, { error: 'DUPLICATE_ITEM' });
    if (op === 'mylist' && count('createtorrent') && n++ === 1) w.items = [ready(1)];
  };
  assert.equal((await play(1)).status, 302); assert.equal(count('createtorrent'), 1);
});

test('Hozzáadás után a listában még nem látszó tételt nem adja hozzá újra', async () => {
  w.on = op => op === 'mylist' && ok([]);
  assert.equal((await play(1)).status, 302); assert.equal((await play(1, 3, 2)).status, 302); assert.equal(count('createtorrent'), 1);
});

test('Az aktív letöltési korlát érthető üzenetet ad', async () => {
  w.on = op => op === 'createtorrent' && ok(null, 429, {}, { error: 'ACTIVE_LIMIT' });
  const r = await play(1); assert.equal(r.status, 503); assert.match(r.body, /egyszerre aktív letöltéseinek korlátját/); assert.equal(count('createtorrent'), 1);
});

test('Megszakítás: a kilépő néző nem állítja le a másikat, a magára maradt várakozás megszűnik', async () => {
  let release; const gate = new Promise(r => { release = r; });
  w.on = op => op === 'download' && gate.then(() => null);
  const open = () => { const res = Object.assign(new EventEmitter(), { writeHead(s) { this.status = s; }, end() { this.writableEnded = true; } });
    return { res, done: handle({ method: 'GET', url: `/${TOKEN}/play/1?s=3&e=1`, headers: { host: 'x' } }, res) }; };
  const a = open(), b = open(); await new Promise(r => setTimeout(r, 20));
  a.res.emit('close'); await a.done; release(); await b.done;
  assert.equal(b.res.status, 302); assert.equal(count('createtorrent'), 1); assert.notEqual(a.res.status, 302);

  process.env.PLAY_WAIT_SECONDS = '285'; w.on = null; w.items = [waiting(1, 'downloading')]; w.calls = [];
  const c = open(); await new Promise(r => setTimeout(r, 1)); c.res.emit('close'); await c.done;
  const n = count('myitem'); await new Promise(r => setTimeout(r, 20)); assert.equal(count('myitem'), n);
});

test('Közös művelet: mindenki a saját határidejéig vár', async () => {
  Object.assign(clock, realClock);
  const job = () => once('kozos', async () => { await sleep(80); return 'kész'; });
  const [short, long] = await Promise.allSettled([withBudget(20, job), withBudget(2000, job)]);
  assert.equal(short.reason?.name, 'TimeoutError'); assert.equal(long.value, 'kész');
});

test('A memóriatároló mérete és élettartama korlátos', () => {
  const m = new TtlMap(3, 1000); for (let i = 0; i < 10; i++) m.set(i, i);
  assert.equal(m.size, 3); assert.equal(m.get(0), undefined); assert.equal(m.get(9), 9); w.advance(1000); assert.equal(m.get(9), undefined);
});

// ---------- 8. belépés, titkok, útvonalak ----------

test('Lejárt munkamenet: a párhuzamos kérések egyszer lépnek be újra', async () => {
  w.results = [result(1)]; await streams(); w.calls = [];
  let expired = 2;
  w.on = op => op === 'search' && expired-- > 0 && new Response(null, { status: 302, headers: { location: 'login.php' } });
  const r = await Promise.all([streams(), streams()]); assert.ok(r.every(x => x.length === 1));
  assert.equal(count('login.php'), 2); // egy GET és egy POST
  // A később érkező régi átirányítás sem dobja el a közben megszerzett munkamenetet.
  w.calls = []; let k = 0;
  w.on = async op => {
    if (op !== 'search' || ++k > 2) return null;
    if (k === 2) while (count('login.php') < 2 || k < 3) await new Promise(r => setTimeout(r, 1));
    return new Response(null, { status: 302, headers: { location: 'login.php' } });
  };
  await Promise.all([streams(), streams()]); assert.equal(count('login.php'), 2);
});

test('Captcha és hurkolt átirányítás: világos hiba, nincs végtelen próbálkozás', async () => {
  w.on = (op, q, o) => op === 'login.php' && o.method === 'POST' && new Response('<div class="g-recaptcha">', { status: 200 });
  for (let i = 0; i < 3; i++) assert.match((await streams())[0].title, /captchát kér/);
  assert.equal(count('login.php'), 2);
  w.advance(61e3); w.on = null; w.results = [result(1)]; assert.equal(idOf((await streams())[0]), 1);
  w.calls = []; w.on = op => op === 'search' && new Response(null, { status: 302, headers: { location: 'login.php' } });
  assert.match((await streams())[0].title, /munkamenet nem jött létre/); assert.ok(w.calls.length <= 5);
});

test('Hidegindítás NCORE_PASSKEY nélkül, régi k paraméterrel: a kulcsot a szerver keresi meg', async () => {
  delete process.env.NCORE_PASSKEY;
  w.on = op => op === 'details' && new Response(`<a href="torrents.php?action=download&amp;id=1&amp;key=${KEY}">x</a>`);
  const r = await call('/play/1?k=regi-hamis-kulcs&s=3&e=1'); assert.equal(r.status, 302); assert.ok(!JSON.stringify(r).includes(KEY));
});

test('Csonka .torrentből nem készül hash', () => {
  const good = Buffer.from('d8:announce3:abc4:infod6:lengthi1e4:name3:321ee');
  assert.equal(infoHash(good), hashFor(321));
  for (let n = 0; n < good.length; n++) assert.throws(() => infoHash(good.subarray(0, n)), String(n));
  assert.throws(() => infoHash(Buffer.concat([good, Buffer.from('x')]))); assert.throws(() => infoHash(Buffer.from('d4:infoi1ee')));
});

test('Időpontok: időzóna nélkül UTC, hibás értéknél nincs találgatás', () => {
  assert.equal(timestamp('2026-12-31T10:00:00'), Date.parse('2026-12-31T10:00:00Z')); assert.equal(timestamp('2026-12-31T10:00:00.123456+01:00'), Date.parse('2026-12-31T09:00:00.123Z')); assert.equal(timestamp('2026-12-31 10:00:00+0000'), Date.parse('2026-12-31T10:00:00Z'));
  for (const v of [null, undefined, 0, 1767175200, '', '2026', 'tegnap', '2026-13-45T10:00:00Z']) assert.equal(timestamp(v), null, String(v));
});

test('Vercel-átírás és helyi útvonal ugyanazt adja', async () => {
  w.results = [result(1)]; w.items = [ready(1), waiting(2, 'downloading')];
  for (const path of ['/manifest.json', '/', '/configure', '/cleanup', '/cleanup?run=1', '/status?format=json', '/status?id=2', '/status?tid=5002', '/stream/series/tt1:3:1.json', '/play/1?i=tt1&s=3&e=1', '/play/1?i=tt1&s=3', '/nincs']) {
    _resetObservations(); const a = await call(path); _resetObservations(); const b = await call(path, { vercel: true });
    assert.deepEqual([b.status, b.body, b.headers.location], [a.status, a.body, a.headers.location], path);
  }
  assert.equal(JSON.parse((await call('/manifest.json')).body).id, 'hu.sajat.ncore.torbox');
});

test('Valódi HTTP-kiszolgálón: manifest, hibás token és megszakított lejátszás', async t => {
  const server = http.createServer(handle).listen(0, '127.0.0.1'); await event(server, 'listening'); t.after(() => server.close());
  const get = path => http.get({ host: '127.0.0.1', port: server.address().port, path, agent: false });
  const status = async path => { const [res] = await event(get(path), 'response'); res.resume(); return res.statusCode; };
  assert.equal(await status(`/${TOKEN}/manifest.json`), 200); assert.equal(await status('/rossz/manifest.json'), 401); assert.equal(await status('/%E0%A4%A'), 400);
  process.env.PLAY_WAIT_SECONDS = '285'; w.items = [waiting(1, 'downloading')]; clock.sleep = (ms, signal) => realClock.sleep(10, signal);
  const req = get(`/${TOKEN}/play/1?s=3&e=1`); req.on('error', () => {}); while (count('myitem') < 2) await new Promise(r => setTimeout(r, 5));
  req.destroy(); await new Promise(r => setTimeout(r, 50)); const n = count('myitem'); await new Promise(r => setTimeout(r, 60)); assert.equal(count('myitem'), n);
});
