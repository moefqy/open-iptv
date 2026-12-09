// playlist.js — Custom M3U playlist URL and local file management

const PLAYLIST_KEY = 'open-iptv-playlist-url';
const LOCAL_DB_NAME = 'open-iptv-local-playlists';
const LOCAL_STORE_NAME = 'files';
const NON_ASCII_REGEX = /[^\x00-\x7f]/;
const EXTINF_ATTR_REGEX = /([a-zA-Z0-9-]+)="([^"]*)"/g;
const BRACKET_TAG_REGEX = /\s*(\([^)]+\)|\[[^\]]+\])\s*/g;
const NAME_WORD_SPLIT_REGEX = /[\s\-_]+/;

// Open IndexedDB store for uploaded local M3U file contents
function openLocalPlaylistDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Local file storage is not supported in this browser'));
      return;
    }
    const req = indexedDB.open(LOCAL_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(LOCAL_STORE_NAME)) {
        req.result.createObjectStore(LOCAL_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open local storage'));
  });
}

// Save raw local M3U text into IndexedDB keyed by playlist ID
async function saveLocalPlaylistContent(id, text) {
  const db = await openLocalPlaylistDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOCAL_STORE_NAME, 'readwrite');
    tx.objectStore(LOCAL_STORE_NAME).put(text, id);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error('Failed to save local playlist')); };
  });
}

// Read raw local M3U text from IndexedDB for a playlist ID
async function getLocalPlaylistContent(id) {
  const db = await openLocalPlaylistDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOCAL_STORE_NAME, 'readonly');
    const req = tx.objectStore(LOCAL_STORE_NAME).get(id);
    req.onsuccess = () => { db.close(); resolve(typeof req.result === 'string' ? req.result : null); };
    req.onerror = () => { db.close(); reject(req.error || new Error('Failed to read local playlist')); };
  });
}

// Delete stored local M3U text from IndexedDB for a playlist ID
async function deleteLocalPlaylistContent(id) {
  try {
    const db = await openLocalPlaylistDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(LOCAL_STORE_NAME, 'readwrite');
      tx.objectStore(LOCAL_STORE_NAME).delete(id);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  } catch { /* ignore cleanup errors */ }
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

// Get saved playlists array from localStorage
function getPlaylists() {
  const raw = localStorage.getItem(PLAYLIST_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return ensurePlaylistSlugs(parsed);
    // Legacy support for single object
    if (parsed && parsed.url) {
      return ensurePlaylistSlugs([{ id: 'legacy-id', name: parsed.name || 'Unnamed Playlist', url: parsed.url }]);
    }
  } catch {
    // Legacy support for plain url string
    if (raw.startsWith('http')) {
      return ensurePlaylistSlugs([{ id: 'legacy-id', name: 'Unnamed Playlist', url: raw }]);
    }
  }
  return [];
}

// Save playlists array to localStorage
function savePlaylists(playlists) {
  localStorage.setItem(PLAYLIST_KEY, JSON.stringify(playlists));
}

// Add a new custom playlist (URL or local file) with a unique ID and slug
function addPlaylist(name, sourceOrUrl) {
  const playlists = getPlaylists();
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

// Update an existing playlist and record old slugs in slugHistory on rename
function updatePlaylist(id, name, sourceOrUrl) {
  const playlists = getPlaylists();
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

    if (existing.source === 'local' && meta.source !== 'local') {
      deleteLocalPlaylistContent(id);
    }

    playlists[index] = { ...existing, name: cleanName, slug, slugHistory, ...meta };
    savePlaylists(playlists);
  }
}

// Remove a saved playlist and clean up any local file content
function deletePlaylist(id) {
  let playlists = getPlaylists();
  playlists = playlists.filter(p => p.id !== id);
  savePlaylists(playlists);
  deleteLocalPlaylistContent(id);
}

// Load and parse channels for either a remote URL or local file playlist
async function loadPlaylistChannels(playlist) {
  if (!playlist) return [];
  if (playlist.source === 'local') {
    const text = await getLocalPlaylistContent(playlist.id);
    if (!text) throw new Error('Local playlist file is missing from browser storage');
    return parseM3U(text);
  }
  if (!playlist.url) return [];
  return fetchAndParseM3U(playlist.url);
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

export { getPlaylists, addPlaylist, updatePlaylist, deletePlaylist, fetchAndParseM3U, parseM3U, loadPlaylistChannels, saveLocalPlaylistContent, deleteLocalPlaylistContent };