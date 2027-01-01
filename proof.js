// A kiegészítő által hozzáadott tételek igazolása tároló nélkül.
// A TorBoxnak adott név: ncore-<id>-<aláírás>. Az aláírás az nCore-azonosítóhoz és a torrent hash-éhez kötött HMAC,
// ezért átnevezett vagy más tartalmú tételen nem érvényes. Korlátja: ugyanahhoz a tartalomhoz kézzel átmásolva érvényes
// marad, tehát a név és a tartalom kapcsolatát igazolja, azt nem, hogy ki adta hozzá az adott tételt. Régi, aláírás nélküli név (ncore-<id>) csak jelzés.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { cfg } from './config.js';

export const hashOf = t => (typeof t?.hash === 'string' && /^[a-f0-9]{40}$/i.test(t.hash) ? t.hash.toLowerCase() : null);

const sign = (id, hash) => cfg.token
  ? createHmac('sha256', cfg.token).update(`ncore-torbox/name/v1:${id}:${hash}`).digest('hex').slice(0, 16) : '';

export function itemName(id, hash) {
  const s = sign(id, hash);
  return `ncore-${id}${s ? '-' + s : ''}`;
}

export function tagOf(t) {
  const m = String(t?.name || '').trim().match(/^ncore-([1-9]\d{0,11})(?:-([a-f0-9]{16}))?$/i);
  return m ? { id: m[1], signature: (m[2] || '').toLowerCase() } : null;
}

export function isSigned(t) {
  const tag = tagOf(t), hash = hashOf(t);
  const want = tag?.signature && hash ? sign(tag.id, hash) : '';
  return want !== '' && timingSafeEqual(Buffer.from(want), Buffer.from(tag.signature));
}
