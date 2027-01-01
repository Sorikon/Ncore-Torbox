// Csak TorBox-metaadatokat értékel. A videó bájtjainak épségét nem vizsgálja.
import { cfg } from './config.js';
import { clock, TtlMap } from './net.js';

/**
 * Döntési tábla (fentről lefelé az első igaz sor):
 *   hibát jelző állapot                                  -> failed, akkor is, ha a két jelző igaz
 *   finished=true, present=true, van fájllista           -> available, újraellenőrzés közben is
 *   checking… / paused…, stopped…                        -> checking / paused
 *   finished=true, 100% vagy "completed", "cached" stb.  -> processing (a szöveg és a 100% önmagában kevés)
 *   stalled… / metaDL / queued… / downloading…           -> a megfelelő állapot
 *   minden más, a csak present=true is                   -> unknown
 */
export function classify(t) {
  if (!t) return 'unknown';
  const state = String(t.download_state ?? '').toLowerCase().replace(/[\s_-]+/g, '');
  if (/^(?:failed|error|missing|inactive|expired|incomplete|\(?reported\)?missing)/.test(state)) return 'failed';
  const listed = Array.isArray(t.files) && t.files.length > 0;
  if (t.download_finished === true && t.download_present === true && listed) return 'available';
  if (state.startsWith('checking')) return 'checking';
  if (/^(?:paused|stopped)/.test(state)) return 'paused';
  if (t.download_finished === true || t.progress === 1 ||
      /^(?:processing|moving|uploading|forcedup|stalledup|queuedup|completed|cached)/.test(state)) return 'processing';
  if (state.startsWith('stalled')) return 'stalled';
  if (/^(?:forced)?metadl/.test(state)) return 'metadata';
  if (state.startsWith('queued')) return 'queued';
  return /^(?:downloading|forceddl|allocating)/.test(state) ? 'downloading' : 'unknown';
}

const TITLES = {
  available: 'Elérhető a TorBox szerint', checking: 'TorBox-ellenőrzés folyamatban',
  stalled: 'Elakadt letöltés', paused: 'Szünetel', failed: 'Sikertelen vagy inaktív letöltés',
  processing: 'Feldolgozás alatt', downloading: 'Letöltés',
  metadata: 'Metaadatokra vár', queued: 'Sorban áll', unknown: 'Ismeretlen állapot',
};

export function describe(t) {
  const phase = classify(t);
  const info = [TITLES[phase]];
  if (typeof t?.progress === 'number' && t.progress >= 0 && t.progress <= 1) info.push(Math.floor(t.progress * 100) + '%');
  // Ellenőrzés közben a 0 kapcsolat természetes, ezért ott félrevezető lenne kiírni.
  if (phase === 'stalled' || phase === 'downloading') {
    const c = ['seeds', 'peers'].filter(k => Number.isInteger(t[k])).map(k => `${k} ${t[k]}`);
    if (c.length) info.push('TorBox: ' + c.join(', '));
  }
  return info.join(' · ');
}

// Szigorú időpont-olvasás. Időzóna nélküli értéket UTC-nek veszünk, a hibásat nem pótoljuk mással.
// A Date a nem létező napot átgördíti (február 30. -> március 2.), ezért a leírt naptári részeket
// az időzóna átszámítása előtt, külön ellenőrizzük.
export function timestamp(v) {
  const m = typeof v === 'string' && v.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|([+-])(\d{2}):?(\d{2}))?$/i);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  const ms = Math.floor(Number(`0.${m[7] || 0}`) * 1000);
  const zoneH = Number(m[9] || 0), zoneM = Number(m[10] || 0);
  if (h > 23 || mi > 59 || s > 59 || zoneM > 59 || zoneH * 60 + zoneM > 14 * 60) return null;
  const local = new Date(Date.UTC(y, mo - 1, d, h, mi, s, ms));
  if (y < 1970 || local.getUTCFullYear() !== y || local.getUTCMonth() !== mo - 1 || local.getUTCDate() !== d) return null;
  return local.getTime() - (m[8] === '-' ? -1 : 1) * (zoneH * 60 + zoneM) * 60e3;
}

export function ageMinutes(t) {
  const ts = timestamp(t?.created_at);
  return ts == null || ts > clock.now() ? null : Math.floor((clock.now() - ts) / 60e3);
}

