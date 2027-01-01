// Az 1.1.2 regressziós próbái (D1–D3, F2–F4, U1 és a hozzájuk tartozó szélső esetek). Minden külső válasz szimulált, az óra kiszámítható, a teszt nem használ hálózatot.
// A tiltó próbák mellett mindig van pozitív kontroll: egyetlen feltétel megváltoztatására a művelet végbemegy.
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

// ---------- D1 dátumok ----------

test('D1 – Dátumok: csak létező naptári nap és óra fogadható el, az időzóna előtt ellenőrizve', () => {
  const good = { '2024-02-29T12:00:00Z': '2024-02-29T12:00:00.000Z', '2026-02-28T23:59:59.999999Z': '2026-02-28T23:59:59.999Z', '2026-12-31T23:30:00-01:00': '2027-01-01T00:30:00.000Z',
    '2026-03-01T00:30:00+01:00': '2026-02-28T23:30:00.000Z', '2026-01-01 00:00:00.5+0530': '2025-12-31T18:30:00.500Z', '2026-04-30T00:00:00': '2026-04-30T00:00:00.000Z' };
  for (const [v, want] of Object.entries(good)) assert.equal(new Date(timestamp(v)).toISOString(), want, v);
  for (const v of ['2026-02-29T12:00:00Z', '2026-02-30T12:00:00Z', '2026-04-31T12:00:00Z', '2026-13-01T12:00:00Z', '2026-00-10T12:00:00Z', '2026-01-00T12:00:00Z', '2026-01-01T24:00:00Z',
    '2026-01-01T12:60:00Z', '2026-01-01T12:00:60Z', '2026-01-01T12:00:00+15:00', '2026-01-01T12:00:00+01:60', '2026-02-30T23:30:00-01:00', '2026-01-01T12:00:00.Z', '0001-01-01T00:00:00Z', '2100-02-29T00:00:00Z']) assert.equal(timestamp(v), null, v);
});

test('D1 – Törlés: hibás dátum bármelyik válaszban megtartást és konkrét okot jelent', async () => {
  process.env.AUTO_DELETE = 'always';
  const bad = '2026-02-30T12:00:00Z', good = '2026-02-28T12:00:00Z';
  const cases = [[bad, undefined, /nem létező létrehozási idő/], [null, undefined, /hiányzó létrehozási idő/], ['2028-02-29T12:00:00Z', undefined, /jövőbeli/],
    [good, bad, /friss válaszban a létrehozási ideje/], [good, null, /friss válaszban a létrehozási ideje/], [good, '2026-02-27T12:00:00Z', /közben megváltozott/]];
  for (const [first, fresh, why] of cases) {
    w.items = [ready(1, { created_at: first })]; w.fresh = fresh === undefined ? undefined : ready(1, { created_at: fresh });
    const r = await live(); assert.match(r.kept[0].reason, why); assert.deepEqual([r.deleted.length, count('controltorrent')], [0, 0]);
  }
  w.fresh = undefined; w.items = [ready(1, { created_at: good }), ready(2, { created_at: bad })];
  const r = await live(); assert.deepEqual([r.deleted.map(x => x.ncoreId), r.kept.map(x => x.ncoreId), count('controltorrent')], [['1'], ['2'], 1]); // a hibás csak saját magát tartja meg
});

// ---------- D2 HnR ----------

test('D2 – Időmező: a dokumentált és a feltételezett alakok, minden más ismeretlen', () => {
  assert.deepEqual(durationOf('-'), { done: true });
  for (const v of ['36ó 5p', '16ó 14p', '45p']) assert.deepEqual(durationOf(v), { done: false }, v);                     // élő oldalról dokumentált
  for (const v of ['2n 3ó', '3 nap 4 óra', '31 óra', '5 perc', '36ó5p', '120 óra', '90 perc', '30 mp', '0p']) assert.deepEqual(durationOf(v), { done: false }, v); // feltételezett
  for (const v of ['', ' ', '--', '–', 'HTTP 500', '500', '0.000', '12 GB', '5 óra múlva', 'hiba 5p', '5p 2ó', '2ó 99p', '2n 30ó', '5 x', 'n/a', '2027-01-01', '1e3p']) assert.equal(durationOf(v), null, v);
});

