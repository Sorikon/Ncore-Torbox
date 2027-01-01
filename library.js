// Melyik TorBox-tétel tartozik egy nCore-találathoz, és hogyan adjunk hozzá torrentet legfeljebb egyszer.
// Bizonyíték: a .torrentből számolt hash vagy a kiegészítő aláírt névjelölése. A név és a méret csak jelzés.
import { myList, createTorrent, queuedHashes, isReady } from './torbox.js';
import { downloadTorrent } from './ncore.js';
import { infoHash } from './bencode.js';
import { once, sleep, isTemporary, remaining, clock, TtlMap } from './net.js';
import { logError } from './redact.js';
import { hashOf, itemName, tagOf, isSigned } from './proof.js';

// Meleg példányon megjegyzett adatok. Másik Vercel-példány nem látja, ezért egyik sem helyettesíti a listát.
const hashById = new TtlMap(1000, 6 * 3600e3); // nCore-azonosító -> hash, a letöltött .torrentből
const recent = new TtlMap(200, 10 * 60e3);     // hash -> TorBox ID, most hozzáadott, a listában talán még nem látszó tétel
const uncertain = new TtlMap(200, 24 * 3600e3);     // hash -> időpont, bizonytalan kimenetelű hozzáadás
const COOLDOWN_MS = 60e3;

export const knownHash = id => hashById.get(String(id)) || null;
const norm = s => String(s || '').trim().toLowerCase();

const byReady = (a, b) => isReady(b) - isReady(a);
function distinct(items) {
  const out = new Map();
  for (const t of [...items].sort(byReady)) {
    const key = hashOf(t) || `id:${t.id}`;
    if (!out.has(key)) out.set(key, t);
  }
  return [...out.values()];
}

const sameSize = (a, b) => Math.abs(a - b) <= Math.max(a, b) * 0.001;
const NONE = { t: null, by: 'none', proven: false, candidates: [] };

/**
 * r: { id, name?, size? }, all: a keresés összes találata.
 * by: hash, signed (ezek bizonyítottak) | label (ncore-id név) | size (név és méret) | name | ambiguous | none
 */
export function matchItem({ items, complete }, r, all = []) {
  const hash = knownHash(r.id);
  if (hash) {
    const hits = items.filter(t => hashOf(t) === hash).sort(byReady);
    return hits.length ? { t: hits[0], by: 'hash', proven: true, candidates: hits } : NONE;
  }
  const pick = (list, by, proven = false) => list.length === 1
    ? { t: list[0], by, proven, candidates: list } : { t: null, by: 'ambiguous', proven: false, candidates: list };

  const tagged = items.filter(t => tagOf(t)?.id === String(r.id));
  const signed = distinct(tagged.filter(isSigned));
  if (signed.length) return pick(signed, 'signed', true);
  if (tagged.length) return pick(distinct(tagged), 'label');
  if (!r.name || !complete) return NONE;

  const sizeOf = t => Number(t.size) || 0;
  const named = distinct(items.filter(t => norm(t.name) === norm(r.name) &&
    (!r.size || !sizeOf(t) || sameSize(r.size, sizeOf(t)))));
  if (!named.length) return NONE;
  const twins = all.filter(o => norm(o.name) === norm(r.name) && (!o.size || !r.size || sameSize(o.size, r.size)));
  if (twins.length > 1) return { t: null, by: 'ambiguous', proven: false, candidates: named };
  return pick(named, r.size && sizeOf(named[0]) ? 'size' : 'name');
}

export const findHash = (list, hash) => list.items.filter(t => hashOf(t) === hash).sort(byReady)[0] || null;

export function fetchTorrent(ncoreId, imdbId) {
  return once(`torrent:${ncoreId}`, async () => {
    const buf = await downloadTorrent(ncoreId, imdbId);
    const hash = infoHash(buf);
    hashById.set(String(ncoreId), hash);
    return { buf, hash };
  });
}

const unavailable = (msg, s = 30) => Object.assign(new Error(msg), { status: 503, retryAfter: s, friendly: true });
export const listError = list => unavailable(
  `A TorBox-lista hiányos (${list.reasonText || 'ismeretlen ok'}), ezért most nem adok hozzá torrentet.`, list.error?.retryAfter);

