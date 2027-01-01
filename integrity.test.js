// A helyi ellenőrző próbái saját, kis fájlokkal és itt előállított torrentadatokkal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, readFile, stat, symlink, truncate, appendFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { main, readTorrent, verify, ranges, safePart } from '../tools/ellenorzes.mjs';

const PL = 1000;
const enc = v => Buffer.isBuffer(v) ? Buffer.concat([Buffer.from(`${v.length}:`), v])
  : typeof v === 'number' ? Buffer.from(`i${v}e`)
    : typeof v === 'string' ? enc(Buffer.from(v))
      : Array.isArray(v) ? Buffer.concat([Buffer.from('l'), ...v.map(enc), Buffer.from('e')])
        : Buffer.concat([Buffer.from('d'), ...Object.keys(v).sort().flatMap(k => [enc(k), enc(v[k])]), Buffer.from('e')]);
const sha = all => { const p = []; for (let i = 0; i < all.length; i += PL) p.push(createHash('sha1').update(all.subarray(i, i + PL)).digest()); return Buffer.concat(p); };

// Három fájl: a középsőnek egy közös eleje, két saját darabja és egy közös vége van.
async function setup(t, { over = {}, skip = [] } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ellen-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = { 'a.mkv': randomBytes(1500), 'S03E01.mkv': randomBytes(3000), 'c.mkv': randomBytes(700) };
  const info = { name: 'Privat.Kiadas', 'piece length': PL, pieces: sha(Buffer.concat(Object.values(data))),
    files: Object.entries(data).map(([n, b]) => ({ length: b.length, path: ['S03', n] })), ...over };
  const torrent = path.join(dir, 'x.torrent');
  await writeFile(torrent, enc({ announce: 'https://tracker.invalid/titkoskulcs/announce', info }));
  const root = path.join(dir, 'Privat.Kiadas', 'S03');
  await mkdir(root, { recursive: true });
  for (const [n, b] of Object.entries(data)) if (!skip.includes(n)) await writeFile(path.join(root, n), b);
  const file = path.join(root, 'S03E01.mkv');
  const run = async (...extra) => { let text = ''; const code = await main(['--torrent', torrent, '--file', file, ...extra], s => { text += s + '\n'; }); return { code, text }; };
  const flip = async (name, at) => { const p = path.join(root, name), b = await readFile(p); b[at] ^= 1; await writeFile(p, b); };
  return { dir, root, file, torrent, run, flip };
}

test('Jó fájl: teljes egyezés, a kimenetben nincs név, útvonal vagy trackercím', async t => {
  const s = await setup(t), before = await stat(s.file);
  const { code, text } = await s.run();
  assert.equal(code, 0); assert.match(text, /EREDMÉNY: TELJES EGYEZÉS/); assert.match(text, /Lefedettség: 100\.00%/);
  for (const x of ['S03', 'Privat', 'tracker', 'titkoskulcs', s.dir]) assert.ok(!text.includes(x), x);
  const after = await stat(s.file); assert.equal(after.mtimeMs, before.mtimeMs); assert.equal(after.size, before.size);
});

test('Egy sérült bájt saját darabban: igazolt eltérés, pontos tartománnyal', async t => {
  const s = await setup(t); await s.flip('S03E01.mkv', 1234);
  const { code, text } = await s.run('--offset', '1234');
  assert.equal(code, 1); assert.match(text, /EREDMÉNY: IGAZOLT ELTÉRÉS/); assert.match(text, /a fájlban: 500–1 499/); assert.match(text, /1 234\. bájt darabja \(2\.\): eltér/);
});

test('Csonka fájl: igazolt eltérés, a hiányzó rész külön jelölve', async t => {
  const s = await setup(t); await truncate(s.file, 1700);
  const { code, text } = await s.run();
  assert.equal(code, 1); assert.match(text, /helyi méret: 1 700 bájt \(ELTÉR\)/); assert.match(text, /Hiányzó adat miatt.*1 500–2 999/); assert.match(text, /eltér: 0/);
});

