// Offline teszt: az nCore és a TorBox API-t egy hamis fetch helyettesíti.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

process.env.ADDON_TOKEN = 'titok';
process.env.NCORE_USERNAME = 'u';
process.env.NCORE_PASSWORD = 'p';
process.env.TORBOX_API_KEY = 'tbkey';
process.env.PLAY_WAIT_SECONDS = '20';

const { infoHash } = await import('../lib/bencode.js');
const { pickFile, matchesEpisode } = await import('../lib/media.js');
const { handle } = await import('../lib/router.js');

// --- bencode ---
const info = Buffer.from('d6:lengthi1234e4:name8:film.mkv12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae');
const torrent = Buffer.concat([
  Buffer.from((a => `d8:announce${a.length}:${a}4:info`)('https://t.ncore.sh:2810/abcdef/announce')),
  info,
  Buffer.from('e'),
]);
const expectedHash = createHash('sha1').update(info).digest('hex');
assert.equal(infoHash(torrent), expectedHash);
console.log('ok  infohash');

// --- media ---
assert.ok(matchesEpisode('Show.S02E05.1080p.WEB-DL.HUN', 2, 5));
assert.ok(!matchesEpisode('Show.S02E06.1080p', 2, 5));
assert.ok(matchesEpisode('Show.S02.1080p.WEB-DL.HUN', 2, 5));
assert.ok(!matchesEpisode('Show.S03.1080p', 2, 5));
assert.ok(matchesEpisode('Show.S01-S04.Complete', 2, 5));
const files = [
  { id: 1, name: 'Show.S02/Show.S02E04.mkv', short_name: 'Show.S02E04.mkv', size: 10 },
  { id: 2, name: 'Show.S02/Show.S02E05.mkv', short_name: 'Show.S02E05.mkv', size: 10 },
  { id: 3, name: 'Show.S02/sample.mkv', short_name: 'sample.mkv', size: 1 },
];
assert.equal(pickFile(files, 2, 5).id, 2);
assert.equal(pickFile([{ id: 9, name: 'a.nfo', size: 1 }, { id: 8, name: 'film.mkv', size: 5 }]).id, 8);
console.log('ok  media');

// --- hamis fetch ---
const state = { added: false, polls: 0, createForm: null };
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
  if (u.host === 'ncore.pro') {
    if (u.pathname === '/login.php' && opts.method !== 'POST') {
      return new Response('', { status: 200, headers: { 'set-cookie': 'PHPSESSID=abc; path=/' } });
    }
    if (u.pathname === '/login.php') {
      assert.match(opts.headers.cookie, /PHPSESSID=abc/);
      return new Response('', { status: 302, headers: { location: 'index.php', 'set-cookie': 'nick=u; path=/' } });
    }
    if (u.pathname === '/torrents.php' && u.searchParams.get('jsons') === 'true') {
      assert.equal(u.searchParams.get('mire'), 'tt0111161');
      return json({
        results: [
          { torrent_id: '111', release_name: 'Film.2024.1080p.WEB-DL.HUN', category: 'hd_hun', size: '4294967296', seeders: '50', leechers: '1', download_url: 'https://ncore.pro/torrents.php?action=download&id=111&key=PASS' },
          { torrent_id: '222', release_name: 'Film.2024.2160p.UHD', category: 'hd', size: '21474836480', seeders: '80', leechers: '0', download_url: 'https://ncore.pro/torrents.php?action=download&id=222&key=PASS' },
        ],
        total_results: '2', onpage: 2, perpage: '50',
      });
    }
    if (u.pathname === '/torrents.php' && u.searchParams.get('action') === 'download') {
      assert.equal(u.searchParams.get('key'), 'PASS');
      return new Response(torrent, { status: 200 });
    }
  }
  if (u.host === 'api.torbox.app') {
    assert.equal(opts.headers.authorization, 'Bearer tbkey');
    const p = u.pathname.replace('/v1/api', '');
    const t = { id: 77, hash: expectedHash, name: 'ncore-222', download_present: state.polls >= 1, download_finished: state.polls >= 1, progress: state.polls >= 1 ? 1 : 0.4, files: [{ id: 0, name: 'film.mkv', short_name: 'film.mkv', size: 1234 }] };
    if (p === '/torrents/myitem') {
      assert.equal(u.searchParams.get('id'), '77');
      state.polls++;
      return json({ success: true, data: t });
    }
    if (p === '/torrents/mylist') {
      return json({ success: true, data: state.added ? [t] : [] });
    }
    if (p === '/torrents/createtorrent') {
      state.added = true;
      state.createForm = opts.body;
      return json({ success: true, data: { torrent_id: 77, hash: expectedHash } });
    }
    if (p === '/queued/getqueued') return json({ success: true, data: [] });
    if (p === '/torrents/requestdl') {
      assert.equal(u.searchParams.get('torrent_id'), '77');
      return json({ success: true, data: 'https://cdn.torbox.app/dl/film.mkv' });
    }
  }
  throw new Error('Váratlan kérés: ' + url);
};

function call(path) {
  return new Promise((resolve) => {
    const req = { method: 'GET', url: path, headers: { host: 'x.vercel.app', 'x-forwarded-proto': 'https' } };
    const res = {
      writeHead(status, headers) { this.status = status; this.headers = headers; },
      end(body) { resolve({ status: this.status, headers: this.headers, body }); },
    };
    handle(req, res);
  });
}

// token nélkül 401
assert.equal((await call('/manifest.json')).status, 401);
// Vercel rewrite formátum
const m = await call('/api/index?__path=/titok/manifest.json');
assert.equal(m.status, 200);
assert.equal(JSON.parse(m.body).id, 'hu.sajat.ncore.torbox');
console.log('ok  manifest + token');

const s = await call('/titok/stream/movie/tt0111161.json');
const streams = JSON.parse(s.body).streams;
assert.equal(streams.length, 2);
assert.match(streams[0].name, /4K/); // több seeder elöl
assert.equal(streams[0].url, 'https://x.vercel.app/titok/play/222?i=tt0111161');
assert.ok(!s.body.includes('PASS'), 'a passkey nem kerül a kliensnek adott listába');
assert.match(streams[1].title, /🇭🇺/);
console.log('ok  stream lista');

const pl = await call('/titok/play/222?i=tt0111161');
assert.equal(pl.status, 302, pl.body);
assert.equal(pl.headers.location, 'https://cdn.torbox.app/dl/film.mkv');
assert.equal(state.createForm.get('seed'), '2');
console.log('ok  play -> TorBox hozzáadás (seed=2) -> várakozás -> 302 átirányítás');

// másodszor már nem ad hozzá újra
state.added = true; const before = state.createForm; state.createForm = null;
// a régi, k paraméteres link is működik, de a benne lévő kulcsot a szerver figyelmen kívül hagyja
const pl2 = await call('/titok/play/222?k=PASS');
assert.equal(pl2.status, 302);
assert.equal(state.createForm, null);
console.log('ok  meglévő torrent újrahasználva');
console.log('\nMinden teszt sikeres.');
