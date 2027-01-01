#!/usr/bin/env node
// Helyi, csak olvasó ellenőrző: a .torrent darabonkénti SHA-1 összegeit veti össze a lemezen lévő fájllal.
// Nem használ hálózatot, nem ír fájlt, a kimenetben nincs fájlnév, útvonal vagy trackercím.
import { createHash } from 'node:crypto';
import { open, readFile, realpath, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const MAX_TORRENT = 64 * 1024 * 1024;
const CHUNK = 1024 * 1024;

export class UsageError extends Error {}
export class UnsupportedError extends Error {}

// ---------- .torrent beolvasása ----------

export function decode(buf) {
  let i = 0;
  const bad = () => { throw new UsageError('Hibás vagy sérült .torrent fájl.'); };
  const number = end => {
    const j = buf.indexOf(end, i);
    const s = j < 0 ? '' : buf.toString('latin1', i, j);
    if (!/^(?:0|-?[1-9]\d{0,15})$/.test(s)) bad();
    i = j + 1;
    return Number(s);
  };
  const string = () => {
    const len = number(':');
    if (len < 0 || i + len > buf.length) bad();
    return buf.subarray(i, i += len);
  };
  const value = depth => {
    if (depth > 64 || i >= buf.length) bad();
    const c = String.fromCharCode(buf[i]);
    if (c === 'i') { i++; return number('e'); }
    if (c === 'l' || c === 'd') {
      i++;
      const out = c === 'l' ? [] : new Map();
      while (buf[i] !== 0x65) {
        if (i >= buf.length) bad();
        if (c === 'l') { out.push(value(depth + 1)); continue; }
        const key = string().toString('latin1');
        if (out.has(key)) bad(); // kétszer szereplő kulcsnál nem egyértelmű, melyik érvényes
        const start = i;
        out.set(key, value(depth + 1));
        if (depth === 0 && key === 'info') out.infoBytes = buf.subarray(start, i);
      }
      i++;
      return out;
    }
    return string();
  };
  const root = value(0);
  if (!(root instanceof Map) || i !== buf.length) bad();
  return root;
}

export function readTorrent(buf) {
  const root = decode(buf);
  const info = root.get('info');
  if (!(info instanceof Map)) throw new UsageError('A .torrent fájlban nincs info szótár.');
  const pieces = info.get('pieces');
  if (!Buffer.isBuffer(pieces)) {
    throw new UnsupportedError(info.get('meta version') === 2
      ? 'Ez csak v2 torrent. Az eszköz a v1 darabösszegeket (SHA-1) ellenőrzi.' : 'Hiányoznak a v1 darabösszegek.');
  }
  const bad = () => { throw new UsageError('Ellentmondó méretadatok a .torrent fájlban.'); };
  const size = n => (Number.isSafeInteger(n) && n >= 0 ? n : bad());
  const text = b => (Buffer.isBuffer(b) ? b.toString('utf8') : bad());
  const pieceLength = size(info.get('piece length'));
  if (!pieceLength || pieces.length % 20) bad();
  const name = text(info.get('name.utf-8') ?? info.get('name'));
  const multi = info.has('files');
  let offset = 0;
  const entry = (length, parts, attr = '') => {
    const f = { length: size(length), offset, parts, pad: attr.includes('p'), link: attr.includes('l') };
    offset = size(offset + f.length);
    return f;
  };
  if (multi && !Array.isArray(info.get('files'))) bad();
  const files = multi
    ? info.get('files').map(f => {
      if (!(f instanceof Map)) bad();
      const p = f.get('path.utf-8') ?? f.get('path');
      if (!Array.isArray(p) || !p.length) bad();
      return entry(f.get('length'), p.map(text), f.has('attr') ? text(f.get('attr')) : '');
    })
    : [entry(info.get('length'), [name])];
  if (Math.ceil(offset / pieceLength) !== pieces.length / 20) bad();
  files.forEach((f, index) => { f.index = index; });
  return { id: createHash('sha1').update(root.infoBytes).digest('hex'), name, multi, files, pieces, pieceLength, total: offset };
}

// ---------- útvonalak ----------

const RESERVED = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
// Windowson is biztonságos névelem: nincs elválasztó, meghajtó, adatfolyam, visszalépés vagy eszköznév.
export const safePart = p => p !== '' && !/^\.+$/.test(p) && !/[\\/:*?"<>|\x00-\x1f]/.test(p) && !/[. ]$/.test(p) && !RESERVED.test(p);

// A torrentben szereplő útvonal feloldása. Null, ha nem biztonságos, nincs meg, vagy kivezetne a mappából.
async function inside(root, parts) {
  if (!root || !parts.every(safePart)) return null;
  try {
    const base = await realpath(root);
    const full = await realpath(path.join(base, ...parts));
    const rel = path.relative(base, full);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return null;
    return (await stat(full)).isFile() ? full : null;
  } catch { return null; }
}

async function locate(t, f, root) {
  const tries = t.multi ? [[t.name, ...f.parts], f.parts] : [f.parts];
  for (const parts of tries) {
    const hit = await inside(root, parts);
    if (hit) return hit;
  }
  return null;
}

// Ha a fájl a torrent szerinti mappaszerkezetben van, abból megállapítható a tartalom gyökere.
function inferRoot(t, f, file) {
  const have = path.resolve(file).split(/[\\/]/);
  const same = parts => parts.length < have.length && parts.every((p, i) => p === have[have.length - parts.length + i]);
  return t.multi && same(f.parts) ? path.resolve(file, ...f.parts.map(() => '..')) : null;
}

export function candidates(t, file, select) {
  const videos = t.files.filter(f => !f.pad && !f.link);
  if (select != null) {
    const list = /^\d+$/.test(select) ? videos.filter(f => f.index === Number(select))
      : videos.filter(f => f.parts.join('/').toLowerCase().includes(select.toLowerCase()));
    return list;
  }
  if (videos.length === 1) return videos;
  const base = path.basename(file || '').toLowerCase();
  const named = videos.filter(f => f.parts.at(-1).toLowerCase() === base);
  if (named.length < 2) return named;
  const exact = named.filter(f => inferRoot(t, f, file));
  return exact.length ? exact : named;
}

// ---------- ellenőrzés ----------

const snapshot = s => `${s.size}:${s.mtimeMs}:${s.ctimeMs}:${s.ino}`;

/**
 * t: readTorrent eredménye, target: a kiválasztott bejegyzés, file: a helyi fájl, root: mappa a szomszédos fájlokhoz.
 */
export async function verify(t, target, { file, root, position } = {}) {
  const local = file || await locate(t, target, root);
  if (!local) throw new UsageError('A kiválasztott helyi fájl nem található. Add meg a --file kapcsolóval.');
  const neighbourRoot = root || inferRoot(t, target, local);
  const open_ = new Map(); // csak az éppen szükséges fájlok vannak nyitva
  const buffer = Buffer.allocUnsafe(CHUNK);
  const before = await stat(local);
  if (!before.isFile()) throw new UsageError('A megadott útvonal nem fájl.');

  const handleOf = async f => {
    if (!open_.has(f.index)) {
      const p = f === target ? local : await locate(t, f, neighbourRoot);
      open_.set(f.index, p ? await open(p, 'r') : null);
    }
    return open_.get(f.index);
  };

  const r = {
    length: target.length, localSize: before.size, offset: target.offset, pieceLength: t.pieceLength,
    pieces: 0, ok: 0, badOwn: [], badShared: [], skipped: [], coveredBytes: 0, matchedBytes: 0, changed: false, requested: position ?? null, position: null,
  };
  const end = target.offset + target.length;
  const first = Math.floor(target.offset / t.pieceLength);
  const last = target.length ? Math.floor((end - 1) / t.pieceLength) : first - 1;

  try {
    for (let n = first; n <= last; n++) {
      const from = n * t.pieceLength, to = Math.min(from + t.pieceLength, t.total);
      const own = { from: Math.max(from, target.offset) - target.offset, to: Math.min(to, end) - target.offset };
      const parts = t.files.filter(f => f.length && f.offset < to && f.offset + f.length > from);
      const shared = parts.some(f => f !== target && !f.pad);
      const hash = createHash('sha1');
      let missing = null;
      for (const f of parts) {
        let pos = Math.max(from, f.offset) - f.offset;
        const stop = Math.min(to, f.offset + f.length) - f.offset;
        const h = f.pad ? null : await handleOf(f);
        if (!f.pad && !h) { missing = 'szomszéd'; break; }
        while (pos < stop) {
          const want = Math.min(CHUNK, stop - pos);
          let got = want;
          if (f.pad) buffer.fill(0, 0, want);
          else ({ bytesRead: got } = await h.read(buffer, 0, want, pos));
          if (!got) { missing = f === target ? 'csonka' : 'szomszéd'; break; }
          hash.update(buffer.subarray(0, got));
          pos += got;
        }
        if (missing) break;
      }
      r.pieces++;
      const piece = { n, ...own, shared, reason: missing };
      let result;
      if (missing) { r.skipped.push(piece); result = missing === 'csonka' ? 'nem olvasható, a fájl rövidebb' : 'nem ellenőrizhető, hiányzik egy szomszédos fájl'; }
      else {
        r.coveredBytes += own.to - own.from;
        if (hash.digest().equals(t.pieces.subarray(n * 20, n * 20 + 20))) { r.ok++; r.matchedBytes += own.to - own.from; result = 'egyezik'; }
        else { (shared ? r.badShared : r.badOwn).push(piece); result = shared ? 'eltér, de közös más fájllal' : 'eltér'; }
      }
      if (position != null && position >= own.from && position < own.to) r.position = { at: position, piece: n, result };
      for (const [index, h] of open_) {
        const f = t.files[index];
        if (f !== target && f.offset + f.length <= to) { await h?.close(); open_.delete(index); }
      }
    }
  } finally { for (const h of open_.values()) await h?.close(); }

  r.changed = snapshot(await stat(local)) !== snapshot(before);
  r.sizeDiffers = before.size !== target.length;
  r.verdict = r.changed ? 'VALTOZOTT'
    : r.badOwn.length || r.sizeDiffers ? 'ELTERES'
      : r.badShared.length ? 'KOZOS_DARAB_ELTER'
        : r.skipped.length ? 'RESZLEGES' : 'TELJES_EGYEZES';
  return r;
}

// ---------- kimenet ----------

export const EXIT = { TELJES_EGYEZES: 0, ELTERES: 1, RESZLEGES: 2, NEM_TAMOGATOTT: 3, HASZNALATI_HIBA: 4, KOZOS_DARAB_ELTER: 5, VALTOZOTT: 6 };
const LABEL = { TELJES_EGYEZES: 'TELJES EGYEZÉS', ELTERES: 'IGAZOLT ELTÉRÉS', RESZLEGES: 'RÉSZLEGES ELLENŐRZÉS', KOZOS_DARAB_ELTER: 'KÖZÖS DARAB ELTÉR',
  VALTOZOTT: 'NEM ÉRTÉKELHETŐ, A FÁJL KÖZBEN MEGVÁLTOZOTT' };
const MEANING = {
  TELJES_EGYEZES: 'A helyi fájl minden bájtja megegyezik a torrent darabjaival. Ez adatazonosságot igazol, mást nem: sem azt, hogy a videó hibátlanul lejátszható, sem azt, hogy a kiadás hibás. Ha a lejátszás mégis megakad, próbáld ki ugyanezt a fájlt másik lejátszóval is, mert a hiba a dekódolásban, a lejátszóban vagy a kiszolgálásban is lehet.',
  ELTERES: 'A helyi fájl bizonyítottan eltér a torrentben leírttól. Az, hogy az eltérés hol keletkezett (letöltés, tárolás, átvitel), ebből nem állapítható meg.',
  RESZLEGES: 'A fájlnak csak egy része volt ellenőrizhető, abban nincs eltérés. Ez nem teljes egyezés: egy vagy több egyező darab a fájl többi részéről semmit nem mond.',
  KOZOS_DARAB_ELTER: 'Csak olyan darab tér el, amelyen más fájl is osztozik. Nem dönthető el, melyik fájl tér el.',
  VALTOZOTT: 'Zárd be a fájlt író programot (például a letöltőt), és futtasd újra. A lenti számok nem használhatók következtetésre.',
};
const fmt = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

export function ranges(list) {
  const out = [];
  for (const p of list) {
    const prev = out.at(-1);
    if (prev && prev.to === p.from) prev.to = p.to; else out.push({ from: p.from, to: p.to });
  }
  return out;
}

function rangeText(list) {
  const all = ranges(list);
  const shown = all.slice(0, 20).map(x => `${fmt(x.from)}–${fmt(x.to - 1)}`).join('; ');
  return shown + (all.length > 20 ? `; és még ${all.length - 20} tartomány` : '');
}

export function report(t, target, r) {
  const pct = (part, whole) => (whole ? (Math.floor(part / whole * 10000) / 100).toFixed(2) : '100.00') + '%';
  const verdict = r.verdict === 'RESZLEGES' && !r.coveredBytes
    ? 'Egyetlen bájt sem volt ellenőrizhető, ezért a fájl épségéről semmi nem állítható. Add meg a szomszédos fájlokat is tartalmazó mappát a --root kapcsolóval.'
    : r.verdict === 'TELJES_EGYEZES' && !r.length ? 'A fájl a torrent szerint is üres (0 bájt), nincs benne ellenőrizhető adat.' : MEANING[r.verdict];
  const out = [
    '--- nCore + TorBox fájlellenőrzés ---',
    `EREDMÉNY: ${LABEL[r.verdict]}`,
    verdict, '',
    `Torrentazonosító eleje: ${t.id.slice(0, 8)} · fájl sorszáma a torrentben: ${target.index}`,
    `Várt méret: ${fmt(r.length)} bájt · helyi méret: ${fmt(r.localSize)} bájt${r.sizeDiffers ? ' (ELTÉR)' : ''}`,
    `A fájl helye a torrentben: ${fmt(r.offset)} bájttól, ${fmt(r.length)} bájt hosszan`,
    `Darabméret: ${fmt(r.pieceLength)} bájt · érintett darab: ${r.pieces}`,
    `Megvizsgált: ${r.pieces - r.skipped.length} · egyezik: ${r.ok} · eltér: ${r.badOwn.length} · közös darab eltér: ${r.badShared.length} · kihagyott: ${r.skipped.length}`,
    `Lefedettség: ${pct(r.coveredBytes, r.length)} (${fmt(r.coveredBytes)} bájt), ebből igazoltan egyezik ${fmt(r.matchedBytes)} bájt`,
  ];
  if (r.badOwn.length) out.push(`Eltérő darabok bájttartománya a fájlban: ${rangeText(r.badOwn)}`);
  if (r.badShared.length) out.push(`Eltérő közös darabok tartománya a fájlban: ${rangeText(r.badShared)}`);
  const miss = r.skipped.filter(p => p.reason === 'szomszéd'), cut = r.skipped.filter(p => p.reason === 'csonka');
  if (miss.length) out.push(`Nem ellenőrizhető, hiányzó vagy rövid szomszédos fájl miatt: ${rangeText(miss)}`);
  if (cut.length) out.push(`Hiányzó adat miatt nem olvasható darabok: ${rangeText(cut)}`);
  if (r.requested != null && !r.position) out.push(`A kért ${fmt(r.requested)}. bájt a fájlon kívül esik. Az érvényes tartomány: ${r.length ? `0–${fmt(r.length - 1)}` : 'üres fájl'}.`);
  if (r.position) {
    out.push(`A kért ${fmt(r.position.at)}. bájt darabja (${r.position.piece}.): ${r.position.result}`);
    out.push('Ez csak erről az egy darabról szól. A lejátszó által jelzett hely a hiba észlelésének helye, a sérülés máshol is kezdődhet.');
  }
  out.push('--- vége ---');
  return out.join('\n');
}

// ---------- parancssor ----------

const HELP = `Használat:
  node tools/ellenorzes.mjs --torrent <fájl.torrent> --file <video.mkv> [--root <mappa>] [--select <név vagy sorszám>] [--offset <bájt>]
  node tools/ellenorzes.mjs --torrent <fájl.torrent> --list

Paraméter nélkül megkérdezi az adatokat.
--root    a mappa, amelyben a torrent tartalma van (a fájlhatárokon átnyúló darabokhoz)
--select  melyik fájl a torrentből, ha a név alapján nem egyértelmű
--offset  egy adott bájtpozíció darabját külön is kiírja
--list    a torrent fájljai sorszámmal (ez fájlneveket ír ki)`;

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (k === 'list' || k === 'help') o[k] = true;
    else if (['torrent', 'file', 'root', 'select', 'offset'].includes(k) && argv[i].startsWith('--') && argv[i + 1] != null) o[k] = argv[++i];
    else throw new UsageError(`Ismeretlen vagy hiányos paraméter.\n\n${HELP}`);
  }
  return o;
}

