// Az 1.1.3 regressziós próbái: több részt jelölő fájlnevek, kizárás mindkét irányban, téves találatok. Minden külső válasz szimulált, az óra kiszámítható, a teszt nem használ hálózatot.
// A tiltó próbák mellett mindig van pozitív kontroll: egyetlen feltétel megváltoztatására a művelet végbemegy.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handle } from '../lib/router.js';
import { _resetObservations } from '../lib/status.js';
import { _reset as resetNcore } from '../lib/ncore.js';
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

// ---------- a 22 vizsgált névforma ----------

// [név, a benne lévő részek]. Az 1.1.3-rc.1 ezek közül 18-nál nem vette észre a kizárt társat.
const PROBED = [
  ['S03/01+02+03. rész.mkv', 1, 2, 3], ['S03/01-02-03. rész.mkv', 1, 2, 3], ['S03/01. és 02. rész.mkv', 1, 2], ['S03/01, 02. rész.mkv', 1, 2],
  ['Show.S03E01,E02.mkv', 1, 2], ['Show.S03E01,02.mkv', 1, 2], ['Show.S03E01–E02.mkv', 1, 2], ['Show.S03E01–02.mkv', 1, 2], ['Show.S03E01-2.mkv', 1, 2],
  ['Show.S03E01 - 02.mkv', 1, 2], ['Show.S03E01 és E02.mkv', 1, 2], ['Show.S03E01~E02.mkv', 1, 2], ['Show.S03E01 & E02.mkv', 1, 2], ['Show.S03E01 + 02.mkv', 1, 2],
  ['Show.3x01, 3x02.mkv', 1, 2], ['Show.S03E01.-.E02.mkv', 1, 2], ['Show.S03E01-E02-E03.mkv', 1, 2, 3], ['Show.S03.E01.&.E02.mkv', 1, 2],
  ['S03/E01 és E02.mkv', 1, 2], ['S03/E01–E02.mkv', 1, 2], ['Show.S03E01[E02].mkv', 1, 2], ['Show.S03E01(02).mkv', 1, 2],
];
const DASHES = ['\u2010', '\u2011', '\u2012', '\u2013', '\u2014', '\u2015', '\u2212', '\uFE58', '\uFE63', '\uFF0D', '\u2043'];
const SPACES = ['\u00A0', '\u2009', '\u202F', '\u3000'];
const GENERAL = [
  ...DASHES.flatMap(d => [[`Show.S03E01${d}E02.mkv`, 1, 2], [`Show.S03E01${d}02.1080p.mkv`, 1, 2], [`S03/01${d}02. rész.mkv`, 1, 2], [`S03/E01 ${d} E03.mkv`, 1, 2, 3]]),
  ...SPACES.flatMap(s => [[`Show S03E01${s}&${s}E02.mkv`, 1, 2], [`S03/01.${s}és${s}02. rész.mkv`, 1, 2]]),
  ...['\uFF0C', '\u3001', ';', '\u2022'].map(c => [`Show.S03E01${c}E02.mkv`, 1, 2]), ['Show.S03E01＋E02.mkv', 1, 2], ['Show.S03E01＆E02.mkv', 1, 2], ['Show.S03E0１-E0２.mkv', 1, 2], ['Show.S03E01\u200B-\u200BE02.mkv', 1, 2],
  ['Show S03E01 and E02.mkv', 1, 2], ['Show S03E01 and 02.mkv', 1, 2], ['Show S03E01 és 02 1080p.mkv', 1, 2], ['Show_S03E01_és_E02.mkv', 1, 2], ['Show S03E01 valamint E02.mkv', 1, 2], ['Show S03E01 meg E02.mkv', 1, 2],
  ['Show S03E01 to E03.mkv', 1, 2, 3], ['Show S03E01 through E03.mkv', 1, 2, 3], ['Show.S03E01, S03E02, S03E03.mkv', 1, 2, 3], ['Show.S03E01, 02 és 03.mkv', 1, 2, 3], ['Show.S03E01,03.mkv', 1, 3], ['Show.S03E01 és E03.mkv', 1, 3],
  ['Season 3/Episodes 1 and 2.mkv', 1, 2], ['Season 3/Episodes 1-3.mkv', 1, 2, 3], ['Season 3/Episode 1 & 2.mkv', 1, 2], ['Season 3/Eps 01-02.mkv', 1, 2], ['3. évad/1-3. rész.mkv', 1, 2, 3], ['3. évad/1., 2. és 3. rész.mkv', 1, 2, 3],
  ['3. évad/1. és 2. epizód.mkv', 1, 2], ['3. évad/Rész 1-2.mkv', 1, 2], ['III. évad/Részek: 01, 02.mkv', 1, 2], ['Show.3x01 és 3x02.mkv', 1, 2], ['Show.3x01–3x03.mkv', 1, 2, 3], ['Show.S03E01 (E02).mkv', 1, 2], ['Show.S03E01][E02.mkv', 1, 2],
  ['Show.S3E1-2.mkv', 1, 2], ['Show.S03E02-E01.mkv', 1, 2], ['Show.S03E01-02-10bit.mkv', 1, 2], ['Show.S03E01, 02.x264.mkv', 1, 2], ['Show.E01-02.2008.1080p.mkv', 1, 2], ['Show.S03E01-02v2.mkv', 1, 2], ['Show.S03E01-03 Cím.mkv', 1, 2, 3], ['Show.S03E01+03 Cím.mkv', 1, 3],
];

