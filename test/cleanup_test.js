// Automatikus törlés tesztje: nCore Hit'n'Run oldal + TorBox lista/törlés hamis fetch-csel.
import assert from 'node:assert/strict';

Object.assign(process.env, {
  ADDON_TOKEN: 'titok', NCORE_USERNAME: 'u', NCORE_PASSWORD: 'p', TORBOX_API_KEY: 'k',
  AUTO_DELETE: 'hnr', KEEP_HOURS: '24', CRON_SECRET: 'cronkulcs',
});

const hoursAgo = h => new Date(Date.now() - h * 3600e3).toISOString();
const TORRENTS = [
  { id: 1, name: 'ncore-111', created_at: hoursAgo(72), download_finished: true, download_present: true, files: [{ id: 0 }] }, // letelt HnR -> törlés
  { id: 2, name: 'ncore-222', created_at: hoursAgo(72), download_finished: true, download_present: true, files: [{ id: 0 }] }, // még seedelni kell
  { id: 3, name: 'ncore-333', created_at: hoursAgo(5), download_finished: true, download_present: true, files: [{ id: 0 }] },  // friss -> marad
  { id: 4, name: 'ncore-444', created_at: hoursAgo(72), download_finished: true, download_present: true, files: [{ id: 0 }] }, // nincs a listán -> marad
  { id: 5, name: 'Sajat.Film.2020', created_at: hoursAgo(500), download_finished: true, download_present: true, files: [{ id: 0 }] }, // nem az addoné
];
const HNR = `<div class="hnr_all"><div class="hnr_tname"><a href="torrents.php?action=details&id=111">Film A</a></div><div class="hnr_ttimespent">-</div></div>
<div class="hnr_all2"><div class="hnr_tname"><a href="torrents.php?action=details&amp;id=222">Film B</a></div><div class="hnr_ttimespent">31 óra</div></div>
<div class="hnr_all"><div class="hnr_tname"><a href="torrents.php?action=details&id=555">Törölt C</a></div><div class="hnr_ttimespent">40 óra</div></div>
<div class="hnr_all2"><div class="hnr_tname"><a href="torrents.php?action=details&id=666">Törölt D</a></div><div class="hnr_ttimespent">12 óra</div></div>
<div class="hnr_all"><div class="hnr_tname"><a href="torrents.php?action=details&id=888">Kézzel betett E</a></div><div class="hnr_ttimespent">5 óra</div></div>`;
const tor = name => { const info = `d6:lengthi1e4:name${name.length}:${name}e`; return Buffer.from(`d4:info${info}e`); };
const { createHash } = await import('node:crypto');
const hashOf = name => createHash('sha1').update(`d6:lengthi1e4:name${name.length}:${name}e`).digest('hex');
TORRENTS.push({ id: 6, name: 'Kezi.Nev', hash: hashOf('e888'), created_at: hoursAgo(1), download_finished: true, download_present: true, files: [{ id: 0 }] });
const added = [];

const deleted = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host === 'ncore.pro') {
    if (u.pathname === '/login.php' && opts.method !== 'POST') return new Response('', { headers: { 'set-cookie': 'PHPSESSID=x' } });
    if (u.pathname === '/login.php') return new Response('', { status: 302, headers: { location: 'index.php' } });
    if (u.pathname === '/hitnrun.php') { assert.equal(u.searchParams.get('showall'), 'true'); return new Response(HNR); }
    if (u.pathname === '/torrents.php' && u.searchParams.get('action') === 'download') return new Response(tor('e' + u.searchParams.get('id')));
  }
  if (u.host === 'api.torbox.app') {
    if (u.pathname.endsWith('/torrents/mylist')) return Response.json({ success: true, data: TORRENTS });
    if (u.pathname.endsWith('/torrents/createtorrent')) {
      added.push({ name: opts.body.get('name'), seed: opts.body.get('seed') });
      return Response.json({ success: true, data: { torrent_id: 99 } });
    }
    if (u.pathname.endsWith('/torrents/controltorrent')) {
      const b = JSON.parse(opts.body); assert.equal(b.operation, 'delete'); deleted.push(b.torrent_id);
      return Response.json({ success: true, data: null });
    }
  }
  throw new Error('Váratlan kérés: ' + url);
};

const { handle } = await import('../lib/router.js');
const call = (path, headers = {}) => new Promise(r => handle({ method: 'GET', url: path, headers: { host: 'x', ...headers } },
  { writeHead(s) { this.s = s; }, end(b) { r({ status: this.s, json: () => JSON.parse(b) }); } }));

const dry = (await call('/titok/cleanup?dry=1')).json();
assert.deepEqual(dry.deleted.map(d => d.ncoreId), ['111']);
assert.equal(deleted.length, 0, 'előnézet nem töröl');
const reasons = Object.fromEntries(dry.kept.map(k => [k.ncoreId, k.reason]));
assert.match(reasons['222'], /seedelni kell még \(31 óra\)/);
assert.match(reasons['333'], /megtartva/);
assert.match(reasons['444'], /nincs a Hit'n'Run listán/);
assert.ok(!dry.kept.some(k => k.name === 'Sajat.Film.2020'), 'saját torrenthez nem nyúl');
console.log('ok  előnézet: csak a letelt HnR-ű, 24 óránál régebbi addon-torrent törölhető');

assert.equal((await call('/cron/cleanup')).status, 401, 'cron titok nélkül tiltva');
const cron = (await call('/cron/cleanup', { authorization: 'Bearer cronkulcs' })).json();
assert.deepEqual(deleted, [1]);
assert.equal(cron.deleted.length, 1);
console.log('ok  Vercel Cron: titokkal fut, és csak az 1-es torrentet törli');

process.env.AUTO_DELETE = 'always';
deleted.length = 0;
await call('/titok/cleanup');
assert.deepEqual(deleted.sort(), [1, 2, 4], 'always mód: HnR nélkül, de a 24 órás megtartás marad');
console.log('ok  AUTO_DELETE=always: minden 24 óránál régebbi addon-torrent');

// ---- HnR-mentő ----
process.env.AUTO_DELETE = 'hnr'; process.env.HNR_RESCUE = '1'; process.env.HNR_RESCUE_MAX = '2';
deleted.length = 0;
const rdry = (await call('/titok/cleanup?dry=1')).json();
const st = Object.fromEntries(rdry.rescue.map(r => [r.ncoreId, r.status]));
assert.equal(st['555'], 'visszatöltené');
assert.match(st['666'], /várakozik \(korlát: 2/, '222 már seedel + 555 = 2, a 666 vár');
assert.equal(st['888'], 'már a TorBoxban van (más néven)');
assert.equal(added.length, 0, 'előnézet nem tölt vissza');
console.log('ok  HnR-mentő előnézet: 555 visszatöltené, 666 vár (korlát), 888 már bent van más néven');

const real = (await call('/titok/cleanup')).json();
assert.deepEqual(added, [{ name: 'ncore-555', seed: '2' }]);
console.log('ok  HnR-mentő: ncore-555 visszatöltve seed=2-vel');
console.log('\nTakarítás tesztjei sikeresek.');
