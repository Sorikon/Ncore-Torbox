// nCore: belépés, IMDb szerinti keresés (jsons=true), .torrent letöltés.
import { cfg } from './config.js';
import { timedFetch, readBody, retryAfter, once, clock, isTemporary } from './net.js';
import { rememberSecret, logError } from './redact.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export const MOVIE_CATS = ['xvid_hun', 'xvid', 'dvd_hun', 'dvd', 'dvd9_hun', 'dvd9', 'hd_hun', 'hd'];
export const SERIES_CATS = ['xvidser_hun', 'xvidser', 'dvdser_hun', 'dvdser', 'hdser_hun', 'hdser'];

// Meleg Vercel példányon a süti megmarad a hívások között.
const jar = new Map();
let loggedIn = false;
let session = 0;            // belépésenként nő, így egy régi átirányítás nem dobja el az új munkamenetet
let refused = null;         // { until, error }: elutasított belépés után nem próbálkozunk azonnal újra
const REFUSED_MS = 60e3;
// A keresésből vagy az adatlapról megismert letöltési kulcs. Csak a szerver memóriájában él.
let passkey = '';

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
  const res = await timedFetch(cfg.ncoreUrl + path, {
    redirect: 'manual',
    ...opts,
    headers: { 'user-agent': UA, cookie: cookieHeader(), ...(opts.headers || {}) },
  }, 15000);
  storeCookies(res.headers);
  if (res.status === 429 || res.status >= 500) {
    throw Object.assign(new Error(`Az nCore átmenetileg nem elérhető (HTTP ${res.status}).`),
      { status: res.status, retryAfter: retryAfter(res.headers) });
  }
  return res;
}

function isLoginRedirect(res) {
  const loc = res.headers.get('location') || '';
  return res.status >= 300 && res.status < 400 && /login\.php/i.test(loc);
}

// A párhuzamos kérések közös belépést kapnak, hogy ne töröljék egymás sütijét.
export const login = () => once('ncore-login', doLogin);

function refuse(message) {
  const error = new Error(message);
  refused = { until: clock.now() + REFUSED_MS, error };
  throw error;
}

async function doLogin() {
  if (refused && clock.now() < refused.until) throw refused.error;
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
    const text = res.status === 200 ? await readBody(res, 'text') : '';
    const captcha = /captcha|recaptcha/i.test(text);
    refuse(captcha
      ? 'nCore belépés: captchát kér (adatközponti IP vagy túl sok próbálkozás). Lépj be böngészőből, majd próbáld újra.'
      : `nCore belépés sikertelen (HTTP ${res.status}). Ellenőrizd a felhasználónevet/jelszót.`);
  }
  refused = null;
  session++;
  loggedIn = true;
}

async function authed(path, opts) {
  if (!loggedIn) await login();
  const before = session;
  let res = await raw(path, opts);
  if (isLoginRedirect(res)) {
    if (session === before) await login(); // közben más kérés már beléphetett
    res = await raw(path, opts);
    if (isLoginRedirect(res)) refuse('nCore belépés: a munkamenet nem jött létre. Lépj be böngészőből, majd próbáld újra egy perc múlva.');
  }
  return res;
}

// Csak az nCore saját címéről származó kulcsot fogadjuk el.
function learnPasskey(link) {
  try {
    const u = new URL(String(link).replaceAll('&amp;', '&'), cfg.ncoreUrl + '/');
    const key = u.searchParams.get('key') || '';
    if (u.origin !== new URL(cfg.ncoreUrl).origin || !/^[A-Za-z0-9]{4,128}$/.test(key)) return;
    passkey = key;
    rememberSecret(key);
  } catch { /* nincs használható link */ }
}