test('Hosszabb fájl sem teljes egyezés', async t => {
  const s = await setup(t); await appendFile(s.file, 'x'); assert.equal((await s.run()).code, 1);
});

test('Hiányzó szomszédos fájl: részleges, nem hiba', async t => {
  const s = await setup(t, { skip: ['a.mkv'] });
  const { code, text } = await s.run();
  assert.equal(code, 2); assert.match(text, /EREDMÉNY: RÉSZLEGES/); assert.match(text, /Lefedettség: 83\.33%/); assert.match(text, /szomszédos fájl miatt: 0–499/);
});

test('Hiányzó szomszéd mellett is igazolható a saját darab hibája', async t => {
  const s = await setup(t, { skip: ['a.mkv', 'c.mkv'] }); await s.flip('S03E01.mkv', 600); assert.equal((await s.run()).code, 1);
});

test('Hibás közös darab: a darab tér el, a fájlt nem nevezi hibásnak', async t => {
  const s = await setup(t); await s.flip('a.mkv', 1200);
  const { code, text } = await s.run();
  assert.equal(code, 5); assert.match(text, /KÖZÖS DARAB ELTÉR/); assert.match(text, /Nem dönthető el/); assert.match(text, /· eltér: 0/);
});

test('Csak v2 torrent: nem támogatott', async t => {
  const buf = enc({ info: { name: 'x', 'piece length': 16384, 'meta version': 2, 'file tree': {} } });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v2-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const p = path.join(dir, 'x.torrent'); await writeFile(p, buf);
  let text = ''; assert.equal(await main(['--torrent', p, '--file', p], x => { text += x; }), 3); assert.match(text, /NEM TÁMOGATOTT/);
});

test('Kitöltőfájl (BEP 47) nem számít hiányzó szomszédnak', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pad-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const a = randomBytes(600), b = randomBytes(1000), file = path.join(dir, 'a.mkv'); await writeFile(file, a);
  const tor = readTorrent(enc({ info: { name: 'x', 'piece length': PL, pieces: sha(Buffer.concat([a, Buffer.alloc(400), b])),
    files: [{ length: 600, path: ['a.mkv'] }, { length: 400, path: ['.pad', '400'], attr: 'p' }, { length: 1000, path: ['b.mkv'] }] } }));
  assert.equal((await verify(tor, tor.files[0], { file })).verdict, 'TELJES_EGYEZES');
});

test('A torrent útvonala nem vezethet ki a mappából', async t => {
  for (const p of ['..', '.', '', 'a/b', 'a\\b', 'C:', 'x:y', 'NUL', 'com1.mkv', 'vége.', 'vége ']) assert.equal(safePart(p), false, p);
  assert.equal(safePart('Show S03E01.mkv'), true);
  const s = await setup(t, { skip: ['a.mkv'] });
  const outside = path.join(s.dir, 'kulso.mkv'); await writeFile(outside, randomBytes(1500));
  // Windowson szimbolikus linkhez külön jog kellhet
  if (await symlink(outside, path.join(s.root, 'a.mkv')).then(() => true, () => false)) assert.equal((await s.run()).code, 2);
});

test('Sérült torrentadat és hibás paraméter nem okoz összeomlást', async t => {
  for (const b of ['', 'x', 'd4:info', 'd4:infod6:pieces99999999:xee', 'i1e', 'l'.repeat(1000), 'd4:infodee'])
    assert.throws(() => readTorrent(Buffer.from(b)));
  const s = await setup(t, { over: { 'piece length': 7 } });
  const r = await s.run(); assert.equal(r.code, 4); assert.ok(!r.text.includes(s.dir));
  assert.equal(await main(['--rossz'], () => {}), 4);
});

