// Csak olvasó állapotnézet: semmit nem ad hozzá, nem töröl és nem indít újra.
import { myList, getTorrent } from './torbox.js';
import { matchItem } from './library.js';
import { hashOf } from './proof.js';
import { classify, describe, advice, ageMinutes, blockList, observe } from './status.js';
import { cfg, configProblems } from './config.js';
import { clock } from './net.js';
import { redact } from './redact.js';

const num = v => (Number.isFinite(v) ? v : null);
const bool = v => (typeof v === 'boolean' ? v : null);

function row(t, source) {
  const observed = observe(t);
  const speed = num(t.download_speed), eta = num(t.eta);
  const r = {
    torboxId: t.id, name: redact(t.name || ''), hash: hashOf(t), phase: classify(t), state: redact(t.download_state || ''),
    summary: describe(t), progress: num(t.progress), finished: bool(t.download_finished), present: bool(t.download_present),
    files: Array.isArray(t.files) ? t.files.length : null, size: num(t.size), downloadSpeed: speed,
    etaSeconds: speed > 0 && eta > 0 ? eta : null, // álló letöltésnél a becslés félrevezető
    torboxSeeds: num(t.seeds), torboxPeers: num(t.peers), createdMinutesAgo: ageMinutes(t),
    torboxUpdatedAt: typeof t.updated_at === 'string' ? redact(t.updated_at) : null,
    source, observed, advice: advice(t, observed),
  };
  r.report = r.phase === 'available' ? null : supportReport(r);
  return r;
}

const show = (v, unit = '') => (v == null ? 'ismeretlen' : `${v}${unit}`);
const speedText = v => (v == null ? 'ismeretlen' : `${(v / 1024 ** 2).toFixed(2)} MB/s`);
const observedText = o => o.samples < 2
  ? 'most látom először, az állapot kezdete ismeretlen'
  : `${o.minutes} perce figyelem (${o.samples} mérés), a százalék ${o.unchangedMinutes} perce változatlan, az állapot valódi kezdete ismeretlen`;

// Kézzel elküldhető leírás. Nincs benne név, teljes hash, kulcs vagy link.
function supportReport(r) {
  return [
    `TorBox torrent ID: ${r.torboxId}`, `State: ${r.state || 'unknown'}`, `Progress: ${r.progress == null ? 'unknown' : (r.progress * 100).toFixed(1) + '%'}`,
    `download_finished: ${show(r.finished)}, download_present: ${show(r.present)}`.replaceAll('ismeretlen', 'unknown'),
    `Seeds/peers: ${r.torboxSeeds ?? 'unknown'}/${r.torboxPeers ?? 'unknown'}, speed: ${r.downloadSpeed ?? 'unknown'} B/s`,
    `Created: ${r.createdMinutesAgo ?? 'unknown'} minutes ago`,
    `Observed unchanged for: ${r.observed?.samples > 1 ? r.observed.unchangedMinutes + ' minutes' : 'single sample only'}`,
    `Checked at: ${new Date(clock.now()).toISOString()}`,
    'Request: please check this item on the download server.',
  ].join('\n');
}