// Az élő oldal dokumentált szerkezete: külön tároló, egérkezelők és az idő belső <span>-ban. A tartalom kitalált.
const liveRow = (id, left, cls = 'hnr_all') => `<div class="${cls}" onmouseover="this.className='hnr_hl'" onmouseout="this.className='${cls}'">
  <div class="hnr_tname"><a href="torrents.php?action=details&id=${id}" onclick="torrent(${id}); return false;" title="Proba"><nobr>Proba</nobr></a></div>
  <div class="hnr_tstart">23 órája</div><div class="hnr_tlastactive">10 perce</div><div class="hnr_tseed"><span class="stopped">Seed</span></div>
  <div class="hnr_tup">0 B</div><div class="hnr_tdown">482.71 MiB</div><div class="hnr_ttimespent"><span class="stopped">${left}</span></div><div class="hnr_tratio"><span class="stopped">0.000</span></div></div>`;
const livePage = (...rows) => `<html><body><div class="hnr_torrents">${rows.join('\n')}<div style="clear:both;"></div></div></body></html>`;

test('D2 – Az élő oldal szerkezete olvasható, és a takarítás valóban működik rajta', async () => {
  const p = parseHitAndRun(200, livePage(liveRow(1, '-', 'hnr_all2'), liveRow(2, '36ó 5p')));
  assert.deepEqual([p.complete, [...p.status]], [true, [['1', { done: true, remaining: '-' }], ['2', { done: false, remaining: '36ó 5p' }]]]);
  process.env.AUTO_DELETE = 'hnr'; w.items = [ready(1), ready(2)]; w.hnr = livePage(liveRow(1, '-', 'hnr_all2'), liveRow(2, '36ó 5p'));
  const r = await live(); assert.deepEqual([r.deleted.map(x => x.ncoreId), count('controltorrent')], [['1'], 1]); assert.match(r.kept[0].reason, /36ó 5p/);
});

test('D2 – Egyetlen ismeretlen időmező minden rajta alapuló törlést és mentést leállít', async () => {
  Object.assign(process.env, { AUTO_DELETE: 'hnr', HNR_DELETE_UNLISTED: '1', HNR_RESCUE: '1' });
  w.items = [ready(1), ready(4)];
  for (const wrong of ['HTTP 500', '', '500', '<b>5</b> x', '<div>5p</div>']) {
    w.hnr = livePage(liveRow(1, '-'), liveRow(2, '5ó 1p'), liveRow(3, wrong));
    const r = await live(); assert.match(r.skipped, /ismeretlen időmező|értelmezhetetlen sor/, wrong); assert.equal(count(...WRITES), 0, wrong);
  }
  w.hnr = livePage(liveRow(1, '-'), liveRow(2, '5ó 1p'));
  const r = await live(); assert.deepEqual([r.deleted.map(x => x.ncoreId), w.added.length], [['1', '4'], 1]);
});

test('D2 – Ellentmondó érvényes sorok közül a tartozás számít', async () => {
  process.env.AUTO_DELETE = 'hnr'; w.items = [ready(1)];
  for (const rows of [['-', '5ó 1p'], ['5ó 1p', '-']]) { w.hnr = livePage(...rows.map(x => liveRow(1, x))); assert.match((await live()).kept[0].reason, /seedelni kell/); }
  assert.equal(count('controltorrent'), 0);
});

// ---------- D3 lapozás ----------

