// Takarítás és HnR-mentő. Csak külön hitelesített POST-ra vagy időzítve fut élesben.
// Törölhető: teljes TorBox-lista, aláírt név vagy pontos engedély, az nCore .torrent fájljával egyező
// hash, letelt megőrzési idő, hnr módban teljesült kötelezettség, végül egy mindezt megerősítő friss lekérés.
import { cleanupConfig } from './config.js';
import { myList, getTorrent, deleteTorrent, isReady } from './torbox.js';
import { hitAndRunStatus } from './ncore.js';
import { fetchTorrent, ensureAdded } from './library.js';
import { hashOf, tagOf, isSigned } from './proof.js';
import { timestamp } from './status.js';
import { once, remaining, isTemporary, clock, TtlMap } from './net.js';
import { redact, logError } from './redact.js';

const RESERVE_MS = 20000;
const HOUR = 3600e3;

// Nemrég indított lejátszás. Csak ezen a példányon látszik, ezért kiegészítő védelem a KEEP_HOURS mellett.
const played = new TtlMap(500, 6 * HOUR);
export const markPlayed = hash => { if (hash) played.set(hash, true); };
export const _resetPlayed = () => played.clear();

export async function cleanup({ dryRun = false } = {}) {
  const c = cleanupConfig();
  const base = { mode: c.mode, keepHours: c.keepHours, dryRun, checked: 0, planned: [], deleted: [], uncertain: [], kept: [], rescue: [] };
  if (c.mode === 'off' && !c.rescue) return { ...base, skipped: 'AUTO_DELETE=off és HNR_RESCUE=0' };
  // Két éles futás összevonható, az előnézet viszont sosem kapcsolódik éles művelethez.
  return dryRun ? run(c, base) : once('cleanup', () => run(c, base), { keepAlive: true });
}

// Megtartási ok a tétel saját adataiból. Null, ha ezek alapján törölhető.
function keepReason(c, t) {
  if (!isReady(t)) return 'még nem kész vagy nem elérhető';
  const created = timestamp(t.created_at);
  if (created == null) return t.created_at == null || t.created_at === '' ? 'hiányzó létrehozási idő' : 'hibás vagy nem létező létrehozási idő';
  const age = (clock.now() - created) / HOUR;
  if (age < 0) return 'jövőbeli létrehozási idő';
  if (age < c.keepHours) return `még ${Math.ceil(c.keepHours - age)} óráig megtartva`;
  if (!hashOf(t)) return 'ismeretlen hash, az eredet nem igazolható';
  if (played.get(hashOf(t))) return 'nemrég lejátszva';
  return null;
}

const allowKey = t => `${t.id}:${hashOf(t)}`;

async function run(c, report) {
  const { dryRun } = report;
  const list = await myList();
  if (!list.complete) return { ...report, skipped: `Hiányos TorBox-lista (${list.reasonText}), ezért nem történt módosítás` };
  const own = list.items.filter(tagOf);
  report.checked = own.length;

  let hnr = new Map();
  if (c.mode === 'hnr' || c.rescue) {
    const page = await hitAndRunStatus();
    if (!page.complete) return { ...report, skipped: `A HnR-lista nem megbízható (${page.reason}), ezért nem történt módosítás` };
    hnr = page.status;
  }

  if (c.mode !== 'off') for (const t of own) await consider(c, t, hnr, report);
  if (c.rescue) await rescue(c, list, hnr, report);

  if (report.deleted.length) console.log('[cleanup] törölve:', report.deleted.map(d => `ncore-${d.ncoreId}`).join(', '));
  if (report.uncertain.length) console.warn('[cleanup] bizonytalan törlés:', report.uncertain.map(d => `ncore-${d.ncoreId}`).join(', '));
  return { ...report, dryRun };
}

