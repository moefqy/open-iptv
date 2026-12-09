// playlist.js — Custom M3U playlist URL and local file management
import { computeQualityMask, buildSearchIndex } from './channels.js';

const PLAYLIST_KEY = 'open-iptv-playlist-url';
const PLAYER_HANDOFF_KEY = 'open-iptv-player-handoff';
const PLAYER_HANDOFF_TTL_MS = 5 * 60 * 1000;
const LOCAL_DB_NAME = 'open-iptv-local-playlists';
const LOCAL_DB_VERSION = 2;
const LOCAL_STORE_NAME = 'files';
const PARSED_STORE_NAME = 'parsed';
const PARSED_CACHE_VERSION = 2;
const REMOTE_CACHE_TTL_MS = 15 * 60 * 1000;
const NON_ASCII_REGEX = /[^\x00-\x7f]/;
const EXTINF_ATTR_REGEX = /([a-zA-Z0-9-]+)="([^"]*)"/g;
const BRACKET_TAG_REGEX = /\s*(\([^)]+\)|\[[^\]]+\])\s*/g;
const NAME_WORD_SPLIT_REGEX = /[\s\-_]+/;
let dbPromise = null;
let playlistsCache = null;
const pendingRevalidations = new Map();

// Invalidate in-memory playlists cache on cross-tab updates or bfcache restore
if (typeof window !== 'undefined') {
  window.addEventListener('storage', e => {
    if (e.key === PLAYLIST_KEY || e.key === null) playlistsCache = null;
  });
  window.addEventListener('pageshow', e => {
    if (e.persisted) playlistsCache = null;
  });
}

// Open and reuse a single IndexedDB connection for local files and parsed playlist caches
function openLocalPlaylistDB() {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('Local file storage is not supported in this browser'));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(LOCAL_DB_NAME, LOCAL_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(LOCAL_STORE_NAME)) {
        db.createObjectStore(LOCAL_STORE_NAME);
      }
      if (!db.objectStoreNames.contains(PARSED_STORE_NAME)) {
        db.createObjectStore(PARSED_STORE_NAME);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open local storage'));
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('Local storage upgrade blocked by another tab'));
    };
  });
  return dbPromise;
}

// Execute an IndexedDB transaction against the cached connection with reconnect retry
async function runDbTransaction(storeNames, mode, executor) {
  let db = await openLocalPlaylistDB();
  let tx;
  try {
    tx = db.transaction(storeNames, mode);
  } catch (err) {
    if (err?.name !== 'InvalidStateError') throw err;
    dbPromise = null;
    db = await openLocalPlaylistDB();
    tx = db.transaction(storeNames, mode);
  }
  const primary = Array.isArray(storeNames) ? null : tx.objectStore(storeNames);
  return executor(tx, primary);
}

