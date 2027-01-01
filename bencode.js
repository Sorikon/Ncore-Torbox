// Szigorú bencode olvasó: csak a torrent info-hash kiszámításához kell. Csonka vagy hibás adatból nem ad hash-t.
import { createHash } from 'node:crypto';

const D = 0x64, L = 0x6c, I = 0x69, E = 0x65;
const bad = () => { throw new Error('Hibás vagy csonka .torrent fájl'); };

function digits(buf, i, end) {
  const j = buf.indexOf(end, i);
  const s = j < 0 || j - i > 17 ? '' : buf.toString('latin1', i, j);
  if (!/^(?:0|-?[1-9]\d{0,15})$/.test(s)) bad();
  return { value: Number(s), next: j + 1 };
}

function bounds(buf, i) {
  const { value, next } = digits(buf, i, ':');
  if (value < 0 || next + value > buf.length) bad();
  return { start: next, end: next + value };
}

// Az i pozíción kezdődő érték utáni első pozíció.
function skip(buf, i, depth = 0) {
  if (i >= buf.length || depth > 64) bad();
  const c = buf[i];
  if (c === I) return digits(buf, i + 1, 'e').next;
  if (c !== D && c !== L) return bounds(buf, i).end;
  i++;
  while (buf[i] !== E) {
    if (c === D) i = bounds(buf, i).end;
    i = skip(buf, i, depth + 1);
  }
  return i + 1;
}

export function infoHash(buf) {
  if (buf[0] !== D || skip(buf, 0) !== buf.length) bad();
  for (let i = 1; buf[i] !== E;) {
    const key = bounds(buf, i);
    const end = skip(buf, key.end, 1);
    if (buf.toString('latin1', key.start, key.end) === 'info') {
      if (buf[key.end] !== D) bad();
      return createHash('sha1').update(buf.subarray(key.end, end)).digest('hex');
    }
    i = end;
  }
  return bad();
}
