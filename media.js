// Kiadásnév-elemzés: minőség, évad/epizód, fájlválasztás.

const VIDEO_EXT = /\.(mkv|mp4|avi|m4v|mov|wmv|ts|m2ts|webm|mpg|mpeg)$/i;

export function quality(name, category = '') {
  const n = name.toLowerCase();
  if (/2160p|\b4k\b|uhd/.test(n)) return '4K';
  if (/1080p/.test(n)) return '1080p';
  if (/720p/.test(n)) return '720p';
  if (/hd/.test(category)) return 'HD';
  if (/dvd9/.test(category)) return 'DVD9';
  if (/dvd/.test(category)) return 'DVD';
  return 'SD';
}

export function isHungarian(category = '') {
  return /_hun$/.test(category);
}

export function formatSize(bytes) {
  if (!bytes) return '?';
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${(bytes / 1024 ** 2).toFixed(0)} MB`;
}

// ---------- évad és epizód a névből ----------

const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };
// Egységes írásmód: teljes szélességű jelek, különleges szóközök, kötőjelek, vesszők, láthatatlan karakterek, aláhúzás.
const clean = s => String(s || '').normalize('NFKC')
  .replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, '')
  .replace(/[\s_]/g, ' ')
  .replace(/[\u2010-\u2015\u2043\u2212\u2E3A\u2E3B\u301C\u3030]/g, '-')
  .replace(/[\u223C\u02DC]/g, '~')
  .replace(/[\u3001\u060C\u2022\u00B7]/g, ',')
  .replace(/(\d)v\d(?![\p{L}\d])/giu, '$1'); // javított kiadás jele: S03E01v2, 3x01v2

// ---------- több rész egy névben ----------

// Technikai jelölés helye a névben. Nem szám, és lezárja a felsorolást.
const TECH = '¤', YEAR = '¤¤';
// Felbontás, kodek, hang, bitmélység, képkockaszám, méret és évszám: ezek sosem epizódszámok.
const maskTech = n => n
  .replace(/\[[0-9a-f]{8}\]/gi, TECH)
  .replace(/(?<!\d)\d{3,4}x\d{3,4}(?!\d)/gi, TECH)
  .replace(/(?<!\d)\d{3,4}[pi](?:\d{2})?(?![a-z\d])/gi, TECH)
  .replace(/(?<![a-z\d])[xh][ ._]?26[456](?!\d)/gi, TECH)
  .replace(/(?:E-?AC-?3|DDP?|AAC|AC-?3|DTS(?:-?HD)?|FLAC|TrueHD|HD|MA)?[ ._-]?(?<!\d)[12567]\.[01](?:\.[24])?(?!\d)/gi, x => (/^[ ._-]/.test(x) ? x[0] : '') + TECH)
  .replace(/(?<![a-z\d])(?:E-?AC-?3|AC-?3|MP[34]|HDR10|DVD[59]|BD(?:25|50)|4K|8K|H26[45]|DV\d?)(?![a-z\d])/gi, TECH)
  .replace(/(?<!\d)(?:8|10|12)[ ._-]{0,2}bits?(?![a-z\d])/gi, TECH)
  .replace(/(?<!\d)\d+(?:[.,]\d+)?[ ._-]?(?:fps|kbps|mbps|k?hz|ch|channels?|[mg]i?b)(?![a-z\d])/gi, TECH)
  .replace(/(?<!\d)(?:19|20)\d{2}(?!\d)/g, YEAR)
  .replace(/(\d)v\d(?!\d)/gi, '$1');
// Dátum a rész jelölése után. Máshol nem vesszük ki, mert az "Episode 1.24.2008" elején részszám áll.
const maskDate = n => n.replace(/(?<![\p{L}\d])(?:(?:(?:19|20)\d{2}|¤¤)([-. ])\d{1,2}\1\d{1,2}|\d{1,2}([-. ])\d{1,2}\2(?:(?:19|20)\d{2}|¤¤))(?![\p{L}\d])/gu, TECH);
const stripTech = n => maskTech(n).replaceAll(TECH, ' ');
// Mértékegység nélkül is technikai számok: képmagasság, kodek, hangbitráta.
const TECH_NUMBER = new Set([128, 192, 240, 256, 264, 265, 266, 320, 360, 384, 448, 480, 540, 576, 640, 720, 1080, 1440, 2160]);

// Két részszámot összekötő jelek és szavak. A zárójel is ide tartozik: S03E01[E02].
const LINK = '(?:[-~+&,;/|]|(?<=[ ._,])(?:és|es|meg|valamint|illetve|and|to|thru|through)(?=[ ._]))';
const JOIN = `[ ._]*(?:(?:${LINK}|[\\[\\](){}])[ ._]*)*`;
const NEXT_MARKED = new RegExp(`^(${JOIN})(?:S(\\d{1,2})[ ._-]{0,3})?EP?[ ._]?(\\d{1,4})(?!\\d)`, 'iu');
const NEXT_CROSS = new RegExp(`^(${JOIN})(\\d{1,2})x(\\d{1,3})(?![\\p{L}\\d])`, 'iu');
const NEXT_BARE = new RegExp(`^(${JOIN})(\\d{1,4})(?![\\p{L}\\d])`, 'iu');
const MORE = new RegExp(`^[ ._]*${LINK}[ ._]*(?:EP?)?\\d`, 'iu');
const isRange = join => /[-~]|(?:^|[ ._])(?:to|thru|through)(?=[ ._]|$)/i.test(join);

/**
 * Az első rész jelölése utáni szövegből az összes további rész. A kötőjel tartomány, a többi összekötő felsorolás:
 * S03E01-E03 = 1, 2, 3, de S03E01+E03 = 1, 3.
 * Visszaad: { episode, episodeTo, members?, also? }
 * members: csak akkor, ha a részek nem összefüggőek.
 * also: [{ season, episode }] részek, amelyeket a név csak sejtet (például "S03E01 - 02 Cím", vagy egy másik évad része).
 *   Ezeket sosem választjuk ki, de ha ki vannak zárva, a fájlt megállítják.
 */
function sequence(first, rawTail, season) {
  const members = new Set([first]), also = [];
  let tail = maskTech(maskDate(rawTail)), last = first;
  const maybe = (episode, s = null) => { also.push({ season: s, episode }); };
  const add = (join, next) => {
    if (isRange(join)) for (let n = Math.min(last, next) + 1; n < Math.max(last, next); n++) members.add(n);
    members.add(next);
    last = next;
  };
  for (;;) {
    let m = tail.match(NEXT_MARKED) || tail.match(NEXT_CROSS);
    if (m && (m[1] || /^(?:S\d|E)/i.test(m[0]))) {
      const s = m[2] === undefined ? undefined : Number(m[2]);
      if (s !== undefined && season !== undefined && s !== season) break; // másik évad: lent, a sejtett részek közé kerül
      add(m[1], Number(m[3]));
      tail = tail.slice(m[0].length);
      continue;
    }
    m = tail.match(NEXT_BARE);
    if (!m || !m[1]) break;
    const join = m[1], n = Number(m[2]), rest = tail.slice(m[0].length);
    if (TECH_NUMBER.has(n) || n === last || (n > 999 && first < 100)) break;
    const linked = new RegExp(LINK, 'iu').test(join), bracket = /[[({]/.test(join);
    const compact = /^[-~+&,;]$/.test(join), padded = m[2].length > 1, adjacent = n === last + 1;
    // A számot nem követi cím: a név vége, technikai jelölés vagy újabb rész jön.
    const closed = new RegExp(`^[ ._\\-\\[\\](){}]*(?:${TECH}|$)`).test(rest) || MORE.test(rest);
    const dash = isRange(join) && !compact;
    if (n > last && ((compact && padded) || (linked && closed && !bracket && (compact || adjacent || m[2][0] === '0')) || (linked && !dash && padded && adjacent) || (bracket && padded && adjacent))) add(join, n);
    else if (adjacent || n < last) { maybe(n); last = Math.max(last, n); }
    // "S03E01 - 24": tartomány és cím is lehet.
    else if (linked && closed && !bracket) { for (let x = isRange(join) ? last + 1 : n; x <= n; x++) maybe(x); last = n; }
    else break;
    tail = rest;
  }
  // A cím után újra megjelenő jelölések: "S03E01 Cím S03E02 Másik cím".
  for (const m of tail.matchAll(/(?<![a-z\d])S(\d{1,2})[ ._-]{0,3}EP?[ ._-]?(\d{1,4})(?!\d)|(?<![\da-z])(\d{1,2})x(\d{1,3})(?![\da-z])|(?<![a-z\d])EP?(\d{1,3})(?![a-z\d])/gi)) {
    maybe(Number(m[2] ?? m[4] ?? m[5]), m[1] ?? m[3] ? Number(m[1] ?? m[3]) : null);
  }
  const numbers = [...members].sort((a, b) => a - b);
  const out = { episode: numbers[0], episodeTo: numbers.at(-1) };
  if (out.episodeTo - out.episode + 1 !== numbers.length) out.members = numbers;
  const extra = also.filter(x => !((x.season ?? season) === season && members.has(x.episode)));
  if (extra.length) out.also = extra;
  return out;
}

/**
 * Kiadás- vagy fájlnév egyértelmű jelölései. Visszaad: { season, episode, episodeTo } | { season } |
 * { seasonFrom, seasonTo } | { complete: true } | {}
 * Több részt is felismer: S01E01E02, S01E01-E02, S01E01, 02, S01E01 és E02, S01E01[E02], 1x01-1x02. Részletek: sequence.
 */
export function parseEpisodeInfo(name) {
  name = clean(name);
  const se = name.match(/(?<![a-z])S(\d{1,2})[ ._-]{0,3}E(?:P)?[ ._-]?(\d{1,4})(?!\d)/i) ||
    name.match(/(?<![\da-z])(\d{1,2})x(\d{1,3})(?![\da-z])/i);
  if (se) {
    const season = Number(se[1]), episode = Number(se[2]);
    return { season, ...sequence(episode, name.slice(se.index + se[0].length), season) };
  }

  const range = name.match(/(?<![a-z])S(\d{1,2})[ ._]?-[ ._]?S?(\d{1,2})(?![\da-z])/i) ||
    name.match(/\bSeasons?[ ._-]?(\d{1,2})[ ._]?-[ ._]?(\d{1,2})(?![\da-z])/i) ||
    name.match(/(?<!\d)(\d{1,2})\.?[ ._]?-[ ._]?(\d{1,2})\.?[ ._-]?évad/i);
  if (range && Number(range[2]) > Number(range[1])) return { seasonFrom: Number(range[1]), seasonTo: Number(range[2]) };
  const listed = [...name.matchAll(/(?<![a-z\d])S(\d{1,2})(?![\da-z])/gi)].map(m => Number(m[1]));
  if (new Set(listed).size > 1) return { seasonFrom: Math.min(...listed), seasonTo: Math.max(...listed) };
  const s = listed.length ? [null, listed[0]] : name.match(/\bSeason[ ._-]?(\d{1,2})(?!\d)/i) || name.match(/(?<!\d)(\d{1,2})\.?[ ._-]?évad/i);
  if (s) return { season: Number(s[1]) };
  const roman = name.match(/(?<![a-z])(I{1,3}|I?V|VI{1,3}|I?X)\.?[ ._-]?évad/i);
  if (roman) return { season: ROMAN[roman[1].toUpperCase()] };
  if (/\bcomplete\b|\bteljes\b/i.test(name)) return { complete: true };
  return {};
}

const inRange = (info, e) => info.members ? info.members.includes(e) : e >= info.episode && e <= info.episodeTo;

export function matchesEpisode(name, season, episode) {
  const info = parseEpisodeInfo(name);
  if (info.episode != null) return info.season === season && inRange(info, episode);
  if (info.seasonFrom != null) return season >= info.seasonFrom && season <= info.seasonTo;
  if (info.season != null) return info.season === season;
  return true; // nincs évadjelölés vagy teljes sorozat: lehet benne
}

// ---------- fájlok ----------

const pathOf = f => String(f?.name || f?.short_name || '').split(/[\\/]+/).filter(Boolean);
export const baseName = f => String(f?.short_name || '').split(/[\\/]+/).pop() || pathOf(f).at(-1) || '';
const stemOf = f => clean(baseName(f)).replace(/\.[a-z0-9]{2,4}$/i, '').trim();

const JUNK_DIR = /^(?:samples?|trailers?|extras?|extrák|featurettes?|bonus|behind the scenes|deleted scenes|proof|minta|előzetes(?:ek)?|elozetes(?:ek)?)$/i;
const JUNK_WORD = '(?:sample|trailer|teaser|minta|előzetes|elozetes)';
const JUNK_ONLY = new RegExp(`^${JUNK_WORD}[ ._-]?\\d{0,2}$`, 'i');
const JUNK_EDGE = new RegExp(`^${JUNK_WORD}[ ]?-|[ ._-]${JUNK_WORD}[ ._-]?\\d{0,2}$`, 'i');
const SMALL = 200 * 1024 ** 2;

// Lejátszható videók. A "sample" vagy "trailer" szó önmagában nem zár ki filmet, csak a mintákra jellemző helyen.
export function playable(files) {
  const videos = (Array.isArray(files) ? files : []).filter(f => f && Number.isSafeInteger(f.id) && f.id >= 0 &&
    VIDEO_EXT.test(baseName(f)) && (f.size == null || Number(f.size) > 0) &&
    !pathOf(f).slice(0, -1).some(d => JUNK_DIR.test(clean(d).trim())) && !JUNK_ONLY.test(stemOf(f)));
  const sure = videos.filter(f => !JUNK_EDGE.test(stemOf(f)));
  return sure.length ? sure : videos.filter(f => Number(f.size) >= SMALL);
}

const stripSeason = n => n
  .replace(/(?<![a-z\d])S\d{1,2}(?![\da-z])/gi, ' ')
  .replace(/\bSeason[ ._-]?\d{1,2}/gi, ' ')
  .replace(/(?<!\d)\d{1,2}\.?[ ._-]?évad/gi, ' ');

// 01. rész, 01-02-03. rész, 1. és 2. rész, 1, 3. epizód
const NUMBERED = new RegExp(`(?<![\\d])(\\d{1,4}(?:\\.?[ ._]*${LINK}[ ._]*\\d{1,4})*)\\.?[ ._-]*(?:rész|resz|epizód|epizod)`, 'iu');

// Évad nélküli jelölések: E01, EP01, Episode 1, Episodes 1 and 2, E01-E02, 01. rész, 01-02. rész, Rész 1
function marker(stem) {
  const n = maskTech(stem);
  const e = n.match(/(?<![a-z\d])(?:E|EP|EPS|Episodes?|Epizód(?:ok)?|Epizod(?:ok)?)[ ._-]?(\d{1,4})(?!\d)/i);
  const before = n.match(NUMBERED);
  // "1. epizód 1-2-3": a pontos sorszám a rész, ami utána áll, az cím.
  if (e && !(before && before.index < e.index && /\.[ ._-]*\p{L}+$/u.test(before[0]))) return sequence(Number(e[1]), n.slice(e.index + e[0].length));
  const list = before || n.match(/(?<!\p{L})(?:részek|rész|reszek|resz)[ ._:-]{1,3}(\d{1,4}(?!\d).*)$/iu);
  if (!list) return null;
  const first = list[1].match(/^\d+/)[0];
  return sequence(Number(first), list[1].slice(first.length));
}

// Összetartozó számpár (01-02): több részt is jelenthet, ezért egyik szám sem választható ki belőle.
const PAIR = /(?<![\p{L}\d])(\d{1,3})[-+&](\d{1,3})(?![\p{L}\d])/u;
// A többi összekötő után cím is állhat ("01 - 24", "01 and 2 More"), ezért ott csak a név végi, folytatólagos szám pár.
const LOOSE_PAIR = new RegExp(`(?<![\\p{L}\\d])(\\d{1,3})[ ._]*${LINK}[ ._]*(\\d{1,3})(?=[ ._\\-\\[\\](){}]*(?:${TECH}|$))`, 'iu');
const pairOf = text => {
  const m = text.match(PAIR);
  if (m) return m;
  const l = text.match(LOOSE_PAIR);
  return l && Number(l[2]) > Number(l[1]) && (Number(l[2]) === Number(l[1]) + 1 || l[2][0] === '0') ? l : null;
};
const numbersOf = stem => stripSeason(stripTech(stem)).match(/(?<![\p{L}\d])\d{1,4}(?![\p{L}\d])/gu) || [];

// Mit bizonyít egy fájl neve és mappája. level: 4 = SxxEyy, 3 = E01 / 01. rész, 2 = a mappa neve, 1 = puszta szám, 0 = semmi
function evidence(pool) {
  const dirs = new Map();
  for (const f of pool) {
    const dir = pathOf(f).slice(0, -1).join('/');
    dirs.set(dir, [...(dirs.get(dir) || []), f]);
  }
  return pool.map(file => {
    const path = pathOf(file), stem = stemOf(file), own = parseEpisodeInfo(stem);
    const parents = path.slice(0, -1).reverse().map(parseEpisodeInfo);
    const folder = parents.find(p => p.season != null || p.seasonFrom != null) || {};
    const named = parents.find(p => p.episode != null); // a mappa, amely konkrét részt jelöl
    const ev = { file, season: own.season ?? folder.season, folder: folder.season, multi: own.season == null && folder.seasonFrom != null,
      whole: own.episode == null && (own.season != null || own.seasonFrom != null || own.complete), level: 0, numbers: [] };
    const set = (level, m) => Object.assign(ev, { level, episode: m.episode, episodeTo: m.episodeTo, members: m.members, also: m.also });
    const mark = own.episode == null ? marker(stem) : null;
    if (own.episode != null) set(4, own);
    else if (mark) set(3, mark);
    else {
      // Az azonos mappa minden fájljában szereplő szám a cím része, nem epizódszám.
      const mates = dirs.get(path.slice(0, -1).join('/')).filter(f => f !== file).map(f => new Set(numbersOf(stemOf(f))));
      const common = x => mates.length > 0 && mates.every(m => m.has(x));
      const pair = pairOf(stripSeason(maskTech(stem)));
      const joined = pair && !(common(pair[1]) && common(pair[2])); // a cím állandó "24-7" része nem számpár
      let n = numbersOf(stem).filter(x => joined || !common(x));
      if (n.length > 1 && !joined && n.filter(x => x.length > 1 && x[0] === '0').length === 1) n = n.filter(x => x.length > 1 && x[0] === '0');
      ev.numbers = n.map(Number);
      // A konkrét részt jelölő mappa és a fájl száma együtt érvényes: S03E01/01.mkv vagy S03E01/301.mkv.
      const agrees = x => inRange(named, x) || (named.season > 0 && Math.floor(x / 100) === named.season && inRange(named, x % 100));
      const own1 = named && ev.numbers.filter(agrees);
      // Két részt jelölő mappában (S03E01-E02/02.mkv) a fájl saját száma a pontosabb.
      if (own1?.length === 1 && n.length === 1) { const x = inRange(named, own1[0]) ? own1[0] : own1[0] % 100; set(2, { episode: x, episodeTo: x }); }
      else if (named && (!n.length || own1.length)) set(2, named);
      else if (named) { set(1, { episode: ev.numbers[0], episodeTo: ev.numbers[0] }); ev.clash = named; }
      else if (n.length === 1) set(1, { episode: ev.numbers[0], episodeTo: ev.numbers[0] });
    }
    // A fájl és a mappa ellentmond egymásnak. A 0. évad (különkiadás) bármely évad mappájában lehet.
    if (named && ev.level >= 3) {
      const overlaps = ev.members ? ev.members.some(n => inRange(named, n))
        : named.members ? named.members.some(n => inRange(ev, n))
          : ev.episode <= named.episodeTo && ev.episodeTo >= named.episode;
      if (!overlaps) ev.clash = named;
    }
    if (named && named.season !== (own.season ?? folder.season)) ev.clash = named;
    ev.conflict = Boolean(ev.clash) || own.season != null && own.season !== 0 && (
      (folder.season != null && folder.season !== own.season) ||
      (folder.seasonFrom != null && (own.season < folder.seasonFrom || own.season > folder.seasonTo)));
    return ev;
  });
}

const span = (ev, season) => ({ season, from: ev.episode, to: ev.episodeTo, ...(ev.members ? { members: ev.members } : {}),
  ...(ev.also ? { also: ev.also.map(x => ({ season: x.season ?? season, episode: x.episode })) } : {}) });

/**
 * Mit jelent a fájl a kért évadban: { season, from, to, members?, also? }, vagy null, ha nem tartozhat oda. A kiválasztás és a kizárás
 * is ezt használja. Évadjelölés nélkül a kért évad érvényes, kivéve ha a csomag több vagy másik évadot is tartalmaz.
 */
function meaning(ev, s, e, mixed) {
  if (ev.level === 0 || ev.multi || (ev.season == null ? mixed : ev.season !== s)) return null;
  if (inRange(ev, e)) return span(ev, s);
  // 301 = 3. évad 1. rész, ha az évad nem mond ellent
  if (ev.level === 1 && s > 0 && ev.episode === s * 100 + e) return { season: s, from: e, to: e };
  return null;
}
const isMixed = (ev, s, multi) => multi || ev.some(x => x.multi || (x.season != null && x.season !== 0 && x.season !== s));

const PART = /(?<![a-z\d])(?:cd|disc|disk)[ ._-]?(\d)(?!\d)/i;

/**
 * Kiválasztja a kért videót. Visszaad: { file, reason, files, detail }
 * reason: null | none (nincs ilyen) | ambiguous (több egyformán jó) | conflict (ellentmondó név) |
 *   episode (sorozat, kell a rész)
 * detail: 'maybe', ha egy fájl neve csak sejteti a kért részt; 'season', ha azért nincs találat, mert több évados csomagban nem derül ki a fájl évada
 * files: ambiguous esetén a választható fájlok. Mérete alapján epizódot sosem választ.
 * multi: a kiadás neve szerint több évad van benne, ezért az évadjelölés nélküli fájl évada nem feltételezhető.
 */
export function selectFile(files, season, episode, { multi = false, excluded = null } = {}) {
  const pool = playable(files), ev = evidence(pool);
  const out = (file, reason = null, list = [], detail = null) => ({ file: file || null, reason, files: list, detail });

  // Az API fájlazonosítót kap. Egy ütköző azonosítóval a fájlnév alapján sem kérhető biztos link.
  const ids = new Set();
  for (const f of Array.isArray(files) ? files : []) {
    if (!Number.isSafeInteger(f?.id) || f.id < 0) continue;
    if (ids.has(f.id)) return out(null, 'duplicate');
    ids.add(f.id);
  }

  if (season != null && episode != null) {
    const mixed = isMixed(ev, season, multi);
    const hits = ev.filter(x => !x.conflict && meaning(x, season, episode, mixed));
    const level = Math.max(0, ...hits.map(x => x.level));
    let top = hits.filter(x => x.level === level);
    // Csak ha minden legerősebb jelölt tiltott, keressünk külön, évaddal azonosított E-jelölésű részt.
    if (excluded && level === 4 && top.every(x => excluded(meaning(x, season, episode, mixed)))) {
      const separate = hits.filter(x => x.level === 3 && x.season === season &&
        x.episode === episode && x.episodeTo === episode);
      if (separate.length) top = separate;
    }
    if (top.length === 1) return out(top[0].file);
    if (top.length > 1) return out(null, 'ambiguous', top.map(x => x.file));
    // Az ellentmondó fájl bármelyik olvasata szerint lehetne a kért rész.
    const says = x => inRange(x, episode) || (x.level === 1 && season > 0 && x.episode === season * 100 + episode);
    const near = x => (x.conflict && ((says(x) && (x.season === season || x.folder === season)) || (x.clash?.season === season && inRange(x.clash, episode)))) ||
      (x.level === 1 && x.season != null && x.season !== season && !inRange(x, episode) && says(x));
    if (ev.some(near)) return out(null, 'conflict');
    if (ev.some(x => x.also?.some(a => a.episode === episode && (a.season ?? x.season ?? season) === season))) return out(null, 'none', [], 'maybe');
    if (mixed && ev.some(x => x.season == null && x.level > 0 && inRange(x, episode))) return out(null, 'none', [], 'season');
    // Egyetlen videó, amelynek a neve semmilyen más részre vagy teljes évadra nem utal.
    const only = ev.length === 1 ? ev[0] : null;
    if (only && only.level === 0 && !only.numbers.length && !only.whole && !mixed && [undefined, season].includes(only.season)) return out(only.file);
    return out(null, 'none');
  }

  if (ev.some(x => x.level === 4 || x.level === 2 || (x.level > 0 && x.season != null))) return out(null, 'episode');
  if (pool.length < 2) return out(pool[0], pool.length ? null : 'none');
  // Kétlemezes film: az első rész indul.
  const parts = pool.map(f => ({ f, n: Number(stemOf(f).match(PART)?.[1]), rest: stemOf(f).replace(PART, '').toLowerCase() }));
  if (parts.every(p => p.n > 0 && p.rest === parts[0].rest) && new Set(parts.map(p => p.n)).size === parts.length) {
    return out(parts.sort((a, b) => a.n - b.n)[0].f);
  }
  // A főfilm csak akkor egyértelmű, ha a többi videó nagyságrendileg kisebb ráadás.
  const bySize = [...pool].sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
  if (pool.every(f => Number(f.size) > 0) && bySize[0].size >= 4 * bySize[1].size) return out(bySize[0]);
  return out(null, 'ambiguous', pool);
}

export const pickFile = (files, season, episode) => selectFile(files, season, episode).file;

// Mely részeket tartalmazza a fájl a kérés értelmezésében: { season, from, to, members?, also? }. Null, ha nem sorozatrész vagy nem megállapítható.
export function episodesIn(files, file, season = null, episode = null, { multi = false } = {}) {
  const ev = evidence(playable(files)), x = ev.find(v => v.file.id === file.id);
  if (!x || !x.level) return null;
  if (season != null) return meaning(x, season, episode, isMixed(ev, season, multi));
  return x.season == null ? null : span(x, x.season);
}