test('Parancssorból indítva is működik, ékezetes és szóközös mappában', async t => {
  const s = await setup(t);
  const tool = fileURLToPath(new URL('../tools/ellenorzes.mjs', import.meta.url));
  const dir = path.join(s.dir, 'Árvíz tűrő & 100%'); await mkdir(dir);
  const copy = path.join(dir, 'ellenorzes.mjs'); await writeFile(copy, await readFile(tool));
  const r = spawnSync(process.execPath, [copy, '--torrent', s.torrent, '--file', s.file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /100\.00%/);
});

// ---------- 1.1.1 ----------

// Egyfájlos torrent megadott darabmérettel.
async function single(t, data, pieceLength) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egy-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const hashes = []; for (let i = 0; i < data.length; i += pieceLength) hashes.push(createHash('sha1').update(data.subarray(i, i + pieceLength)).digest());
  const torrent = path.join(dir, 'x.torrent'), file = path.join(dir, 'atnevezett videó.mkv');
  await writeFile(torrent, enc({ info: { name: 'eredeti.mkv', length: data.length, 'piece length': pieceLength, pieces: Buffer.concat(hashes) } }));
  await writeFile(file, data);
  const run = async (...extra) => { let text = ''; const code = await main(['--torrent', torrent, '--file', file, ...extra], s => { text += s + '\n'; }); return { code, text }; };
  return { dir, torrent, file, run };
}

test('E1 – Egyetlen hibás bájt a 3 321 062. pozíción: a 3-as darab tér el', async t => {
  const data = randomBytes(5_255_000), s = await single(t, data, 1_048_576);
  const good = await s.run('--offset', '3321062');
  assert.equal(good.code, 0); assert.match(good.text, /3 321 062\. bájt darabja \(3\.\): egyezik/); assert.match(good.text, /érintett darab: 6/);
  data[3_321_062] ^= 1; await writeFile(s.file, data);
  const bad = await s.run('--offset', '3321062');
  assert.equal(bad.code, 1);
  assert.match(bad.text, /3 321 062\. bájt darabja \(3\.\): eltér/);
  assert.match(bad.text, /a fájlban: 3 145 728–4 194 303\n/);
  assert.match(bad.text, /egyezik: 5 · eltér: 1/);
});

test('A kiírt szöveg nem állít többet a mérésnél', async t => {
  const data = randomBytes(3000), s = await single(t, data, PL);
  const good = (await s.run('--offset', '10')).text;
  assert.match(good, /megegyezik a torrent darabjaival/); assert.match(good, /sem azt, hogy a kiadás hibás/); assert.match(good, /a dekódolásban, a lejátszóban vagy a kiszolgálásban is lehet/);
  assert.match(good, /Ez csak erről az egy darabról szól/); assert.match(good, /észlelésének helye/); assert.doesNotMatch(good, /a hiba (?:magában )?a kiadás/);
  data[5] ^= 1; await writeFile(s.file, data); assert.match((await s.run()).text, /hol keletkezett .*nem állapítható meg/);
  const part = await setup(t, { skip: ['a.mkv'] }), r = await part.run('--offset', '600');
  assert.equal(r.code, 2); assert.match(r.text, /600\. bájt darabja \(2\.\): egyezik/); assert.match(r.text, /egyező darab a fájl többi részéről semmit nem mond/); assert.doesNotMatch(r.text, /TELJES EGYEZÉS/);
});

test('Az utolsó, rövidebb darab is ellenőrzött', async t => {
  const data = randomBytes(2500), s = await single(t, data, 1000);
  data[2499] ^= 1; await writeFile(s.file, data);
  const r = await s.run(); assert.equal(r.code, 1); assert.match(r.text, /a fájlban: 2 000–2 499/);
});

