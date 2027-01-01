import { createHash, timingSafeEqual } from 'node:crypto';
import { classify, describe, advice, blocked, hasBlocked, blockList, observe } from './status.js';
import { cfg, missingConfig, configProblems } from './config.js';
import { searchByImdb } from './ncore.js';
import { myList, getTorrent, requestLink, isReady } from './torbox.js';
import { matchItem, findHash, fetchTorrent, ensureAdded, forgetRecent, knownHash } from './library.js';
import { hashOf } from './proof.js';
import { cleanup, markPlayed } from './cleanup.js';
import { diagnostics, diagnosticsText, problems } from './diagnostics.js';
import { withBudget, remaining, sleep, isTemporary, clock } from './net.js';
import { redact, logError } from './redact.js';
import { quality, isHungarian, formatSize, matchesEpisode, parseEpisodeInfo, selectFile, episodesIn, baseName } from './media.js';

export const manifest = {
  id: 'hu.sajat.ncore.torbox',
  version: '1.1.3',
  name: 'nCore + TorBox',
  description: 'nCore találatok TorBoxon keresztül lejátszva, seedeléssel (Vercel).',
  resources: ['stream'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: [],
  behaviorHints: { configurable: false, configurationRequired: false },
};

const NO_STORE = { 'cache-control': 'private, no-store' };

function send(res, status, body, headers = {}) {
  const isJson = typeof body === 'object';
  res.writeHead(status, {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'content-type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

// A böngésző telefonon is olvasható oldalt kap, minden más kliens ugyanazt a szöveget.
const escapeHtml = s => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
function sendPage(req, res, text, form = '') {
  const headers = { ...NO_STORE, vary: 'accept', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' };
  if (!/text\/html/i.test(req.headers.accept || '')) return send(res, 200, text, headers);
  return send(res, 200, `<!doctype html><html lang="hu"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>nCore + TorBox</title>
<style>:root{color-scheme:light dark}body{margin:0 auto;padding:16px;max-width:52rem;font:16px/1.5 system-ui,sans-serif}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.55 ui-monospace,Consolas,monospace}input,button{font:inherit;padding:8px;margin:0 8px 8px 0;max-width:100%}</style>
${form}<pre>${escapeHtml(text)}</pre></html>`, { ...headers, 'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
}
const STATUS_FORM = '<form><input name="tid" inputmode="numeric" pattern="[0-9]+" placeholder="TorBox ID" aria-label="TorBox ID" required><button>Keresés</button></form><form><input name="id" inputmode="numeric" pattern="[0-9]+" placeholder="nCore-azonosító" aria-label="nCore-azonosító" required><button>Keresés</button></form>';

function origin(req) {
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0];
  return `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;
}
const baseUrl = req => origin(req) + (cfg.token ? '/' + cfg.token : '');

function parseRequest(req) {
  const url = new URL(req.url, 'http://localhost');
  const rewritten = url.searchParams.get('__path');
  url.searchParams.delete('__path');
  const path = rewritten != null ? rewritten : url.pathname;
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  return { parts, query: url.searchParams };
}

const digest = v => createHash('sha256').update(String(v)).digest();
const sameSecret = (a, b) => timingSafeEqual(digest(a), digest(b));

// Token nélkül csak a saját gépről, közvetlenül használható.
function isPrivateCall(req) {
  const ip = req.socket?.remoteAddress;
  const local = !ip || ip === '::1' || /^(?:::ffff:)?127\./.test(ip);
  return local && !cfg.onVercel && !req.headers['x-forwarded-for'] && !req.headers['x-forwarded-host'];
}

const friendly = (status, message, retryAfter) => Object.assign(new Error(message), { status, retryAfter, friendly: true });

// ---------- közös döntések ----------

// Kizárt-e a fájl, és ha csak egy másik, ugyanabban a fájlban lévő rész miatt, akkor miért.
// Ugyanazt az évad- és részbizonyítékot használja, mint a kiválasztás, ezért a lista és a lejátszás egyformán dönt.
function fileBlock(ncoreId, hash, files, file, season, episode, options) {
  const has = episodesIn(files, file, season, episode, options);
  return blockedSpan(ncoreId, hash, has, episode);
}

function blockedSpan(ncoreId, hash, has, episode) {
  if (!has) return null;
  const last = has.members ? has.members.length - 1 : has.to;
  for (let i = has.members ? 0 : has.from; i <= last; i++) {
    const n = has.members ? has.members[i] : i;
    if (!blocked(ncoreId, hash, has.season, n)) continue;
    return n === episode || episode == null ? 'Ezt az epizódot ebből a forrásból kizártad. Válassz másik forrást.'
      : `Ez a fájl a kizárt ${n}. részt is tartalmazza, és a kettő nem választható szét. Válassz másik forrást.`;
  }
  // A név csak sejteti, de a kizárt rész is benne lehet: inkább nem indul.
  const hidden = has.also?.find(x => blocked(ncoreId, hash, x.season, x.episode));
  if (hidden) return `Ez a fájl a neve alapján a kizárt ${hidden.season}. évad ${hidden.episode}. részt is tartalmazhatja. Válassz másik forrást.`;
  return null;
}

const CHOICE = {
  duplicate: 'Ugyanaz a fájlazonosító többször szerepel, ezért nem indítom el. Frissítsd a listát',
  none: 'Nincs benne a kért videó',
  conflict: 'A fájl neve és mappája ellentmond egymásnak, ezért nem indítom el',
  maybe: 'Egy fájl neve alapján lehet, hogy benne van a kért rész, de ez nem egyértelmű, ezért nem indítom el',
  season: 'A csomagban több évad van, és a fájl nevéből nem derül ki, melyikhez tartozik',
  episode: 'Ez sorozat, az indításhoz évad és epizód kell',
  ambiguous: 'Több egyformán jó fájl van benne',
};

// Több évados kiadás. A lejátszási link is viszi (m=1), hogy a /play ugyanígy döntsön.
const isMultiSeason = name => parseEpisodeInfo(name).seasonFrom != null;

// ---------- találati lista ----------

/**
 * Mit tudunk a találatról a TorBox-lista alapján.
 * rank: 2 igazoltan kész (⚡) · 1 valószínűleg kész · 0 nem tudjuk vagy még nincs kész · -1 gyanús vagy hibás
 */
function assess(r, list, all, season, episode) {
  const m = matchItem(list, r, all);
  const info = { filesKnown: isReady(m.t), hash: m.proven ? hashOf(m.t) : knownHash(r.id) };
  return { ...info, ...judge(r, list, m, season, episode) };
}

function judge(r, list, m, season, episode) {
  const isBlocked = t => blocked(r.id, hashOf(t), season, episode);
  if (blocked(r.id, knownHash(r.id), season, episode) || (m.proven && isBlocked(m.t))) return { hidden: true };
  if (m.candidates.some(isBlocked)) return { rank: -1, doubtful: true, text: '⚠️ Azonos nevű, kizárt tétel is van. Indításkor a hash dönt.' };
  if (m.by === 'ambiguous') return { rank: 0, doubtful: true, text: '❔ Több azonos nevű TorBox-tétel. Indításkor a hash dönt.' };
  if (!m.t) return { rank: 0, text: list.complete ? '' : '❔ A TorBox-állapot most nem ismert.' };
  const t = m.t, later = m.proven ? '' : ' Indításkor a hash dönt.';
  if (!isReady(t)) {
    const phase = classify(t), o = observe(t);
    const hint = ['checking', 'stalled', 'paused', 'failed'].includes(phase) ? '\nℹ️ ' + advice(t, o) : '';
    return { rank: ['failed', 'paused', 'stalled'].includes(phase) ? -1 : 0, text: describe(t) + hint + later };
  }
  const options = { multi: isMultiSeason(r.name), excluded: span => blockedSpan(r.id, hashOf(t), span, episode) };
  const pick = selectFile(t.files, season, episode, options);
  const stop = f => fileBlock(r.id, hashOf(t), t.files, f, season, episode, options);
  if (pick.file && stop(pick.file)) return { rank: -1, doubtful: true, text: '⚠️ ' + stop(pick.file) + later };
  if (!m.proven) {
    return { rank: pick.file ? 1 : 0, doubtful: !pick.file, text: (pick.file ? '☑️ Valószínűleg kész a TorBoxban.' : '❔ Azonos nevű tétel van a TorBoxban.') + later };
  }
  const usable = pick.files.filter(f => !stop(f));
  if (pick.file) return { rank: 2, text: '⚡ TorBoxban', file: pick.file };
  if (pick.reason === 'ambiguous' && usable.length) return { rank: 2, text: '⚡ TorBoxban', choices: usable.slice(0, 10) };
  if (pick.files.length) return { rank: -1, doubtful: true, text: '⚠️ ' + stop(pick.files[0]) };
  return { rank: -1, doubtful: true, text: CHOICE[pick.detail || pick.reason] };
}

async function streams(req, type, id) {
  const [imdbId, s, e] = id.split(':');
  const season = s != null ? Number(s) : null;
  const episode = e != null ? Number(e) : null;

  // A keresés TorBox-hiba esetén is működik, ilyenkor az állapot ismeretlen.
  const [found, list] = await Promise.all([
    searchByImdb(imdbId, type),
    myList().catch(err => {
      if (err.code === 'CLIENT_GONE') throw err;
      logError('mylist', err);
      return { items: [], complete: false };
    }),
  ]);
  const wanted = type === 'series' && season != null ? found.filter(r => matchesEpisode(r.name, season, episode)) : found;
  const results = wanted.map(r => {
    const a = assess(r, list, found, season, episode);
    // Amíg nincs fájllista, a közös fájlok és az elnevezések nem ellenőrizhetők.
    if (!a.hidden && !a.filesKnown && type === 'series' && (parseEpisodeInfo(r.name).episode == null || hasBlocked(r.id, a.hash))) {
      a.text = [a.text, '📂 A pontos részt csak a letöltés után, a fájllistából lehet ellenőrizni.'].filter(Boolean).join('\n');
      if (hasBlocked(r.id, a.hash)) a.doubtful = true; // kizárt részt is tartalmazó forrás ne induljon magától
    }
    return { r, a };
  }).filter(x => !x.a.hidden);
  results.sort((x, y) => (y.a.rank - x.a.rank) || (y.r.seeders - x.r.seeders));

  const base = baseUrl(req);
  return results.slice(0, cfg.maxResults).flatMap(({ r, a }) => {
    const q = quality(r.name, r.category);
    // Évadpakknál a következő rész is ugyanabból a torrentből induljon. Kétes forrás ne induljon magától.
    const isPack = type === 'series' && parseEpisodeInfo(r.name).episode == null;
    const row = (file, choice) => {
      const params = new URLSearchParams({ i: imdbId });
      if (season != null) params.set('s', String(season));
      if (episode != null) params.set('e', String(episode));
      if (choice) params.set('f', String(file.id));
      if (type === 'series' && isMultiSeason(r.name)) params.set('m', '1');
      const behaviorHints = { notWebReady: true };
      if (!a.doubtful && !choice) behaviorHints.bingeGroup = isPack ? `ncore-torbox-${r.id}` : `ncore-torbox-${q}`;
      if (file) {
        behaviorHints.filename = baseName(file);
        if (Number(file.size) > 0) behaviorHints.videoSize = Number(file.size);
      }
      return {
        name: `nCore${a.rank === 2 ? ' ⚡' : ''}\n${q}`,
        title: [
          r.name,
          choice ? `📄 ${baseName(file)} (${formatSize(Number(file.size))})` : '',
          `💾 ${formatSize(r.size)}  👤 nCore seed: ${r.seeders}${isHungarian(r.category) ? '  🇭🇺' : ''}`,
          a.text,
        ].filter(Boolean).join('\n'),
        url: `${base}/play/${r.id}?${params}`,
        behaviorHints,
      };
    };
    return a.choices ? a.choices.map(f => row(f, true)) : [row(a.file, false)];
  });
}

// ---------- lejátszás ----------

const excluded = () => friendly(409, 'Ezt az epizódot ebből a forrásból kizártad. Válassz másik forrást.');

// Megkeresi vagy egyszer hozzáadja a torrentet. Csak igazolt hash-ű tételt ad vissza.
// A guard minden lépés előtt az adott kérés kizárását ellenőrzi, a közös műveletektől függetlenül.
async function locate(ncoreId, imdbId, guard) {
  guard(knownHash(ncoreId));
  const list = await myList();
  const m = matchItem(list, { id: ncoreId });
  if (m.proven) {
    guard(hashOf(m.t));
    return { id: m.t.id, hash: hashOf(m.t), added: false };
  }
  let torrent;
  try { torrent = await fetchTorrent(ncoreId, imdbId); }
  catch (err) {
    if (!m.candidates.length || err.code === 'CLIENT_GONE') throw err;
    logError('play', err);
    throw friendly(409, `${m.by === 'ambiguous' ? 'Több eltérő TorBox-tétel viseli ezt a nevet' : 'A TorBoxban van ilyen nevű tétel'}, de az nCore most nem elérhető az azonosításhoz. Próbáld újra később. (${redact(err.message)})`);
  }
  guard(torrent.hash);
  const existing = findHash(list, torrent.hash);
  if (existing) return { id: existing.id, hash: torrent.hash, added: false };
  return { hash: torrent.hash, ...await ensureAdded({ ...torrent, ncoreId }) };
}

async function waitUntilReady(item, guard) {
  const deadline = clock.now() + Math.min(cfg.playWait * 1000, remaining() - 15000);
  const maxMissing = item.added ? 4 : 2; // friss tétel lassabban jelenhet meg
  let delay = 3000, missing = 0, errors = 0;
  for (;;) {
    let t, pause = delay, failure = null;
    try { t = await getTorrent(item.id); errors = 0; }
    catch (err) {
      // Átmeneti hibánál, ha belefér az időbe, kivárjuk a kért időt.
      if (!isTemporary(err) || ++errors >= 3) throw err;
      failure = err;
      pause = Math.max(delay, (err.retryAfter || 0) * 1000);
    }
    if (!failure) {
      if (t && hashOf(t) && hashOf(t) !== item.hash) throw friendly(502, 'A TorBox másik torrent adatait adta vissza. Próbáld újra.');
      guard(item.hash);
      if (t) observe(t);
      if (isReady(t)) {
        if (!hashOf(t)) throw friendly(502, 'A TorBox nem adta meg a torrent hash-ét, ezért nem igazolható a forrás. Próbáld újra.');
        return t;
      }
      if (t) missing = 0;
      else if (++missing >= maxMissing) { forgetRecent(item.hash); throw friendly(404, 'A TorBox-tétel nem található.'); }
      if (['failed', 'paused'].includes(classify(t))) throw friendly(409, `${describe(t)}. ${advice(t)}`);
    }
    if (clock.now() + pause > deadline) {
      if (failure) throw failure;
      throw friendly(503, t ? `${describe(t)}. ${advice(t)}` : 'A TorBox-tétel még nem látható. Próbáld újra később.', 30);
    }
    await sleep(pause);
    delay = Math.min(delay * 2, 15000);
  }
}

const numberParam = (query, name, max = 4) => {
  const all = query.getAll(name);
  if (!all.length) return null;
  if (all.length > 1 || !new RegExp(`^\\d{1,${max}}$`).test(all[0])) throw friendly(400, 'Hibás évad-, epizód- vagy fájlszám.');
  return Number(all[0]);
};

// A TorBox-link formája. A kiszolgáló nevét nem kötjük meg, mert a CDN-címek változhatnak.
function isUsableLink(link) {
  if (typeof link !== 'string' || /[\s\x00-\x1f]/.test(link) || !URL.canParse(link)) return false;
  const u = new URL(link);
  return u.protocol === 'https:' && !u.username && !u.password && u.hostname.includes('.');
}

async function play(res, ncoreId, query) {
  if (!/^[1-9]\d{0,11}$/.test(ncoreId)) throw friendly(400, 'Hibás nCore-azonosító.');
  const season = numberParam(query, 's'), episode = numberParam(query, 'e'), fileId = numberParam(query, 'f', 9);
  if ((season == null) !== (episode == null)) throw friendly(400, 'Az évad és az epizód csak együtt adható meg.');

  const guard = hash => {
    if (blocked(ncoreId, hash, season, episode)) throw excluded();
    // Kizárt része csak sorozatnak van, ezért epizódszám nélkül még a hozzáadás előtt megállunk.
    if (season == null && hasBlocked(ncoreId, hash)) throw friendly(409, 'Ennek a sorozatforrásnak van kizárt része. Az indításhoz évad és epizód kell.');
  };
  const item = await locate(ncoreId, query.get('i'), guard);
  const t = await waitUntilReady(item, guard);

  const options = { multi: query.get('m') === '1', excluded: span => blockedSpan(ncoreId, item.hash, span, episode) };
  const pick = selectFile(t.files, season, episode, options);
  const file = pick.file ?? (fileId == null ? null : pick.files.find(f => f.id === fileId));
  if (!file) {
    console.warn(`[play] ncore-${ncoreId}: ${pick.reason}, S${season}E${episode}, fájlok száma: ${t.files.length}`);
    const names = (pick.files.length ? pick.files : t.files).slice(0, 50).map(f => redact(f?.name || f?.short_name || '?')).join('\n');
    const help = pick.reason === 'ambiguous' ? ' Nyisd meg újra a találati listát, ott fájlonként választhatsz.' : '';
    throw friendly(pick.reason === 'none' && !pick.detail ? 404 : 409, `${CHOICE[pick.detail || pick.reason]}.${help} Fájlok:\n${names}`);
  }
  if (fileId != null && file.id !== fileId) throw friendly(409, 'A választott fájl már nem egyértelmű. Nyisd meg újra a találati listát.');
  const why = fileBlock(ncoreId, item.hash, t.files, file, season, episode, options);
  if (why) throw friendly(409, why);

  const link = await requestLink(item.id, file.id);
  if (!isUsableLink(link)) throw friendly(502, 'Hiányzó vagy hibás TorBox-link.');
  markPlayed(item.hash);
  return send(res, 302, '', { location: link, 'referrer-policy': 'no-referrer', ...NO_STORE });
}

// ---------- kiszolgálás ----------

function landing(req) {
  const manifestUrl = `${baseUrl(req)}/manifest.json`;
  const missing = missingConfig();
  return [
    'nCore + TorBox Stremio addon',
    '',
    missing.length ? `HIÁNYZÓ BEÁLLÍTÁS: ${missing.join(', ')}` : 'A kötelező beállítások megvannak.',
    ...problems({ invalidBlockedEpisodes: blockList().invalid, configProblems: configProblems() }),
    ...(cfg.token && cfg.token.length < 16 ? ['FIGYELEM: az ADDON_TOKEN rövid. Legalább 16 véletlen karakter ajánlott.'] : []),
    '',
    'Telepítés Stremióba (Addons -> keresőmező, illeszd be):',
    manifestUrl,
    '',
    `Vagy: ${manifestUrl.replace(/^https?:/, 'stremio:')}`,
    '',
    `TorBox-állapotok (csak olvasás): ${baseUrl(req)}/status`,
    `Takarítás előnézete (nem töröl): ${baseUrl(req)}/cleanup`,
  ].join('\n');
}

async function route(req, res, parts, query, signal) {
  const [first, ...rest] = parts;
  if (req.method === 'POST' && first !== 'cleanup') return send(res, 405, 'Ez a cím csak olvasható.', { allow: 'GET', ...NO_STORE });
  if (!first || first === 'configure') return sendPage(req, res, landing(req));
  if (first === 'manifest.json') return send(res, 200, manifest, { 'cache-control': 'max-age=3600' });

  if (first === 'stream' && rest.length === 2) {
    const [type, file] = rest;
    const id = file.replace(/\.json$/, '');
    if (!['movie', 'series'].includes(type) || !/^tt\d+(?::\d{1,4}:\d{1,4})?$/.test(id)) return send(res, 200, { streams: [] });
    const missing = missingConfig();
    if (missing.length) throw friendly(500, `Hiányzó környezeti változó: ${missing.join(', ')}`);
    const list = await withBudget(45000, () => streams(req, type, id), signal);
    return send(res, 200, { streams: list, cacheMaxAge: 30, staleRevalidate: 0 }, NO_STORE);
  }

  if (first === 'status' && !rest.length) {
    const ncoreId = query.get('id'), tid = query.get('tid');
    if (ncoreId != null && tid != null) throw friendly(400, 'Az id (nCore) és a tid (TorBox) közül csak az egyik adható meg.');
    if (ncoreId != null && !/^[1-9]\d{0,11}$/.test(ncoreId)) throw friendly(400, 'Hibás nCore-azonosító.');
    if (tid != null && !/^[1-9]\d{0,14}$/.test(tid)) throw friendly(400, 'Hibás TorBox ID.');
    const d = await withBudget(45000, () => diagnostics({ ncoreId, torboxId: tid == null ? null : Number(tid) }), signal);
    return query.get('format') === 'json' ? send(res, 200, d, NO_STORE) : sendPage(req, res, diagnosticsText(d), STATUS_FORM);
  }

  if (first === 'cleanup' && !rest.length) {
    // Megnyitva mindig előnézet, a régi ?run=1 is. Éles futás: POST és "Authorization: Bearer <CRON_SECRET>".
    const live = req.method === 'POST' && query.get('dry') !== '1';
    if (live && !cfg.cronSecret) return send(res, 403, 'Az éles takarításhoz állítsd be a CRON_SECRET változót a szerveren.', NO_STORE);
    if (live && !hasCronSecret(req)) return send(res, 401, 'Az éles takarításhoz "Authorization: Bearer <CRON_SECRET>" fejléc kell.', NO_STORE);
    return send(res, 200, await withBudget(280000, () => cleanup({ dryRun: !live }), live ? undefined : signal), NO_STORE);
  }

  if (first === 'play' && rest.length === 1) {
    // A várakozás és az nCore/TorBox-hívások együtt is a függvény 300 másodperces korlátja alatt maradnak.
    return await withBudget(Math.min(cfg.playWait + 60, 290) * 1000, () => play(res, rest[0], query), signal);
  }

  return send(res, 404, 'Not found');
}

const hasCronSecret = req => cfg.cronSecret !== '' && sameSecret(req.headers.authorization || '', `Bearer ${cfg.cronSecret}`);

// Jelez, ha a kliens a válasz előtt bontja a kapcsolatot.
function closeSignal(res) {
  if (typeof res.once !== 'function') return undefined;
  const c = new AbortController();
  res.once('close', () => { if (!res.writableEnded) c.abort(); });
  return c.signal;
}

export async function handle(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, '');
  if (!['GET', 'HEAD', 'POST'].includes(req.method)) return send(res, 405, 'Nem támogatott művelet.', { allow: 'GET, POST' });
  const signal = closeSignal(res);
  let parts = [], query;
  try {
    ({ parts, query } = parseRequest(req));

    // Vercel Cron: GET /cron/cleanup, "Authorization: Bearer <CRON_SECRET>" fejléccel
    if (parts[0] === 'cron' && parts[1] === 'cleanup') {
      if (!hasCronSecret(req)) return send(res, 401, 'Unauthorized');
      return send(res, 200, await withBudget(280000, () => cleanup()), NO_STORE);
    }

    if (!cfg.token && !isPrivateCall(req)) {
      return send(res, 503, 'A kiegészítő nyilvánosan csak ADDON_TOKEN beállításával használható. Add meg a szerveren, majd telepítsd újra (Redeploy).', NO_STORE);
    }
    if (cfg.token) {
      if (!sameSecret(parts[0] || '', cfg.token)) {
        const hint = parts.length === 0
          ? 'Az URL-ből hiányzik a token.'
          : (parts[0] === 'manifest.json' ? 'A manifest.json elé kell a token.' : 'Hibás token az URL-ben.');
        return send(res, 401, [
          `nCore + TorBox addon: ${hint}`,
          '',
          'Helyes formátum:',
          `  ${origin(req)}/<ADDON_TOKEN>/`,
          `  ${origin(req)}/<ADDON_TOKEN>/manifest.json`,
          '',
          'Az <ADDON_TOKEN> az a szöveg, amit a Vercel Environment Variables között megadtál.',
          'Ha a változót a deploy után módosítottad, kell egy Redeploy.',
        ].join('\n'));
      }
      parts.shift();
    }
    return await route(req, res, parts, query, signal);
  } catch (err) {
    if (err.code === 'CLIENT_GONE') return res.destroyed || res.writableEnded ? undefined : send(res, 499, '');
    if (err instanceof URIError) return send(res, 400, 'Hibás cím.');
    if (!err.friendly) logError(parts[0] || 'kérés', err);
    const temporary = isTemporary(err) && !(err.friendly && err.status !== 503);
    const message = err.friendly ? redact(err.message)
      : temporary ? `A szolgáltatás átmenetileg nem elérhető. ${redact(err.message)}` : `Hiba: ${redact(err.message)}`;
    if (parts[0] === 'stream') {
      // Stremióban egy "hiba" sor jelenik meg, így látszik, mi a gond
      return send(res, 200, { streams: [{ name: 'nCore ⚠️', title: message, externalUrl: 'https://ncore.pro' }], cacheMaxAge: 0 }, NO_STORE);
    }
    const headers = temporary ? { ...NO_STORE, 'retry-after': String(err.retryAfter || 30) } : NO_STORE;
    return send(res, temporary ? 503 : err.friendly ? err.status : 500, message, headers);
  }
}
