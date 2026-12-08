// player.js — Dedicated player page logic
import { initTheme, toggleTheme } from './theme.js';
import { getInitials, escHtml, showToast, isSafeImageUrl } from './ui.js';
import { formatCategory } from './channels.js';
import { getPlaylists, fetchAndParseM3U } from './playlist.js';
import { isFavorite, toggleFavorite, getFavorites, makeFavoriteKey } from './favorites.js';
// DOM References
const $ = id => document.getElementById(id);
const DOM = {
  video: $('player-video'),
  iframe: $('player-iframe'),
  loadingOverlay: $('video-loading'),
  errorOverlay: $('video-error'),
  errorDesc: $('video-error-desc'),
  retryBtn: $('retry-btn'),
  backBtn: $('player-back-btn'),
  favBtn: $('player-fav-btn'),
  themeToggle: $('theme-toggle'),
  // Header
  headerName: $('header-channel-name'),
  openDrawerBtn: $('open-drawer-btn'),
  // Drawer
  prevBtn: $('prev-channel-btn'),
  nextBtn: $('next-channel-btn'),
  drawerBackdrop: $('channel-drawer-backdrop'),
  drawer: $('channel-drawer'),
  drawerTitle: $('drawer-playlist-title'),
  drawerPlaylistWrap: $('drawer-playlist-wrap'),
  drawerPlaylistSelect: $('drawer-playlist-select'),
  drawerCloseBtn: $('drawer-close-btn'),
  drawerSearch: $('drawer-search-input'),
  drawerSearchClear: $('drawer-search-clear'),
  drawerTabAll: $('drawer-tab-all'),
  drawerTabFav: $('drawer-tab-fav'),
  drawerAllCount: $('drawer-all-count'),
  drawerFavCount: $('drawer-fav-count'),
  drawerList: $('drawer-list'),
  // Info panel
  infoLogo: $('info-channel-logo'),
  infoInitials: $('info-channel-initials'),
  infoName: $('info-channel-name'),
  infoBadges: $('info-channel-badges'),
  infoStreamUrl: $('info-stream-url'),
  copyUrlBtn: $('copy-url-btn'),
};
let currentChannel = null;
let currentPlaylist = null;
let currentPlaylistChannels = [];
const playlistCache = new Map();
let drawerPlaylist = null;
let drawerChannels = [];
let drawerFiltered = [];
let drawerMode = 'all';
let drawerQuery = '';
let drawerOpen = false;
let drawerRenderedRange = { start: -1, end: -1 };
let drawerLoadSeq = 0;
let inPlayerNavDepth = 0;
let isExtensionReady = false;
let epgRequestId = 0;
let epgActiveListener = null;
let epgActiveTimer = null;
const DRAWER_ROW_H = 58;
const DRAWER_OVERSCAN = 8;
// Detect Companion Extension when content.js signals ready
window.addEventListener('message', event => {
  if (event.source !== window || !event.data) return;
  if (event.data.type === 'OPEN_IPTV_EXTENSION_READY') isExtensionReady = true;
});
// Safely decode a URI path segment
function safeDecode(str) {
  try { return decodeURIComponent(str); } catch { return str; }
}
// Parse playlist key and channel slug from a /watch/ pathname
function parseWatchPath(pathname) {
  const slugMatch = pathname.match(/\/watch\/(.+)/);
  if (!slugMatch) return null;
  const fullSlug = slugMatch[1].replace(/\/+$/, '');
  const parts = fullSlug.split('/');
  if (parts.length === 2) {
    return { isCustomRoute: true, playlistKey: safeDecode(parts[0]), channelSlug: safeDecode(parts[1]) };
  }
  return { isCustomRoute: false, playlistKey: '', channelSlug: safeDecode(fullSlug) };
}
// Resolve a playlist by slug, slugHistory, id, or name
function findPlaylistByKey(playlistKey) {
  const playlists = getPlaylists();
  return (
    playlists.find(p => p.slug === playlistKey) ||
    playlists.find(p => Array.isArray(p.slugHistory) && p.slugHistory.includes(playlistKey)) ||
    playlists.find(p => p.id === playlistKey) ||
    playlists.find(p => (p.name || 'Unnamed Playlist') === playlistKey) ||
    null
  );
}
// Find a channel in a list by canonical slug with legacy fallback
function findChannelBySlug(channels, channelSlug) {
  const legacySlug = name => (name || 'unknown').replace(/[^a-z0-9\s]/gi, '').trim().replace(/\s+/g, '_').toLowerCase();
  return channels.find(ch => ch.slug === channelSlug) || channels.find(ch => legacySlug(ch.name) === channelSlug) || null;
}
// Fetch and cache channels for a playlist in memory
async function getPlaylistChannels(playlist) {
  if (!playlist?.url) return [];
  if (playlistCache.has(playlist.id)) return playlistCache.get(playlist.id);
  const chs = await fetchAndParseM3U(playlist.url);
  playlistCache.set(playlist.id, chs);
  return chs;
}
// Update visual state of the player header favorite button
function updateFavoriteButton(active) {
  if (!DOM.favBtn) return;
  DOM.favBtn.classList.toggle('active', active);
  DOM.favBtn.setAttribute('aria-pressed', String(active));
  const label = active ? 'Remove from favorites' : 'Add to favorites';
  DOM.favBtn.setAttribute('aria-label', label);
  DOM.favBtn.title = label;
  const icon = DOM.favBtn.querySelector('i');
  if (icon) icon.className = `${active ? 'fa-solid' : 'fa-regular'} fa-heart`;
}
// Sync favorite button visibility and active state for current channel
function syncFavoriteButton() {
  if (!DOM.favBtn) return;
  if (!currentPlaylist?.id || !currentChannel?.id) {
    DOM.favBtn.hidden = true;
    return;
  }
  DOM.favBtn.hidden = false;
  updateFavoriteButton(isFavorite(currentPlaylist.id, currentChannel.id));
}
// Wire up favorite button click handler once
function bindFavoriteButton() {
  if (!DOM.favBtn) return;
  DOM.favBtn.addEventListener('click', () => {
    if (!currentPlaylist?.id || !currentChannel?.id) return;
    const { active } = toggleFavorite(currentPlaylist.id, currentChannel.id);
    updateFavoriteButton(active);
    showToast(active ? 'Added to favorites' : 'Removed from favorites');
    if (drawerOpen) refreshDrawerList(false);
  });
}
// Handle Back button with fallback to home when opened in a new tab or after in-player switches
function bindBackButton() {
  if (!DOM.backBtn) return;
  DOM.backBtn.addEventListener('click', e => {
    if (inPlayerNavDepth > 0) return;
    try {
      const sameOriginReferrer = document.referrer && new URL(document.referrer).origin === window.location.origin;
      if (sameOriginReferrer && window.history.length > 1) {
        e.preventDefault();
        window.history.back();
      }
    } catch { /* fall back to default href="/" */ }
  });
}
// Update switcher trigger visibility and Prev/Next button tooltips
function updateSwitcherControls() {
  const total = currentPlaylistChannels.length;
  const canShowDrawer = total > 1 || getPlaylists().length > 1;
  if (DOM.openDrawerBtn) DOM.openDrawerBtn.hidden = !canShowDrawer;
  const idx = currentPlaylistChannels.findIndex(ch => ch.id === currentChannel?.id);
  const canStep = total > 1 && idx !== -1;
  if (DOM.prevBtn) {
    DOM.prevBtn.disabled = !canStep;
    const prevCh = canStep ? currentPlaylistChannels[(idx - 1 + total) % total] : null;
    DOM.prevBtn.title = prevCh ? `Previous: ${prevCh.name}` : 'Previous channel';
  }
  if (DOM.nextBtn) {
    DOM.nextBtn.disabled = !canStep;
    const nextCh = canStep ? currentPlaylistChannels[(idx + 1) % total] : null;
    DOM.nextBtn.title = nextCh ? `Next: ${nextCh.name}` : 'Next channel';
  }
}
// Switch active channel in-place without reloading the page
function loadChannelIntoPlayer(channel, playlist, channels, { pushHistory = false } = {}) {
  currentChannel = channel;
  currentPlaylist = playlist;
  currentPlaylistChannels = channels;
  if (pushHistory && playlist?.slug) {
    const nextDepth = inPlayerNavDepth + 1;
    window.history.pushState(
      { playlistSlug: playlist.slug, channelSlug: channel.slug, navDepth: nextDepth },
      '',
      `/watch/${encodeURIComponent(playlist.slug)}/${encodeURIComponent(channel.slug)}`
    );
    inPlayerNavDepth = nextDepth;
  }
  document.title = `${channel.name} | Open IPTV`;
  syncFavoriteButton();
  populateHeader(channel);
  populateInfoPanel(channel);
  updateSwitcherControls();
  startPlayback(channel);
  resetEpgPanel();
  fetchEpgData(channel.tvgId || channel.id);
  if (drawerOpen) renderDrawerVirtualWindow(true);
}
// Align the visible drawer with the currently playing playlist and scroll to active
function syncDrawerToCurrentPlaylist() {
  if (!drawerOpen) return;
  if (drawerPlaylist?.id !== currentPlaylist?.id) {
    drawerPlaylist = currentPlaylist;
    drawerChannels = currentPlaylistChannels;
    populateDrawerPlaylistSelect();
    refreshDrawerList(false);
  }
  scrollDrawerToActive();
}
// Step to the previous or next channel in the current playlist
function stepChannel(delta) {
  const total = currentPlaylistChannels.length;
  if (total <= 1 || !currentChannel) return;
  const idx = currentPlaylistChannels.findIndex(ch => ch.id === currentChannel.id);
  if (idx === -1) return;
  const nextCh = currentPlaylistChannels[(idx + delta + total) % total];
  loadChannelIntoPlayer(nextCh, currentPlaylist, currentPlaylistChannels, { pushHistory: true });
  syncDrawerToCurrentPlaylist();
}
// Populate playlist header title or selector dropdown inside the drawer
function populateDrawerPlaylistSelect() {
  const playlists = getPlaylists();
  if (playlists.length >= 2 && DOM.drawerPlaylistWrap && DOM.drawerPlaylistSelect) {
    if (DOM.drawerTitle) DOM.drawerTitle.hidden = true;
    DOM.drawerPlaylistWrap.hidden = false;
    DOM.drawerPlaylistSelect.innerHTML = '';
    for (const p of playlists) {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name || 'Unnamed Playlist';
      if (drawerPlaylist && p.id === drawerPlaylist.id) o.selected = true;
      DOM.drawerPlaylistSelect.appendChild(o);
    }
  } else {
    if (DOM.drawerPlaylistWrap) DOM.drawerPlaylistWrap.hidden = true;
    if (DOM.drawerTitle) {
      DOM.drawerTitle.hidden = false;
      DOM.drawerTitle.textContent = drawerPlaylist?.name || 'Channels';
    }
  }
}
// Render a centered empty or loading state inside the drawer list
function renderDrawerMessage(iconClass, text, isSpinner = false) {
  if (!DOM.drawerList) return;
  DOM.drawerList.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'drawer-empty';
  if (isSpinner) {
    const spin = document.createElement('div');
    spin.className = 'loading-spinner';
    box.appendChild(spin);
  } else if (iconClass) {
    const icon = document.createElement('i');
    icon.className = iconClass;
    icon.setAttribute('aria-hidden', 'true');
    box.appendChild(icon);
  }
  const msg = document.createElement('span');
  msg.textContent = text;
  box.appendChild(msg);
  DOM.drawerList.appendChild(box);
}
// Build a single DOM row for the virtualized channel drawer
function createDrawerRow(ch, index, favSet) {
  const isActive = drawerPlaylist?.id === currentPlaylist?.id && ch.id === currentChannel?.id;
  const isFav = drawerPlaylist?.id ? favSet.has(makeFavoriteKey(drawerPlaylist.id, ch.id)) : false;
  const btn = document.createElement('button');
  btn.className = `drawer-channel-item${isActive ? ' active' : ''}`;
  btn.type = 'button';
  btn.setAttribute('role', 'option');
  btn.setAttribute('aria-selected', String(isActive));
  btn.dataset.index = String(index);

  const logoWrap = document.createElement('div');
  logoWrap.className = 'drawer-item-logo-wrap';
  const initials = getInitials(ch.name);
  const initSpan = document.createElement('span');
  initSpan.className = 'drawer-item-initials';
  initSpan.textContent = initials;
  if (isSafeImageUrl(ch.logo)) {
    const img = document.createElement('img');
    img.className = 'drawer-item-logo';
    img.src = ch.logo.trim();
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    initSpan.style.display = 'none';
    img.onerror = () => {
      img.style.display = 'none';
      initSpan.style.display = 'flex';
    };
    logoWrap.appendChild(img);
  }
  logoWrap.appendChild(initSpan);

  const info = document.createElement('div');
  info.className = 'drawer-item-info';
  const nameEl = document.createElement('span');
  nameEl.className = 'drawer-item-name';
  nameEl.textContent = ch.name || 'Unnamed Channel';
  info.appendChild(nameEl);

  const metaParts = [];
  if (ch.categories?.[0]) metaParts.push(formatCategory(ch.categories[0]));
  if (ch.country && ch.country.toUpperCase() !== 'XX') metaParts.push(ch.country.toUpperCase());
  if (ch.tags?.[0]) metaParts.push(ch.tags[0].toUpperCase());
  if (metaParts.length > 0) {
    const metaEl = document.createElement('span');
    metaEl.className = 'drawer-item-meta';
    metaEl.textContent = metaParts.join(' · ');
    info.appendChild(metaEl);
  }

  btn.appendChild(logoWrap);
  btn.appendChild(info);

  if (isFav || isActive) {
    const status = document.createElement('div');
    status.className = 'drawer-item-status';
    if (isFav) {
      const heart = document.createElement('i');
      heart.className = 'fa-solid fa-heart drawer-item-fav';
      heart.setAttribute('aria-hidden', 'true');
      status.appendChild(heart);
    }
    if (isActive) {
      const live = document.createElement('span');
      live.className = 'drawer-item-live';
      live.title = 'Now playing';
      status.appendChild(live);
    }
    btn.appendChild(status);
  }
  return btn;
}
// Render only the visible slice of drawer channels for smooth scrolling
function renderDrawerVirtualWindow(force = false) {
  const listEl = DOM.drawerList;
  if (!listEl) return;
  if (drawerFiltered.length === 0) {
    if (drawerQuery.trim()) {
      renderDrawerMessage('fa-solid fa-magnifying-glass', 'No matching channels found.');
    } else if (drawerMode === 'fav') {
      renderDrawerMessage('fa-regular fa-heart', 'No favorite channels in this playlist.');
    } else {
      renderDrawerMessage('fa-solid fa-tv', 'No channels available in this playlist.');
    }
    return;
  }

  let spacer = listEl.querySelector('.drawer-list-spacer');
  let windowEl = listEl.querySelector('.drawer-list-window');
  if (!spacer || !windowEl) {
    listEl.innerHTML = '';
    spacer = document.createElement('div');
    spacer.className = 'drawer-list-spacer';
    windowEl = document.createElement('div');
    windowEl.className = 'drawer-list-window';
    spacer.appendChild(windowEl);
    listEl.appendChild(spacer);
  }

  spacer.style.height = `${drawerFiltered.length * DRAWER_ROW_H}px`;
  const viewH = listEl.clientHeight || 600;
  const scrollTop = listEl.scrollTop;
  const start = Math.max(0, Math.floor(scrollTop / DRAWER_ROW_H) - DRAWER_OVERSCAN);
  const end = Math.min(drawerFiltered.length, Math.ceil((scrollTop + viewH) / DRAWER_ROW_H) + DRAWER_OVERSCAN);
  if (!force && start === drawerRenderedRange.start && end === drawerRenderedRange.end) return;

  drawerRenderedRange = { start, end };
  windowEl.style.transform = `translateY(${start * DRAWER_ROW_H}px)`;
  const favSet = getFavorites();
  const frag = document.createDocumentFragment();
  for (let i = start; i < end; i++) {
    frag.appendChild(createDrawerRow(drawerFiltered[i], i, favSet));
  }
  windowEl.replaceChildren(frag);
}
// Recompute drawer tabs, search filtering, and visible rows
function refreshDrawerList(resetScroll = false) {
  const favSet = getFavorites();
  const favChannels = drawerPlaylist?.id
    ? drawerChannels.filter(ch => favSet.has(makeFavoriteKey(drawerPlaylist.id, ch.id)))
    : [];
  if (DOM.drawerAllCount) DOM.drawerAllCount.textContent = drawerChannels.length.toLocaleString();
  if (DOM.drawerFavCount) DOM.drawerFavCount.textContent = favChannels.length.toLocaleString();
  if (DOM.drawerTabAll) {
    DOM.drawerTabAll.classList.toggle('active', drawerMode === 'all');
    DOM.drawerTabAll.setAttribute('aria-selected', String(drawerMode === 'all'));
  }
  if (DOM.drawerTabFav) {
    DOM.drawerTabFav.classList.toggle('active', drawerMode === 'fav');
    DOM.drawerTabFav.setAttribute('aria-selected', String(drawerMode === 'fav'));
  }
  const base = drawerMode === 'fav' ? favChannels : drawerChannels;
  const q = drawerQuery.trim().toLowerCase();
  drawerFiltered = q
    ? base.filter(ch =>
      (ch.searchName && ch.searchName.includes(q)) ||
      (ch.country && ch.country.toLowerCase().includes(q)) ||
      ch.categories.some(c => c.includes(q))
    )
    : base;
  drawerRenderedRange = { start: -1, end: -1 };
  if (resetScroll && DOM.drawerList) DOM.drawerList.scrollTop = 0;
  renderDrawerVirtualWindow(true);
}
// Scroll drawer list so the currently playing channel is centered
function scrollDrawerToActive() {
  if (!DOM.drawerList || drawerPlaylist?.id !== currentPlaylist?.id || !currentChannel) return;
  const idx = drawerFiltered.findIndex(ch => ch.id === currentChannel.id);
  if (idx === -1) return;
  DOM.drawerList.scrollTop = Math.max(0, idx * DRAWER_ROW_H - (DOM.drawerList.clientHeight || 600) / 2 + DRAWER_ROW_H / 2);
  renderDrawerVirtualWindow(true);
}
// Switch which playlist is displayed inside the channel drawer
async function switchDrawerPlaylist(playlistId) {
  const target = getPlaylists().find(p => p.id === playlistId);
  if (!target) return;
  const seq = ++drawerLoadSeq;
  drawerPlaylist = target;
  if (playlistCache.has(target.id)) {
    drawerChannels = playlistCache.get(target.id);
    refreshDrawerList(true);
    scrollDrawerToActive();
    return;
  }
  if (DOM.drawerAllCount) DOM.drawerAllCount.textContent = '...';
  if (DOM.drawerFavCount) DOM.drawerFavCount.textContent = '...';
  renderDrawerMessage(null, 'Loading playlist...', true);
  try {
    const chs = await getPlaylistChannels(target);
    if (seq !== drawerLoadSeq) return;
    drawerChannels = chs;
    refreshDrawerList(true);
    scrollDrawerToActive();
  } catch {
    if (seq !== drawerLoadSeq) return;
    drawerChannels = [];
    drawerFiltered = [];
    if (DOM.drawerAllCount) DOM.drawerAllCount.textContent = '0';
    if (DOM.drawerFavCount) DOM.drawerFavCount.textContent = '0';
    renderDrawerMessage('fa-solid fa-circle-exclamation', 'Failed to load playlist.');
  }
}
// Open the slide-out channel switcher drawer
function openDrawer() {
  if (!DOM.drawer || !DOM.drawerBackdrop) return;
  drawerOpen = true;
  if (!drawerPlaylist || drawerPlaylist.id !== currentPlaylist?.id) {
    drawerPlaylist = currentPlaylist;
    drawerChannels = currentPlaylistChannels;
  }
  populateDrawerPlaylistSelect();
  DOM.drawerBackdrop.hidden = false;
  DOM.drawer.hidden = false;
  if (DOM.openDrawerBtn) {
    DOM.openDrawerBtn.classList.add('active');
    DOM.openDrawerBtn.setAttribute('aria-pressed', 'true');
    DOM.openDrawerBtn.title = 'Close channel list';
  }
  refreshDrawerList(false);
  requestAnimationFrame(() => {
    if (!drawerOpen) return;
    DOM.drawerBackdrop.classList.add('open');
    DOM.drawer.classList.add('open');
    scrollDrawerToActive();
  });
}
// Close the slide-out channel switcher drawer
function closeDrawer() {
  if (!drawerOpen || !DOM.drawer || !DOM.drawerBackdrop) return;
  drawerOpen = false;
  DOM.drawerBackdrop.classList.remove('open');
  DOM.drawer.classList.remove('open');
  if (DOM.openDrawerBtn) {
    DOM.openDrawerBtn.classList.remove('active');
    DOM.openDrawerBtn.setAttribute('aria-pressed', 'false');
    DOM.openDrawerBtn.title = 'Open channel list';
  }
  setTimeout(() => {
    if (drawerOpen) return;
    DOM.drawerBackdrop.hidden = true;
    DOM.drawer.hidden = true;
  }, 220);
}
// Wire up switcher controls, drawer interactions, and browser history navigation
function bindSwitcherAndDrawer() {
  DOM.prevBtn?.addEventListener('click', () => stepChannel(-1));
  DOM.nextBtn?.addEventListener('click', () => stepChannel(1));
  DOM.openDrawerBtn?.addEventListener('click', () => (drawerOpen ? closeDrawer() : openDrawer()));
  DOM.drawerCloseBtn?.addEventListener('click', () => closeDrawer());
  DOM.drawerBackdrop?.addEventListener('click', () => closeDrawer());
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && drawerOpen) closeDrawer();
  });
  DOM.drawerPlaylistSelect?.addEventListener('change', e => switchDrawerPlaylist(e.target.value));
  DOM.drawerTabAll?.addEventListener('click', () => {
    if (drawerMode === 'all') return;
    drawerMode = 'all';
    refreshDrawerList(true);
    scrollDrawerToActive();
  });
  DOM.drawerTabFav?.addEventListener('click', () => {
    if (drawerMode === 'fav') return;
    drawerMode = 'fav';
    refreshDrawerList(true);
    scrollDrawerToActive();
  });
  let searchTimer;
  DOM.drawerSearch?.addEventListener('input', e => {
    const val = e.target.value;
    if (DOM.drawerSearchClear) DOM.drawerSearchClear.hidden = val.length === 0;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      drawerQuery = val;
      refreshDrawerList(true);
    }, 120);
  });
  DOM.drawerSearchClear?.addEventListener('click', () => {
    if (DOM.drawerSearch) {
      DOM.drawerSearch.value = '';
      DOM.drawerSearch.focus();
    }
    if (DOM.drawerSearchClear) DOM.drawerSearchClear.hidden = true;
    drawerQuery = '';
    refreshDrawerList(true);
    scrollDrawerToActive();
  });
  let scrollRaf = 0;
  DOM.drawerList?.addEventListener('scroll', () => {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      renderDrawerVirtualWindow(false);
    });
  }, { passive: true });
  DOM.drawerList?.addEventListener('click', e => {
    const item = e.target.closest('.drawer-channel-item');
    if (!item) return;
    const idx = Number(item.dataset.index);
    const ch = drawerFiltered[idx];
    if (!ch || !drawerPlaylist) return;
    if (ch.id === currentChannel?.id && drawerPlaylist.id === currentPlaylist?.id) {
      closeDrawer();
      return;
    }
    loadChannelIntoPlayer(ch, drawerPlaylist, drawerChannels, { pushHistory: true });
    closeDrawer();
  });
  window.addEventListener('popstate', async e => {
    inPlayerNavDepth = Number(e.state?.navDepth) || 0;
    const route = parseWatchPath(window.location.pathname);
    if (!route || !route.isCustomRoute) return;
    const playlist = findPlaylistByKey(route.playlistKey);
    if (!playlist) return;
    try {
      const chs = await getPlaylistChannels(playlist);
      const ch = findChannelBySlug(chs, route.channelSlug);
      if (ch) {
        loadChannelIntoPlayer(ch, playlist, chs, { pushHistory: false });
        syncDrawerToCurrentPlaylist();
      }
    } catch { /* ignore */ }
  });
}
// Init
async function init() {
  initTheme();
  bindBackButton();
  bindFavoriteButton();
  bindSwitcherAndDrawer();
  DOM.themeToggle?.addEventListener('click', () => toggleTheme());
  if (DOM.copyUrlBtn) {
    DOM.copyUrlBtn.addEventListener('click', () => {
      if (!DOM.infoStreamUrl.textContent) return;
      navigator.clipboard.writeText(DOM.infoStreamUrl.textContent)
        .then(() => showToast('URL Copied!'))
        .catch(() => showToast('Failed to copy', 'error'));
    });
  }
  if (DOM.retryBtn) {
    DOM.retryBtn.addEventListener('click', () => {
      if (currentChannel) startPlayback(currentChannel);
    });
  }
  const route = parseWatchPath(window.location.pathname);
  if (!route) {
    window.location.replace('/');
    return;
  }
  const { isCustomRoute, playlistKey, channelSlug } = route;
  showLoading();
  try {
    let allChannels = [];
    let resolvedPlaylist = null;
    if (isCustomRoute) {
      resolvedPlaylist = findPlaylistByKey(playlistKey);
      if (resolvedPlaylist && resolvedPlaylist.url) {
        allChannels = await getPlaylistChannels(resolvedPlaylist).catch(() => []);
      } else {
        const msg = playlistKey.startsWith('playlist-')
          ? 'Playlist not found.<br><br>This playlist may have been deleted.'
          : `Playlist not found: ${escHtml(playlistKey)}.<br><br>This playlist may have been deleted.`;
        showPlayerError(msg, false);
        return;
      }
    }
    // Find the matching channel by slug (with fallback for legacy slugs)
    const channel = findChannelBySlug(allChannels, channelSlug);
    if (!channel) {
      showPlayerError(`Channel not found for slug: ${escHtml(channelSlug)}`, false);
      return;
    }
    // Self-heal URL to canonical playlist slug and channel slug
    if (isCustomRoute && resolvedPlaylist?.slug && (resolvedPlaylist.slug !== playlistKey || channel.slug !== channelSlug)) {
      window.history.replaceState(null, '', `/watch/${encodeURIComponent(resolvedPlaylist.slug)}/${encodeURIComponent(channel.slug)}`);
    }
    loadChannelIntoPlayer(channel, resolvedPlaylist, allChannels, { pushHistory: false });
  } catch (err) {
    showPlayerError('Failed to load channel data.', false);
  }
}
// Hide EPG panel and cancel any pending EPG listener when switching channels
function resetEpgPanel() {
  epgRequestId++;
  if (epgActiveListener) {
    window.removeEventListener('message', epgActiveListener);
    epgActiveListener = null;
  }
  if (epgActiveTimer) {
    clearTimeout(epgActiveTimer);
    epgActiveTimer = null;
  }
  const epgPanel = document.getElementById('epg-panel');
  if (epgPanel) epgPanel.style.display = 'none';
}
// Request EPG data for the current channel from the Companion extension
function fetchEpgData(tvgId) {
  if (!tvgId) return;
  const reqId = ++epgRequestId;
  const listener = event => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === 'OPEN_IPTV_EPG_RESPONSE' && event.data.tvgId === tvgId) {
      window.removeEventListener('message', listener);
      if (epgActiveListener === listener) epgActiveListener = null;
      if (reqId !== epgRequestId) return;
      renderEpg(event.data.response);
    }
  };
  epgActiveListener = listener;
  window.addEventListener('message', listener);
  window.postMessage({ type: 'OPEN_IPTV_GET_EPG', tvgId }, '*');
  epgActiveTimer = setTimeout(() => {
    window.removeEventListener('message', listener);
    if (epgActiveListener === listener) epgActiveListener = null;
    epgActiveTimer = null;
  }, 2000);
}
function renderEpg(res) {
  const epgPanel = document.getElementById('epg-panel');
  const epgCurrentTitle = document.getElementById('epg-current-title');
  const epgCurrentTime = document.getElementById('epg-current-time');
  const epgCurrentDesc = document.getElementById('epg-current-desc');
  const epgNext = document.getElementById('epg-next');
  const epgNextList = document.getElementById('epg-next-list');
  const hasNext = Array.isArray(res?.program?.next) ? res.program.next.length > 0 : !!res?.program?.next;
  if (!res || !res.success || !res.program || (!res.program.current && !hasNext)) {
    return;
  }
  epgPanel.style.display = 'block';

  const formatTime = (ts) => {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };
  const current = res.program.current;
  const next = res.program.next;
  if (current) {
    epgCurrentTitle.textContent = current.title;
    epgCurrentTime.textContent = `${formatTime(current.start)} - ${formatTime(current.stop)}`;
    epgCurrentDesc.textContent = current.desc || '';
  } else {
    epgCurrentTitle.textContent = 'No Schedule Available';
    epgCurrentTime.textContent = '';
    epgCurrentDesc.textContent = '';
  }
  if (hasNext) {
    epgNext.style.display = 'block';
    if (epgNextList) {
      const nextArr = Array.isArray(next) ? next : [next];
      epgNextList.innerHTML = nextArr.map((p, idx) => `
        <div class="epg-next-program" style="${idx > 0 ? 'margin-top: 12px;' : ''}">
          <div class="epg-title">${escHtml(p.title)}</div>
          <div class="epg-time">${formatTime(p.start)} - ${formatTime(p.stop)}</div>
        </div>
      `).join('');
    }
  } else {
    epgNext.style.display = 'none';
  }
}
// Populate Header
function populateHeader(ch) {
  if (DOM.headerName) DOM.headerName.textContent = ch.name;
}
// Populate Info Panel
function populateInfoPanel(ch) {
  const initials = getInitials(ch.name);
  
  let resolvedCountryName = null;
  if (ch.country) {
    resolvedCountryName = ch.country.toUpperCase();
    if (resolvedCountryName !== 'XX') {
      try {
        const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
        resolvedCountryName = regionNames.of(resolvedCountryName) || resolvedCountryName;
      } catch (e) {
        // fallback to code
      }
    } else {
      resolvedCountryName = 'Undefined';
    }
  }

  if (DOM.infoName) {
    let nameHtml = `<span style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 1;">${escHtml(ch.name || 'Unnamed Channel')}</span>`;
    if (resolvedCountryName) {
      let mobileCountryId = ch.country ? ch.country.toUpperCase() : 'XX';
      nameHtml += `<span class="country-pin desktop-hidden" style="flex-shrink: 0;"><i class="fa-solid fa-location-dot fa-xs" aria-hidden="true" style="margin-right: 4px;"></i>${escHtml(mobileCountryId)}</span>`;
    }
    DOM.infoName.innerHTML = nameHtml;
    DOM.infoName.style.display = 'flex';
    DOM.infoName.style.alignItems = 'center';
    DOM.infoName.style.justifyContent = 'space-between';
    DOM.infoName.title = ch.name || 'Unnamed Channel';
  }
  // Logo (reset prior error/hidden state before switching channels)
  if (DOM.infoLogo) {
    DOM.infoLogo.classList.remove('errored');
    DOM.infoLogo.style.display = '';
    DOM.infoLogo.onerror = null;
  }
  if (DOM.infoInitials) {
    DOM.infoInitials.style.display = 'none';
    DOM.infoInitials.textContent = initials;
  }
  if (isSafeImageUrl(ch.logo) && DOM.infoLogo) {
    DOM.infoLogo.src = ch.logo.trim();
    DOM.infoLogo.alt = `${ch.name} logo`;
    DOM.infoLogo.onerror = function () {
      this.classList.add('errored');
      if (DOM.infoInitials) {
        DOM.infoInitials.style.display = 'flex';
        DOM.infoInitials.textContent = initials;
      }
    };
  } else {
    if (DOM.infoLogo) DOM.infoLogo.style.display = 'none';
    if (DOM.infoInitials) {
      DOM.infoInitials.style.display = 'flex';
      DOM.infoInitials.textContent = initials;
    }
  }
  // Badges
  if (DOM.infoBadges) {
    const badges = [];
    for (const cat of ch.categories) {
      if (cat) {
        badges.push(`<span class="badge badge-category">
          <i class="fa-solid fa-tag fa-xs" aria-hidden="true"></i>${escHtml(formatCategory(cat))}
        </span>`);
      }
    }
    for (const tag of (ch.tags || [])) {
      badges.push(`<span class="badge badge-tag">${escHtml(tag)}</span>`);
    }
    if (resolvedCountryName) {
      badges.push(`<span class="country-pin mobile-hidden">
        <i class="fa-solid fa-location-dot fa-xs" aria-hidden="true"></i>${escHtml(resolvedCountryName)}
      </span>`);
    }
    DOM.infoBadges.innerHTML = badges.join('');
  }
  // Stream URL
  if (DOM.infoStreamUrl) {
    DOM.infoStreamUrl.textContent = ch.url;
    DOM.infoStreamUrl.title = ch.url;
  }
}
// HLS Playback
let hlsInstance = null;
let safariAbortController = null;
let diagnoseRunId = 0;
// Check whether stream URL points to an MPEG-DASH (.mpd) manifest
function isDashUrl(url) {
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.mpd');
  } catch {
    return /\.mpd(\?|$|#)/i.test(url);
  }
}
// Start playback for the given channel
function startPlayback(channel) {
  const video = DOM.video;
  const iframe = DOM.iframe;
  if (!video) return;
  diagnoseRunId++;
  showLoading();
  // Stop current media and destroy any existing HLS instance or Safari listeners
  video.pause();
  if (hlsInstance) {
    hlsInstance.destroy();
    hlsInstance = null;
  }
  if (safariAbortController) {
    safariAbortController.abort();
    safariAbortController = null;
  }
  if (iframe) {
    iframe.style.display = 'none';
    iframe.src = '';
  }
  let url = channel.url;

  // Reject protocols/formats that browser HLS cannot play
  if (/^(?:rtsps?|rtp):\/\//i.test(url)) {
    video.style.display = 'none';
    showPlayerError('RTSP/RTP streams cannot play in web browsers.<br><br>Copy the Stream URL below to open it in VLC or MPV.', false);
    return;
  }
  if (isDashUrl(url)) {
    video.style.display = 'none';
    showPlayerError('MPEG-DASH (.mpd) streams are not supported by this HLS player.<br><br>Copy the Stream URL below to open it in VLC.', false);
    return;
  }

  // Auto-upgrade insecure github.io URLs to https to avoid Mixed Content blocks
  if (url.startsWith('http://') && url.includes('github.io')) {
    url = url.replace(/^http:\/\//i, 'https://');
  }
  // Check for Twitch
  const twitchMatch = url.match(/twitch\.tv\/([a-zA-Z0-9_]+)/);
  if (twitchMatch) {
    video.style.display = 'none';
    video.pause();
    if (iframe) {
      iframe.style.display = 'block';
      const hostname = window.location.hostname;
      iframe.src = `https://player.twitch.tv/?channel=${twitchMatch[1]}&parent=${hostname}`;
    }
    hideLoading();
    return;
  }
  // Check for YouTube
  const ytMatch = url.match(/(?:youtube\.com|youtu\.be)/i);
  if (ytMatch) {
    video.style.display = 'none';
    video.pause();
    hideLoading();
    let embedUrl = null;
    // Try to extract standard VIDEO_ID
    const videoIdMatch = url.match(/(?:watch\?v=|youtu\.be\/|embed\/)([a-zA-Z0-9_-]{11})/);
    if (videoIdMatch) {
      embedUrl = `https://www.youtube.com/embed/${videoIdMatch[1]}?autoplay=1`;
    } else {
      // Try to extract CHANNEL_ID for live streams
      const channelIdMatch = url.match(/channel\/([a-zA-Z0-9_-]+)/);
      if (channelIdMatch) {
        embedUrl = `https://www.youtube.com/embed/live_stream?channel=${channelIdMatch[1]}&autoplay=1`;
      }
    }
    if (embedUrl) {
      if (iframe) {
        iframe.style.display = 'block';
        iframe.src = embedUrl;
      }
    } else {
      // Handle-based (@username) or custom (/c/name) links cannot be embedded directly
      if (iframe) iframe.style.display = 'none';
      const extLink = /^https?:\/\//i.test(url)
        ? `<br><br><a href="${escHtml(url)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary" style="display:inline-flex; align-items:center; gap:8px; text-decoration:none;"><i class="fa-brands fa-youtube"></i> Watch on YouTube</a>`
        : '';
      showPlayerError(`This YouTube Live stream cannot be embedded directly.${extLink}`, false);
    }
    return;
  }
  // Fallback to video player
  video.style.display = 'block';
  // HLS.js supported
  if (window.Hls && Hls.isSupported()) {
    const hls = new Hls({
      enableWorker: false, // Disabled so CORS extensions can intercept requests
      lowLatencyMode: true,
      backBufferLength: 30,
      maxBufferLength: 30,
      maxMaxBufferLength: 60,
      maxBufferSize: 50 * 1000 * 1000, // 50 MB hard cap
      manifestLoadPolicy: { default: { maxTimeToFirstByteMs: 8000, maxLoadTimeMs: 10000, timeoutRetry: null, errorRetry: null } },
      playlistLoadPolicy: { default: { maxTimeToFirstByteMs: 8000, maxLoadTimeMs: 10000, timeoutRetry: null, errorRetry: null } },
    });
    hls.loadSource(url);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      hideLoading();
      video.play().catch(() => { });
    });
    let mediaRecoveryAttempted = false;
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (!data.fatal) return;

      const failedUrl = data.url || data.frag?.url || data.context?.url || url;
      const httpStatus = data.response?.code || 0;

      switch (data.type) {
        case Hls.ErrorTypes.NETWORK_ERROR:
          hls.destroy();
          hlsInstance = null;
          if (
            data.details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT ||
            data.details === Hls.ErrorDetails.LEVEL_LOAD_TIMEOUT ||
            data.details === Hls.ErrorDetails.FRAG_LOAD_TIMEOUT ||
            data.details === Hls.ErrorDetails.KEY_LOAD_TIMEOUT
          ) {
            showPlayerError('Connection timed out.<br><br>This stream server is not responding and may be offline.', true);
          } else if (data.details === Hls.ErrorDetails.LEVEL_EMPTY_ERROR) {
            showPlayerError('This channel is currently off-air.<br><br>The playlist is online, but has no active video segments right now.', true);
          } else if (data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR) {
            showPlayerError('Invalid stream manifest.<br><br>The server returned an unsupported or non-HLS playlist.', true);
          } else if (httpStatus > 0) {
            showPlayerError(formatHttpError(httpStatus, data.details === Hls.ErrorDetails.KEY_LOAD_ERROR), true);
          } else {
            showPlayerError('Failed to load stream...', true);
            diagnoseStream(failedUrl, data.details === Hls.ErrorDetails.KEY_LOAD_ERROR);
          }
          break;
        case Hls.ErrorTypes.MEDIA_ERROR:
          if (data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR) {
            hls.destroy();
            hlsInstance = null;
            showPlayerError('Unsupported video/audio codec.<br><br>Your browser cannot decode this stream (commonly HEVC/H.265). Copy the Stream URL below to play in VLC.', false);
          } else if (!mediaRecoveryAttempted) {
            mediaRecoveryAttempted = true;
            showToast('Media error, attempting to recover...');
            hls.recoverMediaError();
          } else {
            hls.destroy();
            hlsInstance = null;
            showPlayerError('Stream format is not supported by your browser (for example HEVC/H.265 or a corrupted stream).', true);
          }
          break;
        case Hls.ErrorTypes.KEY_SYSTEM_ERROR:
          hls.destroy();
          hlsInstance = null;
          showPlayerError('This stream is DRM-encrypted.<br><br>Protected DRM streams cannot be played here.', false);
          break;
        default:
          hls.destroy();
          hlsInstance = null;
          showPlayerError('The stream could not be loaded. It may be geo-restricted, offline, or the URL has expired.', true);
      }
    });
    hlsInstance = hls;
    // Safari native HLS support
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    safariAbortController = new AbortController();
    const { signal } = safariAbortController;
    video.src = url;
    video.addEventListener('loadedmetadata', () => {
      hideLoading();
      video.play().catch(() => { });
    }, { once: true, signal });
    video.addEventListener('error', () => {
      showPlayerError('The stream could not be loaded...', true);
      diagnoseStream(url);
    }, { once: true, signal });
  } else {
    showPlayerError('Your browser does not support HLS streaming. Try Chrome, Firefox, or Safari.', false);
  }
}
// Loading / Error Overlays
let loadingTimeout;
function showLoading() {
  DOM.loadingOverlay?.classList.remove('hidden');
  hideError();

  clearTimeout(loadingTimeout);
  loadingTimeout = setTimeout(() => {
    if (!DOM.loadingOverlay?.classList.contains('hidden')) {
      showToast('The stream is taking longer than usual to load. It might be offline.');
    }
  }, 10000);
}
function hideLoading() {
  DOM.loadingOverlay?.classList.add('hidden');
  clearTimeout(loadingTimeout);
}
function showPlayerError(message, showRetry = true) {
  hideLoading();
  if (DOM.errorOverlay) DOM.errorOverlay.classList.add('visible');
  if (DOM.errorDesc) DOM.errorDesc.innerHTML = message;
  if (DOM.retryBtn) DOM.retryBtn.style.display = showRetry ? '' : 'none';
}
// Format user-facing error message for an HTTP status code
function formatHttpError(status, isKey = false) {
  if (isKey) return `Stream Encryption Key Unavailable (HTTP ${status}).<br><br>This stream is encrypted or restricted and cannot be decrypted here.`;
  switch (status) {
    case 401:
      return 'Stream Requires Authentication (401).<br><br>This channel needs login credentials or its stream token has expired.';
    case 403:
      return 'Stream Access Denied (403 Forbidden).<br><br>This channel may be geo-blocked, require specific Referer/User-Agent headers, or need premium access.';
    case 404:
      return 'Stream Not Found (404).<br><br>The channel has moved or is no longer broadcasting at this address.';
    case 410:
      return 'Stream Removed (410 Gone).<br><br>This stream link has expired or been permanently removed.';
    case 429:
      return 'Too Many Requests (429).<br><br>The stream server is rate-limiting connections. Wait a moment and retry.';
    case 451:
      return 'Stream Unavailable for Legal Reasons (451).<br><br>This channel is region-restricted in your location.';
    default:
      if (status >= 500 && status < 600) return `Stream Server Error (${status}).<br><br>The broadcaster's server is currently experiencing issues.`;
      if (status >= 400) return `Stream Error (HTTP ${status}).<br><br>The server rejected the stream request.`;
      return 'Stream format is unsupported, encrypted (DRM), or returned invalid stream data.';
  }
}
// Probe stream URL headers via GET with timeout
async function probeGetHeaders(url, options = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, method: 'GET', cache: 'no-store', signal: controller.signal });
    response.body?.cancel().catch(() => { });
    return response;
  } finally {
    clearTimeout(timer);
  }
}
// Diagnose why a stream failed to load
async function diagnoseStream(url, isKey = false) {
  if (!DOM.errorDesc) return;
  const runId = ++diagnoseRunId;

  // 0. Check Mixed Content (HTTPS page trying to load HTTP stream)
  if (window.location.protocol === 'https:' && url.startsWith('http://')) {
    DOM.errorDesc.innerHTML = 'Stream blocked by Mixed Content.<br><br>Browsers block insecure <code>http://</code> streams on HTTPS websites. Copy the Stream URL below to play in VLC.';
    return;
  }

  DOM.errorDesc.innerHTML = 'Diagnosing stream...';

  try {
    // 1. Standard GET probe (more compatible than HEAD on IPTV servers)
    const response = await probeGetHeaders(url, {}, 5000);
    if (runId !== diagnoseRunId) return;

    if (!response.ok) {
      DOM.errorDesc.innerHTML = formatHttpError(response.status, isKey);
      return;
    }

    // Server says 200 OK, yet HLS.js still failed.
    DOM.errorDesc.innerHTML = isKey
      ? 'Stream decryption failed.<br><br>This stream uses unsupported encryption or DRM.'
      : 'Stream format is unsupported, encrypted (DRM), or returned invalid playlist data.';
  } catch (err) {
    if (runId !== diagnoseRunId) return;
    if (err?.name === 'AbortError') {
      DOM.errorDesc.innerHTML = 'Connection timed out.<br><br>This stream server is not responding and may be offline.';
      return;
    }
    // 2. Standard fetch failed: either CORS block, non-CORS error page, or unreachable server.
    try {
      await probeGetHeaders(url, { mode: 'no-cors' }, 5000);
      if (runId !== diagnoseRunId) return;

      const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
      if (isExtensionReady) {
        DOM.errorDesc.innerHTML = 'Stream blocked by CORS (or server returned an error without CORS headers).<br><br>Make sure CORS Bypass is turned <strong>ON</strong> in the Companion extension, then click Retry.';
      } else if (isLocal) {
        DOM.errorDesc.innerHTML = 'Stream blocked by browser security (CORS), or server returned an error without CORS headers.<br><br>Note: The Companion extension only runs on <code>iptv.moefqy.com</code>.';
      } else {
        DOM.errorDesc.innerHTML = 'Stream blocked by browser security (CORS), or server returned an error without CORS headers.<br><br><strong>Fix:</strong> Install and turn ON the Companion extension to play.';
      }
    } catch (deadErr) {
      if (runId !== diagnoseRunId) return;
      if (deadErr?.name === 'AbortError') {
        DOM.errorDesc.innerHTML = 'Connection timed out.<br><br>This stream server is not responding and may be offline.';
      } else {
        DOM.errorDesc.innerHTML = 'Unable to reach this stream server.<br><br>The server may be offline, blocked by your network/ISP, or unreachable.';
      }
    }
  }
}
function hideError() {
  DOM.errorOverlay?.classList.remove('visible');
}
// Boot
document.addEventListener('DOMContentLoaded', init);