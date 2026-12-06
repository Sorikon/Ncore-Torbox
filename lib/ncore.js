// nCore: belépés, IMDb szerinti keresés (jsons=true), .torrent letöltés.
import { cfg } from './config.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export const MOVIE_CATS = ['xvid_hun', 'xvid', 'dvd_hun', 'dvd', 'dvd9_hun', 'dvd9', 'hd_hun', 'hd'];
export const SERIES_CATS = ['xvidser_hun', 'xvidser', 'dvdser_hun', 'dvdser', 'hdser_hun', 'hdser'];

// Meleg Vercel példányon a süti megmarad a hívások között.
const jar = new Map();
let loggedIn = false;

function storeCookies(headers) {
  const list = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : (headers.get('set-cookie') ? [headers.get('set-cookie')] : []);
  for (const line of list) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!value || value === 'deleted') jar.delete(name);
    else jar.set(name, value);
  }
}

function cookieHeader() {
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function raw(path, opts = {}) {
  const res = await fetch(cfg.ncoreUrl + path, {
    redirect: 'manual',
    ...opts,
    headers: { 'user-agent': UA, cookie: cookieHeader(), ...(opts.headers || {}) },
  });
  storeCookies(res.headers);
  return res;
}

function isLoginRedirect(res) {
  const loc = res.headers.get('location') || '';
  return res.status >= 300 && res.status < 400 && /login\.php/i.test(loc);
}

export async function login() {
  jar.clear();
  loggedIn = false;
  // Először munkamenet-süti (PHPSESSID)
  await raw('/login.php');
  const body = new URLSearchParams({
    set_lang: 'hu',
    submitted: '1',
    nev: cfg.ncoreUser,
    pass: cfg.ncorePass,
    ne_leptessen_ki: '1',
  });
  const res = await raw('/login.php', {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const loc = res.headers.get('location') || '';
  if (res.status >= 400 || /login\.php/i.test(loc) || (res.status === 200 && !/index\.php/i.test(loc))) {
    // 200 = a login oldal újra megjelent (pl. captcha vagy rossz jelszó)
    const text = res.status === 200 ? await res.text() : '';
    const captcha = /captcha|recaptcha/i.test(text);
    throw new Error(captcha
      ? 'nCore belépés: captchát kér (adatközponti IP vagy túl sok próbálkozás). Lépj be böngészőből, majd próbáld újra.'
      : `nCore belépés sikertelen (HTTP ${res.status}, ${loc || 'nincs átirányítás'}). Ellenőrizd a felhasználónevet/jelszót.`);
  }
  loggedIn = true;
}

async function authed(path, opts) {
  if (!loggedIn) await login();
  let res = await raw(path, opts);
  if (isLoginRedirect(res)) {
    await login();
    res = await raw(path, opts);
  }
  return res;
}

function toResult(r) {
  const id = String(r.torrent_id ?? r.id ?? '');
  let downloadUrl = r.download_url || '';
  if (!downloadUrl && cfg.ncorePasskey && id) {
    downloadUrl = `${cfg.ncoreUrl}/torrents.php?action=download&id=${id}&key=${cfg.ncorePasskey}`;
  }
  let passkey = '';
  try { passkey = new URL(downloadUrl, cfg.ncoreUrl).searchParams.get('key') || ''; } catch { /* nincs link */ }
  return {
    id,
    passkey,
    name: String(r.release_name ?? r.name ?? ''),
    category: String(r.category ?? ''),
    size: Number(r.size) || 0,
    seeders: Number(r.seeders) || 0,
    leechers: Number(r.leechers) || 0,
    downloadUrl,
  };
}

export async function searchByImdb(imdbId, type, maxPages = 3) {
  const cats = type === 'series' ? SERIES_CATS : MOVIE_CATS;
  const results = [];
  for (let page = 1; page <= maxPages; page++) {
    const params = new URLSearchParams({
      miben: 'imdb',
      tipus: 'kivalasztottak_kozott',
      kivalasztott_tipus: cats.join(','),
      mire: imdbId,
      miszerint: 'seeders',
      hogyan: 'DESC',
      jsons: 'true',
      oldal: String(page),
    });
    const res = await authed(`/torrents.php?${params}`);
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      if (/nincs tal[aá]lat/i.test(text)) break;
      throw new Error(`nCore keresés: nem JSON választ kaptam (HTTP ${res.status}). Lehet, hogy kiléptetett vagy változott az oldal.`);
    }
    const list = Array.isArray(json?.results) ? json.results : [];
    results.push(...list.map(toResult));
    const perPage = Number(json?.perpage) || list.length;
    if (list.length === 0 || list.length < perPage) break;
  }
  return results;
}

// A .torrent fájl letöltése (benne a passkey-es announce URL, így a seedelés a te fiókodhoz számít).
export async function downloadTorrent(ncoreId, passkey) {
  const key = cfg.ncorePasskey || passkey || '';
  const params = new URLSearchParams({ action: 'download', id: String(ncoreId) });
  if (key) params.set('key', key);
  const res = await authed(`/torrents.php?${params}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (res.status !== 200 || buf[0] !== 0x64) {
    throw new Error(`nCore .torrent letöltés sikertelen (HTTP ${res.status}). Ha a passkey hiányzik, add meg az NCORE_PASSKEY változót.`);
  }
  return buf;
}

// Csak tesztekhez
export function _reset() { jar.clear(); loggedIn = false; }

/**
 * nCore Hit'n'Run oldal (hitnrun.php?showall=true) beolvasása.
 * Visszaad: Map<nCoreId, { done: boolean, remaining: string }>
 * done = a hátralévő seedelési idő "-", vagyis a kötelezettség teljesült.
 * (Ugyanazt a jelzést használja, mint a detarkende/stremio-ncore-addon "Hit'n'run checker"-e, MIT.)
 */
export async function hitAndRunStatus() {
  const res = await authed('/hitnrun.php?showall=true');
  const html = await res.text();
  const status = new Map();
  const rowStart = /class=["'](?:[^"']*\s)?hnr_all2?(?:\s[^"']*)?["']/g;
  const starts = [...html.matchAll(rowStart)].map(m => m.index);
  starts.forEach((start, i) => {
    const row = html.slice(start, starts[i + 1] ?? html.length);
    const id = (row.match(/hnr_tname[\s\S]*?href=["'][^"']*[?&;]id=(\d+)/) || [])[1];
    if (!id) return;
    const spent = (row.match(/hnr_ttimespent["'][^>]*>\s*([^<]*?)\s*</) || [])[1] ?? '';
    status.set(id, { done: spent === '-', remaining: spent });
  });
  return status;
}
