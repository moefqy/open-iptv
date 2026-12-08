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
// Normalize raw M3U quality tags into clean categories.
function normalizeQuality(tag) {
  if (!tag) return null;
  const t = tag.toLowerCase();
  if (!/^(\d{3,4}[pi]|4k|8k|uhd|fhd|hd|sd)$/i.test(t)) return null;
  if (t.includes('4k') || t.includes('8k') || t.includes('uhd') || t.includes('2160')) return 'UHD';
  if (t.includes('108') || t.includes('fhd')) return 'FHD';
  if (t.includes('720') || t.includes('hd')) return 'HD';
  if (t.includes('576') || t.includes('480') || t.includes('sd')) return 'SD';
  if (t.includes('360') || t.includes('240') || t.includes('144')) return 'LQ';
  return null;
}
// Derive unique quality list from loaded channels.
function getQualities(channelsList = []) {
  const counts = {};
  for (const ch of channelsList) {
    let hasBucket = false;
    if (ch.tags) {
      // Track seen buckets so a channel doesn't count twice for the same quality tier
      const seenBuckets = new Set();
      for (const tag of ch.tags) {
        const bucket = normalizeQuality(tag);
        if (bucket && !seenBuckets.has(bucket)) {
          seenBuckets.add(bucket);
          counts[bucket] = (counts[bucket] || 0) + 1;
          hasBucket = true;
        }
      }
    }
    if (!hasBucket) {
      counts['Unknown'] = (counts['Unknown'] || 0) + 1;
    }
  }

  const order = { 'UHD': 5, 'FHD': 4, 'HD': 3, 'SD': 2, 'LQ': 1, 'Unknown': 0 };

  return Object.entries(counts)
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => (order[b.id] || 0) - (order[a.id] || 0));
}
// Split a filter token into optional playlistId and lowercase value
function parseScopedToken(token) {
  const idx = token.indexOf('::');
  if (idx === -1) return { playlistId: null, value: token.toLowerCase() };
  return { playlistId: token.slice(0, idx), value: token.slice(idx + 2).toLowerCase() };
}
// Filter channels by category, country, quality, and/or search string.
function filterChannels({ channelsList = [], category = 'all', country = 'all', quality = 'all', search = '' }) {
  let result = channelsList;
  if (category !== 'all') {
    const categories = Array.isArray(category) ? category : [category];
    if (categories.length > 0) {
      const targets = categories.map(parseScopedToken);
      result = result.filter(ch => targets.some(t => (!t.playlistId || ch.playlistId === t.playlistId) && ch.categories.includes(t.value)));
    }
  }
  if (country !== 'all') {
    const countries = Array.isArray(country) ? country : [country];
    if (countries.length > 0) {
      result = result.filter(ch => {
        const c = ch.country ? ch.country.toUpperCase() : 'XX';
        return countries.some(co => co.toUpperCase() === c);
      });
    }
  }
  if (quality !== 'all') {
    const qualities = Array.isArray(quality) ? quality : [quality];
    if (qualities.length > 0) {
      const targets = qualities.map(parseScopedToken);
      result = result.filter(ch => {
        let channelBuckets = [];
        if (ch.tags) {
          channelBuckets = ch.tags.map(normalizeQuality).filter(Boolean);
        }
        if (channelBuckets.length === 0) channelBuckets = ['Unknown'];

        return targets.some(t => (!t.playlistId || ch.playlistId === t.playlistId) && channelBuckets.some(b => b.toLowerCase() === t.value));
      });
    }
  }
  if (search.trim()) {
    const q = search.trim().toLowerCase();
    result = result.filter(ch =>
      (ch.searchName && ch.searchName.includes(q)) ||
      (ch.country && ch.country.toLowerCase().includes(q)) ||
      ch.categories.some(c => c.includes(q))
    );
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
export { getCategories, getCountries, getQualities, filterChannels, paginate, formatCategory, parseScopedToken };