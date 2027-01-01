// Titkok eltávolítása minden naplóba vagy válaszba kerülő szövegből.
import { cfg } from './config.js';

const list = []; // a működés közben megismert kulcsok, legfeljebb 50
export function rememberSecret(v) {
  if (!v || list.includes(v)) return;
  list.push(v);
  if (list.length > 50) list.shift();
}

export function redact(text) {
  let s = String(text ?? '');
  const secrets = [cfg.token, cfg.ncoreUser, cfg.ncorePass, cfg.ncorePasskey, cfg.torboxKey, cfg.cronSecret, ...list]
    .filter(v => v && v.length >= 4).sort((a, b) => b.length - a.length);
  for (const v of secrets) s = s.replaceAll(v, '***').replaceAll(encodeURIComponent(v), '***');
  return s
    .replace(/\b(https?:\/\/|udp:\/\/)(?:[^\s/@"'<>]+@)?([^\s/"'<>?#]+)[^\s"'<>]*/gi, '$1$2/…')
    .replace(/\bmagnet:\S+/gi, 'magnet:…')
    .replace(/\b(key|k|token|passkey|pass|password|authorization|cookie|phpsessid|signature|sig|api_?key)=[^\s&;"']+/gi, '$1=***')
    .replace(/(["'](?:key|token|passkey|pass|password|authorization|cookie|signature|api_?key)["']\s*:\s*)["'][^"']*["']/gi, '$1"***"')
    .replace(/\bBearer\s+\S+/gi, 'Bearer ***')
    .replace(/\b[a-f0-9]{32}\b/gi, '***');
}

export function logError(tag, err) {
  if (err?.code === 'CLIENT_GONE') return;
  console.error(`[${redact(tag)}]`, redact(`${err?.name || 'Error'}: ${err?.message || err}`), err?.status ? `(HTTP ${err.status})` : '');
}