// Saját megfigyelések ezen a futó példányon. A TorBox nem közli, mióta tart egy állapot.
const seen = new TtlMap(500, 24 * 3600e3);
export function observe(t) {
  if (t?.id == null) return null;
  const now = clock.now(), key = `${t.id}:${t.hash || ''}`, mark = `${classify(t)}|${t.download_state ?? ''}`;
  const o = seen.get(key);
  const next = o && o.mark === mark
    ? { ...o, last: now, count: o.count + 1, progressSince: o.progress === t.progress ? o.progressSince : now, progress: t.progress }
    : { mark, first: now, last: now, count: 1, progressSince: now, progress: t.progress };
  seen.set(key, next);
  return { minutes: Math.floor((now - next.first) / 60e3), samples: next.count, unchangedMinutes: Math.floor((now - next.progressSince) / 60e3) };
}
export function _resetObservations() { seen.clear(); }

// Mit tegyen a felhasználó. A kiegészítő ezekből semmit nem végez el magától. o: az observe eredménye.
export function advice(t, o = null) {
  const phase = classify(t);
  const long = Boolean(o && o.samples > 1 && o.unchangedMinutes >= cfg.stallMinutes);
  if (phase === 'checking') {
    return 'A TorBox a folytatási adatokat ellenőrzi. A 0 peer ilyenkor még nem trackerhiba. Ne töröld és ne add hozzá újra. ' + (long
      ? `${o.unchangedMinutes} perce ugyanezt látom. Kérj szerveroldali ellenőrzést a TorBox ügyfélszolgálatától, ehhez másold ki a hibajelentést.`
      : 'Várj, és nézd meg később újra.');
  }
  if (phase === 'stalled') {
    return 'A TorBox most nem talál elegendő forrást. ' + (long
      ? `${o.unchangedMinutes} perce ugyanezt látom. Ha az nCore-on van seeder, egyetlen kézi Reannounce indokolt a TorBox felületén. Ha az sem segít, nézd meg a tracker szabályait és a fiókod állapotát, majd írj a TorBoxnak.`
      : 'Várj egy kicsit, és nézd meg, van-e seeder az nCore-on.') + ' A Reannounce új kapcsolatokat kér, sérült fájlt nem javít.';
  }
  return {
    paused: 'A tételt a TorBox felületén lehet folytatni.',
    failed: 'Nézd meg a tételt a TorBox felületén, vagy válassz másik forrást. Privát torrentnél a TorBox Re-Download művelete nem használható.',
    processing: 'A letöltés befejezettnek látszik, a fájl még nem elérhető. Próbáld újra pár perc múlva.',
    downloading: 'Várd meg a letöltést, majd indítsd újra.',
    metadata: 'Várj, és nézd meg később újra.',
    queued: 'A TorBox akkor indítja, amikor felszabadul egy hely.',
    unknown: 'Nézd meg a tételt a TorBox felületén.',
  }[phase] || '';
}

// ---------- kizárás ----------

// Csak kézzel megadott, forráshoz és epizódhoz kötött kizárások: BLOCKED_EPISODES=40hex:3:1,ncore-123:2:5
// invalid: a hibás bejegyzések sorszáma. Az értéket nem adjuk vissza, mert titok is kerülhetett bele.
export function blockList() {
  const valid = new Set(), invalid = [];
  (process.env.BLOCKED_EPISODES || '').split(/[,\n]/).map(x => x.trim().toLowerCase()).forEach((raw, i) => {
    if (!raw) return;
    const m = raw.match(/^([a-f0-9]{40}|ncore-0*[1-9]\d*):(\d{1,4}):(\d{1,4})$/);
    if (m) valid.add(`${m[1].replace(/^ncore-0+/, 'ncore-')}:${Number(m[2])}:${Number(m[3])}`);
    else invalid.push(i + 1);
  });
  return { valid, invalid };
}

export function blocked(ncoreId, hash, s, e) {
  if (!Number.isInteger(s) || !Number.isInteger(e)) return false;
  const { valid } = blockList();
  return valid.has(`ncore-${ncoreId}:${s}:${e}`) || (!!hash && valid.has(`${String(hash).toLowerCase()}:${s}:${e}`));
}

// Van-e a forrásnak bármely kizárt része. Epizódszám nélküli kérésnél ez azt jelzi, hogy sorozatról van szó.
export function hasBlocked(ncoreId, hash) {
  const ids = [`ncore-${ncoreId}:`, ...(hash ? [`${hash}:`] : [])];
  return [...blockList().valid].some(x => ids.some(id => x.startsWith(id)));
}