test('A 22 vizsgált névforma: a benne lévő rész elindul, a kizárt társ bármelyik irányból megállítja', async () => {
  assert.equal(PROBED.length, 22);
  for (const [name, ...parts] of PROBED) {
    process.env.BLOCKED_EPISODES = '';
    for (const e of parts) plays(await both([name], 3, e), 0, `${name} E${e}`);
    for (const key of [hashFor(1), 'ncore-1']) for (const banned of parts) for (const e of parts.filter(x => x !== banned)) {
      process.env.BLOCKED_EPISODES = `${key}:3:${banned}`;
      refused(await both([name], 3, e), new RegExp(`kizárt ${banned}\\. részt`), `${name}: kért E${e}, kizárt E${banned}`);
    }
  }
});

test('Általános formák: Unicode jelek, kötőszavak, felsorolás és tartomány mindkét irányban', async () => {
  for (const [name, ...parts] of GENERAL) {
    const f = [{ id: 0, name, size: 9e8 }];
    for (let e = 1; e <= 4; e++) assert.equal(selectFile(f, 3, e).file?.id ?? null, parts.includes(e) ? 0 : null, `${name} E${e}`);
    for (const banned of parts) for (const e of parts.filter(x => x !== banned)) {
      process.env.BLOCKED_EPISODES = `ncore-1:3:${banned}`;
      refused(await both([name], 3, e), new RegExp(`kizárt ${banned}\\. részt`), `${name}: kért E${e}, kizárt E${banned}`);
    }
  }
});

test('A fájlban nem szereplő vagy más évadhoz tartozó kizárás nem állít meg semmit', async () => {
  for (const [name, ...parts] of [...PROBED, ...GENERAL]) {
    process.env.BLOCKED_EPISODES = `ncore-1:3:9,ncore-1:4:${parts[1]},ncore-2:3:${parts[1]}`;
    plays(await both([name], 3, parts[0]), 0, name);
  }
});

