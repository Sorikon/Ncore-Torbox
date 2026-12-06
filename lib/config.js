const env = process.env;

export const cfg = {
  get token() { return (env.ADDON_TOKEN || '').trim().replace(/^\/+|\/+$/g, ''); },
  get ncoreUser() { return env.NCORE_USERNAME || ''; },
  get ncorePass() { return env.NCORE_PASSWORD || ''; },
  get ncorePasskey() { return env.NCORE_PASSKEY || ''; },
  get ncoreUrl() { return (env.NCORE_URL || 'https://ncore.pro').replace(/\/+$/, ''); },
  get torboxKey() { return env.TORBOX_API_KEY || ''; },
  get seed() { return Number(env.TORBOX_SEED || 2); },
  get playWait() { return Math.min(Number(env.PLAY_WAIT_SECONDS || 240), 285); },
  get maxResults() { return Number(env.MAX_RESULTS || 25); },
  // Automatikus törlés a TorBoxból: off | hnr (ha az nCore szerint letelt a seedelési kötelezettség) | always
  get autoDelete() { return (env.AUTO_DELETE || 'off').toLowerCase(); },
  // Ennyi óráig biztosan megmarad (hogy ne törlődjön nézés közben)
  get keepHours() { return Number(env.KEEP_HOURS || 24); },
  // hnr módban: törölje-e azt is, ami nem szerepel az nCore Hit'n'Run listáján
  get deleteUnlisted() { return env.HNR_DELETE_UNLISTED === '1'; },
  get cronSecret() { return env.CRON_SECRET || ''; },
  // HnR-mentő: a még seedelendő, de a TorBoxban már nem lévő nCore-torrentek visszatöltése
  get hnrRescue() { return env.HNR_RESCUE === '1'; },
  get hnrRescueMax() { return Math.max(1, Number(env.HNR_RESCUE_MAX || 2)); },
};

export function missingConfig() {
  const missing = [];
  if (!cfg.ncoreUser) missing.push('NCORE_USERNAME');
  if (!cfg.ncorePass) missing.push('NCORE_PASSWORD');
  if (!cfg.torboxKey) missing.push('TORBOX_API_KEY');
  return missing;
}