test('D3 – Átfedő sor: a hash és a létrehozás ideje számít, a pillanatnyi adatok nem', async () => {
  const base = { id: 999, hash: hashFor(7), created_at: at(50), name: 'x', progress: 0.1, download_speed: 1, seeds: 1 };
  const setupPages = (second, times = Infinity) => {
    let n = 0; w.calls = [];
    w.items = [ready(1), ...Array.from({ length: 998 }, (_, i) => ({ id: i + 1, hash: hashFor(100 + i) })), base];
    w.on = (op, q) => op === 'mylist' && q.get('offset') === '999' && n++ < times && ok([second]);
  };
  for (const change of [{}, { progress: 0.9, download_speed: 99, seeds: 0, peers: 5 }, { name: 'atnevezve' }, { hash: hashFor(7).toUpperCase() }]) {
    setupPages({ ...base, ...change }); const l = await myList(); assert.deepEqual([l.complete, l.items.length, count('mylist')], [true, 1000, 2], JSON.stringify(change));
  }
  process.env.AUTO_DELETE = 'always'; process.env.HNR_RESCUE = '1'; w.hnr = livePage(liveRow(3, '5ó'));
  for (const change of [{ hash: hashFor(8) }, { hash: null }, { hash: 'rossz' }, { created_at: at(1) }]) {
    setupPages({ ...base, ...change }); const l = await myList();
    assert.deepEqual([l.complete, l.reason, count('mylist')], [false, 'conflict', 4], JSON.stringify(change)); assert.match(l.reasonText, /eltérő adatokkal/);
    assert.match((await live()).skipped, /eltérő adatokkal/); assert.equal((await play(55)).status, 503); assert.equal(count(...WRITES), 0);
  }
  setupPages({ ...base, hash: hashFor(8) }, 1); // az újraolvasás már egyezik
  const r = await live(); assert.deepEqual([r.deleted.map(x => x.ncoreId), w.added.length], [['1'], 1]);
});

test('D3 – Mindkét oldalon hiányzó hash: a lista használható, de a mentő nem következtet belőle', async () => {
  process.env.HNR_RESCUE = '1'; w.hnr = livePage(liveRow(3, '5ó'));
  w.items = Array.from({ length: 1001 }, (_, i) => ({ id: i + 1, hash: i === 999 ? null : hashFor(100 + i) }));
  const l = await myList(); assert.deepEqual([l.complete, l.hashless], [true, 1]);
  assert.match((await live()).rescue[0].status, /ismeretlen hash/); assert.equal(count('createtorrent'), 0);
});

// ---------- F2–F4 lista és lejátszás együtt ----------

test('F2 – Közös fájl évadjelölés nélkül: a kizárt rész a párját is megállítja, máshol nem', async () => {
  for (const id of [hashFor(1), 'ncore-1']) {
    process.env.BLOCKED_EPISODES = `${id}:3:1`;
    for (const f of ['Show.E01-E02.mkv', 'Show.E01E02.mkv', 'Show.E01-02.mkv', '01-02. rész.mkv', 'Show/S03/E01-E02.mkv', 'Show\\S03\\E01-E02.mkv', 'Show.S03E01-S03E02.mkv', 'Show.3x01-02.mkv', 'Show.3x01-3x02.mkv', 'Show.S03E01-E02/abc.mkv', 'E01-E05.mkv']) {
      refused(await both([f], 3, 2), /kizárt 1\. részt is tartalmazza/, `${id} ${f}`);
    }
  }
  plays(await both(['Show.E01.mkv', 'Show.E02.mkv'], 3, 2), 1, 'külön fájl');
  plays(await both(['Show.E01-E02.mkv'], 4, 2, { name: 'Show.S04' }), 0, 'másik évad');
  process.env.BLOCKED_EPISODES = `${hashFor(9)}:3:1`; plays(await both(['Show.E01-E02.mkv'], 3, 2), 0, 'másik kiadás');
  process.env.BLOCKED_EPISODES = 'ncore-1:0:1'; refused(await both(['Show.E01-E02.mkv'], 0, 2, { name: 'Show.S00' }), /kizárt 1\. részt/, '0. évad');
  process.env.BLOCKED_EPISODES = ''; plays(await both(['Show.E01-E02.mkv'], 3, 2), 0, 'kizárás nélkül');
});