test('Csak sejtetett második rész: nem választja ki, de ha kizárt, a fájlt megállítja', async () => {
  const cases = ['Show.S03E01 - 02 Cím.mkv', 'Show.S03E01 02.mkv', 'Show.S03E01.02.mkv', 'Show.S03E01 (2).mkv', 'Show.S03E01-2 Cím.mkv', 'Show.S03E01.Cím.S03E02.Másik.mkv', 'Show.S03E01.Cím.E02.Másik.mkv', 'Show.3x01.Cím.3x02.Másik.mkv'];
  for (const name of cases) {
    process.env.BLOCKED_EPISODES = ''; plays(await both([name], 3, 1), 0, name);
    refused(await both([name], 3, 2), /nem egyértelmű/, name + ' E2');
    process.env.BLOCKED_EPISODES = 'ncore-1:3:2'; refused(await both([name], 3, 1), /kizárt 3\. évad 2\. részt is tartalmazhatja/, name + ' kizárt E2');
  }
  // Az "S03E01 - 24" lehet egy 24 című rész is: a saját fájl nyer, hiányzó részhez nem ezt indítja el.
  process.env.BLOCKED_EPISODES = '';
  const titled = ['S03/Show S03E01 - 24.mkv', 'S03/Show S03E05 - Cím.mkv'];
  plays(await both(titled, 3, 1), 0, 'cím E1'); plays(await both(titled, 3, 5), 1, 'cím E5'); refused(await both(titled, 3, 7), /nem egyértelmű/, 'cím E7');
  process.env.BLOCKED_EPISODES = 'ncore-1:3:7'; refused(await both(titled, 3, 1), /kizárt 3\. évad 7\. részt/, 'cím, kizárt E7'); plays(await both(titled, 3, 5), 1, 'cím, kizárt E7, kért E5');
  process.env.BLOCKED_EPISODES = 'ncore-1:4:1'; refused(await both(['Show.S03E10-S04E01.mkv'], 3, 10), /kizárt 4\. évad 1\. részt/, 'évadhatár');
  process.env.BLOCKED_EPISODES = 'ncore-1:3:1'; plays(await both(['Show.S03E10-S04E01.mkv'], 3, 10), 0, 'évadhatár, más kizárás');
});

test('Téves találatok: a technikai jelölés, évszám és cím nem lesz epizód', async () => {
  const tails = ['-1080p', ' - 1080p', ', 1080p', '-720', ' 2160p', '-4K', ' 1920x1080', '-x264', ' - x265', '-264', ' H.264', ' h 265', '-HEVC', ' AV1', '-10bit', ' - 10 bit', ', 8-bit', '-12-bit', ' 5.1', '-5.1', ', 7.1', ' AAC2.0', '-DDP5.1', ' 7.1.4', ' - 6ch', ' 2 ch', '-24fps', ' 23.976 fps', ' - 60 fps',
    ' 128 kbps', '-320', ' - 48kHz', '-700MB', ' 1.4 GB', ' 2008', '-2008', ' - 2024', '.2024.02.03', ' 03.02.2024', ' - 02.03.2024', '-02.03.2024', ' 2024-02-03', '-HDR10', ' HDR10+', ' DV', '-3D', ' [1A2B3C4D]', ' [1080p]', ' (2008)', '-GRP', ' v2', 'v2', ' - 24 óra múlva', ' - 12 majom', '.100.nap', ' - 7 testvér', ' - 101 kiskutya'];
  for (const tail of tails) for (const ep of ['S03E01', '3x01', 'E01']) {
    const name = `Show.${ep}${tail}.mkv`, f = [{ id: 0, name, size: 9e8 }];
    assert.equal(selectFile(f, 3, 1).file?.id, 0, name);
    const has = episodesIn(f, f[0], 3, 1); assert.deepEqual([has.from, has.to, has.members, has.also], [1, 1, undefined, undefined], name);
    for (const e of [2, 3, 5, 7, 8, 10, 12, 24]) assert.equal(selectFile(f, 3, e).file, null, `${name} E${e}`);
  }
  for (const n of ['S03/Show.1080p.x264.DD5.1.10bit.2008.mkv', 'S03/Show 2160p HDR10 7.1.mkv']) assert.equal(episodesIn([{ id: 0, name: n }], { id: 0 }, 3, 1), null, n);
  assert.ok(!matchesEpisode('Show.S03E01.2024.02.03', 3, 2)); assert.ok(!matchesEpisode('Show.S03E01 - 12 majom', 3, 5));
});

