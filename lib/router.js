import { cfg, missingConfig } from './config.js';
import { searchByImdb, downloadTorrent } from './ncore.js';
import { myList, getTorrent, findByHash, addTorrent, requestLink, isReady } from './torbox.js';
import { infoHash } from './bencode.js';
import { cleanup } from './cleanup.js';
import { quality, isHungarian, formatSize, matchesEpisode, parseEpisodeInfo, pickFile } from './media.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

export const manifest = {
  id: 'hu.sajat.ncore.torbox',
  version: '1.0.0',
  name: 'nCore + TorBox',
  description: 'nCore találatok TorBoxon keresztül lejátszva, seedeléssel (Vercel).',
  resources: ['stream'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: [],
  behaviorHints: { configurable: false, configurationRequired: false },
};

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

function baseUrl(req) {
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0];
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}${cfg.token ? '/' + cfg.token : ''}`;
}

function parseRequest(req) {
  const url = new URL(req.url, 'http://localhost');
  const rewritten = url.searchParams.get('__path');
  url.searchParams.delete('__path');
  const path = rewritten != null ? rewritten : url.pathname;
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  return { parts, query: url.searchParams };
}

async function streams(req, type, id) {
  const [imdbId, s, e] = id.split(':');
  const season = s != null ? Number(s) : null;
  const episode = e != null ? Number(e) : null;

  let results = await searchByImdb(imdbId, type);
  if (type === 'series' && season != null) {
    results = results.filter(r => matchesEpisode(r.name, season, episode));
  }
  // Ami már a TorBox fiókban van és kész, azt ⚡-vel jelöljük (név alapján, olcsó ellenőrzés).
  let ready = new Set();
  try {
    ready = new Set((await myList()).filter(isReady).map(t => String(t.name || '').toLowerCase()));
  } catch { /* nem kritikus */ }
  const isCached = r => ready.has(r.name.toLowerCase()) || ready.has(`ncore-${r.id}`);

  // Elöl az azonnal induló (⚡) találatok, azon belül seeder szerint.
  results.sort((a, b) => (isCached(b) - isCached(a)) || (b.seeders - a.seeders));
  results = results.slice(0, cfg.maxResults);

  const base = baseUrl(req);
  return results.map(r => {
    const q = quality(r.name, r.category);
    const params = new URLSearchParams();
    if (r.passkey && !cfg.ncorePasskey) params.set('k', r.passkey);
    if (season != null) params.set('s', String(season));
    if (episode != null) params.set('e', String(episode));
    const qs = params.toString();
    const cached = isCached(r);
    // Évadpakknál a következő rész is ugyanabból a torrentből induljon, ne egy másik, még le nem töltöttből.
    const isPack = type === 'series' && parseEpisodeInfo(r.name).episode == null;
    return {
      name: `nCore${cached ? ' ⚡' : ''}\n${q}`,
      title: [
        r.name,
        `💾 ${formatSize(r.size)}  👤 ${r.seeders}${isHungarian(r.category) ? '  🇭🇺' : ''}${cached ? '  ⚡ TorBoxban' : ''}`,
      ].join('\n'),
      url: `${base}/play/${r.id}${qs ? '?' + qs : ''}`,
      behaviorHints: { bingeGroup: isPack ? `ncore-torbox-${r.id}` : `ncore-torbox-${q}`, notWebReady: true },
    };
  });
}

async function play(res, ncoreId, query) {
  const season = query.has('s') ? Number(query.get('s')) : null;
  const episode = query.has('e') ? Number(query.get('e')) : null;

  // Ha az addon már betette a TorBoxba, az nCore-ra nincs szükség (gyorsabb, és nCore-hiba esetén is indul).
  let t = (await myList()).find(x => String(x.name || '').toLowerCase() === `ncore-${ncoreId}` && isReady(x)) || null;
  let torrentId = t?.id;
  if (!torrentId) {
    const buf = await downloadTorrent(ncoreId, query.get('k'));
    const hash = infoHash(buf);
    t = await findByHash(hash);
    torrentId = t?.id;
    if (!torrentId) {
      try {
        const created = await addTorrent(buf, `ncore-${ncoreId}`);
        torrentId = created?.torrent_id ?? created?.id;
      } catch (err) {
        // Párhuzamos kérés már hozzáadhatta
        t = await findByHash(hash);
        if (!t) throw err;
        torrentId = t.id;
      }
    }
  }
  if (!torrentId) throw new Error('TorBox nem adott vissza torrent azonosítót');

  const deadline = Date.now() + cfg.playWait * 1000;
  t = await getTorrent(torrentId);
  while (!isReady(t) && Date.now() < deadline) {
    await sleep(5000);
    t = await getTorrent(torrentId);
  }
  if (!isReady(t)) {
    const pct = t?.progress != null ? ` (${Math.round(Number(t.progress) * 100)}%)` : '';
    return send(res, 503, `A TorBox még tölti a torrentet${pct}. Próbáld újra kicsit később.`, { 'retry-after': '30' });
  }

  const file = pickFile(t.files, season, episode);
  if (!file) {
    const names = t.files.map(f => f.name || f.short_name).join('\n');
    console.warn(`[play] ncore-${ncoreId}: nincs S${season}E${episode} a fájlok között:\n${names}`);
    return send(res, 404, `Nem találtam a kért epizódot (S${season}E${episode}) a torrentben. Fájlok:\n${names}`);
  }

  const link = await requestLink(torrentId, file.id);
  return send(res, 302, '', { location: String(link), 'cache-control': 'no-store' });
}

function landing(req) {
  const manifestUrl = `${baseUrl(req)}/manifest.json`;
  const missing = missingConfig();
  return [
    'nCore + TorBox Stremio addon',
    '',
    missing.length ? `HIÁNYZÓ BEÁLLÍTÁS: ${missing.join(', ')}` : 'Beállítások rendben.',
    '',
    `Telepítés Stremióba (Addons -> keresőmező, illeszd be):`,
    manifestUrl,
    '',
    `Vagy: ${manifestUrl.replace(/^https?:/, 'stremio:')}`,
  ].join('\n');
}

export async function handle(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, '');
  const { parts, query } = parseRequest(req);

  // Vercel Cron: GET /cron/cleanup, "Authorization: Bearer <CRON_SECRET>" fejléccel
  if (parts[0] === 'cron' && parts[1] === 'cleanup') {
    if (!cfg.cronSecret || req.headers.authorization !== `Bearer ${cfg.cronSecret}`) return send(res, 401, 'Unauthorized');
    try { return send(res, 200, await cleanup({ force: true })); }
    catch (err) { console.error(err); return send(res, 500, `Hiba: ${err.message}`); }
  }

  if (cfg.token) {
    if (parts[0] !== cfg.token) {
      const hint = parts.length === 0
        ? 'Az URL-ből hiányzik a token.'
        : (parts[0] === 'manifest.json' ? 'A manifest.json elé kell a token.' : 'Hibás token az URL-ben.');
      return send(res, 401, [
        `nCore + TorBox addon: ${hint}`,
        '',
        'Helyes formátum:',
        `  ${baseUrl(req).replace(/\/[^/]*$/, '')}/<ADDON_TOKEN>/`,
        `  ${baseUrl(req).replace(/\/[^/]*$/, '')}/<ADDON_TOKEN>/manifest.json`,
        '',
        'Az <ADDON_TOKEN> az a szöveg, amit a Vercel Environment Variables között megadtál.',
        'Ha a változót a deploy után módosítottad, kell egy Redeploy.',
      ].join('\n'));
    }
    parts.shift();
  }

  try {
    const [first, ...rest] = parts;
    if (!first || first === 'configure') return send(res, 200, landing(req));
    if (first === 'manifest.json') return send(res, 200, manifest, { 'cache-control': 'max-age=3600' });

    if (first === 'stream' && rest.length === 2) {
      const [type, file] = rest;
      const id = file.replace(/\.json$/, '');
      if (!/^tt\d+/.test(id)) return send(res, 200, { streams: [] });
      const missing = missingConfig();
      if (missing.length) throw new Error(`Hiányzó környezeti változó: ${missing.join(', ')}`);
      // Takarítás a háttérben (legfeljebb 30 percenként), a hibája nem érinti a listát
      const [list] = await Promise.all([streams(req, type, id), cleanup().catch(e => console.warn('[cleanup]', e.message))]);
      return send(res, 200, { streams: list, cacheMaxAge: 600, staleRevalidate: 3600 },
        { 'cache-control': 'max-age=600' });
    }

    if (first === 'cleanup') {
      // Kézi futtatás / előnézet: /<token>/cleanup?dry=1
      return send(res, 200, await cleanup({ force: true, dryRun: query.get('dry') === '1' }));
    }

    if (first === 'play' && rest.length === 1) {
      return await play(res, rest[0], query);
    }

    return send(res, 404, 'Not found');
  } catch (err) {
    console.error(err);
    if (parts[0] === 'stream') {
      // Stremióban egy "hiba" sor jelenik meg, így látszik, mi a gond
      return send(res, 200, { streams: [{ name: 'nCore ⚠️', title: String(err.message), externalUrl: 'https://ncore.pro' }] });
    }
    return send(res, 500, `Hiba: ${err.message}`);
  }
}