test('Tartományon kívüli offset és üres fájl érthető választ ad', async t => {
  const s = await single(t, randomBytes(2500), 1000);
  assert.match((await s.run('--offset', '2500')).text, /2 500\. bájt a fájlon kívül esik. Az érvényes tartomány: 0–2 499/);
  const z = await single(t, Buffer.alloc(0), 1000), r = await z.run();
  assert.equal(r.code, 0); assert.match(r.text, /0 bájt\), nincs benne ellenőrizhető adat/);
});

test('Ha egyetlen bájt sem ellenőrizhető, azt kimondja', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nulla-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const a = randomBytes(300), b = randomBytes(300), torrent = path.join(dir, 'x.torrent'), file = path.join(dir, 'b.mkv');
  await writeFile(torrent, enc({ info: { name: 'x', 'piece length': PL, pieces: sha(Buffer.concat([a, b])), files: [{ length: 300, path: ['a.mkv'] }, { length: 300, path: ['b.mkv'] }] } }));
  await writeFile(file, b);
  let text = ''; const code = await main(['--torrent', torrent, '--file', file], x => { text += x; });
  assert.equal(code, 2); assert.match(text, /Egyetlen bájt sem volt ellenőrizhető/); assert.match(text, /Lefedettség: 0\.00%/);
});

test('Ellenőrzés közben megváltozó fájlra nem mond egyezést', async t => {
  const data = randomBytes(3_000_000), s = await single(t, data, 1000), tor = readTorrent(await readFile(s.torrent));
  const running = verify(tor, tor.files[0], { file: s.file });
  await appendFile(s.file, 'x');
  const r = await running;
  assert.equal(r.verdict, 'VALTOZOTT');
});

test('Rövid szomszéd: a közös darab nem ellenőrizhető', async t => {
  const s = await setup(t); await truncate(path.join(s.root, 'a.mkv'), 1200);
  const r = await s.run(); assert.equal(r.code, 2); assert.match(r.text, /rövid szomszédos fájl miatt: 0–499/);
});

test('Nem olvasható fájl: hibaüzenet útvonal nélkül, nem zöld eredmény', async t => {
  const s = await setup(t); await rm(s.file);
  const r = await s.run(); assert.equal(r.code, 4); assert.ok(!r.text.includes(s.dir)); assert.doesNotMatch(r.text, /EGYEZÉS/);
});

test('Ismétlődő és átnevezett fájlnév: csak egyértelmű sorszámmal indul', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nev-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const a = randomBytes(PL), b = randomBytes(PL), torrent = path.join(dir, 'x.torrent');
  await writeFile(torrent, enc({ info: { name: 'x', 'piece length': PL, pieces: sha(Buffer.concat([a, b])), files: [{ length: PL, path: ['S02', '01.mkv'] }, { length: PL, path: ['S03', '01.mkv'] }] } }));
  const go = async (file, ...extra) => main(['--torrent', torrent, '--file', file, ...extra], () => {});
  const loose = path.join(dir, '01.mkv'), renamed = path.join(dir, 'Árvíz tűrő.mkv');
  await writeFile(loose, b); await writeFile(renamed, b);
  assert.equal(await go(loose), 4); assert.equal(await go(loose, '--select', '1'), 0); assert.equal(await go(loose, '--select', '0'), 1);
  assert.equal(await go(renamed), 4); assert.equal(await go(renamed, '--select', '1'), 0);
  await mkdir(path.join(dir, 'S03')); const placed = path.join(dir, 'S03', '01.mkv'); await writeFile(placed, b);
  assert.equal(await go(placed), 0); // a mappa egyértelművé teszi
});

test('Kétszer szereplő kulcs a torrentben: hiba, nem eredmény', () =>
  assert.throws(() => readTorrent(Buffer.from('d4:infod6:lengthi1e6:lengthi2eee')), /Hibás/));

test('Szomszédos tartományok összevonása', () => assert.deepEqual(ranges([{ from: 0, to: 5 }, { from: 5, to: 9 }, { from: 20, to: 30 }]), [{ from: 0, to: 9 }, { from: 20, to: 30 }]));
