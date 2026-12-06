// TorBox API: torrent hozzáadás (seed beállítással), állapot, letöltési link.
import { cfg } from './config.js';

const BASE = 'https://api.torbox.app/v1/api';

async function tb(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: { authorization: `Bearer ${cfg.torboxKey}`, ...(opts.headers || {}) },
  });
  let json = null;
  try { json = await res.json(); } catch { /* nem JSON */ }
  if (!res.ok || !json || json.success === false) {
    const msg = json?.detail || json?.error || `HTTP ${res.status}`;
    const err = new Error(`TorBox ${path.split('?')[0]}: ${msg}`);
    err.code = json?.error;
    throw err;
  }
  return json.data;
}

export async function myList() {
  const data = await tb('/torrents/mylist?bypass_cache=true');
  return Array.isArray(data) ? data : [];
}

export async function getTorrent(id) {
  return tb(`/torrents/mylist?bypass_cache=true&id=${encodeURIComponent(id)}`);
}

export async function findByHash(hash) {
  const h = hash.toLowerCase();
  return (await myList()).find(t => String(t.hash || '').toLowerCase() === h) || null;
}

export async function addTorrent(buf, name, seed = cfg.seed) {
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: 'application/x-bittorrent' }), `${name}.torrent`);
  fd.append('seed', String(seed));
  fd.append('allow_zip', 'false');
  fd.append('name', name);
  return tb('/torrents/createtorrent', { method: 'POST', body: fd });
}

export async function requestLink(torrentId, fileId) {
  const q = new URLSearchParams({
    token: cfg.torboxKey,
    torrent_id: String(torrentId),
    file_id: String(fileId),
    zip_link: 'false',
  });
  return tb(`/torrents/requestdl?${q}`);
}

export function isReady(t) {
  if (!t) return false;
  const files = Array.isArray(t.files) ? t.files : [];
  return Boolean((t.download_present || t.download_finished) && files.length);
}

export async function deleteTorrent(torrentId) {
  return tb('/torrents/controltorrent', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ torrent_id: Number(torrentId), operation: 'delete' }),
  });
}
