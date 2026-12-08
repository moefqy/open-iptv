// favorites.js — Local favorite channels storage

const FAVORITES_KEY = 'open-iptv-favorites';

// Build a unique favorite key scoped to playlist ID and channel ID
function makeFavoriteKey(playlistId, channelId) {
  return `${playlistId}:${channelId}`;
}

// Load saved favorite keys from localStorage as a Set
function getFavorites() {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter(k => typeof k === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

// Save a Set of favorite keys to localStorage
function saveFavorites(favSet) {
  localStorage.setItem(FAVORITES_KEY, JSON.stringify(Array.from(favSet)));
}

// Check if a channel is currently favorited
function isFavorite(playlistId, channelId) {
  if (!playlistId || !channelId) return false;
  return getFavorites().has(makeFavoriteKey(playlistId, channelId));
}

// Toggle favorite state for a channel and return new state and total count
function toggleFavorite(playlistId, channelId) {
  const favs = getFavorites();
  const key = makeFavoriteKey(playlistId, channelId);
  let active;
  if (favs.has(key)) {
    favs.delete(key);
    active = false;
  } else {
    favs.add(key);
    active = true;
  }
  saveFavorites(favs);
  return { active, count: favs.size };
}

// Count how many favorited channels belong to a given playlist
function countPlaylistFavorites(playlistId) {
  if (!playlistId) return 0;
  const prefix = `${playlistId}:`;
  let count = 0;
  for (const key of getFavorites()) {
    if (key.startsWith(prefix)) count++;
  }
  return count;
}

// Remove all favorites belonging to a deleted playlist
function removePlaylistFavorites(playlistId) {
  if (!playlistId) return 0;
  const prefix = `${playlistId}:`;
  const favs = getFavorites();
  let removed = 0;
  for (const key of Array.from(favs)) {
    if (key.startsWith(prefix)) {
      favs.delete(key);
      removed++;
    }
  }
  if (removed > 0) saveFavorites(favs);
  return removed;
}

export { makeFavoriteKey, getFavorites, isFavorite, toggleFavorite, countPlaylistFavorites, removePlaylistFavorites };