test('F2 – Kézi fájlválasztás és régi link sem kerüli meg a közös fájl tiltását', async () => {
  process.env.BLOCKED_EPISODES = 'ncore-1:3:1';
  const files = ['A/Show.E01-E02.mkv', 'B/Show.E02.mkv'];
  const r = await both(files, 3, 2); assert.deepEqual(r.rows.map(x => new URL(x.url).searchParams.get('f')), ['1']); // csak a használható marad
  assert.match((await play(1, 3, 2, '&f=0')).body, /kizárt 1\. részt/); assert.equal((await play(1, 3, 2, '&f=1')).status, 302); assert.deepEqual(w.picked, [5001, 1]);
  w.calls = []; for (const q of ['?s=3&e=2', '?k=regi&s=3&e=2', '?s=3&e=2&f=0']) assert.equal((await call('/play/1' + q)).status, 409); assert.equal(count('requestdl'), 0);
});

test('F2 – Több évados csomagban az évad nélküli fájl nem kap feltételezett évadot', async () => {
  for (const [files, name] of [[['S01/E05.mkv', 'S03/E06.mkv', 'E01-E02.mkv'], 'Show.Complete'], [['E01-E02.mkv', 'E03.mkv'], 'Show_S01-S07_HUN']]) refused(await both(files, 3, 2, { name }), /több évad van/, name);
  plays(await both(['S01/01.mkv', 'S03/02.mkv', 'S03/01.mkv'], 3, 1, { name: 'Show_S01-S07_HUN' }), 2, 'egyértelmű mappák');
  plays(await both(['S00/E01.mkv', 'E01.mkv'], 3, 1), 1, 'a különkiadás nem teszi több évadossá');
});

test('F3 – A részt jelölő mappa és a fájl száma együtt számít, mindkét elválasztóval', async () => {
  for (const sep of ['/', '\\']) for (const f of ['Show.S03E01/02.mkv', 'Show.S03E01/302.mkv', 'Show.S03E01/E02.mkv', 'Show.S03E01/S03/02.mkv']) for (const e of [1, 2]) {
    refused(await both([f.replaceAll('/', sep)], 3, e), /ellentmond/, `${f} E${e}`);
  }
  for (const f of ['Show.S03E01/01.mkv', 'Show.S03E01/301.mkv', 'Show.S03E01/abc.mkv', 'Show.S03E01/E01.mkv', 'Show\\S03E01\\01.mkv']) plays(await both([f], 3, 1), 0, f);
  plays(await both(['Show/S03/01.mkv', 'Show/S03/02.mkv'], 3, 2), 1, 'évadmappa');
  plays(await both(['Show/S02/01.mkv', 'Show/S03/01.mkv', 'Show/S04/01.mkv'], 3, 1, { name: 'Show.S02-S04' }), 1, 'több évad azonos nevekkel');
  refused(await both(['Show/S02/301.mkv'], 3, 1), /ellentmond/, '301 a 2. évad mappájában');
});