/** ncoreId: nCore-azonosító, torboxId: TorBox-azonosító. Egyszerre csak az egyik adható meg. */
export async function diagnostics({ ncoreId = null, torboxId = null } = {}) {
  const { valid, invalid } = blockList();
  const out = {
    checkedAt: new Date(clock.now()).toISOString(), query: torboxId ? { torboxId } : ncoreId ? { ncoreId } : null, note: '',
    list: null, items: [], blockedEpisodes: [...valid], invalidBlockedEpisodes: invalid,
    configProblems: configProblems(), stallWarnMinutes: cfg.stallMinutes,
  };
  if (torboxId) {
    const t = await getTorrent(torboxId);
    out.items = t ? [row(t, 'friss')] : [];
    out.note = t ? 'Egyetlen tétel friss adatai TorBox ID alapján.' : 'Ezzel a TorBox ID-val nem látok tételt.';
    return out;
  }
  const list = await myList();
  out.list = { complete: list.complete, reason: list.reasonText || null, total: list.items.length };
  if (!ncoreId) {
    out.items = list.items.filter(t => classify(t) !== 'available').map(t => row(t, 'lista'));
    out.note = 'A TorBox-lista még nem elérhető tételei.';
    return out;
  }
  const m = matchItem(list, { id: ncoreId });
  const fresh = m.t ? await getTorrent(m.t.id) : null;
  if (m.t && !fresh) {
    out.note = 'A korábban látott tétel a friss lekéréskor már nem található.';
    return out;
  }
  if (m.t && hashOf(m.t) && hashOf(fresh) !== hashOf(m.t)) {
    out.note = 'A friss tétel hash-e eltér vagy hiányzik. Az egyezés nem igazolható, frissítsd a listát.';
    return out;
  }
  out.items = m.t ? [row(fresh, 'friss')] : m.candidates.map(t => row(t, 'lista'));
  out.note = m.by === 'ambiguous' ? 'Több eltérő tétel viseli ezt az nCore-azonosítót. Lejátszáskor a hash dönt.'
    : m.proven ? 'Igazolt egyezés ezzel az nCore-azonosítóval.'
      : m.t ? 'Csak a név alapján tartozik ehhez az nCore-azonosítóhoz. Lejátszáskor a hash dönt.'
        : 'Ehhez az nCore-azonosítóhoz nem látok tételt. Más néven hozzáadott csomaghoz használd a TorBox ID-t: status?tid=…';
  return out;
}

export function diagnosticsText(d) {
  const out = ['nCore + TorBox állapot (csak olvasás)', `Lekérdezve: ${d.checkedAt}`, d.note];
  if (d.list) out.push(`TorBox-lista: ${d.list.total} tétel, ${d.list.complete ? 'teljes' : `HIÁNYOS (${d.list.reason})`}`);
  out.push('');
  for (const i of d.items) {
    out.push(i.name || '(névtelen)', `  ${i.summary}`,
      `  TorBox-állapot: ${i.state || 'ismeretlen'} · kész: ${show(i.finished)} · elérhető: ${show(i.present)} · fájlok: ${show(i.files)}`.replaceAll('true', 'igen').replaceAll('false', 'nem'),
      `  Sebesség: ${speedText(i.downloadSpeed)} · hátralévő idő: ${i.etaSeconds ? Math.ceil(i.etaSeconds / 60) + ' perc (TorBox becslése)' : 'nem becsülhető'}`,
      `  A TorBox által látott kapcsolatok: seeds ${show(i.torboxSeeds)}, peers ${show(i.torboxPeers)} (nem az nCore seedszáma)`,
      `  Létrehozva: ${show(i.createdMinutesAgo, ' perce')} · méret: ${show(i.size, ' bájt')}`, `  Megfigyelés: ${observedText(i.observed)}`,
      `  Adatforrás: ${i.source === 'friss' ? 'a tétel friss lekérése' : 'a teljes lista'} · TorBox frissítette: ${show(i.torboxUpdatedAt)}`,
      `  TorBox ID: ${i.torboxId}`, `  Hash: ${show(i.hash)}`);
    if (i.advice) out.push(`  Teendő: ${i.advice}`);
    if (i.report && d.query) out.push('', '  Hibajelentés (kézzel másolható, magától nem megy el):', ...i.report.split('\n').map(x => '  | ' + x));
    out.push('');
  }
  if (!d.items.length) out.push('Nincs megjeleníthető tétel.', '');
  if (!d.query) out.push('Egy tétel részletei és hibajelentése:', '  status?id=…   nCore-azonosító (a torrent adatlapjának id száma)', '  status?tid=…  TorBox ID (kézzel, más néven hozzáadott csomaghoz)', '');
  out.push(`Kizárt epizódok: ${d.blockedEpisodes.join(', ') || 'nincs'}`, ...problems(d));
  return out.join('\n');
}

// Hibás beállítások a név és a sorszám alapján, az érték kiírása nélkül.
export function problems({ invalidBlockedEpisodes, configProblems: bad }) {
  return [
    ...(invalidBlockedEpisodes.length ? [`HIBÁS BLOCKED_EPISODES bejegyzés sorszáma: ${invalidBlockedEpisodes.join(', ')}`] : []),
    ...bad.map(x => `HIBÁS BEÁLLÍTÁS: ${x.name} (${x.reason})`),
  ];
}