// Save raw local M3U text into IndexedDB and atomically clear any stale parsed cache
async function saveLocalPlaylistContent(id, text) {
  return runDbTransaction([LOCAL_STORE_NAME, PARSED_STORE_NAME], 'readwrite', tx => new Promise((resolve, reject) => {
    tx.objectStore(LOCAL_STORE_NAME).put(text, id);
    tx.objectStore(PARSED_STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed to save local playlist'));
    tx.onabort = () => reject(tx.error || new Error('Failed to save local playlist'));
  }));
}

// Read raw local M3U text from IndexedDB for a playlist ID
async function getLocalPlaylistContent(id) {
  return runDbTransaction(LOCAL_STORE_NAME, 'readonly', (_, store) => new Promise((resolve, reject) => {
    const req = store.get(id);
    req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
    req.onerror = () => reject(req.error || new Error('Failed to read local playlist'));
  }));
}

// Delete stored local M3U text from IndexedDB for a playlist ID
async function deleteLocalPlaylistContent(id) {
  try {
    await runDbTransaction(LOCAL_STORE_NAME, 'readwrite', (tx, store) => new Promise((resolve, reject) => {
      store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  } catch { /* ignore cleanup errors */ }
}

// Pack channel objects into compact tuple arrays to minimize IndexedDB JSON size
function packCompactChannels(channels) {
  const rows = new Array(channels.length);
  for (let i = 0; i < channels.length; i++) {
    const ch = channels[i];
    rows[i] = [
      ch.id || '',
      ch.slug || '',
      ch.name || 'Unknown Channel',
      ch.url || '',
      ch.logo || '',
      ch.country || '',
      Array.isArray(ch.categories) ? ch.categories : [],
      Array.isArray(ch.tags) ? ch.tags : [],
      ch.tvgId || '',
      typeof ch.qualityMask === 'number' && ch.qualityMask > 0 ? ch.qualityMask : computeQualityMask(ch.tags),
    ];
  }
  return rows;
}

// Hydrate compact tuple arrays back into channel objects with derived search indexes
function unpackCompactChannels(rows) {
  const channels = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const name = r[2] || 'Unknown Channel';
    const categories = Array.isArray(r[6]) ? r[6] : [];
    const tags = Array.isArray(r[7]) ? r[7] : [];
    const ch = {
      id: r[0] || '',
      tvgId: r[8] || '',
      name,
      logo: r[4] || '',
      categories,
      country: r[5] || '',
      url: r[3] || '',
      isCustom: true,
      slug: r[1] || '',
      searchName: name.toLowerCase(),
      tags,
      qualityMask: typeof r[9] === 'number' && r[9] > 0 ? r[9] : computeQualityMask(tags),
      searchIndex: '',
    };
    ch.searchIndex = buildSearchIndex(ch);
    channels[i] = ch;
  }
  return channels;
}

// Serialize parsed channels into a single compact JSON cache payload with content hash
function buildParsedCachePayload(channels, meta = {}) {
  const rowsJson = JSON.stringify(packCompactChannels(channels));
  const hash = hashId(rowsJson);
  const header = JSON.stringify({
    v: PARSED_CACHE_VERSION,
    source: meta.source === 'local' ? 'local' : 'url',
    url: meta.url || '',
    updatedAt: Date.now(),
    hash,
  });
  return { payload: `${header.slice(0, -1)},"rows":${rowsJson}}`, hash };
}

// Cache parsed playlist channels as a single compact JSON string in IndexedDB
async function saveParsedPlaylistCache(id, channels, meta = {}, prebuilt = null) {
  if (!id || !Array.isArray(channels)) return false;
  try {
    const { payload } = prebuilt || buildParsedCachePayload(channels, meta);
    await runDbTransaction(PARSED_STORE_NAME, 'readwrite', (tx, store) => new Promise((resolve, reject) => {
      store.put(payload, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
    return true;
  } catch {
    return false;
  }
}

// Read and validate a cached compact JSON parsed playlist from IndexedDB
async function getParsedPlaylistCache(id, expectedMeta = null) {
  if (!id) return null;
  try {
    const raw = await runDbTransaction(PARSED_STORE_NAME, 'readonly', (_, store) => new Promise((resolve, reject) => {
      const req = store.get(id);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => reject(req.error);
    }));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.v !== PARSED_CACHE_VERSION || !Array.isArray(parsed.rows)) return null;
    if (expectedMeta) {
      const expectedSource = expectedMeta.source === 'local' ? 'local' : 'url';
      if (parsed.source !== expectedSource) return null;
      if (expectedSource === 'url' && parsed.url !== (expectedMeta.url || '')) return null;
    }
    return {
      channels: unpackCompactChannels(parsed.rows),
      updatedAt: Number(parsed.updatedAt) || 0,
      hash: typeof parsed.hash === 'string' ? parsed.hash : '',
      source: parsed.source,
      url: parsed.url || '',
    };
  } catch {
    return null;
  }
}

// Delete a cached parsed playlist entry from IndexedDB
async function deleteParsedPlaylistCache(id) {
  if (!id) return;
  try {
    await runDbTransaction(PARSED_STORE_NAME, 'readwrite', (tx, store) => new Promise((resolve, reject) => {
      store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }));
  } catch { /* ignore cleanup errors */ }
}

// Return the set of playlist IDs currently present in the parsed IndexedDB cache
async function getCachedPlaylistIds() {
  try {
    const keys = await runDbTransaction(PARSED_STORE_NAME, 'readonly', (_, store) => new Promise((resolve, reject) => {
      const req = store.getAllKeys();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    }));
    return new Set(keys);
  } catch {
    return new Set();
  }
}

// Store clicked playlist and channel in sessionStorage for instant player startup
function savePlayerHandoff(playlist, channel) {
  if (!playlist || !channel || typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(PLAYER_HANDOFF_KEY, JSON.stringify({
      playlist: {
        id: playlist.id,
        name: playlist.name,
        slug: playlist.slug,
        slugHistory: Array.isArray(playlist.slugHistory) ? playlist.slugHistory : [],
        source: playlist.source === 'local' ? 'local' : 'url',
        url: playlist.url || '',
        fileName: playlist.fileName || '',
        fileSize: playlist.fileSize || 0,
      },
      channel,
      ts: Date.now(),
    }));
  } catch { /* ignore storage quota or availability errors */ }
}

// Clear any cached sessionStorage player handoff matching an edited or deleted playlist
function clearPlayerHandoff(playlistId = null) {
  if (typeof sessionStorage === 'undefined') return;
  try {
    if (!playlistId) {
      sessionStorage.removeItem(PLAYER_HANDOFF_KEY);
      return;
    }
    const raw = sessionStorage.getItem(PLAYER_HANDOFF_KEY);
    if (!raw) return;
    const payload = JSON.parse(raw);
    if (!payload?.playlist || payload.playlist.id === playlistId) {
      sessionStorage.removeItem(PLAYER_HANDOFF_KEY);
    }
  } catch {
    try { sessionStorage.removeItem(PLAYER_HANDOFF_KEY); } catch { /* ignore */ }
  }
}

// Consume and validate a one-shot sessionStorage player handoff matching the route and saved playlist
function consumePlayerHandoff(route, expectedPlaylist = null) {
  if (typeof sessionStorage === 'undefined') return null;
  let raw = null;
  try {
    raw = sessionStorage.getItem(PLAYER_HANDOFF_KEY);
    if (raw) sessionStorage.removeItem(PLAYER_HANDOFF_KEY);
  } catch {
    return null;
  }
  if (!raw || !route?.isCustomRoute) return null;
  try {
    const payload = JSON.parse(raw);
    if (!payload?.playlist || !payload?.channel) return null;
    if (payload.ts && Date.now() - payload.ts > PLAYER_HANDOFF_TTL_MS) return null;
    const pl = payload.playlist;
    const ch = payload.channel;
    if (expectedPlaylist) {
      const expectedSource = expectedPlaylist.source === 'local' ? 'local' : 'url';
      if (pl.id !== expectedPlaylist.id || pl.source !== expectedSource) return null;
      if (expectedSource === 'url' && (pl.url || '') !== (expectedPlaylist.url || '')) return null;
      if (expectedSource === 'local' && ((pl.fileName || '') !== (expectedPlaylist.fileName || '') || (pl.fileSize || 0) !== (expectedPlaylist.fileSize || 0))) {
        return null;
      }
    }
    const playlistMatches = pl.slug === route.playlistKey
      || (Array.isArray(pl.slugHistory) && pl.slugHistory.includes(route.playlistKey))
      || pl.id === route.playlistKey
      || (pl.name || 'Unnamed Playlist') === route.playlistKey;
    if (!playlistMatches) return null;
    const legacySlug = (ch.name || 'unknown').replace(/[^a-z0-9\s]/gi, '').trim().replace(/\s+/g, '_').toLowerCase();
    if (ch.slug !== route.channelSlug && legacySlug !== route.channelSlug) return null;
    return { playlist: pl, channel: ch };
  } catch {
    return null;
  }
}

// Build a clean URL slug from a playlist name, falling back to its ID
function slugifyPlaylistName(name, fallbackId) {
  const raw = name || '';
  const normalized = NON_ASCII_REGEX.test(raw)
    ? raw.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    : raw;
  const slug = normalized
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallbackId;
}

// Generate a unique slug across saved playlists
function generateUniquePlaylistSlug(name, playlists, excludeId = null, fallbackId = 'playlist') {
  const base = slugifyPlaylistName(name, fallbackId);
  const used = new Set(playlists.filter(p => p.id !== excludeId).map(p => p.slug).filter(Boolean));
  let slug = base;
  if (used.has(slug)) {
    let n = 2;
    while (used.has(`${base}-${n}`)) n++;
    slug = `${base}-${n}`;
  }
  return slug;
}

// Auto-migrate saved playlists so each has a unique slug and slugHistory
function ensurePlaylistSlugs(playlists) {
  let mutated = false;
  const used = new Set(playlists.map(p => p.slug).filter(Boolean));
  const normalized = playlists.map(p => {
    const item = { ...p };
    if (!item.slug) {
      const base = slugifyPlaylistName(item.name || 'Unnamed Playlist', item.id);
      let slug = base;
      if (used.has(slug)) {
        let n = 2;
        while (used.has(`${base}-${n}`)) n++;
        slug = `${base}-${n}`;
      }
      used.add(slug);
      item.slug = slug;
      mutated = true;
    }
    if (!Array.isArray(item.slugHistory)) {
      item.slugHistory = [];
      mutated = true;
    }
    return item;
  });
  if (mutated) savePlaylists(normalized);
  return normalized;
}

// Get saved playlists array from localStorage using an in-memory cache
function getPlaylists() {
  if (playlistsCache !== null) return playlistsCache;
  const raw = localStorage.getItem(PLAYLIST_KEY);
  if (!raw) {
    playlistsCache = [];
    return playlistsCache;
  }
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      playlistsCache = ensurePlaylistSlugs(parsed);
      return playlistsCache;
    }
    // Legacy support for single object
    if (parsed && parsed.url) {
      playlistsCache = ensurePlaylistSlugs([{ id: 'legacy-id', name: parsed.name || 'Unnamed Playlist', url: parsed.url }]);
      return playlistsCache;
    }
  } catch {
    // Legacy support for plain url string
    if (raw.startsWith('http')) {
      playlistsCache = ensurePlaylistSlugs([{ id: 'legacy-id', name: 'Unnamed Playlist', url: raw }]);
      return playlistsCache;
    }
  }
  playlistsCache = [];
  return playlistsCache;
}

// Save playlists array to localStorage and refresh the in-memory cache
function savePlaylists(playlists) {
  playlistsCache = playlists;
  localStorage.setItem(PLAYLIST_KEY, JSON.stringify(playlists));
}

// Add a new custom playlist (URL or local file) with a unique ID and slug
function addPlaylist(name, sourceOrUrl) {
  const playlists = [...getPlaylists()];
  let id = `playlist-${Date.now().toString(36)}`;
  while (playlists.some(p => p.id === id)) {
    id = `playlist-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 4)}`;
  }
  const cleanName = name.trim() || 'Unnamed Playlist';
  const slug = generateUniquePlaylistSlug(cleanName, playlists, id, id);
  const meta = typeof sourceOrUrl === 'string'
    ? { source: 'url', url: sourceOrUrl.trim() }
    : sourceOrUrl.source === 'local'
      ? { source: 'local', url: '', fileName: sourceOrUrl.fileName || 'playlist.m3u', fileSize: sourceOrUrl.fileSize || 0 }
      : { source: 'url', url: (sourceOrUrl.url || '').trim() };
  playlists.push({ id, name: cleanName, slug, slugHistory: [], ...meta });
  savePlaylists(playlists);
  return id;
}

// Update an existing playlist, record old slugs, and clean up stale caches on edit or source switch
function updatePlaylist(id, name, sourceOrUrl, options = {}) {
  const playlists = [...getPlaylists()];
  const index = playlists.findIndex(p => p.id === id);
  if (index !== -1) {
    const existing = playlists[index];
    const cleanName = name.trim() || 'Unnamed Playlist';
    let slug = existing.slug;
    let slugHistory = Array.isArray(existing.slugHistory) ? [...existing.slugHistory] : [];

    if (!slug || cleanName !== existing.name) {
      const nextSlug = generateUniquePlaylistSlug(cleanName, playlists, id, id);
      if (slug && nextSlug !== slug) {
        slugHistory = [slug, ...slugHistory.filter(s => s !== slug && s !== nextSlug)].slice(0, 20);
      } else {
        slugHistory = slugHistory.filter(s => s !== nextSlug);
      }
      slug = nextSlug;
    }

    const meta = typeof sourceOrUrl === 'string'
      ? { source: 'url', url: sourceOrUrl.trim(), fileName: '', fileSize: 0 }
      : sourceOrUrl.source === 'local'
        ? { source: 'local', url: '', fileName: sourceOrUrl.fileName || existing.fileName || 'playlist.m3u', fileSize: sourceOrUrl.fileSize ?? existing.fileSize ?? 0 }
        : { source: 'url', url: (sourceOrUrl.url || '').trim(), fileName: '', fileSize: 0 };

    const prevSource = existing.source === 'local' ? 'local' : 'url';
    const sourceChanged = prevSource !== meta.source;
    const urlChanged = prevSource === 'url' && meta.source === 'url' && (existing.url || '') !== (meta.url || '');

    if (prevSource === 'local' && meta.source !== 'local') {
      deleteLocalPlaylistContent(id);
    }
    if ((sourceChanged || urlChanged) && !options.keepParsedCache) {
      deleteParsedPlaylistCache(id);
    }
    clearPlayerHandoff(id);

    playlists[index] = { ...existing, name: cleanName, slug, slugHistory, ...meta };
    savePlaylists(playlists);
  }
}

// Remove a saved playlist and clean up any local file and parsed cache entries
function deletePlaylist(id) {
  const playlists = getPlaylists().filter(p => p.id !== id);
  savePlaylists(playlists);
  deleteLocalPlaylistContent(id);
  deleteParsedPlaylistCache(id);
  clearPlayerHandoff(id);
}

// Refresh a stale remote playlist in the background and notify listeners only on change
function revalidateRemotePlaylist(playlist, cachedHash, onRevalidate) {
  const key = `${playlist.id}|${playlist.url}`;
  const existing = pendingRevalidations.get(key);
  if (existing) {
    if (typeof onRevalidate === 'function') existing.callbacks.add(onRevalidate);
    return existing.promise;
  }
  const callbacks = new Set();
  if (typeof onRevalidate === 'function') callbacks.add(onRevalidate);
  const promise = fetchAndParseM3U(playlist.url)
    .then(async freshChannels => {
      const latest = getPlaylists().find(p => p.id === playlist.id);
      if (!latest || latest.source === 'local' || latest.url !== playlist.url) return;
      const built = buildParsedCachePayload(freshChannels, { source: 'url', url: playlist.url });
      await saveParsedPlaylistCache(playlist.id, freshChannels, { source: 'url', url: playlist.url }, built);
      if (cachedHash && built.hash === cachedHash) return;
      for (const cb of callbacks) {
        try { cb(freshChannels); } catch { /* ignore listener errors */ }
      }
    })
    .catch(() => { /* keep cached channels if background refresh fails */ })
    .finally(() => {
      pendingRevalidations.delete(key);
    });
  pendingRevalidations.set(key, { promise, callbacks });
  return promise;
}

// Load playlist channels using IndexedDB parsed cache with stale-while-revalidate for remote URLs
async function loadPlaylistChannels(playlist, options = {}) {
  if (!playlist) return [];
  const { forceRefresh = false, onRevalidate = null, ttlMs = REMOTE_CACHE_TTL_MS } = options;
  if (playlist.source === 'local') {
    if (!forceRefresh) {
      const cached = await getParsedPlaylistCache(playlist.id, { source: 'local' });
      if (cached) return cached.channels;
    }
    const text = await getLocalPlaylistContent(playlist.id);
    if (!text) throw new Error('Local playlist file is missing from browser storage');
    const channels = parseM3U(text);
    saveParsedPlaylistCache(playlist.id, channels, { source: 'local' });
    return channels;
  }
  if (!playlist.url) return [];
  if (!forceRefresh) {
    const cached = await getParsedPlaylistCache(playlist.id, { source: 'url', url: playlist.url });
    if (cached) {
      if (Date.now() - cached.updatedAt > ttlMs) {
        revalidateRemotePlaylist(playlist, cached.hash, onRevalidate);
      }
      return cached.channels;
    }
  }
  const channels = await fetchAndParseM3U(playlist.url);
  const latest = getPlaylists().find(p => p.id === playlist.id);
  if (latest && latest.source !== 'local' && latest.url === playlist.url) {
    saveParsedPlaylistCache(playlist.id, channels, { source: 'url', url: playlist.url });
  }
  return channels;
}

// Fetch and parse a remote M3U playlist with timeout
async function fetchAndParseM3U(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Failed to fetch playlist (HTTP ${response.status})`);
    const text = await response.text();
    return parseM3U(text);
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error('Request timed out while loading playlist');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Deterministic 32-bit FNV-1a hash (6 hex chars) for non-Latin slug fallback
function shortHash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

// Deterministic 64-bit hex hash (16 hex chars) for unique channel IDs
function hashId(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c;
    h2 = Math.imul(h2, 0x01000193 ^ (i & 0xff));
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

// Build a clean, URL-safe base slug prefixed with country code
function buildBaseSlug(name, country, url) {
  const countryPart = country
    ? country.split(/[;,|]/)[0].trim().toLowerCase().replace(/[^a-z0-9]/g, '') || 'xx'
    : 'xx';
  const rawName = name || '';
  const normalizedName = NON_ASCII_REGEX.test(rawName)
    ? rawName.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    : rawName;
  const namePart = normalizedName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || `ch-${shortHash(`${name}|${url}`)}`;
  return `${countryPart}-${namePart}`;
}

const QUALITY_KEYWORDS = ['2160P', '4K', '8K', 'UHD', '1080P', '1080I', 'FHD', '720P', '720I', 'HD', '576P', '480P', 'SD', '360P', '240P', '144P', 'LQ'];
const QUALITY_TAG_REGEX = /^(\d{3,4}[pi]|4k|8k|uhd|fhd|hd|sd|lq)$/i;
const URL_QUALITY_GATE_REGEX = new RegExp(`[^a-z0-9](?:${QUALITY_KEYWORDS.join('|')})(?:[^a-z0-9]|$)`, 'i');
const URL_QUALITY_MATCHERS = QUALITY_KEYWORDS.map(kw => [kw, new RegExp(`[^a-z0-9]${kw}(?:[^a-z0-9]|$)`, 'i')]);

// Check whether a tag list already contains a quality tag
function hasQualityTag(tags) {
  return tags.some(t => QUALITY_TAG_REGEX.test(t.trim()));
}

// Parse raw M3U text into channel objects.
function parseM3U(text) {
  if (!text) return [];
  const channels = [];
  const usedSlugs = new Map();
  let current = null;
  const len = text.length;
  let pos = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  while (pos < len) {
    const nl = text.indexOf('\n', pos);
    const end = nl === -1 ? len : nl;
    if (end > pos) {
      const line = text.slice(pos, end).trim();
      if (line) {
        if (line.startsWith('#EXTINF')) {
          current = parseExtInf(line);
        } else if (current && (line.startsWith('http') || line.startsWith('rtsp'))) {
          current.url = line;

          if (!hasQualityTag(current.tags) && URL_QUALITY_GATE_REGEX.test(line)) {
            for (const [kw, regex] of URL_QUALITY_MATCHERS) {
              if (regex.test(line)) {
                current.tags.push(kw);
                break;
              }
            }
          }

          const baseSlug = buildBaseSlug(current.name, current.country, line);
          let slug = baseSlug;
          let nextN = usedSlugs.get(baseSlug);
          if (nextN !== undefined) {
            while (usedSlugs.has(`${baseSlug}-${nextN}`)) nextN++;
            slug = `${baseSlug}-${nextN}`;
            usedSlugs.set(baseSlug, nextN + 1);
          }
          usedSlugs.set(slug, 2);
          current.slug = slug;
          current.id = `custom-${hashId(`${slug}|${line}`)}`;
          current.qualityMask = computeQualityMask(current.tags);
          current.searchIndex = buildSearchIndex(current);

          current.isCustom = true;
          channels.push(current);
          current = null;
        }
      }
    }
    pos = nl === -1 ? len : nl + 1;
  }

  return channels;
}

// Parse a single #EXTINF line into a partial channel object.
function parseExtInf(line) {
  const channel = {
    id: '',
    tvgId: '',
    name: 'Unknown Channel',
    logo: '',
    categories: [],
    country: '',
    url: '',
    isCustom: true,
  };

  let tvgName = '';
  let tvgId = '';

  // 1. Extract attributes
  EXTINF_ATTR_REGEX.lastIndex = 0;
  let match;
  while ((match = EXTINF_ATTR_REGEX.exec(line)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2];

    switch (key) {
      case 'tvg-id':
        tvgId = val;
        break;
      case 'tvg-name':
        tvgName = val;
        break;
      case 'tvg-logo':
        channel.logo = val;
        break;
      case 'tvg-country':
        channel.country = val.toUpperCase();
        break;
      case 'group-title':
        channel.categories = val.toLowerCase().split(/[;,|]/).map(c => c.trim()).filter(Boolean);
        break;
    }
  }

  channel.tvgId = tvgId.trim();

  // 2. Resolve Channel Name
  const commaIdx = line.lastIndexOf(',');
  const fallbackName = commaIdx !== -1 ? line.substring(commaIdx + 1).trim() : 'Unknown Channel';
  channel.name = tvgName || fallbackName;

  // 3. Resolve Country (Fallback to tvg-id suffix)
  if (!channel.country && tvgId) {
    const suffix = tvgId.split('@')[0].split('.').pop();
    if (suffix?.length === 2) {
      channel.country = suffix.toUpperCase();
    }
  }

  // 4. Resolve Quality from Tags and Name
  const tags = [];
  channel.name = channel.name.replace(BRACKET_TAG_REGEX, (_, tag) => {
    const cleanTag = tag.slice(1, -1).trim();
    if (cleanTag) tags.push(cleanTag);
    return ' ';
  }).trim();

  // 5. Extract common quality markers from raw name words (only if none found yet)
  if (!hasQualityTag(tags)) {
    const nameWords = channel.name.toUpperCase().split(NAME_WORD_SPLIT_REGEX);
    for (const kw of QUALITY_KEYWORDS) {
      if (nameWords.includes(kw)) {
        tags.push(kw);
        break;
      }
    }
  }

  channel.searchName = channel.name.toLowerCase();
  channel.tags = tags;

  return channel;
}

export { getPlaylists, addPlaylist, updatePlaylist, deletePlaylist, fetchAndParseM3U, parseM3U, loadPlaylistChannels, saveLocalPlaylistContent, deleteLocalPlaylistContent, saveParsedPlaylistCache, getParsedPlaylistCache, deleteParsedPlaylistCache, getCachedPlaylistIds, savePlayerHandoff, consumePlayerHandoff, clearPlayerHandoff };