// A kulcs és a letöltési link szándékosan nem része az eredménynek.
function toResult(r) {
  if (r.download_url) learnPasskey(r.download_url);
  return {
    id: String(r.torrent_id ?? r.id ?? ''),
    name: String(r.release_name ?? r.name ?? ''),
    category: String(r.category ?? ''),
    size: Number(r.size) || 0,
    seeders: Number(r.seeders) || 0,
    leechers: Number(r.leechers) || 0,
  };
}

export async function searchByImdb(imdbId, type, maxPages = 3) {
  const cats = type === 'series' ? SERIES_CATS : MOVIE_CATS;
  const results = new Map(); // oldalak közti elcsúszásnál ugyanaz a találat kétszer is jöhet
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
    let res, text;
    try {
      res = await authed(`/torrents.php?${params}`);
      text = await readBody(res, 'text');
    } catch (err) {
      if (page === 1 || !isTemporary(err)) throw err;
      logError('nCore keresés, további oldal', err); // az első oldal találatai használhatók
      break;
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      if (/nincs tal[aá]lat/i.test(text)) break;
      throw new Error(`nCore keresés: nem JSON választ kaptam (HTTP ${res.status}). Lehet, hogy kiléptetett vagy változott az oldal.`);
    }
    const list = Array.isArray(json?.results) ? json.results : [];
    for (const r of list.filter(Boolean).map(toResult)) if (/^[1-9]\d{0,11}$/.test(r.id) && !results.has(r.id)) results.set(r.id, r);
    const perPage = Number(json?.perpage) || list.length;
    if (list.length === 0 || list.length < perPage) break;
  }
  return [...results.values()];
}

