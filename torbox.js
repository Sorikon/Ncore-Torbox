// TorBox API: torrent hozzáadás (seed beállítással), állapot, letöltési link.
import { classify } from './status.js';
import { cfg } from './config.js';
import { hashOf } from './proof.js';
import { timedFetch, readBody, retryAfter, remaining, sleep } from './net.js';

const BASE = 'https://api.torbox.app/v1/api';
const PAGE = 1000;
const MAX_PAGES = 20;

// A 429 nemcsak kéréskorlátot jelenthet. Ezeknél a várakozás önmagában nem feltétlenül segít.
const KNOWN = {
  ACTIVE_LIMIT: 'Elérted a TorBox egyszerre aktív letöltéseinek korlátját.',
  MONTHLY_LIMIT: 'Elérted a TorBox havi korlátját.',
  COOLDOWN_LIMIT: 'A TorBox várakozási időt írt elő a fiókodnak.',
  DOWNLOAD_TOO_LARGE: 'A torrent nagyobb, mint amit a TorBox-csomagod enged.',
  PLAN_RESTRICTED_FEATURE: 'Ehhez magasabb TorBox-csomag kell.',
  BAD_TOKEN: 'A TorBox nem fogadta el a TORBOX_API_KEY értékét.',
  NO_AUTH: 'Hiányzik a TORBOX_API_KEY.',
  AUTH_ERROR: 'A TorBox elutasította a hozzáférést.',
  DOWNLOAD_SERVER_OFFLINE: 'A fájlt tároló TorBox-szerver nem elérhető.',
};

async function request(path, opts) {
  const res = await timedFetch(BASE + path, {
    redirect: 'error', // a kulcs ne kerülhessen más címre
    ...opts,
    headers: { authorization: `Bearer ${cfg.torboxKey}`, ...(opts.headers || {}) },
  }, opts.method === 'POST' ? 30000 : 12000);
  const text = await readBody(res, 'text');
  let json = null;
  try { json = JSON.parse(text); } catch { /* lent kezeljük */ }
  const op = `TorBox ${path.split('?')[0]}`;
  if (res.ok && (json === null || typeof json !== 'object' || (json.success !== false && !('data' in json)))) {
    throw Object.assign(new Error(`${op}: csonka vagy értelmezhetetlen válasz`), { code: 'BAD_RESPONSE' });
  }
  if (!res.ok || json.success === false) {
    const code = typeof json?.error === 'string' ? json.error : undefined;
    const err = new Error(KNOWN[code] || `${op}: ${json?.detail || code || `HTTP ${res.status}`}`);
    throw Object.assign(err, { code, status: res.status, retryAfter: retryAfter(res.headers) });
  }
  return json.data;
}

async function tb(path, opts = {}) {
  try { return await request(path, opts); }
  catch (err) {
    // Csak olvasó kérés ismételhető, egyszer. A POST kimenetele bizonytalan lehet.
    const again = !opts.method && (['NETWORK', 'BAD_RESPONSE'].includes(err.code) || err.status === 502 || err.status === 504);
    if (!again || remaining() < 3000) throw err;
    await sleep(500);
    return request(path, opts);
  }
}

const REASONS = {
  null: 'a TorBox üres (null) választ adott', schema: 'ismeretlen válaszforma', row: 'hibás sor a listában',
  duplicate: 'ismétlődő azonosító', shifted: 'a lista lapozás közben megváltozott', stuck: 'a lapozás nem halad',
  conflict: 'ugyanaz az azonosító két oldalon eltérő adatokkal szerepel', limit: 'túl sok oldal', page: 'egy oldal nem tölthető le',
};
const validId = id => Number.isSafeInteger(id) && id > 0;

// Ugyanaz a tétel-e két oldalon. Csak a változatlan adatok számítanak: a hash és a létrehozás ideje. A név, a százalék,
// a sebesség és a kapcsolatszám közben jogosan változhat. Ha csak az egyik példánynak van hash-e, az is ellentmondás.
const sameItem = (a, b) => hashOf(a) === hashOf(b) && (a.created_at ?? null) === (b.created_at ?? null);

