// channels.js — Channel aggregation, filtering, and pagination helpers
// Derive unique category list from loaded channels.
function getCategories(channelsList = []) {
  const counts = {};
  for (const ch of channelsList) {
    for (const cat of ch.categories) {
      if (!cat) continue;
      counts[cat] = (counts[cat] || 0) + 1;
    }
  }
  return Object.entries(counts)
    .map(([id, count]) => ({ id, label: formatCategory(id), count }))
    .sort((a, b) => {
      if (a.id === 'undefined') return 1;
      if (b.id === 'undefined') return -1;
      return b.count - a.count;
    });
}
// Derive unique country list from loaded channels.
function getCountries(userCountry = null, channelsList = []) {
  const counts = {};
  for (const ch of channelsList) {
    const c = ch.country || 'XX';
    counts[c] = (counts[c] || 0) + 1;
  }
  return Object.entries(counts)
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => {
      if (userCountry) {
        if (a.id === userCountry) return -1;
        if (b.id === userCountry) return 1;
      }
      if (a.id === 'XX') return 1;
      if (b.id === 'XX') return -1;
      return b.count - a.count;
    });
}
const QUALITY_BITS = {
  UHD: 1 << 0,
  FHD: 1 << 1,
  HD: 1 << 2,
  SD: 1 << 3,
  LQ: 1 << 4,
  Unknown: 1 << 5,
};
const QUALITY_KEY_TO_BIT = {
  uhd: QUALITY_BITS.UHD,
  fhd: QUALITY_BITS.FHD,
  hd: QUALITY_BITS.HD,
  sd: QUALITY_BITS.SD,
  lq: QUALITY_BITS.LQ,
  unknown: QUALITY_BITS.Unknown,
};
const QUALITY_NORM_REGEX = /^(\d{3,4}[pi]|4k|8k|uhd|fhd|hd|sd|lq)$/i;
// Normalize raw M3U quality tags into clean categories
function normalizeQuality(tag) {
  if (!tag) return null;
  const t = tag.trim().toLowerCase();
  if (!QUALITY_NORM_REGEX.test(t)) return null;
  if (t.includes('4k') || t.includes('8k') || t.includes('uhd') || t.includes('2160')) return 'UHD';
  if (t.includes('108') || t.includes('fhd')) return 'FHD';
  if (t.includes('720') || t.includes('hd')) return 'HD';
  if (t.includes('576') || t.includes('480') || t.includes('sd')) return 'SD';
  if (t.includes('360') || t.includes('240') || t.includes('144') || t === 'lq') return 'LQ';
  return null;
}
// Precompute a bitmask of normalized quality buckets for a channel tag list
function computeQualityMask(tags) {
  let mask = 0;
  if (tags && tags.length > 0) {
    for (let i = 0; i < tags.length; i++) {
      const bucket = normalizeQuality(tags[i]);
      if (bucket) mask |= QUALITY_BITS[bucket];
    }
  }
  return mask || QUALITY_BITS.Unknown;
}
// Build a lowercase search index combining channel name, country, and categories
function buildSearchIndex(ch) {
  const parts = [ch.searchName || (ch.name ? ch.name.toLowerCase() : '')];
  if (ch.country) parts.push(ch.country.toLowerCase());
  if (ch.categories && ch.categories.length > 0) parts.push(ch.categories.join('\n'));
  return parts.join('\n');
}
// Derive unique quality list from loaded channels using precomputed quality masks
function getQualities(channelsList = []) {
  let uhd = 0;
  let fhd = 0;
  let hd = 0;
  let sd = 0;
  let lq = 0;
  let unknown = 0;
  for (let i = 0; i < channelsList.length; i++) {
    const ch = channelsList[i];
    const mask = typeof ch.qualityMask === 'number' && ch.qualityMask > 0
      ? ch.qualityMask
      : computeQualityMask(ch.tags);
    if (mask & QUALITY_BITS.UHD) uhd++;
    if (mask & QUALITY_BITS.FHD) fhd++;
    if (mask & QUALITY_BITS.HD) hd++;
    if (mask & QUALITY_BITS.SD) sd++;
    if (mask & QUALITY_BITS.LQ) lq++;
    if (mask & QUALITY_BITS.Unknown) unknown++;
  }
  const result = [];
  if (uhd) result.push({ id: 'UHD', count: uhd });
  if (fhd) result.push({ id: 'FHD', count: fhd });
  if (hd) result.push({ id: 'HD', count: hd });
  if (sd) result.push({ id: 'SD', count: sd });
  if (lq) result.push({ id: 'LQ', count: lq });
  if (unknown) result.push({ id: 'Unknown', count: unknown });
  return result;
}
// Split a filter token into optional playlistId and lowercase value
function parseScopedToken(token) {
  const idx = token.indexOf('::');
  if (idx === -1) return { playlistId: null, value: token.toLowerCase() };
  return { playlistId: token.slice(0, idx), value: token.slice(idx + 2).toLowerCase() };
}
// Filter channels in a single pass using Set, bitmask, and searchIndex lookups
function filterChannels({ channelsList = [], category = 'all', country = 'all', quality = 'all', search = '' }) {
  let globalCats = null;
  let scopedCats = null;
  let hasCatFilter = false;
  if (category !== 'all') {
    const categories = Array.isArray(category) ? category : [category];
    if (categories.length > 0) {
      hasCatFilter = true;
      for (let i = 0; i < categories.length; i++) {
        const t = parseScopedToken(categories[i]);
        if (t.playlistId) {
          if (!scopedCats) scopedCats = new Map();
          let set = scopedCats.get(t.playlistId);
          if (!set) {
            set = new Set();
            scopedCats.set(t.playlistId, set);
          }
          set.add(t.value);
        } else {
          if (!globalCats) globalCats = new Set();
          globalCats.add(t.value);
        }
      }
    }
  }

  let countrySet = null;
  if (country !== 'all') {
    const countries = Array.isArray(country) ? country : [country];
    if (countries.length > 0) {
      countrySet = new Set();
      for (let i = 0; i < countries.length; i++) {
        countrySet.add(countries[i].toUpperCase());
      }
    }
  }

  let globalQualMask = 0;
  let scopedQualMasks = null;
  let hasQualFilter = false;
  if (quality !== 'all') {
    const qualities = Array.isArray(quality) ? quality : [quality];
    if (qualities.length > 0) {
      hasQualFilter = true;
      for (let i = 0; i < qualities.length; i++) {
        const t = parseScopedToken(qualities[i]);
        const bit = QUALITY_KEY_TO_BIT[t.value] || 0;
        if (t.playlistId) {
          if (!scopedQualMasks) scopedQualMasks = new Map();
          scopedQualMasks.set(t.playlistId, (scopedQualMasks.get(t.playlistId) || 0) | bit);
        } else {
          globalQualMask |= bit;
        }
      }
    }
  }

  const q = search ? search.trim().toLowerCase() : '';
  if (!hasCatFilter && !countrySet && !hasQualFilter && !q) return channelsList;

  const result = [];
  for (let i = 0; i < channelsList.length; i++) {
    const ch = channelsList[i];
    if (countrySet) {
      const c = ch.country ? ch.country.toUpperCase() : 'XX';
      if (!countrySet.has(c)) continue;
    }
    if (hasQualFilter) {
      const chMask = typeof ch.qualityMask === 'number' && ch.qualityMask > 0
        ? ch.qualityMask
        : computeQualityMask(ch.tags);
      const allowedMask = globalQualMask | (scopedQualMasks ? (scopedQualMasks.get(ch.playlistId) || 0) : 0);
      if ((chMask & allowedMask) === 0) continue;
    }
    if (hasCatFilter) {
      const playlistCats = scopedCats ? scopedCats.get(ch.playlistId) : null;
      const chCats = ch.categories;
      let matched = false;
      if (chCats && chCats.length > 0) {
        for (let j = 0; j < chCats.length; j++) {
          const cat = chCats[j];
          if ((globalCats && globalCats.has(cat)) || (playlistCats && playlistCats.has(cat))) {
            matched = true;
            break;
          }
        }
      }
      if (!matched) continue;
    }
    if (q) {
      if (ch.searchIndex !== undefined) {
        if (!ch.searchIndex.includes(q)) continue;
      } else if (
        !(ch.searchName && ch.searchName.includes(q)) &&
        !(ch.country && ch.country.toLowerCase().includes(q)) &&
        !(Array.isArray(ch.categories) && ch.categories.some(c => c.includes(q)))
      ) {
        continue;
      }
    }
    result.push(ch);
  }
  return result;
}
// Slice a channel array into a page.
function paginate(channels, page = 1, perPage = 48) {
  const total = channels.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * perPage;
  return {
    items: channels.slice(start, start + perPage),
    totalPages,
    currentPage: safePage,
    total,
  };
}
// Title-case a category id string.
function formatCategory(cat) {
  return cat.split(/[-_\s]/)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}
export { getCategories, getCountries, getQualities, filterChannels, paginate, formatCategory, parseScopedToken, normalizeQuality, computeQualityMask, buildSearchIndex };