test('F4 – Technikai jelölés nem tartományvég, a valódi dupla rész megmarad', async () => {
  const one = ['-10bit', '-12bit', '-10-bit', '-10 bit', '-10bits', '-1080p', '-720p', '-264', '-x264', '-24fps', '-23.976fps', '-700MB', '-5.1', '-HUN', '.10bit', '_10bit'];
  for (const t of one) for (const ep of ['S03E01', '3x01', 'E01']) {
    const i = parseEpisodeInfo(`Show.${ep}${t}.mkv`); if (ep !== 'E01') assert.deepEqual([i.episode, i.episodeTo], [1, 1], ep + t);
    assert.equal(selectFile([{ id: 0, name: `Show.${ep}${t}.mkv` }], 3, 1).file?.id, 0, ep + t);
    for (const e of [3, 5, 10, 12]) assert.equal(selectFile([{ id: 0, name: `Show.${ep}${t}.mkv` }], 3, e).file, null, `${ep}${t} E${e}`);
  }
  for (const t of ['S03E01-02', 'S03E01-E02', 'S03E01E02', 'S03E01.E02', 'S03E01-02.10bit', 'S03E01-02-1080p', 'S03E01-02v2', 'S03E01+02', 'S03E01-S03E02', '3x01-02', '3x01-3x02']) {
    const i = parseEpisodeInfo(`Show.${t}.mkv`); assert.deepEqual([i.episode, i.episodeTo], [1, 2], t);
    assert.ok(matchesEpisode(`Show.${t}`, 3, 2), t); assert.ok(!matchesEpisode(`Show.${t}`, 3, 3), t);
  }
  assert.ok(matchesEpisode('Show.S03E01-10bit', 3, 1)); assert.ok(!matchesEpisode('Show.S03E01-10bit', 3, 3)); assert.deepEqual(parseEpisodeInfo('Show.S03E01-S04E02').episodeTo, 1);
  plays(await both(['Show.S03E01-10bit.mkv'], 3, 1, { name: 'Show.S03E01-10bit' }), 0, 'első rész');
  refused(await both(['Show.S03E01-10bit.mkv'], 3, 3), /Nincs benne a kért videó/, 'harmadik rész');
});

test('Összetartozó puszta számpárból nem választ, és a kizárás a kérés értelmezését követi', () => {
  assert.equal(selectFile([{ id: 0, name: 'S03/01-12.mkv' }], 3, 1).file, null);
  const f = [{ id: 0, name: 'Show.101.mkv' }], of = e => episodesIn(f, f[0], 1, e);
  assert.deepEqual([of(1), of(101), of(2)], [{ season: 1, from: 1, to: 1 }, { season: 1, from: 101, to: 101 }, null]);
});

test('Még le nem töltött csomag: kiírja, mikor ellenőrizhető a rész, és kizárt résszel nem indul magától', async () => {
  w.results = [result(1, { release_name: 'Show.S03' }), result(2, { release_name: 'Show.S03E02' })];
  let [a, b] = await streams('3:2'); assert.match(a.title, /csak a letöltés után/); assert.ok(a.behaviorHints.bingeGroup); assert.doesNotMatch(b.title, /letöltés után/);
  process.env.BLOCKED_EPISODES = 'ncore-1:3:1'; [a] = await streams('3:2'); assert.equal(a.behaviorHints.bingeGroup, undefined);
  w.on = op => { if (op === 'createtorrent') { w.items = [ready(1, { files: [{ id: 0, name: 'Show.E01-E02.mkv', size: 9 }] })]; return ok({ torrent_id: 5001 }); } };
  const r = await play(1, 3, 2); assert.equal(r.status, 409); assert.match(r.body, /kizárt 1\. részt/); assert.equal(count('requestdl'), 0);
});

// ---------- U1 várólista ----------

test('U1 – A várólista csak üres tömbként vagy hibátlan sorokkal igazol hiányt', async () => {
  const h = hashFor(1);
  const cases = [[[], true, 0], [[{ hash: h }], true, 1], [null, false, 0], [[null], false, 0], [[{}], false, 0], [[{ hash: 'rossz' }], false, 0], [[{ hash: h }, null], false, 1], [{}, false, 0],
    [Array.from({ length: 1000 }, (_, i) => ({ hash: hashFor(i) })), false, 1000]];
  for (const [data, complete, n] of cases) { w.queued = data; const q = await queuedHashes(); assert.deepEqual([q.complete, q.hashes.size, q.reasonText === ''], [complete, n, complete], JSON.stringify(data)?.slice(0, 60)); }
});