async function findFresh(hash) {
  const list = await myList();
  const t = findHash(list, hash);
  if (!t && !list.complete) throw listError(list);
  // A hiányzó hash elrejtheti a korábban elküldött tételt. Az ismert találat továbbra is használható.
  if (!t && list.hashless && uncertain.get(hash) != null) {
    throw unavailable('Az előző hozzáadás eredménye bizonytalan. A TorBox-listában hiányzó hash van, ezért nem küldöm el újra. Ellenőrizd a TorBoxot.', 60);
  }
  return t;
}

/**
 * Visszaad: { id, added }. Meglévő vagy sorban álló tételt nem ad hozzá újra, és egy POST-ot sosem ismétel.
 * A párhuzamos hívók ezen a példányon közös hozzáadást kapnak.
 */
export function ensureAdded({ hash, buf, ncoreId, seed }) {
  return once(`add:${hash}`, async () => {
    const existing = await findFresh(hash);
    if (existing) { uncertain.delete(hash); return { id: existing.id, added: false }; }
    const known = recent.get(hash);
    if (known != null) return { id: known, added: true };
    const tried = uncertain.get(hash);
    if (tried != null && clock.now() - tried < COOLDOWN_MS) {
      throw unavailable('Az előző hozzáadás eredménye még bizonytalan. Próbáld újra egy perc múlva.', 60);
    }
    let queue = { hashes: new Set(), complete: false, reasonText: 'nem érhető el' };
    try { queue = await queuedHashes(); }
    catch (err) {
      if (err.code === 'CLIENT_GONE') throw err;
      logError('várólista', err);
    }
    if (queue.hashes.has(hash)) throw unavailable('A torrent a TorBox várólistáján van. Próbáld újra, ha elindult.', 120);
    // Első próbálkozásnál a hiánytalan torrentlista elég. Bizonytalan előzmény után csak igazoltan hiánytalan
    // várólista mellett küldünk újat, különben ugyanaz a torrent kétszer is sorba kerülhetne.
    if (tried != null && !queue.complete) {
      throw unavailable(`Az előző hozzáadás eredménye bizonytalan, és a TorBox várólistája most nem olvasható megbízhatóan (${queue.reasonText}). Nézd meg a TorBox felületén, bekerült-e a torrent, és próbáld újra pár perc múlva.`, 300);
    }

    let created;
    try { created = await createTorrent(buf, itemName(ncoreId, hash), seed); }
    catch (err) {
      logError('hozzáadás', err);
      if (err.status === 429) throw err;
      const exists = err.code === 'DUPLICATE_ITEM';
      const open = isTemporary(err) || exists; // a tétel létrejöhetett vagy már létezik
      if (open) uncertain.set(hash, clock.now());
      for (const ms of open ? [1500, 3000] : []) {
        if (remaining() < ms + 1000) break;
        await sleep(ms);
        const t = await findFresh(hash).catch(() => null);
        if (t) { uncertain.delete(hash); return { id: t.id, added: true }; }
      }
      if (exists) throw unavailable('A TorBox szerint a torrent már létezik, de a listában még nem látszik. Próbáld újra egy perc múlva.', 60);
      if (open) throw unavailable('A hozzáadás eredménye bizonytalan. Nézd meg a TorBoxot, majd próbáld újra egy perc múlva.', Math.max(60, err.retryAfter || 0));
      throw err;
    }
    const id = created?.torrent_id ?? created?.id;
    const other = hashOf(created);
    if (!Number.isSafeInteger(id) || id <= 0 || (other && other !== hash)) {
      uncertain.set(hash, clock.now());
      throw unavailable(created?.queued_id != null
        ? 'A TorBox sorba állította a torrentet. Próbáld újra később.'
        : 'A TorBox nem adott vissza használható torrentazonosítót. Próbáld újra egy perc múlva.', 60);
    }
    recent.set(hash, id);
    return { id, added: true };
  }, { keepAlive: true });
}

export const forgetRecent = hash => recent.delete(hash);

// Csak tesztekhez
export function _reset() { hashById.clear(); recent.clear(); uncertain.clear(); }