// Egy teljes végigolvasás. A következő oldal eggyel korábbról indul: ha az átfedő elem nem ugyanaz, a lista elcsúszott.
async function readPages() {
  const items = new Map();
  let reason = null, error, firstId, last;
  const done = r => ({ items: [...items.values()], complete: !(reason ??= r), reason, error });
  for (let page = 0; page < MAX_PAGES; page++) {
    const offset = page * (PAGE - 1);
    let data;
    try { data = await tb(`/torrents/mylist?bypass_cache=true&limit=${PAGE}&offset=${offset}`); }
    catch (err) {
      if (page === 0 || err.code === 'CLIENT_GONE') throw err;
      error = err;
      return done('page');
    }
    if (data === null) return done(page === 0 ? 'null' : 'page');
    if (!Array.isArray(data) || data.length > PAGE) return done('schema');
    let rows = data;
    if (page > 0) {
      if (!last || data[0]?.id !== last.id) return done(data[0]?.id === firstId ? 'stuck' : 'shifted');
      if (!sameItem(last, data[0])) return done('conflict');
      rows = data.slice(1);
    }
    for (const t of rows) {
      if (!t || typeof t !== 'object' || !validId(t.id)) { reason ??= 'row'; continue; }
      if (items.has(t.id)) { reason ??= 'duplicate'; continue; } // az elsőt tartjuk meg, a lista viszont nem teljes
      items.set(t.id, t);
    }
    if (data.length < PAGE) return done(null);
    firstId ??= data[0]?.id;
    last = data.at(-1);
  }
  return done('limit');
}

/**
 * A teljes lista. complete=false esetén a "nincs a listában" nem bizonyíték, ilyenkor nincs hozzáadás, törlés
 * és visszatöltés. A garancia határa: az oldalak átfedése az elcsúszást jelzi, de egy lapozás közben eltűnt és máshol
 * megjelent tételt nem feltétlenül. Ezért törlés előtt mindig külön friss lekérés is történik. Az ismétlődés, az elcsúszás, az ellentmondás és a null egyszeri újraolvasást kap. Az első oldal hibája kivétel.
 */
export async function myList() {
  let list = await readPages();
  if (['duplicate', 'shifted', 'conflict', 'null'].includes(list.reason) && remaining() > 5000) {
    await sleep(300);
    list = await readPages();
  }
  return { ...list, reasonText: REASONS[list.reason] || '', hashless: list.items.filter(t => !hashOf(t)).length };
}

// Nem látható tételnél null. Más azonosítójú választ nem fogad el.
export async function getTorrent(id) {
  let t;
  try { t = await tb(`/torrents/myitem?id=${encodeURIComponent(id)}&bypass_cache=true`); }
  catch (e) {
    if (e.status === 404 && (!e.code || e.code === 'ITEM_NOT_FOUND')) return null;
    throw e;
  }
  if (t == null) return null;
  if (typeof t !== 'object' || t.id !== id) {
    throw Object.assign(new Error('A TorBox nem a kért tételt adta vissza.'), { code: 'BAD_RESPONSE' });
  }
  return t;
}

/**
 * A várólista. Visszaad: { hashes, complete, reasonText }. Kivételt dob, ha nem érhető el.
 * Csak az üres tömb és a minden sorában érvényes hash-t tartalmazó lista teljes. Minden más esetben
 * a "nincs a várólistán" nem állítható, a látható hash-ek viszont felhasználhatók.
 */
export async function queuedHashes() {
  const data = await tb('/queued/getqueued?type=torrent&bypass_cache=true');
  if (!Array.isArray(data)) return { hashes: new Set(), complete: false, reasonText: data === null ? 'üres (null) válasz' : 'ismeretlen válaszforma' };
  const found = data.map(hashOf);
  const bad = found.filter(h => !h).length;
  return { hashes: new Set(found.filter(Boolean)), complete: !bad && data.length < PAGE,
    reasonText: bad ? 'hibás sor' : data.length < PAGE ? '' : 'túl hosszú lista' };
}

export async function createTorrent(buf, name, seed = cfg.seed) {
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: 'application/x-bittorrent' }), `${name}.torrent`);
  fd.append('seed', String(seed));
  fd.append('allow_zip', 'false');
  fd.append('name', name);
  return tb('/torrents/createtorrent', { method: 'POST', body: fd });
}

export async function requestLink(torrentId, fileId) {
  const q = new URLSearchParams({
    token: cfg.torboxKey,
    torrent_id: String(torrentId),
    file_id: String(fileId),
    zip_link: 'false',
  });
  return tb(`/torrents/requestdl?${q}`);
}

export function isReady(t) {
  return classify(t) === 'available';
}

export async function deleteTorrent(torrentId) {
  return tb('/torrents/controltorrent', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ torrent_id: Number(torrentId), operation: 'delete' }),
  });
}