async function consider(c, t, hnr, report) {
  const ncoreId = tagOf(t).id;
  const entry = { ncoreId, torboxId: t.id, name: redact(t.name) };
  const keep = (reason, extra) => { report.kept.push({ ...entry, reason, ...extra }); };
  if (remaining() < RESERVE_MS) return keep('elfogyott az időkeret, a következő futás folytatja');
  const reason = keepReason(c, t);
  if (reason) return keep(reason);
  const s = hnr.get(ncoreId);
  // always módban is megtartjuk, ha a HnR-mentő úgyis visszatöltené
  if (s && !s.done) return keep(`seedelni kell még (${s.remaining})`);
  if (c.mode === 'hnr' && !s && !c.deleteUnlisted) return keep('nincs a Hit\'n\'Run listán (HNR_DELETE_UNLISTED=0)');
  const hash = hashOf(t);
  if (!c.allow.has(allowKey(t)) && (c.onlyAllowed || !isSigned(t))) {
    return keep(`${isSigned(t) ? 'a CLEANUP_ONLY_ALLOWED=1 miatt csak külön engedéllyel törölhető' : 'az eredete nem igazolt'}. Ha törölhető, vedd fel a CLEANUP_ALLOW beállításba.`, { allowEntry: allowKey(t) });
  }
  try {
    if ((await fetchTorrent(ncoreId)).hash !== hash) return keep('a hash nem egyezik az nCore-torrenttel');
  } catch (err) { return keep(`nem sikerült igazolni: ${redact(err.message)}`); }
  entry.ageHours = Math.round((clock.now() - timestamp(t.created_at)) / HOUR);
  if (report.dryRun) { report.planned.push(entry); return; }

  let fresh;
  try { fresh = await getTorrent(t.id); }
  catch (err) { return keep(`a friss ellenőrzés nem sikerült: ${redact(err.message)}`); }
  if (!fresh || fresh.name !== t.name || hashOf(fresh) !== hash) return keep('a tétel közben megváltozott');
  if (timestamp(fresh.created_at) == null) return keep('a friss válaszban a létrehozási ideje hiányzik, hibás vagy nem létező');
  if (timestamp(fresh.created_at) !== timestamp(t.created_at)) return keep('a létrehozási ideje közben megváltozott');
  const late = keepReason(c, fresh);
  if (late) return keep(`a friss adatok szerint: ${late}`);

  report.planned.push(entry);
  try { await deleteTorrent(t.id); report.deleted.push(entry); }
  catch (err) {
    logError('törlés', err);
    if (!isTemporary(err) || err.status === 429) { report.planned.pop(); return keep(`a TorBox elutasította a törlést: ${redact(err.message)}`); }
    // A kérés végbemehetett. Nem ismételjük, csak megnézzük.
    const after = await getTorrent(t.id).catch(() => undefined);
    if (after === null) report.deleted.push({ ...entry, note: 'a válasz elveszett, de a tétel már nincs meg' });
    else report.uncertain.push({ ...entry, note: 'a törlés eredménye bizonytalan, nem ismétlem meg' });
  }
}

async function rescue(c, list, hnr, report) {
  const note = (ncoreId, s, status) => report.rescue.push({ ncoreId, remaining: s.remaining, status });
  if (list.hashless) {
    for (const [id, s] of hnr) if (!s.done) note(id, s, 'kihagyva: a TorBox-listában ismeretlen hash-ű tétel van');
    return;
  }
  const present = new Map(list.items.map(t => [hashOf(t), t]));
  const gone = new Set(report.deleted.map(d => d.torboxId));
  const missing = [];
  let active = 0;
  for (const [ncoreId, s] of hnr) {
    if (s.done) continue;
    if (remaining() < RESERVE_MS) { note(ncoreId, s, 'elfogyott az időkeret'); continue; }
    try {
      const { buf, hash } = await fetchTorrent(ncoreId);
      const t = present.get(hash);
      if (!t || gone.has(t.id)) { missing.push({ ncoreId, s, buf, hash }); continue; }
      active++; // név szerint is, más néven is foglalja a helyet
      if (tagOf(t)?.id !== ncoreId) note(ncoreId, s, 'már a TorBoxban van (más néven)');
    } catch (err) { active++; note(ncoreId, s, `hiba: ${redact(err.message)}`); } // ismeretlen állapot is helyet foglal
  }
  for (const { ncoreId, s, buf, hash } of missing) {
    if (active >= c.rescueMax) { note(ncoreId, s, `várakozik (korlát: ${c.rescueMax} egyszerre)`); continue; }
    if (remaining() < RESERVE_MS) { note(ncoreId, s, 'elfogyott az időkeret'); continue; }
    active++; // bizonytalan kimenetel esetén is foglalja a helyet
    if (report.dryRun) { note(ncoreId, s, 'visszatöltené'); continue; }
    try {
      const { added } = await ensureAdded({ hash, buf, ncoreId, seed: 2 });
      note(ncoreId, s, added ? 'visszatöltve, seedelést kért (a seedelés még nem igazolt)' : 'időközben már a TorBoxba került');
    } catch (err) { note(ncoreId, s, `hiba vagy bizonytalan eredmény: ${redact(err.message)}`); }
  }
}