// Új példányon a kulcs még ismeretlen lehet: előbb a cím szerinti keresésből, majd az adatlap linkjéből szerezzük meg.
async function resolvePasskey(ncoreId, imdbId) {
  if (cfg.ncorePasskey) return cfg.ncorePasskey;
  if (!passkey && /^tt\d+$/.test(imdbId || '')) {
    for (const type of ['series', 'movie']) if (!passkey) await searchByImdb(imdbId, type, 1);
  }
  if (!passkey) {
    const res = await authed(`/torrents.php?action=details&id=${ncoreId}`);
    const html = await readBody(res, 'text');
    for (const m of html.matchAll(/href=["']([^"']*action=download[^"']*)["']/g)) learnPasskey(m[1]);
  }
  return passkey;
}

// A .torrent fájl letöltése. A privát kulcsot kizárólag a szerver kezeli.
export async function downloadTorrent(ncoreId, imdbId) {
  for (let attempt = 0; ; attempt++) {
    const key = await resolvePasskey(ncoreId, imdbId);
    const params = new URLSearchParams({ action: 'download', id: String(ncoreId) });
    if (key) params.set('key', key);
    const res = await authed(`/torrents.php?${params}`);
    const buf = Buffer.from(await readBody(res, 'arrayBuffer'));
    if (res.status === 200 && buf[0] === 0x64) return buf;
    // A memóriában lévő kulcs elavulhatott: egyszer újra megszerezzük.
    if (attempt === 0 && key && !cfg.ncorePasskey) { passkey = ''; continue; }
    throw new Error(`nCore .torrent letöltés sikertelen (HTTP ${res.status}). Ha a kulcs hiányzik, add meg az NCORE_PASSKEY változót a szerveren.`);
  }
}

// Csak tesztekhez
export function _reset() { jar.clear(); loggedIn = false; passkey = ''; refused = null; }

/**
 * nCore Hit'n'Run oldal (hitnrun.php?showall=true) beolvasása.
 * Visszaad: { status: Map<nCoreId, { done, remaining }>, complete, reason }
 * done = a hátralévő seedelési idő "-", vagyis a kötelezettség teljesült.
 * complete = true csak akkor, ha ez valóban a lista, végig megérkezett, egyoldalas, és minden sora értelmezhető.
 * Az idő csak a durationOf által ismert alakban fogadható el, minden más hiányossá teszi a listát.
 * Ellentmondó sorok közül a fennálló kötelezettség az irányadó.
 * (Ugyanazt a jelzést használja, mint a detarkende/stremio-ncore-addon "Hit'n'run checker"-e, MIT.)
 */
export async function hitAndRunStatus() {
  const res = await authed('/hitnrun.php?showall=true');
  return parseHitAndRun(res.status, await readBody(res, 'text'));
}

/**
 * A hátralévő idő alakja. Élő oldalról dokumentált: "-" és "36ó 5p", egy belső <span> elemben
 * (a nyilvános ncoreparser és StremHU-RS projekt is így olvassa). Feltételezett, de ugyanazt jelentő alakok:
 * nap/n, óra/ó, perc/p, másodperc/mp, csökkenő sorrendben. Bármi más (például "HTTP 500") ismeretlen.
 */
const TIME_FORM = /^(?=\d)(?:(\d{1,4}) ?(?:nap|n)(?=[ \d]|$) ?)?(?:(\d{1,5}) ?(?:óra|ó)(?=[ \d]|$) ?)?(?:(\d{1,5}) ?(?:perc|p)(?=[ \d]|$) ?)?(?:(\d{1,5}) ?(?:másodperc|mp))?$/i;
export function durationOf(text) {
  if (text === '-') return { done: true };
  const m = text.match(TIME_FORM);
  if (!m) return null;
  const [d, h, min, s] = m.slice(1).map(x => (x === undefined ? null : Number(x)));
  // Nagyobb egység mellett a kisebb nem csordulhat túl: a "2ó 99p" nem valódi idő.
  const over = (v, limit, ...bigger) => v != null && v >= limit && bigger.some(x => x != null);
  return over(h, 24, d) || over(min, 60, d, h) || over(s, 60, d, h, min) ? null : { done: false };
}

const cellText = html => html.replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;/gi, ' ').replace(/&oacute;/gi, 'ó').replace(/\s+/g, ' ').trim();

export function parseHitAndRun(httpStatus, html) {
  const status = new Map();
  const fail = reason => ({ status: new Map(), complete: false, reason });
  if (httpStatus !== 200) return fail(`HTTP ${httpStatus}`);
  if (/captcha|name=["'](?:nev|pass)["']/i.test(html)) return fail('belépési vagy captcha oldal');
  if (!/<\/html>\s*$/i.test(html)) return fail('félbeszakadt oldal');
  if (/href=["'][^"']*hitnrun\.php[^"']*[?&;]oldal=\d/i.test(html)) return fail('többoldalas lista');
  const starts = [...html.matchAll(/class=["'](?:[^"']*\s)?hnr_all2?(?:\s[^"']*)?["']/g)].map(m => m.index);
  if (!starts.length) return fail('nincs benne egyetlen sor sem');
  const NAME = /class=["'](?:[^"']*\s)?hnr_tname(?:\s[^"']*)?["'](?:(?!hnr_t)[\s\S])*?href=["'][^"']*[?&;]id=(\d+)/g;
  const TIME = /class=["'](?:[^"']*\s)?hnr_ttimespent(?:\s[^"']*)?["'][^>]*>([\s\S]*?)<\/div>/g;
  let names = 0;
  for (const [i, start] of starts.entries()) {
    const row = html.slice(start, starts[i + 1] ?? html.length);
    const ids = [...row.matchAll(NAME)], times = [...row.matchAll(TIME)];
    if (ids.length !== 1 || times.length !== 1) return fail('értelmezhetetlen sor');
    names++;
    const id = ids[0][1], left = cellText(times[0][1]), time = durationOf(left);
    if (/<div/i.test(times[0][1]) || !time) return fail('ismeretlen időmező');
    if (status.get(id)?.done === false) continue;
    status.set(id, { done: time.done, remaining: left });
  }
  if ([...html.matchAll(NAME)].length !== names) return fail('soron kívüli torrent az oldalon');
  return { status, complete: true, reason: null };
}
