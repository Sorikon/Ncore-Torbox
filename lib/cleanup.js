// Takarítás és HnR-mentő.
// - Törlés: az addon által hozzáadott (ncore-<id> nevű) TorBox-torrentek törlése, ha a nézésre hagyott idő
//   letelt, és (hnr módban) az nCore szerint már nem kell seedelni.
// - HnR-mentő: ha az nCore Hit'n'Run listáján van még seedelendő torrent, ami nincs a TorBoxban,
//   visszatölti seed=2 (mindig seedel) beállítással, korlátozott számban.
import { cfg } from './config.js';
import { myList, deleteTorrent, addTorrent, isReady } from './torbox.js';
import { hitAndRunStatus, downloadTorrent } from './ncore.js';
import { infoHash } from './bencode.js';

let lastRun = 0;
let running = null;

const ageHours = t => {
  const ts = Date.parse(t.created_at || t.updated_at || '');
  return Number.isFinite(ts) ? (Date.now() - ts) / 3600e3 : 0;
};
const ncoreIdOf = t => (String(t.name || '').match(/^ncore-(\d+)$/) || [])[1] || null;

export async function cleanup({ force = false, dryRun = false } = {}) {
  const mode = cfg.autoDelete;
  if (mode === 'off' && !cfg.hnrRescue) return { mode, skipped: 'AUTO_DELETE=off és HNR_RESCUE=0' };
  if (!force && Date.now() - lastRun < 30 * 60e3) return { mode, skipped: 'nemrég futott' };
  if (running) return running;

  running = (async () => {
    lastRun = Date.now();
    const report = { mode, keepHours: cfg.keepHours, dryRun, checked: 0, deleted: [], kept: [], rescue: [] };
    const all = await myList();
    const own = all.filter(ncoreIdOf);
    report.checked = own.length;

    const needHnr = mode === 'hnr' || cfg.hnrRescue;
    const hnr = needHnr ? await hitAndRunStatus() : new Map();

    // ---- törlés ----
    const deletedIds = new Set();
    if (mode !== 'off') {
      for (const t of own) {
        const ncoreId = ncoreIdOf(t);
        const age = ageHours(t);
        let reason = null;
        if (!isReady(t)) reason = 'még tölt';
        else if (age < cfg.keepHours) reason = `még ${Math.ceil(cfg.keepHours - age)} óráig megtartva`;
        else if (mode === 'hnr') {
          const s = hnr.get(ncoreId);
          if (s && !s.done) reason = `seedelni kell még (${s.remaining})`;
          else if (!s && !cfg.deleteUnlisted) reason = 'nincs a Hit\'n\'Run listán (HNR_DELETE_UNLISTED=0)';
        }
        if (reason) { report.kept.push({ ncoreId, name: t.name, reason }); continue; }
        if (!dryRun) await deleteTorrent(t.id);
        deletedIds.add(ncoreId);
        report.deleted.push({ ncoreId, name: t.name, ageHours: Math.round(age) });
      }
    }

    // ---- HnR-mentő ----
    if (cfg.hnrRescue) {
      const pending = [...hnr].filter(([, s]) => !s.done);
      const inTorbox = new Set(own.map(ncoreIdOf).filter(id => !deletedIds.has(id)));
      const hashes = new Set(all.map(t => String(t.hash || '').toLowerCase()));
      // ami már a TorBoxban seedel egy tartozás miatt, az is beleszámít a korlátba
      let active = pending.filter(([id]) => inTorbox.has(id)).length;
      for (const [ncoreId, s] of pending) {
        if (inTorbox.has(ncoreId)) continue;
        try {
          // előbb kiderítjük, nincs-e bent más néven (kézzel hozzáadva)
          const buf = await downloadTorrent(ncoreId);
          const hash = infoHash(buf);
          if (hashes.has(hash)) {
            report.rescue.push({ ncoreId, remaining: s.remaining, status: 'már a TorBoxban van (más néven)' });
            continue;
          }
          if (active >= cfg.hnrRescueMax) {
            report.rescue.push({ ncoreId, remaining: s.remaining, status: `várakozik (korlát: ${cfg.hnrRescueMax} egyszerre)` });
            continue;
          }
          if (!dryRun) await addTorrent(buf, `ncore-${ncoreId}`, 2);
          active++;
          report.rescue.push({ ncoreId, remaining: s.remaining, status: dryRun ? 'visszatöltené' : 'visszatöltve, seedel' });
        } catch (err) {
          report.rescue.push({ ncoreId, remaining: s.remaining, status: `hiba: ${err.message}` });
        }
      }
    }

    if (report.deleted.length) console.log('[cleanup]', dryRun ? 'törölhető' : 'törölve', report.deleted.map(d => d.name).join(', '));
    const rescued = report.rescue.filter(r => /visszatölt/.test(r.status));
    if (rescued.length) console.log('[hnr-mentő]', rescued.map(r => `ncore-${r.ncoreId}`).join(', '));
    return report;
  })().finally(() => { running = null; });
  return running;
}
