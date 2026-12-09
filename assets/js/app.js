// app.js — Home page entry point
import { initTheme, toggleTheme } from './theme.js';
import { getCategories, getCountries, getQualities, filterChannels, paginate } from './channels.js';
import { getPlaylists, addPlaylist, updatePlaylist, deletePlaylist, fetchAndParseM3U, parseM3U, loadPlaylistChannels, saveLocalPlaylistContent, saveParsedPlaylistCache, getCachedPlaylistIds, savePlayerHandoff } from './playlist.js';
import { makeFavoriteKey, getFavorites, getFavoritesVersion, toggleFavorite, countPlaylistFavorites, removePlaylistFavorites } from './favorites.js';
import { renderChannelGrid, renderFilterUI, renderCountryFilter, renderSecondaryFilterModal, updateSecondaryFilterButton, updateSecondaryPlaylistOptionLabels, renderPagination, updateStatsBar, showSkeletons, showErrorState, showToast, escHtml } from './ui.js';
// App State
const state = {
  filterMode: 'all',
  country: 'all',
  category: 'all',
  quality: 'all',
  page: 1,
  perPage: 48,
  search: '',
  allChannels: [],
  customChannels: {},
  customPlaylistName: null,
  countries: [],
  categories: [],
  qualities: [],
  userCountry: null,
  secondaryFilterType: null,
  secondaryPlaylist: 'all',
  secondaryFilters: {
    country: [],
    category: [],
    quality: []
  },
};
// DOM References
const $ = id => document.getElementById(id);
const DOM = {
  grid: $('channel-grid'),
  filterModes: $('filter-modes'),
  filterSublist: $('filter-sublist'),
  pagination: $('pagination'),
  statsText: $('stats-text'),
  secBtn: $('secondary-filter-btn'),
  secDialog: $('secondary-filter-dialog'),
  secClose: $('secondary-filter-close'),
  secClearBtn: $('secondary-filter-clear-btn'),
  secApplyBtn: $('secondary-filter-apply-btn'),
  searchModalBtn: $('search-modal-btn'),
  searchDialog: $('search-dialog'),
  searchClose: $('search-close'),
  searchInput: $('search-input'),
  searchClear: $('search-clear'),
  searchExecute: $('search-execute-btn'),
  themeToggle: $('theme-toggle'),
  companionBtn: $('companion-modal-btn'),
  companionDialog: $('companion-dialog'),
  companionClose: $('companion-close'),
  addPlaylistBtn: $('add-playlist-btn'),
  playlistDialog: $('playlist-dialog'),
  playlistClose: $('playlist-close'),
  playlistName: $('playlist-name-input'),
  playlistInput: $('playlist-url-input'),
  playlistSourceUrlTab: $('playlist-source-url-tab'),
  playlistSourceFileTab: $('playlist-source-file-tab'),
  playlistUrlGroup: $('playlist-url-group'),
  playlistFileGroup: $('playlist-file-group'),
  playlistFileInput: $('playlist-file-input'),
  playlistFileDropzone: $('playlist-file-dropzone'),
  playlistFileLabel: $('playlist-file-label'),
  playlistFileMeta: $('playlist-file-meta'),
  playlistSave: $('playlist-save-btn'),
  playlistCancel: $('playlist-cancel-btn'),
  playlistListView: $('playlist-list-view'),
  playlistListContainer: $('playlist-list-container'),
  playlistFormView: $('playlist-form-view'),
  addNewPlaylistBtn: $('add-new-playlist-btn'),
  playlistIdInput: $('playlist-id-input'),
};
let playlistSourceMode = 'url';
let selectedLocalFile = null;
let dataVersion = 0;
let loadSeq = 0;
let progressiveRenderRaf = 0;
let loadingPlaylistIds = new Set();
let modeDataCache = null;
let filteredCache = null;
let renderedPageItems = [];
let secModalSnapshot = '';
// Read cached user country synchronously from sessionStorage
function readCachedUserCountry() {
  try {
    return sessionStorage.getItem('open-iptv-user-country') || null;
  } catch {
    return null;
  }
}
// Fetch user country from sessionStorage or GeoJS without blocking startup
async function fetchUserCountry() {
  const uc = readCachedUserCountry();
  if (uc) return uc;
  try {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), 2500);
    const res = await fetch('https://get.geojs.io/v1/ip/country.json', { signal: controller.signal });
    clearTimeout(id);
    if (!res.ok) throw new Error('API Error');
    const data = await res.json();
    if (data && data.country) {
      sessionStorage.setItem('open-iptv-user-country', data.country);
      return data.country;
    }
  } catch (e) {
    console.warn('Could not fetch user country:', e.message);
  }
  return null;
}
// Initialize theme, cached location, UI bindings, and progressive playlist loading
async function init() {
  // 1. Apply theme immediately
  initTheme();
  // 2. Purge any old-version cache keys
  ['open-iptv-channels-cache', 'open-iptv-channels-v2', 'open-iptv-channel-store'].forEach(k => {
    localStorage.removeItem(k);
  });
  // 3. Read cached country synchronously before first render
  state.userCountry = readCachedUserCountry();
  // 4. Show skeletons only when at least one playlist is saved
  const savedPlaylists = getPlaylists();
  if (savedPlaylists.length > 0) {
    showSkeletons(DOM.grid, 24);
  }
  // 5. Restore saved search/category from sessionStorage
  restoreSession();
  // 6. Wire up all event listeners
  bindEvents();
  // 7. Update playlist modal state
  refreshPlaylistModal();
  // 8. Fetch user location in background and update only country chips when resolved
  if (!state.userCountry) {
    fetchUserCountry().then(country => {
      if (!country || country === state.userCountry) return;
      state.userCountry = country;
      if (state.allChannels.length > 0) {
        state.countries = getCountries(state.userCountry, state.allChannels);
        modeDataCache = null;
        if (!shouldWaitForActiveLoad()) {
          const modeData = getModeData();
          renderCountryFilter(DOM.filterSublist, modeData.countries, state, handleFilterSelect, { forceRebuild: true });
        }
      }
    });
  }
  // 9. Load channels progressively
  await loadAndRender();
}
// Stamp current playlist metadata onto parsed channel objects
function stampPlaylistMetadata(channels, playlist) {
  const name = playlist.name || 'Unnamed Playlist';
  const slug = playlist.slug || playlist.id;
  for (let i = 0; i < channels.length; i++) {
    channels[i].playlistId = playlist.id;
    channels[i].playlistSlug = slug;
    channels[i].playlistName = name;
  }
}
// Compare two channel lists to avoid redundant re-renders after background refresh
function areChannelListsEqual(prev, next) {
  if (prev === next) return true;
  if (!prev || !next || prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (a.id !== b.id || a.name !== b.name || a.url !== b.url || a.logo !== b.logo || a.country !== b.country || a.qualityMask !== b.qualityMask) {
      return false;
    }
    if (a.categories.length !== b.categories.length) return false;
    for (let j = 0; j < a.categories.length; j++) {
      if (a.categories[j] !== b.categories[j]) return false;
    }
  }
  return true;
}
// Rebuild aggregated channels in playlist order and invalidate derived caches
function rebuildAggregatedState() {
  const chunks = [];
  for (const p of getPlaylists()) {
    const chs = state.customChannels[p.id];
    if (chs && chs.length > 0) chunks.push(chs);
  }
  state.allChannels = chunks.length === 1 ? chunks[0] : chunks.flat();
  state.countries = getCountries(state.userCountry, state.allChannels);
  state.categories = getCategories(state.allChannels);
  state.qualities = getQualities(state.allChannels);
  dataVersion++;
  modeDataCache = null;
  filteredCache = null;
}
// Keep skeletons visible while the currently selected view has no settled channels yet
function shouldWaitForActiveLoad() {
  if (loadingPlaylistIds.size === 0) return false;
  if (state.filterMode.startsWith('playlist-')) {
    return loadingPlaylistIds.has(state.filterMode);
  }
  return state.allChannels.length === 0;
}
// Coalesce rapid progressive playlist settlements into one render frame
function scheduleProgressiveRender() {
  if (progressiveRenderRaf) return;
  progressiveRenderRaf = requestAnimationFrame(() => {
    progressiveRenderRaf = 0;
    if (shouldWaitForActiveLoad()) return;
    render();
  });
}
// Reset active filters and pagination
function resetFilters() {
  state.country = 'all';
  state.category = 'all';
  state.quality = 'all';
  state.secondaryPlaylist = 'all';
  state.secondaryFilters = { country: [], category: [], quality: [] };
  state.page = 1;
}
// Validate http/https URL format
function isValidHttpUrl(str) {
  try {
    const parsed = new URL(str);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
// Format a byte size into a compact readable string
function formatFileSize(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
// Switch between URL and Local File input tabs in the playlist form
function setPlaylistSourceMode(mode) {
  playlistSourceMode = mode === 'local' ? 'local' : 'url';
  const isLocal = playlistSourceMode === 'local';
  if (DOM.playlistSourceUrlTab) {
    DOM.playlistSourceUrlTab.classList.toggle('active', !isLocal);
    DOM.playlistSourceUrlTab.setAttribute('aria-selected', String(!isLocal));
  }
  if (DOM.playlistSourceFileTab) {
    DOM.playlistSourceFileTab.classList.toggle('active', isLocal);
    DOM.playlistSourceFileTab.setAttribute('aria-selected', String(isLocal));
  }
  if (DOM.playlistUrlGroup) DOM.playlistUrlGroup.hidden = isLocal;
  if (DOM.playlistFileGroup) DOM.playlistFileGroup.hidden = !isLocal;
}
// Update the local file dropzone text and state
function updateLocalFileDropzone(fileName = '', fileSize = 0) {
  if (!DOM.playlistFileDropzone || !DOM.playlistFileLabel || !DOM.playlistFileMeta) return;
  if (fileName) {
    DOM.playlistFileDropzone.classList.add('has-file');
    DOM.playlistFileLabel.textContent = fileName;
    DOM.playlistFileMeta.textContent = fileSize > 0
      ? `${formatFileSize(fileSize)} · Click or drop to replace`
      : 'Click or drop a file to replace';
  } else {
    DOM.playlistFileDropzone.classList.remove('has-file');
    DOM.playlistFileLabel.textContent = 'Choose .m3u / .m3u8 file';
    DOM.playlistFileMeta.textContent = 'or drag and drop here';
  }
}
// Validate and stage a picked or dropped local M3U file
function handleSelectedLocalFile(file) {
  if (!file) return;
  if (file.size > 25 * 1024 * 1024) {
    showToast('File is too large (max 25 MB)', 'error');
    return;
  }
  selectedLocalFile = file;
  updateLocalFileDropzone(file.name, file.size);
  if (DOM.playlistName && !DOM.playlistName.value.trim()) {
    DOM.playlistName.value = file.name.replace(/\.(m3u8?|txt)$/i, '').slice(0, 30);
  }
}
// Load all saved playlists progressively without head-of-line blocking
async function loadAndRender(forceReload = false) {
  try {
    if (state.allChannels.length > 0 && !forceReload) {
      render();
      return;
    }
    const seq = ++loadSeq;
    const playlists = getPlaylists();
    state.customChannels = {};
    loadingPlaylistIds = new Set(playlists.map(p => p.id));

    if (playlists.length === 0) {
      rebuildAggregatedState();
      render();
      return;
    }

    const cachedIds = forceReload ? new Set() : await getCachedPlaylistIds();
    if (seq !== loadSeq) return;

    const prioritized = playlists
      .map((playlist, idx) => ({
        playlist,
        idx,
        priority: playlist.id === state.filterMode
          ? 0
          : (playlist.source === 'local' || cachedIds.has(playlist.id)) ? 1 : 2,
      }))
      .sort((a, b) => a.priority - b.priority || a.idx - b.idx)
      .map(entry => entry.playlist);

    const tasks = prioritized.map(p => {
      let loadedChannels = false;
      return loadPlaylistChannels(p, {
        forceRefresh: forceReload,
        onRevalidate: freshChannels => {
          if (seq !== loadSeq) return;
          const latest = getPlaylists().find(pl => pl.id === p.id);
          if (!latest || latest.source === 'local' || latest.url !== p.url) return;
          stampPlaylistMetadata(freshChannels, latest);
          if (areChannelListsEqual(state.customChannels[p.id], freshChannels)) return;
          state.customChannels[p.id] = freshChannels;
          rebuildAggregatedState();
          scheduleProgressiveRender();
        },
      }).then(chs => {
        if (seq !== loadSeq) return;
        const latest = getPlaylists().find(pl => pl.id === p.id);
        if (!latest) return;
        stampPlaylistMetadata(chs, latest);
        state.customChannels[p.id] = chs;
        loadedChannels = chs.length > 0;
      }).catch(e => {
        if (seq !== loadSeq) return;
        console.warn(`Failed to load ${p.name}: ${e.message}`);
        if (!state.customChannels[p.id]) state.customChannels[p.id] = [];
      }).finally(() => {
        if (seq !== loadSeq) return;
        loadingPlaylistIds.delete(p.id);
        if (loadedChannels) {
          rebuildAggregatedState();
          scheduleProgressiveRender();
        } else if (state.filterMode === p.id || (loadingPlaylistIds.size === 0 && state.allChannels.length === 0)) {
          scheduleProgressiveRender();
        }
      });
    });

    await Promise.allSettled(tasks);
  } catch (err) {
    showErrorState(DOM.grid, err.message || 'Unknown error. Check your network connection.');
  }
}
// Build per-playlist category and quality scopes only when multiple playlists exist
function buildPlaylistScopes(getChannelsForPlaylist) {
  const playlists = getPlaylists();
  if (playlists.length < 2) return [];
  const scopes = [];
  for (const p of playlists) {
    const chs = getChannelsForPlaylist(p.id);
    if (chs.length > 0) {
      scopes.push({
        id: p.id,
        name: p.name || 'Unnamed Playlist',
        categories: getCategories(chs),
        qualities: getQualities(chs),
        count: chs.length,
      });
    }
  }
  return scopes;
}
// Return memoized channel source and aggregations for the active filter mode
function getModeData() {
  const isFavoritesMode = state.filterMode === 'favorites';
  const key = `${dataVersion}|${state.filterMode}|${isFavoritesMode ? getFavoritesVersion() : 0}|${state.userCountry || ''}`;
  if (modeDataCache && modeDataCache.key === key) return modeDataCache;

  const favSet = getFavorites();
  let sourceChannels;
  let countries;
  let categories;
  let qualities;
  let hasAnyFavorites = false;
  let customPlaylistName = null;

  if (isFavoritesMode) {
    sourceChannels = state.allChannels.filter(ch => ch.playlistId && favSet.has(makeFavoriteKey(ch.playlistId, ch.id)));
    hasAnyFavorites = sourceChannels.length > 0;
    countries = getCountries(state.userCountry, sourceChannels);
    categories = getCategories(sourceChannels);
    qualities = getQualities(sourceChannels);
  } else if (state.filterMode.startsWith('playlist-')) {
    sourceChannels = state.customChannels[state.filterMode] || [];
    countries = getCountries(state.userCountry, sourceChannels);
    categories = getCategories(sourceChannels);
    qualities = getQualities(sourceChannels);
    const p = getPlaylists().find(pl => pl.id === state.filterMode);
    customPlaylistName = p ? p.name : 'Unnamed Playlist';
  } else {
    sourceChannels = state.allChannels;
    countries = state.countries;
    categories = state.categories;
    qualities = state.qualities;
  }

  modeDataCache = {
    key,
    isFavoritesMode,
    sourceChannels,
    countries,
    categories,
    qualities,
    hasAnyFavorites,
    customPlaylistName,
    playlistScopes: null,
  };
  filteredCache = null;
  return modeDataCache;
}
// Lazily compute per-playlist filter scopes only when multiple playlists exist
function getModePlaylistScopes(modeData) {
  if (modeData.playlistScopes !== null) return modeData.playlistScopes;
  const playlists = getPlaylists();
  if (playlists.length < 2 || state.filterMode.startsWith('playlist-')) {
    modeData.playlistScopes = [];
    return modeData.playlistScopes;
  }
  if (modeData.isFavoritesMode) {
    const byPlaylist = new Map();
    for (let i = 0; i < modeData.sourceChannels.length; i++) {
      const ch = modeData.sourceChannels[i];
      let list = byPlaylist.get(ch.playlistId);
      if (!list) {
        list = [];
        byPlaylist.set(ch.playlistId, list);
      }
      list.push(ch);
    }
    modeData.playlistScopes = buildPlaylistScopes(id => byPlaylist.get(id) || []);
  } else {
    modeData.playlistScopes = buildPlaylistScopes(id => state.customChannels[id] || []);
  }
  return modeData.playlistScopes;
}
// Return memoized filtered channel list for the active mode and filter state
function getFilteredChannels(modeData) {
  const cntFilter = state.secondaryFilters.country.length > 0 ? state.secondaryFilters.country : state.country;
  const catFilter = state.secondaryFilters.category.length > 0 ? state.secondaryFilters.category : state.category;
  const qualFilter = state.secondaryFilters.quality.length > 0 ? state.secondaryFilters.quality : state.quality;
  const filterKey = `${modeData.key}|${JSON.stringify(cntFilter)}|${JSON.stringify(catFilter)}|${JSON.stringify(qualFilter)}|${state.search}`;
  if (filteredCache && filteredCache.key === filterKey) return filteredCache.items;
  const items = filterChannels({
    channelsList: modeData.sourceChannels,
    category: catFilter,
    country: cntFilter,
    quality: qualFilter,
    search: state.search,
  });
  filteredCache = { key: filterKey, items };
  return items;
}
// Serialize active secondary filters to detect whether modal changes require a grid render
function getSecondaryFilterSignature() {
  return JSON.stringify(state.secondaryFilters);
}
// Populate or refresh the secondary filter modal contents without rebuilding channel cards
function openOrRefreshSecondaryModal() {
  const modeData = getModeData();
  const playlistScopes = getModePlaylistScopes(modeData);
  if (state.secondaryPlaylist !== 'all' && !playlistScopes.some(s => s.id === state.secondaryPlaylist)) {
    state.secondaryPlaylist = 'all';
  }
  renderSecondaryFilterModal(modeData.categories, modeData.qualities, state, handleFilterSelect, playlistScopes);
}
// Handle country chip and secondary filter dialog selections with targeted updates
function handleFilterSelect(type, val, chipEl = null) {
  if (type === 'country') {
    if (val === 'all') {
      state.country = 'all';
    } else {
      let current = Array.isArray(state.country) ? state.country : [];
      if (current.includes(val)) current = current.filter(x => x !== val);
      else current.push(val);
      state.country = current.length > 0 ? current : 'all';
    }
    state.category = 'all';
    state.quality = 'all';
    state.secondaryFilters = { country: [], category: [], quality: [] };
    state.page = 1;
    saveSession();
    render({ filters: true, secondaryModal: false });
    DOM.grid.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (type === 'toggle_secondary') {
    const secType = state.secondaryFilterType || 'category';
    const list = state.secondaryFilters[secType];
    const idx = list.indexOf(val);
    let isNowActive;
    if (idx !== -1) {
      list.splice(idx, 1);
      isNowActive = false;
    } else {
      list.push(val);
      isNowActive = true;
    }
    saveSession();
    if (chipEl) chipEl.classList.toggle('active', isNowActive);
    updateSecondaryFilterButton(state);
    updateSecondaryPlaylistOptionLabels(state, getModePlaylistScopes(getModeData()));
    return;
  }
  if (type === 'change_secondary_type') {
    state.secondaryFilterType = val;
    saveSession();
    openOrRefreshSecondaryModal();
    return;
  }
  if (type === 'change_secondary_playlist') {
    state.secondaryPlaylist = val;
    saveSession();
    openOrRefreshSecondaryModal();
  }
}
// Render current state with targeted DOM updates for filters, grid, pagination, and stats
function render(options = {}) {
  const { filters = true, secondaryModal = Boolean(DOM.secDialog?.open), resetCountryScroll = false } = options;
  const modeData = getModeData();
  state.customPlaylistName = modeData.customPlaylistName;
  const favSet = getFavorites();
  const playlists = getPlaylists();
  const hasPlaylists = playlists.length > 0;
  if (playlists.length < 2) state.secondaryPlaylist = 'all';

  const filtered = getFilteredChannels(modeData);
  const { items, totalPages, currentPage, total } = paginate(filtered, state.page, state.perPage);
  renderedPageItems = items;

  if (filters) {
    const playlistScopes = secondaryModal ? getModePlaylistScopes(modeData) : [];
    if (secondaryModal && state.secondaryPlaylist !== 'all' && !playlistScopes.some(s => s.id === state.secondaryPlaylist)) {
      state.secondaryPlaylist = 'all';
    }
    renderFilterUI(
      DOM.filterModes,
      DOM.filterSublist,
      modeData.countries,
      modeData.categories,
      modeData.qualities,
      state,
      handleFilterSelect,
      playlistScopes,
      { renderSecondaryModal: secondaryModal, resetScroll: resetCountryScroll }
    );
  } else if (secondaryModal) {
    openOrRefreshSecondaryModal();
  }

  renderChannelGrid(DOM.grid, items, state.customPlaylistName, hasPlaylists, {
    favorites: favSet,
    showPlaylistLabel: modeData.isFavoritesMode,
    isFavoritesMode: modeData.isFavoritesMode,
    hasAnyFavorites: modeData.hasAnyFavorites,
    onToggleFavorite: handleToggleFavorite,
  });

  const tutorialBtn = document.getElementById('tutorial-add-btn');
  if (tutorialBtn) {
    tutorialBtn.onclick = () => {
      refreshPlaylistModal();
      DOM.playlistDialog?.showModal();
    };
  }

  renderPagination(DOM.pagination, totalPages, currentPage, p => {
    state.page = p;
    saveSession();
    render({ filters: false, secondaryModal: false });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  const filtersBarWrap = document.querySelector('.filters-bar-wrap');
  if (DOM.statsText) {
    if (!hasPlaylists) {
      DOM.statsText.parentElement.style.display = 'none';
      DOM.pagination.style.display = 'none';
      if (filtersBarWrap) filtersBarWrap.style.display = 'none';
    } else {
      DOM.statsText.parentElement.style.display = 'flex';
      DOM.pagination.style.display = '';
      if (filtersBarWrap) filtersBarWrap.style.display = '';
      const playlistNames = Object.fromEntries(playlists.map(p => [p.id, p.name || 'Unnamed Playlist']));
      updateStatsBar(DOM.statsText, {
        total,
        page: currentPage,
        perPage: state.perPage,
        country: state.country,
        secondaryFilters: state.secondaryFilters,
        playlistNames,
        search: state.search,
        onClearSearch: () => {
          if (DOM.searchInput) DOM.searchInput.value = '';
          if (DOM.searchClear) DOM.searchClear.style.display = 'none';
          state.search = '';
          state.page = 1;
          saveSession();
          render({ filters: false, secondaryModal: false });
        },
        onClearCountry: val => {
          if (val && Array.isArray(state.country)) {
            state.country = state.country.filter(x => x !== val);
            if (state.country.length === 0) state.country = 'all';
          } else {
            state.country = 'all';
          }
          state.page = 1;
          saveSession();
          render({ filters: true, secondaryModal: false });
        },
        onClearSecondary: val => {
          state.secondaryFilters.country = state.secondaryFilters.country.filter(x => x !== val);
          state.secondaryFilters.category = state.secondaryFilters.category.filter(x => x !== val);
          state.secondaryFilters.quality = state.secondaryFilters.quality.filter(x => x !== val);
          state.page = 1;
          saveSession();
          updateSecondaryFilterButton(state);
          render({ filters: false, secondaryModal: false });
        }
      });
    }
  }
}
// Toggle favorite state for a channel card without navigating
function handleToggleFavorite(ch, btn) {
  if (!ch.playlistId) return;
  const { active } = toggleFavorite(ch.playlistId, ch.id);
  showToast(active ? 'Added to favorites' : 'Removed from favorites');

  if (state.filterMode === 'favorites') {
    render();
    return;
  }

  btn.classList.toggle('active', active);
  btn.setAttribute('aria-pressed', String(active));
  const label = active ? 'Remove from favorites' : 'Add to favorites';
  btn.setAttribute('aria-label', label);
  btn.title = label;
  const icon = btn.querySelector('i');
  if (icon) icon.className = `${active ? 'fa-solid' : 'fa-regular'} fa-heart`;
}
// Bind all interactive DOM events on the home page
function bindEvents() {
  // Channel card click handoff to sessionStorage for instant player startup
  DOM.grid?.addEventListener('click', e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    if (e.target.closest('.channel-card__fav-btn')) return;
    const card = e.target.closest('.channel-card');
    if (!card) return;
    const channelId = card.dataset.channelId;
    const playlistId = card.dataset.playlistId;
    if (!channelId) return;
    const ch = renderedPageItems.find(item => item.id === channelId && (!playlistId || item.playlistId === playlistId));
    if (!ch) return;
    const resolvedPlaylistId = ch.playlistId || playlistId;
    const playlist = resolvedPlaylistId ? getPlaylists().find(p => p.id === resolvedPlaylistId) : null;
    if (playlist) savePlayerHandoff(playlist, ch);
  });
  // Filter modes
  DOM.filterModes.addEventListener('click', e => {
    const btn = e.target.closest('.filter-mode-btn');
    if (!btn) return;
    const newMode = btn.getAttribute('data-mode');

    if (newMode !== state.filterMode) {
      state.filterMode = newMode;
      resetFilters();
      saveSession();
      if (shouldWaitForActiveLoad()) {
        DOM.filterModes.querySelectorAll('.filter-mode-btn').forEach(b => {
          b.classList.toggle('active', b.getAttribute('data-mode') === state.filterMode);
        });
        showSkeletons(DOM.grid, 24);
      } else {
        render({ filters: true, secondaryModal: false, resetCountryScroll: true });
      }
    }
  });
  // Secondary Filter Modal Events
  if (DOM.secBtn && DOM.secDialog) {
    DOM.secBtn.addEventListener('click', () => {
      secModalSnapshot = getSecondaryFilterSignature();
      openOrRefreshSecondaryModal();
      DOM.secDialog.showModal();
    });
    DOM.secClose?.addEventListener('click', () => {
      DOM.secDialog.close();
    });
    DOM.secClearBtn?.addEventListener('click', () => {
      state.secondaryFilters = { country: [], category: [], quality: [] };
      saveSession();
      const secGrid = document.getElementById('secondary-filter-grid');
      secGrid?.querySelectorAll('.filter-chip.active').forEach(chip => chip.classList.remove('active'));
      updateSecondaryFilterButton(state);
      updateSecondaryPlaylistOptionLabels(state, getModePlaylistScopes(getModeData()));
    });
    DOM.secApplyBtn?.addEventListener('click', () => {
      DOM.secDialog.close();
    });
    DOM.secDialog.addEventListener('click', e => {
      if (e.target === DOM.secDialog) {
        DOM.secDialog.close();
      }
    });
    DOM.secDialog.addEventListener('close', () => {
      const nextSignature = getSecondaryFilterSignature();
      if (nextSignature === secModalSnapshot) return;
      secModalSnapshot = nextSignature;
      state.page = 1;
      saveSession();
      updateSecondaryFilterButton(state);
      render({ filters: false, secondaryModal: false });
    });
  }
  // Sync favorites UI if restored from browser back-forward cache or updated in another tab
  window.addEventListener('pageshow', e => {
    if (e.persisted && state.allChannels.length > 0) {
      render({ filters: state.filterMode === 'favorites', secondaryModal: false });
    }
  });
  window.addEventListener('storage', e => {
    if ((e.key === 'open-iptv-favorites' || e.key === null) && state.allChannels.length > 0) {
      render({ filters: state.filterMode === 'favorites', secondaryModal: false });
    }
  });
  // Theme toggle
  DOM.themeToggle?.addEventListener('click', () => {
    const next = toggleTheme();
    showToast(next === 'dark' ? 'Dark mode enabled' : 'Light mode enabled');
  });
  // Companion
  if (DOM.companionBtn && DOM.companionDialog) {
    DOM.companionBtn.addEventListener('click', () => DOM.companionDialog.showModal());
    DOM.companionClose.addEventListener('click', () => DOM.companionDialog.close());
    DOM.companionDialog.addEventListener('click', (e) => {
      if (e.target === DOM.companionDialog) DOM.companionDialog.close();
    });
  }
  // Search Modal
  if (DOM.searchModalBtn && DOM.searchDialog) {
    DOM.searchModalBtn.addEventListener('click', () => {
      DOM.searchDialog.showModal();
      setTimeout(() => DOM.searchInput?.focus(), 50);
    });
    DOM.searchClose?.addEventListener('click', () => {
      DOM.searchDialog.close();
    });
    DOM.searchDialog.addEventListener('click', (e) => {
      if (e.target === DOM.searchDialog) {
        DOM.searchDialog.close();
      }
    });
    DOM.searchExecute?.addEventListener('click', () => {
      DOM.searchDialog.close();
    });
    DOM.searchInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        DOM.searchDialog.close();
      }
    });
  }
  // Search input (debounced)
  let searchTimer;
  DOM.searchInput?.addEventListener('input', (e) => {
    const val = e.target.value;
    if (DOM.searchClear) DOM.searchClear.style.display = val.length > 0 ? 'block' : 'none';
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = val;
      state.page = 1;
      saveSession();
      render({ filters: false, secondaryModal: false });
    }, 250);
  });
  // Search clear button
  DOM.searchClear?.addEventListener('click', () => {
    if (DOM.searchInput) {
      DOM.searchInput.value = '';
      DOM.searchClear.style.display = 'none';
      DOM.searchInput.focus();
    }
    state.search = '';
    state.page = 1;
    saveSession();
    render({ filters: false, secondaryModal: false });
  });
  // Add Playlist button
  DOM.addPlaylistBtn?.addEventListener('click', () => {
    refreshPlaylistModal();
    DOM.playlistDialog?.showModal();
  });
  // Playlist modal close
  DOM.playlistClose?.addEventListener('click', () => DOM.playlistDialog?.close());
  DOM.playlistCancel?.addEventListener('click', () => DOM.playlistDialog?.close());
  // Close dialog on backdrop click
  DOM.playlistDialog?.addEventListener('click', (e) => {
    if (e.target === DOM.playlistDialog) DOM.playlistDialog.close();
  });
  // Source tabs & local file picker
  DOM.playlistSourceUrlTab?.addEventListener('click', () => setPlaylistSourceMode('url'));
  DOM.playlistSourceFileTab?.addEventListener('click', () => setPlaylistSourceMode('local'));
  DOM.playlistFileDropzone?.addEventListener('click', () => DOM.playlistFileInput?.click());
  DOM.playlistFileInput?.addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (file) handleSelectedLocalFile(file);
  });
  if (DOM.playlistFileDropzone) {
    ['dragenter', 'dragover'].forEach(evt => {
      DOM.playlistFileDropzone.addEventListener(evt, e => {
        e.preventDefault();
        DOM.playlistFileDropzone.classList.add('drag-over');
      });
    });
    ['dragleave', 'drop'].forEach(evt => {
      DOM.playlistFileDropzone.addEventListener(evt, e => {
        e.preventDefault();
        DOM.playlistFileDropzone.classList.remove('drag-over');
      });
    });
    DOM.playlistFileDropzone.addEventListener('drop', e => {
      const file = e.dataTransfer?.files?.[0];
      if (file) handleSelectedLocalFile(file);
    });
  }
  // Save playlist
  DOM.playlistSave.addEventListener('click', async () => {
    const name = DOM.playlistName ? DOM.playlistName.value.trim() : '';
    const id = DOM.playlistIdInput.value;
    const existing = id ? getPlaylists().find(p => p.id === id) : null;
    const isLocalMode = playlistSourceMode === 'local';
    const url = DOM.playlistInput.value.trim();

    if (isLocalMode) {
      const isLocalRenameOnly = Boolean(existing && existing.source === 'local' && !selectedLocalFile && state.customChannels[id]?.length > 0);
      if (!selectedLocalFile && !isLocalRenameOnly) {
        showToast('Please select a local .m3u or .m3u8 file', 'error');
        return;
      }
      DOM.playlistSave.disabled = true;
      DOM.playlistSave.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Loading...';
      let createdNewId = null;
      try {
        let parsedChannels;
        let rawText = null;
        if (isLocalRenameOnly) {
          parsedChannels = state.customChannels[id];
        } else {
          rawText = await selectedLocalFile.text();
          parsedChannels = parseM3U(rawText);
          if (parsedChannels.length === 0) {
            showToast('No valid channels found in this M3U file', 'error');
            return;
          }
        }

        const localMeta = {
          source: 'local',
          fileName: selectedLocalFile?.name || existing?.fileName || 'playlist.m3u',
          fileSize: selectedLocalFile?.size ?? existing?.fileSize ?? 0,
        };
        let targetId;
        if (id) {
          let cached = false;
          if (rawText !== null) {
            await saveLocalPlaylistContent(id, rawText);
            cached = await saveParsedPlaylistCache(id, parsedChannels, { source: 'local' });
          }
          updatePlaylist(id, name, localMeta, { keepParsedCache: cached });
          targetId = id;
        } else {
          targetId = addPlaylist(name, localMeta);
          createdNewId = targetId;
          await saveLocalPlaylistContent(targetId, rawText);
          await saveParsedPlaylistCache(targetId, parsedChannels, { source: 'local' });
          createdNewId = null;
        }

        const savedPlaylist = getPlaylists().find(p => p.id === targetId);
        if (savedPlaylist) stampPlaylistMetadata(parsedChannels, savedPlaylist);
        loadingPlaylistIds.delete(targetId);
        state.customChannels[targetId] = parsedChannels;
        state.filterMode = targetId;
        selectedLocalFile = null;
        if (DOM.playlistFileInput) DOM.playlistFileInput.value = '';
        resetFilters();
        rebuildAggregatedState();
        saveSession();

        DOM.playlistDialog?.close();
        refreshPlaylistModal();
        render({ filters: true, secondaryModal: false, resetCountryScroll: true });
        showToast(isLocalRenameOnly ? 'Playlist renamed' : `Local playlist saved (${parsedChannels.length} channels)`, 'success');
      } catch (e) {
        if (createdNewId) deletePlaylist(createdNewId);
        showToast('Failed to load local file: ' + (e.message || 'Unknown error'), 'error');
      } finally {
        DOM.playlistSave.disabled = false;
        DOM.playlistSave.innerHTML = '<i class="fa-solid fa-cloud-arrow-down"></i> Save Playlist';
      }
      return;
    }

    if (!url) {
      showToast('Please enter a playlist URL', 'error');
      return;
    }
    if (!isValidHttpUrl(url)) {
      showToast('Please enter a valid http:// or https:// URL', 'error');
      return;
    }

    const isRenameOnly = Boolean(existing && existing.source !== 'local' && existing.url === url && state.customChannels[id]?.length > 0);

    DOM.playlistSave.disabled = true;
    DOM.playlistSave.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Loading...';
    try {
      let parsedChannels;
      if (isRenameOnly) {
        parsedChannels = state.customChannels[id];
      } else {
        parsedChannels = await fetchAndParseM3U(url);
        if (parsedChannels.length === 0) {
          showToast('No valid channels found in this playlist URL', 'error');
          return;
        }
      }

      let targetId;
      if (id) {
        updatePlaylist(id, name, url, { keepParsedCache: !isRenameOnly });
        targetId = id;
      } else {
        targetId = addPlaylist(name, url);
      }
      if (!isRenameOnly) {
        await saveParsedPlaylistCache(targetId, parsedChannels, { source: 'url', url });
      }

      const savedPlaylist = getPlaylists().find(p => p.id === targetId);
      if (savedPlaylist) stampPlaylistMetadata(parsedChannels, savedPlaylist);
      loadingPlaylistIds.delete(targetId);
      state.customChannels[targetId] = parsedChannels;
      state.filterMode = targetId;
      resetFilters();
      rebuildAggregatedState();
      saveSession();

      DOM.playlistDialog?.close();
      refreshPlaylistModal();
      render({ filters: true, secondaryModal: false, resetCountryScroll: true });
      showToast(isRenameOnly ? 'Playlist renamed' : `Playlist saved (${parsedChannels.length} channels)`, 'success');
    } catch (e) {
      const msg = e instanceof TypeError ? 'Could not fetch playlist (network or CORS error)' : (e.message || 'Unknown error');
      showToast('Failed to load playlist: ' + msg, 'error');
    } finally {
      DOM.playlistSave.disabled = false;
      DOM.playlistSave.innerHTML = '<i class="fa-solid fa-cloud-arrow-down"></i> Save Playlist';
    }
  });
  // Switch to Form View
  DOM.addNewPlaylistBtn?.addEventListener('click', () => {
    DOM.playlistListView.style.display = 'none';
    DOM.playlistFormView.style.display = 'block';
    DOM.playlistIdInput.value = '';
    DOM.playlistName.value = '';
    DOM.playlistInput.value = '';
    selectedLocalFile = null;
    if (DOM.playlistFileInput) DOM.playlistFileInput.value = '';
    updateLocalFileDropzone();
    setPlaylistSourceMode('url');
  });
  // List View actions (Edit / Delete)
  DOM.playlistListContainer?.addEventListener('click', async (e) => {
    const btn = e.target.closest('.playlist-action-btn');
    if (!btn) return;

    const id = btn.dataset.id;
    const playlists = getPlaylists();
    const playlist = playlists.find(p => p.id === id);

    if (btn.classList.contains('edit')) {
      if (!playlist) return;
      DOM.playlistListView.style.display = 'none';
      DOM.playlistFormView.style.display = 'block';
      DOM.playlistIdInput.value = playlist.id;
      DOM.playlistName.value = playlist.name;
      DOM.playlistInput.value = playlist.url || '';
      selectedLocalFile = null;
      if (DOM.playlistFileInput) DOM.playlistFileInput.value = '';
      if (playlist.source === 'local') {
        updateLocalFileDropzone(playlist.fileName || 'playlist.m3u', playlist.fileSize || 0);
        setPlaylistSourceMode('local');
      } else {
        updateLocalFileDropzone();
        setPlaylistSourceMode('url');
      }
    } else if (btn.classList.contains('delete')) {
      const favCount = countPlaylistFavorites(id);
      if (favCount > 0) {
        const pName = playlist?.name || 'Unnamed Playlist';
        const favWord = favCount === 1 ? 'favorite channel' : 'favorite channels';
        if (!window.confirm(`"${pName}" has ${favCount} ${favWord}. Delete this playlist anyway?`)) return;
      }
      loadingPlaylistIds.delete(id);
      deletePlaylist(id);
      removePlaylistFavorites(id);
      delete state.customChannels[id];
      const prefix = `${id}::`;
      state.secondaryFilters.category = state.secondaryFilters.category.filter(t => !t.startsWith(prefix));
      state.secondaryFilters.quality = state.secondaryFilters.quality.filter(t => !t.startsWith(prefix));
      if (state.secondaryPlaylist === id) state.secondaryPlaylist = 'all';
      if (state.filterMode === id) {
        state.filterMode = 'all';
        resetFilters();
      }
      rebuildAggregatedState();
      saveSession();
      render();
      showToast('Custom playlist removed');
      refreshPlaylistModal();
    }
  });
}
// Update custom tab text
function updateCustomTab() {
  const existingTabs = DOM.filterModes.querySelectorAll('[data-mode^="playlist-"]');
  existingTabs.forEach(t => t.remove());
  const playlists = getPlaylists();
  playlists.forEach(p => {
    const tab = document.createElement('button');
    tab.className = `filter-mode-btn ${state.filterMode === p.id ? 'active' : ''}`;
    tab.dataset.mode = p.id;
    tab.type = 'button';
    tab.textContent = p.name || 'Unnamed Playlist';
    DOM.filterModes.appendChild(tab);
  });
}
// Playlist Modal State
function refreshPlaylistModal() {
  const playlists = getPlaylists();
  updateCustomTab();

  if (DOM.playlistListView && DOM.playlistFormView) {
    DOM.playlistListView.style.display = 'block';
    DOM.playlistFormView.style.display = 'none';
  }

  if (DOM.playlistListContainer) {
    DOM.playlistListContainer.innerHTML = '';
    if (playlists.length === 0) {
      DOM.playlistListContainer.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-muted);font-size:0.9rem;">No custom playlists saved yet.</div>';
    } else {
      playlists.forEach(p => {
        const item = document.createElement('div');
        item.className = 'saved-playlist-chip';
        item.style.marginBottom = '10px';

        const safeName = escHtml(p.name || 'Unnamed Playlist');
        const safeId = escHtml(p.id || '');
        const isLocal = p.source === 'local';
        const sizeLabel = p.fileSize > 0 ? ` (${formatFileSize(p.fileSize)})` : '';
        const subtitleText = isLocal ? `${p.fileName || 'Local M3U'}${sizeLabel}` : (p.url || '');
        const safeSubtitle = escHtml(subtitleText);
        const subtitleHtml = isLocal
          ? `<i class="fa-solid fa-file-lines fa-xs" aria-hidden="true" style="margin-right:4px;"></i>${safeSubtitle}`
          : safeSubtitle;
        const favCount = countPlaylistFavorites(p.id);
        const favBadge = favCount > 0
          ? `<span class="playlist-fav-badge" title="${favCount} favorite ${favCount === 1 ? 'channel' : 'channels'}"><i class="fa-solid fa-heart" aria-hidden="true"></i> ${favCount}</span>`
          : '';

        item.innerHTML = `
          <div style="display:flex; flex-direction:column; flex:1; overflow:hidden;">
            <div style="display:flex; align-items:center; gap:6px; font-weight:800; color:var(--text); font-size:0.9rem; margin-bottom:2px;">
              <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${safeName}</span>
              ${favBadge}
            </div>
            <div class="chip-url" style="color:var(--text-muted); font-weight:normal;" title="${safeSubtitle}">${subtitleHtml}</div>
          </div>
          <button class="chip-remove playlist-action-btn edit" data-id="${safeId}" title="Edit" aria-label="Edit playlist">
            <i class="fa-solid fa-pen" aria-hidden="true"></i>
          </button>
          <button class="chip-remove playlist-action-btn delete" data-id="${safeId}" title="Delete" aria-label="Remove playlist">
            <i class="fa-solid fa-trash" aria-hidden="true"></i>
          </button>
        `;
        DOM.playlistListContainer.appendChild(item);
      });
    }
  }
}
// Session persistence (filters + search + page across page nav)
function saveSession() {
  sessionStorage.setItem('open-iptv-session', JSON.stringify({
    filterMode: state.filterMode,
    country: state.country,
    category: state.category,
    quality: state.quality,
    secondaryFilterType: state.secondaryFilterType,
    secondaryPlaylist: state.secondaryPlaylist,
    secondaryFilters: state.secondaryFilters,
    search: state.search,
    page: state.page,
  }));
}
// Restore saved filters, search, and page from sessionStorage
function restoreSession() {
  try {
    const raw = sessionStorage.getItem('open-iptv-session');
    if (!raw) return;
    const s = JSON.parse(raw);
    const playlists = getPlaylists();
    const savedMode = s.filterMode || 'all';
    const isValidMode = savedMode === 'all' || savedMode === 'favorites' || playlists.some(p => p.id === savedMode);

    if (isValidMode) {
      state.filterMode = savedMode;
      state.country = s.country || 'all';
      state.category = s.category || 'all';
      state.quality = s.quality || 'all';
      if (s.secondaryFilters && typeof s.secondaryFilters === 'object') {
        const validPlaylistIds = new Set(playlists.map(p => p.id));
        const pruneScoped = arr => Array.isArray(arr) ? arr.filter(t => !t.includes('::') || validPlaylistIds.has(t.split('::')[0])) : [];
        state.secondaryFilters = {
          country: Array.isArray(s.secondaryFilters.country) ? s.secondaryFilters.country : [],
          category: pruneScoped(s.secondaryFilters.category),
          quality: pruneScoped(s.secondaryFilters.quality),
        };
      }
      state.secondaryFilterType = ['country', 'category', 'quality'].includes(s.secondaryFilterType) ? s.secondaryFilterType : null;
      state.secondaryPlaylist = playlists.some(p => p.id === s.secondaryPlaylist) ? s.secondaryPlaylist : 'all';
      state.page = Number.isInteger(s.page) && s.page > 0 ? s.page : 1;
    } else {
      state.filterMode = 'all';
      resetFilters();
    }

    state.search = typeof s.search === 'string' ? s.search : '';
    if (DOM.searchInput) DOM.searchInput.value = state.search;
    if (DOM.searchClear) DOM.searchClear.style.display = state.search ? 'block' : 'none';
  } catch { /* ignore */ }
}
// Boot
document.addEventListener('DOMContentLoaded', init);