test('Kiadásnevek: az új formák a találatok szűrésében is ugyanazt jelentik', () => {
  for (const sep of ['–E02', ', E02', ' és E02', ' - 02', '[E02]', '~E02', ' & 02']) { assert.ok(matchesEpisode('Show.S03E01' + sep, 3, 2), sep); assert.ok(!matchesEpisode('Show.S03E01' + sep, 3, 3), sep); }
  for (const d of DASHES) { const i = parseEpisodeInfo(`Show_S01${d}S07_HUN`); assert.deepEqual([i.seasonFrom, i.seasonTo], [1, 7], d); }
  assert.deepEqual(parseEpisodeInfo('Show.S03E01-S04E02').episodeTo, 1);
});

test('Puszta számok: összekötött párból nem választ, a cím állandó száma nem zavarja', () => {
  const pick = (names, e) => selectFile(names.map((name, id) => ({ id, name })), 3, e).file?.id ?? null;
  for (const n of ['01-02', '01–02', '01, 02', '01 és 02', '01 & 02', '01 - 02', '1+2']) for (const e of [1, 2]) assert.equal(pick([`S03/${n}.mkv`], e), null, n);
  for (const j of ['-', ', ', ' és ', ' - ']) assert.equal(pick([`S03/01${j}02.mkv`, `S03/01${j}03.mkv`], 2), null, j); assert.equal(pick(['S03/01 - 12 majom.mkv'], 1), 0); assert.equal(pick(['S03/01-02.2008.mkv'], 1), null);
  for (const n of ['01 - 24', '01 - 100', '01 and 2 More', '01 - 3,14']) assert.equal(pick([`S03/${n}.mkv`], 1), 0, n);
  assert.equal(pick(['S03/Show.1. epizód.1-2-3.mkv'], 2), null); assert.equal(pick(['S03/Show.1. epizód.1-2-3.mkv'], 1), 0);
  for (const n of ['Show 01.24.2008', 'Show Episode 1.24.2008']) assert.equal(pick([`S03/${n}.mkv`], 5), null, n);
  assert.equal(pick(['S03/24-7 01.mkv', 'S03/24-7 02.mkv'], 2), 1);
  assert.equal(pick(['S03E01-E02/01.mkv', 'S03E01-E02/02.mkv'], 2), 1);
});

test('Külön fájlok és a közös fájl együtt: a tiszta fájl választható marad', async () => {
  process.env.BLOCKED_EPISODES = 'ncore-1:3:1';
  plays(await both(['S03/Show.S03E01, E02.mkv', 'S03/E02.mkv'], 3, 2), 1, 'külön E02');
  plays(await both(['S03/Show.S03E01 és E02.mkv', 'S03/Show.S03E03.mkv'], 3, 3), 1, 'harmadik rész');
});

test('Szélsőséges nevek sem lassítják le vagy állítják le az elemzést', () => {
  const t = Date.now();
  for (const c of ['-', ' - ', ', ', ' és ', '[', '01-', 'E01-', '. ', '1, ', '¤']) for (const head of ['Show.S03E01', 'S03/01', 'E01']) selectFile([{ id: 0, name: head + c.repeat(5000) + '.mkv' }], 3, 2);
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`);
});

// ---------- kiadás ----------

test('Alapértékek és verzió: a törlés és a HnR-mentő kikapcsolva, a verziószámok egyeznek', async () => {
  const { readFile } = await import('node:fs/promises'), read = f => readFile(new URL('../' + f, import.meta.url), 'utf8');
  const version = JSON.parse(await read('package.json')).version;
  assert.equal(version, '1.1.3'); assert.equal(JSON.parse((await call('/manifest.json')).body).version, version); assert.match(await read('CHANGELOG.md'), /^## 1\.1\.3/m);
  const sample = await read('.env.example');
  for (const line of ['AUTO_DELETE=off', 'HNR_RESCUE=0', 'HNR_DELETE_UNLISTED=0', 'CLEANUP_ONLY_ALLOWED=1', 'BLOCKED_EPISODES=', 'ADDON_TOKEN=', 'NCORE_PASSWORD=', 'TORBOX_API_KEY=', 'CRON_SECRET=']) assert.ok(sample.split(/\r?\n/).includes(line), line);
  w.items = [ready(1)]; assert.match((await live()).skipped, /AUTO_DELETE=off és HNR_RESCUE=0/); assert.equal(count(...WRITES), 0);
});