const clean = s => s.trim().replace(/^"(.*)"$/, '$1');
const listing = files => files.map(f => `  ${f.index}: ${f.parts.join('/').replace(/[\x00-\x1f\x7f-\x9f]/g, '?')}  (${fmt(f.length)} bájt)`).join('\n');

export async function main(argv, print = console.log) {
  let rl;
  try {
    const o = parseArgs(argv);
    if (o.help) { print(HELP); return 0; }
    const interactive = !argv.length;
    if (interactive) {
      rl = createInterface({ input: process.stdin, output: process.stdout });
      print('Húzd ide az ablakba a kért fájlt, majd nyomj Entert. A program semmit nem módosít.\n');
      o.torrent = clean(await rl.question('.torrent fájl: '));
      o.file = clean(await rl.question('Videófájl: '));
    }
    if (!o.torrent) throw new UsageError(HELP);
    if (o.offset != null && !/^\d{1,15}$/.test(o.offset)) throw new UsageError('Az --offset értéke egész szám legyen.');
    const size = (await stat(o.torrent)).size;
    if (size > MAX_TORRENT) throw new UsageError('A .torrent fájl túl nagy.');
    const t = readTorrent(await readFile(o.torrent));
    if (o.list) { print(listing(t.files.filter(f => !f.pad))); return 0; }
    if (!o.file && !o.root) throw new UsageError(HELP);
    let hits = candidates(t, o.file, o.select);
    if (hits.length !== 1 && interactive) {
      print('\nNem egyértelmű, melyik fájl ez a torrentből:\n' + listing(hits.length ? hits : t.files.filter(f => !f.pad)));
      hits = candidates(t, o.file, clean(await rl.question('A fájl sorszáma: ')) || '-');
    }
    if (hits.length !== 1) throw new UsageError('Nem egyértelmű, melyik fájlról van szó. Nézd meg a --list kimenetét, és add meg a sorszámot a --select kapcsolóval.');
    if (interactive) print('\nEllenőrzés, nagy fájlnál ez percekig tarthat...\n');
    const r = await verify(t, hits[0], { file: o.file, root: o.root, position: o.offset == null ? null : Number(o.offset) });
    print(report(t, hits[0], r));
    return EXIT[r.verdict];
  } catch (err) {
    if (err instanceof UnsupportedError) { print(`EREDMÉNY: NEM TÁMOGATOTT\n${err.message}`); return EXIT.NEM_TAMOGATOTT; }
    // A rendszerhibák szövege útvonalat tartalmaz, ezért csak a kód jelenik meg.
    print(err instanceof UsageError ? err.message : `Nem sikerült olvasni a fájlt (${err.code || 'ismeretlen hiba'}).`);
    return EXIT.HASZNALATI_HIBA;
  } finally { rl?.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
