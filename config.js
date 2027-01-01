// Minden környezeti változó egységes beolvasása.
// hiányzó vagy üres: alapérték · csak szóköz vagy hibás: jelzett hiba · a takarítás hibás beállítással el sem indul
const env = process.env;

const PROBLEM = { blank: 'csak szóközt tartalmaz', bad: 'nem értelmezhető érték', range: 'a megengedett tartományon kívüli érték' };

function read(name, fallback, parse) {
  const raw = env[name];
  if (raw === undefined || raw === '') return { value: fallback };
  const v = raw.trim();
  if (!v) return { value: fallback, problem: PROBLEM.blank };
  const out = parse(v);
  return out === undefined ? { value: fallback, problem: PROBLEM.bad } : out === null ? { value: fallback, problem: PROBLEM.range } : { value: out };
}

const number = (min, max, integer) => v => {
  if (!/^\d{1,9}(?:\.\d{1,6})?$/.test(v)) return undefined;
  const n = Number(v);
  if (integer && !Number.isInteger(n)) return undefined;
  return n < min || n > max ? null : n;
};
const flag = v => (v === '1' ? true : v === '0' ? false : undefined);
const oneOf = list => v => (list.includes(v.toLowerCase()) ? v.toLowerCase() : undefined);

const SETTINGS = {
  // Törlés a TorBoxból: off | hnr (ha az nCore szerint letelt a seedelési kötelezettség) | always
  AUTO_DELETE: ['off', oneOf(['off', 'hnr', 'always'])],
  // Ennyi óráig biztosan megmarad. Az explicit 0 azt jelenti, hogy nincs megőrzési idő.
  KEEP_HOURS: [24, number(0, 1e6)],
  HNR_RESCUE: [false, flag],
  HNR_RESCUE_MAX: [2, number(1, 20, true)],
  // hnr módban: törölhető-e az is, ami nem szerepel a teljes Hit'n'Run listán
  HNR_DELETE_UNLISTED: [false, flag],
  // Csak a CLEANUP_ALLOW-ban felsorolt tétel törölhető, az aláírt név önmagában nem elég
  CLEANUP_ONLY_ALLOWED: [false, flag],
  TORBOX_SEED: [2, number(1, 3, true)],
  MAX_RESULTS: [25, number(1, 200, true)],
  PLAY_WAIT_SECONDS: [240, number(0, 285)],
  // Ennyi perc megfigyelt változatlanság után javasol további lépést az állapotoldal
  STALL_WARN_MINUTES: [30, number(1, 10080)],
};
const CLEANUP = ['AUTO_DELETE', 'KEEP_HOURS', 'HNR_RESCUE', 'HNR_RESCUE_MAX', 'HNR_DELETE_UNLISTED', 'CLEANUP_ONLY_ALLOWED', 'CLEANUP_ALLOW'];
const get = name => read(name, ...SETTINGS[name]);
const text = name => (env[name] || '').trim();

// Pontos törlési engedélyek: <TorBox ID>:<40 jegyű hash>, vesszővel elválasztva.
function allowList() {
  const entries = (env.CLEANUP_ALLOW || '').split(/[,\n]/).map(x => x.trim().toLowerCase()).filter(Boolean);
  const good = entries.filter(x => /^[1-9]\d{0,14}:[a-f0-9]{40}$/.test(x));
  return { value: new Set(good), problem: good.length < entries.length ? 'hibás bejegyzést tartalmaz' : undefined };
}

export const cfg = {
  get token() { return text('ADDON_TOKEN').replace(/^\/+|\/+$/g, ''); },
  get ncoreUser() { return env.NCORE_USERNAME || ''; },
  get ncorePass() { return env.NCORE_PASSWORD || ''; },
  get ncorePasskey() { return text('NCORE_PASSKEY'); },
  get ncoreUrl() { return (text('NCORE_URL') || 'https://ncore.pro').replace(/\/+$/, ''); },
  get torboxKey() { return text('TORBOX_API_KEY'); },
  get cronSecret() { return text('CRON_SECRET'); },
  get onVercel() { return Boolean(env.VERCEL); },
  get seed() { return get('TORBOX_SEED').value; },
  get playWait() { return get('PLAY_WAIT_SECONDS').value; },
  get maxResults() { return get('MAX_RESULTS').value; },
  get stallMinutes() { return get('STALL_WARN_MINUTES').value; },
};

// Hibás beállítások neve és oka. Az értéket szándékosan nem adja vissza, mert titok is kerülhetett bele.
export function configProblems(names = [...Object.keys(SETTINGS), 'CLEANUP_ALLOW']) {
  return names.map(name => ({ name, reason: (name === 'CLEANUP_ALLOW' ? allowList() : get(name)).problem })).filter(x => x.reason);
}

// A takarítás csak hibátlan beállításokkal indulhat.
export function cleanupConfig() {
  const bad = configProblems(CLEANUP);
  if (bad.length) throw new Error(`Érvénytelen takarítási beállítás: ${bad.map(x => `${x.name} (${x.reason})`).join(', ')}`);
  return {
    mode: get('AUTO_DELETE').value, keepHours: get('KEEP_HOURS').value, rescue: get('HNR_RESCUE').value,
    rescueMax: get('HNR_RESCUE_MAX').value, deleteUnlisted: get('HNR_DELETE_UNLISTED').value, allow: allowList().value,
    onlyAllowed: get('CLEANUP_ONLY_ALLOWED').value,
  };
}

export function missingConfig() {
  const missing = [];
  if (!cfg.ncoreUser) missing.push('NCORE_USERNAME');
  if (!cfg.ncorePass) missing.push('NCORE_PASSWORD');
  if (!cfg.torboxKey) missing.push('TORBOX_API_KEY');
  return missing;
}