test('U1 – Bizonytalan hozzáadás után csak igazolt hiány mellett megy új kérés', async () => {
  const start = async () => { resetLibrary(); w.calls = []; w.items = []; w.queued = []; w.on = op => op === 'createtorrent' && new Response('{"success":tr'); assert.equal((await play(1)).status, 503); w.advance(61e3); w.on = null; };
  for (const q of [null, [null], [{}], [{ hash: 'rossz' }], [{ hash: hashFor(2) }, null], {}]) {
    await start(); w.queued = q;
    for (let i = 0; i < 3; i++) { const r = await play(1); assert.equal(r.status, 503); assert.match(r.body, /bizonytalan.*nem olvasható megbízhatóan/); assert.equal(r.headers['retry-after'], '300'); w.advance(3600e3); }
    assert.equal(count('createtorrent'), 1, JSON.stringify(q));
  }
  await start(); w.queued = [{ hash: hashFor(1) }, null]; assert.match((await play(1)).body, /várólistáján/); assert.equal(count('createtorrent'), 1); // a látható cél hibás sor mellett is megállít
  await start(); w.queued = [{ hash: hashFor(2) }]; assert.equal((await play(1)).status, 302); assert.equal(count('createtorrent'), 2);
  await start(); w.queued = null; w.items = [ready(1)]; assert.equal((await play(1)).status, 302); assert.equal(count('createtorrent'), 1); // közben megjelent
});

test('U1 – Első próbálkozásnál az olvashatatlan várólista nem akadály, ha a torrentlista hiánytalan', async () => {
  w.queued = null; assert.equal((await play(1)).status, 302); assert.equal(count('createtorrent'), 1);
});

test('U1 – Lejátszás és HnR-mentés együtt: egy hozzáadás, bizonytalanság után egyik sem ismétel', async () => {
  process.env.HNR_RESCUE = '1'; w.hnr = livePage(liveRow(1, '5ó'));
  const [p, c] = await Promise.all([play(1), live()]);
  assert.deepEqual([p.status, count('createtorrent')], [302, 1]); assert.equal(c.rescue.length <= 1, true);
  resetLibrary(); w.calls = []; w.items = []; w.on = op => op === 'createtorrent' && ok(null, 500);
  await Promise.all([play(1), live()]); assert.equal(count('createtorrent'), 1);
  w.on = null; w.queued = [null]; w.advance(61e3);
  const [p2, c2] = await Promise.all([play(1), live()]); assert.equal(p2.status, 503); assert.match(c2.rescue[0].status, /bizonytalan/); assert.equal(count('createtorrent'), 1);
});

// ---------- bizonytalan eredet ----------

test('CLEANUP_ONLY_ALLOWED=1: az aláírt név sem elég, csak a pontos engedély', async () => {
  Object.assign(process.env, { AUTO_DELETE: 'always', CLEANUP_ONLY_ALLOWED: '1' }); w.items = [ready(1)];
  const k = (await live()).kept[0]; assert.match(k.reason, /CLEANUP_ONLY_ALLOWED=1/); assert.equal(count('controltorrent'), 0);
  process.env.CLEANUP_ONLY_ALLOWED = 'igen'; assert.equal((await call('/cleanup', { method: 'POST', headers: bearer })).status, 500); assert.equal(count('controltorrent'), 0);
  process.env.CLEANUP_ONLY_ALLOWED = '1'; process.env.CLEANUP_ALLOW = k.allowEntry; assert.equal((await live()).deleted.length, 1);
});

test('Alapbeállítással semmi nem módosít: nincs törlés és visszatöltés', async () => {
  w.items = [ready(1)]; w.hnr = livePage(liveRow(3, '5ó'));
  assert.match((await live()).skipped, /AUTO_DELETE=off és HNR_RESCUE=0/); assert.equal(count(...WRITES), 0);
});

test('E1 – A programban nincs beépített tiltás: a megadott kiadás csak beállítással zárható ki', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  for (const f of await readdir(new URL('../lib/', import.meta.url))) assert.ok(!(await readFile(new URL('../lib/' + f, import.meta.url), 'utf8')).includes('0123456789abcdef'), f);
});
