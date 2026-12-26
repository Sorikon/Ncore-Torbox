// Kiadásnév-elemzés: minőség, évad/epizód, fájlválasztás.

const VIDEO_EXT = /\.(mkv|mp4|avi|m4v|mov|wmv|ts|m2ts|webm)$/i;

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

// Évad/epizód a névből. Visszaad: { season, episode, episodeTo } | { season } | { complete: true } | {}
// Dupla epizódot is felismer: S01E01E02, S01E01-E02, S01E01-02.
export function parseEpisodeInfo(name) {
  const se = name.match(/S(\d{1,2})[ ._-]?E(\d{1,3})(?:((?:[ ._-]{0,3}E\d{1,3})+)|-(\d{2})(?![\dpi]))?/i);
  if (se) {
    const episode = Number(se[2]);
    const last = Number(se[3] ? se[3].match(/(\d+)$/)[1] : se[4]);
    return { season: Number(se[1]), episode, episodeTo: last > episode ? last : episode };
  }
  const x = name.match(/\b(\d{1,2})x(\d{1,3})\b/);
  if (x) return { season: Number(x[1]), episode: Number(x[2]), episodeTo: Number(x[2]) };
  const range = name.match(/S(\d{1,2})[ ._-]?-[ ._-]?S?(\d{1,2})\b/i);
  if (range) return { seasonFrom: Number(range[1]), seasonTo: Number(range[2]) };
  const s = name.match(/\bS(\d{1,2})\b/i) || name.match(/\bSeason[ ._-]?(\d{1,2})\b/i) || name.match(/\b(\d{1,2})\.?[ ._-]?évad/i);
  if (s) return { season: Number(s[1]) };
  if (/complete|teljes/i.test(name)) return { complete: true };
  return {};
}

const covers = (info, season, episode) =>
  info.season === season && episode >= info.episode && episode <= info.episodeTo;

export function matchesEpisode(name, season, episode) {
  const info = parseEpisodeInfo(name);
  if (info.episode != null) return covers(info, season, episode);
  if (info.seasonFrom != null) return season >= info.seasonFrom && season <= info.seasonTo;
  if (info.season != null) return info.season === season;
  return true; // nincs évadjelölés vagy teljes sorozat: lehet benne
}

const baseName = f => f.short_name || String(f.name || '').split('/').pop();

// A számot tartalmazó technikai jelölések (5.1, x264, 1080p...) ne látszódjanak epizódszámnak.
const stripTech = n => n
  .replace(/\.[a-z0-9]{2,4}$/i, '')
  .replace(/\d{3,4}[pi]\b/gi, ' ')
  .replace(/\b[xh][ ._]?26[45]\b/gi, ' ')
  .replace(/(?:DDP?|AAC|AC3|EAC3|DTS|FLAC|TrueHD|HD|MA)?[ ._-]?[257]\.[01](?!\d)/gi, ' ')
  .replace(/\b(?:8|10)[ ._-]?bit\b/gi, ' ')
  .replace(/\b(?:19|20)\d{2}\b/g, ' ');

export function pickFile(files, season, episode) {
  const videos = files.filter(f => VIDEO_EXT.test(f.name || f.short_name || '') && !/sample/i.test(f.name || ''));
  const pool = videos.length ? videos : files;
  if (season != null && episode != null) {
    const hit = pool.filter(f => covers(parseEpisodeInfo(baseName(f)), season, episode));
    if (hit.length) return hit.sort((a, b) => (b.size || 0) - (a.size || 0))[0];

    // Innentől csak azok a fájlok jöhetnek szóba, amelyek neve nem mond egyértelműen mást.
    const seasonOf = f => parseEpisodeInfo(baseName(f)).season
      ?? String(f.name || '').split('/').slice(0, -1).reverse().map(d => parseEpisodeInfo(d).season).find(v => v != null);
    const rest = pool.filter(f => parseEpisodeInfo(baseName(f)).episode == null && [undefined, season].includes(seasonOf(f)));
    const ee = String(episode).padStart(2, '0');
    const patterns = [
      new RegExp(`(?:^|[^a-z])(?:E|EP|Episode|Epizód)[ ._-]?0*${episode}(?!\\d)`, 'i'), // E05, EP05
      new RegExp(`(?:^|\\D)0*${episode}\\.?[ ._-]*(?:rész|resz|epizód|epizod)`, 'i'),    // 5. rész
      new RegExp(`(?:^|\\D)0?${season}${ee}(?!\\d)`),                                    // 205
      new RegExp(`(?:^|[^a-z0-9])0*${episode}(?!\\d)`, 'i'),                             // 05
    ];
    for (const re of patterns) {
      const m = rest.filter(f => re.test(stripTech(baseName(f))));
      if (m.length === 1) return m[0];
    }
    // Egyetlen videó van a torrentben: csak ez lehet az.
    if (pool.length === 1 && rest.length === 1) return rest[0];
    return null;
  }
  return [...pool].sort((a, b) => (b.size || 0) - (a.size || 0))[0] || null;
}
