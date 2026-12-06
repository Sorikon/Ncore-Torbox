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

// Évad/epizód a kiadásnévből. Visszaad: { season, episode } | { season } | { complete: true } | {}
export function parseEpisodeInfo(name) {
  const se = name.match(/S(\d{1,2})[ ._-]?E(\d{1,3})/i) || name.match(/\b(\d{1,2})x(\d{2,3})\b/);
  if (se) return { season: Number(se[1]), episode: Number(se[2]) };
  const range = name.match(/S(\d{1,2})[ ._-]?-[ ._-]?S?(\d{1,2})\b/i);
  if (range) return { seasonFrom: Number(range[1]), seasonTo: Number(range[2]) };
  const s = name.match(/\bS(\d{1,2})\b/i) || name.match(/\bSeason[ ._-]?(\d{1,2})\b/i) || name.match(/\b(\d{1,2})\.?[ ._-]?évad/i);
  if (s) return { season: Number(s[1]) };
  if (/complete|teljes/i.test(name)) return { complete: true };
  return {};
}

export function matchesEpisode(name, season, episode) {
  const info = parseEpisodeInfo(name);
  if (info.episode != null) return info.season === season && info.episode === episode;
  if (info.seasonFrom != null) return season >= info.seasonFrom && season <= info.seasonTo;
  if (info.season != null) return info.season === season;
  return true; // nincs évadjelölés vagy teljes sorozat: lehet benne
}

export function pickFile(files, season, episode) {
  const videos = files.filter(f => VIDEO_EXT.test(f.name || f.short_name || '') && !/sample/i.test(f.name || ''));
  const pool = videos.length ? videos : files;
  if (season != null && episode != null) {
    const hit = pool.filter(f => {
      const info = parseEpisodeInfo(f.short_name || f.name || '');
      return info.season === season && info.episode === episode;
    });
    if (hit.length) return hit.sort((a, b) => (b.size || 0) - (a.size || 0))[0];
    // Néha csak az epizódszám szerepel a fájlnévben (pl. "E05" vagy "05.mkv")
    const epOnly = pool.filter(f => {
      const n = f.short_name || f.name || '';
      return new RegExp(`(?:\\bE|\\b)0*${episode}(?:\\D|$)`, 'i').test(n.replace(/\d{3,4}p/gi, ''));
    });
    if (epOnly.length === 1) return epOnly[0];
    return null;
  }
  return [...pool].sort((a, b) => (b.size || 0) - (a.size || 0))[0] || null;
}
