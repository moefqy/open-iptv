// app.js — Home page entry point
import { initTheme, toggleTheme } from './theme.js';
import { getCategories, getCountries, getQualities, filterChannels, paginate } from './channels.js';
import { getPlaylists, addPlaylist, updatePlaylist, deletePlaylist, fetchAndParseM3U, parseM3U, loadPlaylistChannels, saveLocalPlaylistContent } from './playlist.js';
import { makeFavoriteKey, getFavorites, toggleFavorite, countPlaylistFavorites, removePlaylistFavorites } from './favorites.js';
import { renderChannelGrid, renderFilterUI, renderPagination, updateStatsBar, showSkeletons, showErrorState, showToast, escHtml } from './ui.js';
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
// Init
async function fetchUserCountry() {
  let uc = sessionStorage.getItem('open-iptv-user-country');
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
async function init() {
  // 1. Apply theme immediately
  initTheme();
  // 2. Purge any old-version cache keys
  ['open-iptv-channels-cache', 'open-iptv-channels-v2', 'open-iptv-channel-store'].forEach(k => {
    localStorage.removeItem(k);
  });
  // 3. Show skeletons while loading
  showSkeletons(DOM.grid, 24);
  // 3. Restore saved search/category from sessionStorage
  restoreSession();
  // 4. Wire up all event listeners
  bindEvents();
  // 5. Update playlist modal state
  refreshPlaylistModal();
  // 6. Fetch user location in background (don't block channel loading)
  fetchUserCountry().then(country => {
    if (!country || country === state.userCountry) return;
    state.userCountry = country;
    if (state.allChannels.length > 0) {
      state.countries = getCountries(state.userCountry, state.allChannels);
      render();
    }
  });
  // 7. Load channels immediately
  await loadAndRender();
}
// Rebuild aggregated channels and filter lists
function rebuildAggregatedState() {
  state.allChannels = Object.values(state.customChannels).flat();
  state.countries = getCountries(state.userCountry, state.allChannels);
  state.categories = getCategories(state.allChannels);
  state.qualities = getQualities(state.allChannels);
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
// Load & Render (called on init and after state changes)
async function loadAndRender(forceReload = false) {
  try {
    // Only re-fetch if we haven't loaded yet or forced
    if (state.allChannels.length === 0 || forceReload) {
      const playlists = getPlaylists();
      state.customChannels = {};

      const promises = playlists.map(async p => {
        try {
          const chs = await loadPlaylistChannels(p);
          chs.forEach(ch => {
            ch.playlistId = p.id;
            ch.playlistSlug = p.slug;
            ch.playlistName = p.name || 'Unnamed Playlist';
          });
          state.customChannels[p.id] = chs;
        } catch (e) {
          console.warn(`Failed to load ${p.name}: ${e.message}`);
          state.customChannels[p.id] = [];
        }
      });

      await Promise.all(promises);
      rebuildAggregatedState();
    }
    render();
  } catch (err) {
    showErrorState(DOM.grid, err.message || 'Unknown error. Check your network connection.');
  }
}
// Build per-playlist category and quality scopes for secondary filter modal
function buildPlaylistScopes(getChannelsForPlaylist) {
  return getPlaylists()
    .map(p => {
      const chs = getChannelsForPlaylist(p.id);
      return { id: p.id, name: p.name || 'Unnamed Playlist', categories: getCategories(chs), qualities: getQualities(chs), count: chs.length };
    })
    .filter(s => s.count > 0);
}
// Render current state
function render() {
  let catFilter = state.category;
  let cntFilter = state.country;
  let qualFilter = state.quality;

  if (state.secondaryFilters.country.length > 0) {
    cntFilter = state.secondaryFilters.country;
  }
  if (state.secondaryFilters.category.length > 0) {
    catFilter = state.secondaryFilters.category;
  }
  if (state.secondaryFilters.quality.length > 0) {
    qualFilter = state.secondaryFilters.quality;
  }

  let filtered = [];
  let displayCountries = state.countries;
  let displayCategories = state.categories;
  let displayQualities = state.qualities;
  let playlistScopes = [];
  const favSet = getFavorites();
  const isFavoritesMode = state.filterMode === 'favorites';
  let hasAnyFavorites = false;

  if (isFavoritesMode) {
    const rawFavorites = state.allChannels.filter(ch => ch.playlistId && favSet.has(makeFavoriteKey(ch.playlistId, ch.id)));
    hasAnyFavorites = rawFavorites.length > 0;
    filtered = filterChannels({ channelsList: rawFavorites, category: catFilter, country: cntFilter, quality: qualFilter, search: state.search });
    displayCategories = getCategories(rawFavorites);
    displayCountries = getCountries(state.userCountry, rawFavorites);
    displayQualities = getQualities(rawFavorites);
    playlistScopes = buildPlaylistScopes(id => rawFavorites.filter(ch => ch.playlistId === id));
    state.customPlaylistName = null;
  } else if (state.filterMode.startsWith('playlist-')) {
    const rawCustom = state.customChannels[state.filterMode] || [];

    filtered = filterChannels({
      channelsList: rawCustom,
      category: catFilter,
      country: cntFilter,
      quality: qualFilter,
      search: state.search
    });

    displayCategories = getCategories(rawCustom);
    displayCountries = getCountries(state.userCountry, rawCustom);
    displayQualities = getQualities(rawCustom);

    const playlists = getPlaylists();
    const p = playlists.find(p => p.id === state.filterMode);
    state.customPlaylistName = p ? p.name : 'Unnamed Playlist';
  } else {
    filtered = filterChannels({ channelsList: state.allChannels, category: catFilter, country: cntFilter, quality: qualFilter, search: state.search });
    playlistScopes = buildPlaylistScopes(id => state.customChannels[id] || []);
    state.customPlaylistName = null;
  }
  if (state.secondaryPlaylist !== 'all' && !playlistScopes.some(s => s.id === state.secondaryPlaylist)) {
    state.secondaryPlaylist = 'all';
  }
  const { items, totalPages, currentPage, total } = paginate(filtered, state.page, state.perPage);
  // Render filters
  renderFilterUI(
    DOM.filterModes,
    DOM.filterSublist,
    displayCountries,
    displayCategories,
    displayQualities,
    state,
    (type, val) => {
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
      } else if (type === 'toggle_secondary') {
        const secType = state.secondaryFilterType || 'category';
        if (state.secondaryFilters[secType].includes(val)) {
          state.secondaryFilters[secType] = state.secondaryFilters[secType].filter(x => x !== val);
        } else {
          state.secondaryFilters[secType].push(val);
        }
      } else if (type === 'change_secondary_type') {
        state.secondaryFilterType = val;
        // Do not reset secondary filters when switching types
      } else if (type === 'change_secondary_playlist') {
        state.secondaryPlaylist = val;
        saveSession();
        render();
        return;
      }
      state.page = 1;
      saveSession();
      render();
      if (type !== 'toggle_secondary' && type !== 'change_secondary_type') {
        DOM.grid.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    playlistScopes
  );
  // Render channel cards
  const hasPlaylists = getPlaylists().length > 0;
  renderChannelGrid(DOM.grid, items, state.customPlaylistName, hasPlaylists, {
    favorites: favSet,
    showPlaylistLabel: isFavoritesMode,
    isFavoritesMode,
    hasAnyFavorites,
    onToggleFavorite: handleToggleFavorite,
  });
  
  // Wire up the tutorial button if it exists
  const tutorialBtn = document.getElementById('tutorial-add-btn');
  if (tutorialBtn) {
    tutorialBtn.onclick = () => {
      refreshPlaylistModal();
      DOM.playlistDialog?.showModal();
    };
  }
  // Render pagination
  renderPagination(DOM.pagination, totalPages, currentPage, (p) => {
    state.page = p;
    saveSession();
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  // Update stats bar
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
      const playlistNames = Object.fromEntries(getPlaylists().map(p => [p.id, p.name || 'Unnamed Playlist']));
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
          render();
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
          render();
        },
        onClearSecondary: val => {
          state.secondaryFilters.country = state.secondaryFilters.country.filter(x => x !== val);
          state.secondaryFilters.category = state.secondaryFilters.category.filter(x => x !== val);
          state.secondaryFilters.quality = state.secondaryFilters.quality.filter(x => x !== val);
          state.page = 1;
          saveSession();
          render();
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
// Event Binding
function bindEvents() {
  // Filter modes
  DOM.filterModes.addEventListener('click', e => {
    const btn = e.target.closest('.filter-mode-btn');
    if (!btn) return;
    const newMode = btn.getAttribute('data-mode');

    if (newMode !== state.filterMode) {
      state.filterMode = newMode;
      resetFilters();
      saveSession();
      render();
    }
  });
  // Secondary Filter Modal Events
  if (DOM.secBtn && DOM.secDialog) {
    DOM.secBtn.addEventListener('click', () => {
      DOM.secDialog.showModal();
    });
    DOM.secClose?.addEventListener('click', () => {
      DOM.secDialog.close();
    });
    DOM.secClearBtn?.addEventListener('click', () => {
      state.secondaryFilters = { country: [], category: [], quality: [] };
      saveSession();
      render();
    });
    DOM.secApplyBtn?.addEventListener('click', () => {
      DOM.secDialog.close();
    });
    DOM.secDialog.addEventListener('click', (e) => {
      if (e.target === DOM.secDialog) {
        DOM.secDialog.close();
      }
    });
  }
  // Sync favorites UI if restored from browser back-forward cache
  window.addEventListener('pageshow', e => {
    if (e.persisted && state.allChannels.length > 0) render();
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
      render();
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
    render();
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
          if (rawText !== null) await saveLocalPlaylistContent(id, rawText);
          updatePlaylist(id, name, localMeta);
          targetId = id;
        } else {
          targetId = addPlaylist(name, localMeta);
          createdNewId = targetId;
          await saveLocalPlaylistContent(targetId, rawText);
          createdNewId = null;
        }

        const savedPlaylist = getPlaylists().find(p => p.id === targetId);
        parsedChannels.forEach(ch => {
          ch.playlistId = targetId;
          ch.playlistSlug = savedPlaylist?.slug || targetId;
          ch.playlistName = savedPlaylist?.name || 'Unnamed Playlist';
        });
        state.customChannels[targetId] = parsedChannels;
        state.filterMode = targetId;
        selectedLocalFile = null;
        if (DOM.playlistFileInput) DOM.playlistFileInput.value = '';
        resetFilters();
        rebuildAggregatedState();
        saveSession();

        DOM.playlistDialog?.close();
        refreshPlaylistModal();
        render();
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
        updatePlaylist(id, name, url);
        targetId = id;
      } else {
        targetId = addPlaylist(name, url);
      }

      const savedPlaylist = getPlaylists().find(p => p.id === targetId);
      parsedChannels.forEach(ch => {
        ch.playlistId = targetId;
        ch.playlistSlug = savedPlaylist?.slug || targetId;
        ch.playlistName = savedPlaylist?.name || 'Unnamed Playlist';
      });
      state.customChannels[targetId] = parsedChannels;
      state.filterMode = targetId;
      resetFilters();
      rebuildAggregatedState();
      saveSession();

      DOM.playlistDialog?.close();
      refreshPlaylistModal();
      render();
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