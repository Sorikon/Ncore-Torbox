// Minimális bencode olvasó: csak a torrent info-hash kiszámításához kell.
import { createHash } from 'node:crypto';

const D = 0x64, L = 0x6c, I = 0x69, E = 0x65, COLON = 0x3a;

function readStringBounds(buf, i) {
  const colon = buf.indexOf(COLON, i);
  if (colon < 0) throw new Error('Hibás bencode (string hossz)');
  const len = parseInt(buf.toString('ascii', i, colon), 10);
  if (!Number.isFinite(len) || len < 0) throw new Error('Hibás bencode (string hossz)');
  return { start: colon + 1, end: colon + 1 + len };
}

// Visszaadja az i pozíción kezdődő érték utáni első pozíciót.
function skip(buf, i) {
  const c = buf[i];
  if (c === D || c === L) {
    i++;
    while (buf[i] !== E) {
      if (i >= buf.length) throw new Error('Hibás bencode (lezáratlan lista/dict)');
      i = skip(buf, i);
    }
    return i + 1;
  }
  if (c === I) {
    const end = buf.indexOf(E, i);
    if (end < 0) throw new Error('Hibás bencode (egész szám)');
    return end + 1;
  }
  return readStringBounds(buf, i).end;
}

export function infoHash(buf) {
  if (buf[0] !== D) throw new Error('Ez nem torrent fájl (nem bencode dict)');
  let i = 1;
  while (buf[i] !== E && i < buf.length) {
    const key = readStringBounds(buf, i);
    const name = buf.toString('latin1', key.start, key.end);
    const valueStart = key.end;
    const valueEnd = skip(buf, valueStart);
    if (name === 'info') {
      return createHash('sha1').update(buf.subarray(valueStart, valueEnd)).digest('hex');
    }
    i = valueEnd;
  }
  throw new Error('A torrent fájlban nincs info szótár');
}
