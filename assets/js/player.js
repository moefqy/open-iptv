// player.js — Dedicated player page logic
import { initTheme, toggleTheme } from './theme.js';
import { getInitials, escHtml, showToast, isSafeImageUrl, hasFailedLogo, markLogoFailed } from './ui.js';
import { formatCategory } from './channels.js';
import { getPlaylists, loadPlaylistChannels, consumePlayerHandoff } from './playlist.js';
import { isFavorite, toggleFavorite, getFavorites, getFavoritesVersion, makeFavoriteKey } from './favorites.js';
import { createStreamController } from './stream-engine.js';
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
  headerLiveBadge: $('header-live-badge'),
  openDrawerBtn: $('open-drawer-btn'),
  mvToggleBtn: $('mv-toggle-btn'),
  // Multi-View
  mainContent: $('main-content'),
  mvToolbar: $('mv-toolbar'),
  mvToolbarHide: $('mv-toolbar-hide'),
  mvGrid: $('mv-grid'),
  mvSlot0: $('mv-slot-0'),
  mvBar0: $('mv-bar-0'),
  mvEmpty0: $('mv-empty-0'),
  // Drawer
  prevBtn: $('prev-channel-btn'),
  nextBtn: $('next-channel-btn'),
  drawerBackdrop: $('channel-drawer-backdrop'),
  drawer: $('channel-drawer'),
  drawerTargetBanner: $('drawer-target-banner'),
  drawerTargetLabel: $('drawer-target-label'),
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
const playlistLoadPromises = new Map();
let drawerPlaylist = null;
let drawerChannels = [];
let drawerFiltered = [];
let drawerMode = 'all';
let drawerQuery = '';
let drawerOpen = false;
let drawerRenderedRange = { start: -1, end: -1 };
let drawerSpacerEl = null;
let drawerWindowEl = null;
let drawerSpacerHeight = -1;
let drawerViewHeight = 0;
let drawerFavCache = { playlistId: null, channelsRef: null, favVersion: -1, list: [] };
let drawerLoadSeq = 0;
let inPlayerNavDepth = 0;
let isExtensionReady = false;
let epgRequestId = 0;
let epgActiveListener = null;
let epgActiveTimer = null;
let epgLoaded = false;
const DRAWER_ROW_H = 58;
const DRAWER_OVERSCAN = 8;
let mvLayout = 1;
let mvBarOpen = false;
let mvFocusedSlot = 0;
let mvSyncingAudio = false;
let drawerTargetSlot = 0;
const mvSlots = [
  { index: 0, channel: null, playlist: null, channels: [], status: 'loading' },
  { index: 1, channel: null, playlist: null, channels: [], status: 'loading', el: null, video: null, iframe: null, loadingEl: null, errorEl: null, errorDesc: null, retryBtn: null, barEl: null, emptyEl: null, controller: null },
  { index: 2, channel: null, playlist: null, channels: [], status: 'loading', el: null, video: null, iframe: null, loadingEl: null, errorEl: null, errorDesc: null, retryBtn: null, barEl: null, emptyEl: null, controller: null },
  { index: 3, channel: null, playlist: null, channels: [], status: 'loading', el: null, video: null, iframe: null, loadingEl: null, errorEl: null, errorDesc: null, retryBtn: null, barEl: null, emptyEl: null, controller: null },
];
let primaryController = null;
// Return the current page origin for same-origin extension postMessage calls
function getMessageOrigin() {
  return window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*';
}
// Detect Companion Extension when content.js signals ready and retry pending EPG lookup
window.addEventListener('message', event => {
  const targetOrigin = getMessageOrigin();
  if (event.source !== window || !event.data) return;
  if (targetOrigin !== '*' && event.origin !== targetOrigin) return;
  if (event.data.type === 'OPEN_IPTV_EXTENSION_READY') {
    const wasReady = isExtensionReady;
    isExtensionReady = true;
    const focusedChannel = mvSlots[mvFocusedSlot]?.channel || currentChannel;
    if (!epgLoaded && focusedChannel && (!wasReady || !epgActiveListener)) {
      fetchEpgData(focusedChannel.tvgId || focusedChannel.id);
    }
  }
});
window.postMessage({ type: 'OPEN_IPTV_PING_EXTENSION' }, getMessageOrigin());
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
// Fetch, cache, and deduplicate playlist channel loads with background revalidation
async function getPlaylistChannels(playlist) {
  if (!playlist || (playlist.source !== 'local' && !playlist.url)) return [];
  if (playlistCache.has(playlist.id)) return playlistCache.get(playlist.id);
  if (playlistLoadPromises.has(playlist.id)) return playlistLoadPromises.get(playlist.id);
  const promise = loadPlaylistChannels(playlist, {
    onRevalidate: freshChannels => {
      playlistCache.set(playlist.id, freshChannels);
      applyHydratedPlaylistChannels(playlist, freshChannels, { isRevalidate: true });
    },
  }).then(chs => {
    playlistCache.set(playlist.id, chs);
    return chs;
  }).finally(() => {
    playlistLoadPromises.delete(playlist.id);
  });
  playlistLoadPromises.set(playlist.id, promise);
  return promise;
}
// Update active slots, switcher controls, and open drawer when full playlist channels arrive
function applyHydratedPlaylistChannels(playlist, channels, { isRevalidate = false } = {}) {
  if (!playlist || !Array.isArray(channels)) return;
  for (const slot of mvSlots) {
    if (slot.playlist?.id === playlist.id) {
      slot.channels = channels;
    }
  }
  if (currentPlaylist?.id === playlist.id) {
    currentPlaylistChannels = channels;
    updateSwitcherControls();
  }
  if (drawerOpen && drawerPlaylist?.id === playlist.id) {
    drawerChannels = channels;
    refreshDrawerList({ scrollTo: isRevalidate ? 'keep' : 'active-or-keep' });
  }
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
    if (drawerOpen) refreshDrawerList({ scrollTo: 'keep' });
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
  if (DOM.mvToggleBtn) DOM.mvToggleBtn.hidden = !canShowDrawer;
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
// Update the player header status badge from verified runtime stream state
function updateHeaderStatusBadge(status) {
  if (!DOM.headerLiveBadge) return;
  const wrap = DOM.headerLiveBadge.parentElement;
  const config = {
    live: { label: 'LIVE', icon: '' },
    vod: { label: 'VOD', icon: 'fa-solid fa-play' },
    offline: { label: 'OFFLINE', icon: '' },
    unavailable: { label: 'UNAVAILABLE', icon: 'fa-solid fa-circle-exclamation' },
  }[status];
  if (!config) {
    DOM.headerLiveBadge.hidden = true;
    if (wrap) wrap.hidden = true;
    return;
  }
  DOM.headerLiveBadge.innerHTML = config.icon
    ? `<i class="${config.icon}" aria-hidden="true"></i>${config.label}`
    : config.label;
  DOM.headerLiveBadge.className = `player-header-live${status !== 'live' ? ` is-${status}` : ''}`;
  DOM.headerLiveBadge.hidden = false;
  if (wrap) wrap.hidden = false;
}
// Record verified runtime status for a slot and refresh header when focused
function handleSlotStatusChange(slotIndex, status) {
  const slot = mvSlots[slotIndex];
  if (!slot) return;
  slot.status = status || 'loading';
  if (slotIndex === mvFocusedSlot) updateHeaderStatusBadge(slot.status);
}
// Sync header, channel info, favorite button, and EPG to the focused slot
function syncFocusedMetadata(slotIndex) {
  const slot = mvSlots[slotIndex];
  if (!slot?.channel) return;
  currentChannel = slot.channel;
  currentPlaylist = slot.playlist;
  currentPlaylistChannels = slot.channels;
  document.title = `${slot.channel.name} | Open IPTV`;
  syncFavoriteButton();
  populateHeader(slot.channel);
  updateHeaderStatusBadge(slot.status);
  populateInfoPanel(slot.channel);
  updateSwitcherControls();
  resetEpgPanel();
  fetchEpgData(slot.channel.tvgId || slot.channel.id);
}
// Return the <video> element owned by the given slot index
function getSlotVideo(slotIndex) {
  return slotIndex === 0 ? DOM.video : mvSlots[slotIndex]?.video || null;
}
// Sync Multi-View slot focus rings, audio icons, overlay bars, and empty states
function syncMultiViewSlotUI() {
  const isMV = mvLayout > 1;
  if (DOM.mvSlot0) {
    const ch0 = mvSlots[0].channel;
    const focused0 = isMV && mvFocusedSlot === 0 && Boolean(ch0);
    DOM.mvSlot0.classList.toggle('mv-focused', focused0);
    if (DOM.mvEmpty0) DOM.mvEmpty0.hidden = !isMV || Boolean(ch0);
    if (DOM.mvBar0) {
      DOM.mvBar0.hidden = !isMV || !ch0;
      const nameEl = DOM.mvBar0.querySelector('.mv-tile-name');
      if (nameEl) nameEl.textContent = ch0?.name || '';
      const audioIcon = DOM.mvBar0.querySelector('.mv-audio-pill i');
      if (audioIcon) audioIcon.className = `fa-solid ${focused0 && !DOM.video?.muted ? 'fa-volume-high' : 'fa-volume-xmark'}`;
    }
  }
  for (let i = 1; i < mvSlots.length; i++) {
    const slot = mvSlots[i];
    if (!slot.el) continue;
    const ch = slot.channel;
    const focused = isMV && mvFocusedSlot === i && Boolean(ch);
    slot.el.classList.toggle('mv-focused', focused);
    if (slot.emptyEl) slot.emptyEl.hidden = Boolean(ch);
    if (slot.barEl) {
      slot.barEl.hidden = !ch;
      const nameEl = slot.barEl.querySelector('.mv-tile-name');
      if (nameEl) nameEl.textContent = ch?.name || '';
      const audioIcon = slot.barEl.querySelector('.mv-audio-pill i');
      if (audioIcon) audioIcon.className = `fa-solid ${focused && !slot.video?.muted ? 'fa-volume-high' : 'fa-volume-xmark'}`;
    }
  }
}
// Enforce single-screen audio focus across active Multi-View slots
function setFocusedSlot(slotIndex, { toggleMuteIfSame = false } = {}) {
  if (slotIndex < 0 || slotIndex >= mvLayout || !mvSlots[slotIndex]?.channel) return;
  if (toggleMuteIfSame && slotIndex === mvFocusedSlot) {
    const v = getSlotVideo(slotIndex);
    if (v) {
      mvSyncingAudio = true;
      v.muted = !v.muted;
      mvSyncingAudio = false;
    }
    syncMultiViewSlotUI();
    return;
  }
  mvFocusedSlot = slotIndex;
  mvSyncingAudio = true;
  for (let i = 0; i < mvLayout; i++) {
    const v = getSlotVideo(i);
    if (v) v.muted = i !== mvFocusedSlot;
  }
  mvSyncingAudio = false;
  syncMultiViewSlotUI();
  syncFocusedMetadata(mvFocusedSlot);
}
// Stop playback and release active stream engine resources on primary Slot 0
function stopPrimaryPlayback() {
  primaryController?.stop();
  mvSlots[0].status = 'loading';
  if (mvFocusedSlot === 0) updateHeaderStatusBadge('loading');
  hideLoading();
  hideError();
}
// Stop playback and release active stream engine resources on a secondary slot
function stopSecondarySlotPlayback(slot) {
  if (!slot) return;
  slot.controller?.stop();
  slot.status = 'loading';
  if (mvFocusedSlot === slot.index) updateHeaderStatusBadge('loading');
  slot.loadingEl?.classList.add('hidden');
  slot.errorEl?.classList.remove('visible');
}
// Show an error overlay inside a secondary Multi-View tile
function showSecondarySlotError(slot, message, showRetry = true) {
  slot.loadingEl?.classList.add('hidden');
  slot.errorEl?.classList.add('visible');
  if (slot.errorDesc) slot.errorDesc.innerHTML = message;
  if (slot.retryBtn) slot.retryBtn.style.display = showRetry ? '' : 'none';
}
// Start playback inside a secondary Multi-View tile via unified stream engine
function startSecondarySlotPlayback(slot) {
  if (!slot?.channel || !slot.controller) return;
  mvSyncingAudio = true;
  slot.controller.play(slot.channel, { muted: slot.index !== mvFocusedSlot });
  mvSyncingAudio = false;
}
// Create and mount the tile DOM for a secondary Multi-View slot
function ensureSecondarySlotDom(index) {
  const slot = mvSlots[index];
  if (!slot || slot.el || !DOM.mvGrid) return;
  const el = document.createElement('div');
  el.className = 'mv-slot mv-slot--secondary';
  el.dataset.slot = String(index);
  el.innerHTML = `
    <video controls playsinline aria-label="Screen ${index + 1} player"></video>
    <iframe class="player-iframe-hidden" allowfullscreen allow="autoplay; encrypted-media"></iframe>
    <div class="video-loading hidden" role="status" aria-live="polite">
      <div class="loading-spinner" aria-hidden="true"></div>
      <span class="loading-label">Connecting...</span>
    </div>
    <div class="video-error" role="alert" aria-live="assertive">
      <div class="video-error__icon"><i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i></div>
      <div class="video-error__title">Stream Unavailable</div>
      <p class="video-error__desc">The stream could not be loaded.</p>
      <button class="btn btn-primary mv-retry-btn" type="button"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> Retry</button>
    </div>
    <div class="mv-tile-bar" hidden>
      <button class="mv-audio-pill" type="button" data-mv-action="audio" data-slot="${index}" title="Switch audio to Screen ${index + 1}">
        <i class="fa-solid fa-volume-xmark" aria-hidden="true"></i>
        <span class="mv-tile-name"></span>
      </button>
      <div class="mv-tile-actions">
        <button class="mv-tile-btn" type="button" data-mv-action="swap" data-slot="${index}" aria-label="Change channel" title="Change channel">
          <i class="fa-solid fa-list-ul" aria-hidden="true"></i>
        </button>
        <button class="mv-tile-btn" type="button" data-mv-action="expand" data-slot="${index}" aria-label="Expand to single view" title="Expand to single view">
          <i class="fa-solid fa-expand" aria-hidden="true"></i>
        </button>
        <button class="mv-tile-btn" type="button" data-mv-action="clear" data-slot="${index}" aria-label="Clear screen" title="Clear screen">
          <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
      </div>
    </div>
    <button class="mv-empty-slot" type="button" data-mv-action="swap" data-slot="${index}">
      <span class="mv-empty-icon"><i class="fa-solid fa-plus" aria-hidden="true"></i></span>
      <span class="mv-empty-label">Add Channel · Screen ${index + 1}</span>
    </button>
  `;
  slot.el = el;
  slot.video = el.querySelector('video');
  slot.iframe = el.querySelector('iframe');
  slot.loadingEl = el.querySelector('.video-loading');
  slot.errorEl = el.querySelector('.video-error');
  slot.errorDesc = el.querySelector('.video-error__desc');
  slot.retryBtn = el.querySelector('.mv-retry-btn');
  slot.barEl = el.querySelector('.mv-tile-bar');
  slot.emptyEl = el.querySelector('.mv-empty-slot');
  slot.controller = createStreamController({
    video: slot.video,
    iframe: slot.iframe,
    isMultiView: true,
    getExtensionReady: () => isExtensionReady,
    onLoading: () => {
      slot.loadingEl?.classList.remove('hidden');
      slot.errorEl?.classList.remove('visible');
    },
    onReady: () => slot.loadingEl?.classList.add('hidden'),
    onStatusChange: status => handleSlotStatusChange(index, status),
    onError: (msg, showRetry) => showSecondarySlotError(slot, msg, showRetry),
    onErrorUpdate: msg => { if (slot.errorDesc) slot.errorDesc.innerHTML = msg; },
  });
  slot.retryBtn?.addEventListener('click', () => {
    if (slot.channel) startSecondarySlotPlayback(slot);
  });
  slot.video?.addEventListener('volumechange', () => {
    if (mvLayout <= 1 || mvSyncingAudio || !slot.channel) return;
    if (!slot.video.muted && mvFocusedSlot !== index) setFocusedSlot(index);
    else if (mvFocusedSlot === index) syncMultiViewSlotUI();
  });
  DOM.mvGrid.appendChild(el);
}
// Destroy playback and remove DOM for a secondary Multi-View slot
function destroySecondarySlot(index) {
  const slot = mvSlots[index];
  if (!slot) return;
  stopSecondarySlotPlayback(slot);
  slot.el?.remove();
  slot.channel = null;
  slot.playlist = null;
  slot.channels = [];
  slot.status = 'loading';
  slot.el = null;
  slot.video = null;
  slot.iframe = null;
  slot.loadingEl = null;
  slot.errorEl = null;
  slot.errorDesc = null;
  slot.retryBtn = null;
  slot.barEl = null;
  slot.emptyEl = null;
  slot.controller = null;
}
// Sync Multi-View toolbar visibility and header toggle button state
function syncMultiViewToolbarUI() {
  if (DOM.mvToolbar) DOM.mvToolbar.hidden = !mvBarOpen;
  if (DOM.mvToggleBtn) {
    DOM.mvToggleBtn.classList.toggle('active', mvBarOpen || mvLayout > 1);
    DOM.mvToggleBtn.setAttribute('aria-pressed', String(mvBarOpen));
  }
  DOM.mvToolbar?.querySelectorAll('.mv-layout-btn').forEach(btn => {
    const active = Number(btn.dataset.layout) === mvLayout;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}
// Switch active Multi-View screen count (1, 2, or 4) without resetting existing slots
function setMultiViewLayout(nextLayout) {
  if (![1, 2, 4].includes(nextLayout) || nextLayout === mvLayout) {
    syncMultiViewToolbarUI();
    return;
  }
  mvLayout = nextLayout;
  if (DOM.mvGrid) DOM.mvGrid.className = `mv-grid mv-layout-${mvLayout}`;
  DOM.mainContent?.classList.toggle('is-multiview', mvLayout > 1);
  primaryController?.setMultiView(mvLayout > 1);

  if (mvLayout === 1) {
    const target = mvSlots[mvFocusedSlot]?.channel ? mvSlots[mvFocusedSlot] : mvSlots.find(s => s.channel);
    const shouldPromoteToSlot0 = target && (target.index !== 0 || !mvSlots[0].channel);
    const promoted = shouldPromoteToSlot0 ? { channel: target.channel, playlist: target.playlist, channels: target.channels } : null;
    for (let i = 1; i < mvSlots.length; i++) destroySecondarySlot(i);
    mvFocusedSlot = 0;
    if (promoted) {
      loadChannelIntoPlayer(promoted.channel, promoted.playlist, promoted.channels, { pushHistory: true });
    } else if (mvSlots[0].channel) {
      mvSyncingAudio = true;
      if (DOM.video) DOM.video.muted = false;
      mvSyncingAudio = false;
      syncFocusedMetadata(0);
    }
    syncMultiViewSlotUI();
    syncMultiViewToolbarUI();
    return;
  }

  for (let i = mvLayout; i < mvSlots.length; i++) destroySecondarySlot(i);
  for (let i = 1; i < mvLayout; i++) ensureSecondarySlotDom(i);
  if (mvFocusedSlot >= mvLayout || !mvSlots[mvFocusedSlot]?.channel) {
    const firstFilled = mvSlots.slice(0, mvLayout).findIndex(s => s.channel);
    mvFocusedSlot = firstFilled >= 0 ? firstFilled : 0;
  }
  mvSyncingAudio = true;
  for (let i = 0; i < mvLayout; i++) {
    const v = getSlotVideo(i);
    if (v) v.muted = i !== mvFocusedSlot;
  }
  mvSyncingAudio = false;
  syncMultiViewSlotUI();
  syncMultiViewToolbarUI();
  syncFocusedMetadata(mvFocusedSlot);
}
// Load a chosen channel into a specific Multi-View slot (0..3)
function assignChannelToSlot(slotIndex, channel, playlist, channels, options = {}) {
  if (slotIndex === 0) {
    mvSlots[0].channel = channel;
    mvSlots[0].playlist = playlist;
    mvSlots[0].channels = channels;
    mvSlots[0].status = 'loading';
    if (mvLayout === 1) {
      loadChannelIntoPlayer(channel, playlist, channels, { pushHistory: true, ...options });
      return;
    }
    mvSyncingAudio = true;
    startPlayback(channel, { muted: mvFocusedSlot !== 0 });
    mvSyncingAudio = false;
    if (!mvSlots[mvFocusedSlot]?.channel || mvFocusedSlot === 0) {
      setFocusedSlot(0);
    } else {
      syncMultiViewSlotUI();
    }
    return;
  }
  const slot = mvSlots[slotIndex];
  if (!slot) return;
  slot.channel = channel;
  slot.playlist = playlist;
  slot.channels = channels;
  slot.status = 'loading';
  ensureSecondarySlotDom(slotIndex);
  startSecondarySlotPlayback(slot);
  if (!mvSlots[mvFocusedSlot]?.channel) {
    setFocusedSlot(slotIndex);
  } else {
    syncMultiViewSlotUI();
    if (mvFocusedSlot === slotIndex) syncFocusedMetadata(slotIndex);
  }
}
// Clear a Multi-View slot or return to 1 Screen if it is the last active channel
function clearSlot(slotIndex) {
  const filled = mvSlots.slice(0, mvLayout).filter(s => s.channel);
  if (filled.length <= 1) {
    setMultiViewLayout(1);
    return;
  }
  if (slotIndex === 0) {
    stopPrimaryPlayback();
    mvSlots[0].channel = null;
    mvSlots[0].playlist = null;
    mvSlots[0].channels = [];
  } else {
    stopSecondarySlotPlayback(mvSlots[slotIndex]);
    mvSlots[slotIndex].channel = null;
    mvSlots[slotIndex].playlist = null;
    mvSlots[slotIndex].channels = [];
  }
  if (mvFocusedSlot === slotIndex) {
    const nextFilled = mvSlots.slice(0, mvLayout).findIndex(s => s.channel);
    if (nextFilled >= 0) setFocusedSlot(nextFilled);
  } else {
    syncMultiViewSlotUI();
  }
}
// Promote any Multi-View slot to full 1-Screen playback
function expandSlotToSingle(slotIndex) {
  if (!mvSlots[slotIndex]?.channel) return;
  mvFocusedSlot = slotIndex;
  setMultiViewLayout(1);
}
// Switch active channel in-place without reloading the page
function loadChannelIntoPlayer(channel, playlist, channels, { pushHistory = false, refreshDrawer = true } = {}) {
  mvSlots[0].channel = channel;
  mvSlots[0].playlist = playlist;
  mvSlots[0].channels = channels;
  mvSlots[0].status = 'loading';
  mvFocusedSlot = 0;
  if (pushHistory && playlist?.slug) {
    const nextDepth = inPlayerNavDepth + 1;
    window.history.pushState(
      { playlistSlug: playlist.slug, channelSlug: channel.slug, navDepth: nextDepth },
      '',
      `/watch/${encodeURIComponent(playlist.slug)}/${encodeURIComponent(channel.slug)}`
    );
    inPlayerNavDepth = nextDepth;
  }
  syncFocusedMetadata(0);
  startPlayback(channel);
  syncMultiViewSlotUI();
  if (drawerOpen && refreshDrawer) renderDrawerVirtualWindow(true);
}
// Align the visible drawer with the target slot playlist and scroll to active in a single render
function syncDrawerToCurrentPlaylist() {
  if (!drawerOpen) return;
  const targetSlot = mvLayout > 1 ? mvSlots[drawerTargetSlot] : mvSlots[0];
  const targetPlaylist = targetSlot?.playlist || currentPlaylist;
  const targetChannels = targetSlot?.channels?.length ? targetSlot.channels : currentPlaylistChannels;
  if (drawerPlaylist?.id !== targetPlaylist?.id) {
    drawerPlaylist = targetPlaylist;
    drawerChannels = targetChannels;
    populateDrawerPlaylistSelect();
    refreshDrawerList({ scrollTo: 'active-or-keep' });
    return;
  }
  scrollDrawerToActive();
}
// Step to the previous or next channel for the active drawer target slot
function stepChannel(delta) {
  const slotIdx = drawerOpen && mvLayout > 1 ? drawerTargetSlot : mvFocusedSlot;
  const slot = mvSlots[slotIdx];
  const list = slot?.channels?.length ? slot.channels : currentPlaylistChannels;
  const ch = slot?.channel || currentChannel;
  const pl = slot?.playlist || currentPlaylist;
  if (list.length <= 1 || !ch) return;
  const idx = list.findIndex(c => c.id === ch.id);
  if (idx === -1) return;
  const nextCh = list[(idx + delta + list.length) % list.length];
  assignChannelToSlot(slotIdx, nextCh, pl, list, { refreshDrawer: false });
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
  drawerSpacerEl = null;
  drawerWindowEl = null;
  drawerSpacerHeight = -1;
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
// Create or reuse cached virtual list spacer and window elements
function ensureDrawerVirtualNodes(listEl) {
  if (drawerSpacerEl && drawerWindowEl && drawerSpacerEl.parentElement === listEl) {
    return { spacer: drawerSpacerEl, windowEl: drawerWindowEl };
  }
  listEl.innerHTML = '';
  drawerSpacerEl = document.createElement('div');
  drawerSpacerEl.className = 'drawer-list-spacer';
  drawerWindowEl = document.createElement('div');
  drawerWindowEl.className = 'drawer-list-window';
  drawerSpacerEl.appendChild(drawerWindowEl);
  listEl.appendChild(drawerSpacerEl);
  drawerSpacerHeight = -1;
  return { spacer: drawerSpacerEl, windowEl: drawerWindowEl };
}
// Return cached favorite channels for the currently displayed drawer playlist
function getDrawerFavChannels() {
  const plId = drawerPlaylist?.id || null;
  const ver = getFavoritesVersion();
  if (drawerFavCache.playlistId === plId && drawerFavCache.channelsRef === drawerChannels && drawerFavCache.favVersion === ver) {
    return drawerFavCache.list;
  }
  const favSet = getFavorites();
  const list = plId ? drawerChannels.filter(ch => favSet.has(makeFavoriteKey(plId, ch.id))) : [];
  drawerFavCache = { playlistId: plId, channelsRef: drawerChannels, favVersion: ver, list };
  return list;
}
// Compute target scrollTop to center the active channel in the drawer viewport
function getActiveDrawerScrollTop(viewH) {
  const targetSlot = mvLayout > 1 ? mvSlots[drawerTargetSlot] : mvSlots[0];
  const activeCh = targetSlot?.channel || currentChannel;
  const activePl = targetSlot?.playlist || currentPlaylist;
  if (drawerPlaylist?.id !== activePl?.id || !activeCh) return null;
  const idx = drawerFiltered.findIndex(ch => ch.id === activeCh.id);
  if (idx === -1) return null;
  return Math.max(0, idx * DRAWER_ROW_H - viewH / 2 + DRAWER_ROW_H / 2);
}
// Build a single DOM row for the virtualized channel drawer
function createDrawerRow(ch, index, favSet) {
  const targetSlot = mvLayout > 1 ? mvSlots[drawerTargetSlot] : mvSlots[0];
  const activeChannel = targetSlot?.channel || null;
  const activePlaylist = targetSlot?.playlist || null;
  const isActive = drawerPlaylist?.id === activePlaylist?.id && ch.id === activeChannel?.id;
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
  const safeLogo = isSafeImageUrl(ch.logo) && !hasFailedLogo(ch.logo) ? ch.logo.trim() : '';
  if (safeLogo) {
    const img = document.createElement('img');
    img.className = 'drawer-item-logo';
    img.src = safeLogo;
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    initSpan.style.display = 'none';
    img.onerror = () => {
      markLogoFailed(safeLogo);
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
// Render only the visible slice of drawer channels without write-before-read thrashing
function renderDrawerVirtualWindow(force = false, metrics = null) {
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

  let viewH = metrics?.viewH ?? drawerViewHeight;
  if (!viewH) {
    const measured = listEl.clientHeight;
    viewH = measured || 600;
    if (measured > 0) drawerViewHeight = measured;
  }
  const scrollTop = metrics?.scrollTop !== undefined ? metrics.scrollTop : listEl.scrollTop;
  const totalHeight = drawerFiltered.length * DRAWER_ROW_H;
  const start = Math.max(0, Math.floor(scrollTop / DRAWER_ROW_H) - DRAWER_OVERSCAN);
  const end = Math.min(drawerFiltered.length, Math.ceil((scrollTop + viewH) / DRAWER_ROW_H) + DRAWER_OVERSCAN);
  if (!force && drawerSpacerEl && drawerWindowEl && start === drawerRenderedRange.start && end === drawerRenderedRange.end && totalHeight === drawerSpacerHeight) {
    return;
  }

  const { spacer, windowEl } = ensureDrawerVirtualNodes(listEl);
  if (totalHeight !== drawerSpacerHeight) {
    spacer.style.height = `${totalHeight}px`;
    drawerSpacerHeight = totalHeight;
  }
  if (metrics?.applyScrollTop) {
    listEl.scrollTop = scrollTop;
  }

  drawerRenderedRange = { start, end };
  windowEl.style.transform = `translateY(${start * DRAWER_ROW_H}px)`;
  const favSet = getFavorites();
  const frag = document.createDocumentFragment();
  for (let i = start; i < end; i++) {
    frag.appendChild(createDrawerRow(drawerFiltered[i], i, favSet));
  }
  windowEl.replaceChildren(frag);
}
// Recompute drawer tabs, search filtering, target scroll position, and visible rows in one pass
function refreshDrawerList(options = {}) {
  const scrollTo = typeof options === 'boolean' ? (options ? 'top' : 'keep') : (options.scrollTo || 'keep');
  const favChannels = getDrawerFavChannels();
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
    ? base.filter(ch => {
      if (ch.searchIndex !== undefined) return ch.searchIndex.includes(q);
      return (ch.searchName && ch.searchName.includes(q)) ||
        (ch.country && ch.country.toLowerCase().includes(q)) ||
        ch.categories.some(c => c.includes(q));
    })
    : base;
  drawerRenderedRange = { start: -1, end: -1 };
  if (drawerFiltered.length === 0 || !DOM.drawerList) {
    renderDrawerVirtualWindow(true);
    return;
  }

  const measured = DOM.drawerList.clientHeight;
  const viewH = measured || drawerViewHeight || 600;
  if (measured > 0) drawerViewHeight = measured;
  const currentScrollTop = scrollTo === 'keep' || scrollTo === 'active-or-keep' ? DOM.drawerList.scrollTop : 0;
  let targetScrollTop = currentScrollTop;
  if (scrollTo === 'top') {
    targetScrollTop = 0;
  } else if (scrollTo === 'active-or-top') {
    const activeTop = getActiveDrawerScrollTop(viewH);
    targetScrollTop = activeTop !== null ? activeTop : 0;
  } else if (scrollTo === 'active-or-keep') {
    const activeTop = getActiveDrawerScrollTop(viewH);
    if (activeTop !== null) targetScrollTop = activeTop;
  }
  const maxScrollTop = Math.max(0, drawerFiltered.length * DRAWER_ROW_H - viewH);
  targetScrollTop = Math.min(Math.max(0, targetScrollTop), maxScrollTop);

  renderDrawerVirtualWindow(true, { viewH, scrollTop: targetScrollTop, applyScrollTop: scrollTo !== 'keep' });
}
// Scroll drawer list so the currently active channel for the target slot is centered
function scrollDrawerToActive() {
  const listEl = DOM.drawerList;
  if (!listEl || drawerFiltered.length === 0) return;
  const measured = listEl.clientHeight;
  const viewH = measured || drawerViewHeight || 600;
  if (measured > 0) drawerViewHeight = measured;
  const activeTop = getActiveDrawerScrollTop(viewH);
  if (activeTop === null) {
    renderDrawerVirtualWindow(true, { viewH, scrollTop: listEl.scrollTop, applyScrollTop: false });
    return;
  }
  const maxScrollTop = Math.max(0, drawerFiltered.length * DRAWER_ROW_H - viewH);
  const clampedTop = Math.min(Math.max(0, activeTop), maxScrollTop);
  renderDrawerVirtualWindow(true, { viewH, scrollTop: clampedTop, applyScrollTop: true });
}
// Switch which playlist is displayed inside the channel drawer
async function switchDrawerPlaylist(playlistId) {
  const target = getPlaylists().find(p => p.id === playlistId);
  if (!target) return;
  const seq = ++drawerLoadSeq;
  drawerPlaylist = target;
  if (playlistCache.has(target.id)) {
    drawerChannels = playlistCache.get(target.id);
    refreshDrawerList({ scrollTo: 'active-or-top' });
    return;
  }
  if (DOM.drawerAllCount) DOM.drawerAllCount.textContent = '...';
  if (DOM.drawerFavCount) DOM.drawerFavCount.textContent = '...';
  renderDrawerMessage(null, 'Loading playlist...', true);
  try {
    const chs = await getPlaylistChannels(target);
    if (seq !== drawerLoadSeq) return;
    drawerChannels = chs;
    refreshDrawerList({ scrollTo: 'active-or-top' });
  } catch {
    if (seq !== drawerLoadSeq) return;
    drawerChannels = [];
    drawerFiltered = [];
    if (DOM.drawerAllCount) DOM.drawerAllCount.textContent = '0';
    if (DOM.drawerFavCount) DOM.drawerFavCount.textContent = '0';
    renderDrawerMessage('fa-solid fa-circle-exclamation', 'Failed to load playlist.');
  }
}
// Open the slide-out channel switcher drawer for the specified slot without double-rendering
function openDrawer(slotIndex = mvFocusedSlot) {
  if (!DOM.drawer || !DOM.drawerBackdrop) return;
  drawerOpen = true;
  drawerTargetSlot = mvLayout > 1 ? slotIndex : 0;
  const targetSlot = mvSlots[drawerTargetSlot];
  const preferredPlaylist = targetSlot?.playlist || currentPlaylist;
  const preferredChannels = targetSlot?.channels?.length ? targetSlot.channels : currentPlaylistChannels;
  if (!drawerPlaylist || drawerPlaylist.id !== preferredPlaylist?.id) {
    drawerPlaylist = preferredPlaylist;
    drawerChannels = preferredChannels;
  } else if (preferredPlaylist?.id && playlistCache.has(preferredPlaylist.id)) {
    drawerChannels = playlistCache.get(preferredPlaylist.id);
  }
  if (DOM.drawerTargetBanner && DOM.drawerTargetLabel) {
    DOM.drawerTargetBanner.hidden = mvLayout <= 1;
    DOM.drawerTargetLabel.textContent = `Selecting channel for Screen ${drawerTargetSlot + 1}`;
  }
  populateDrawerPlaylistSelect();
  DOM.drawerBackdrop.hidden = false;
  DOM.drawer.hidden = false;
  if (DOM.openDrawerBtn) {
    DOM.openDrawerBtn.classList.add('active');
    DOM.openDrawerBtn.setAttribute('aria-pressed', 'true');
    DOM.openDrawerBtn.title = 'Close channel list';
  }
  const isHydrating = Boolean(drawerPlaylist?.id && !playlistCache.has(drawerPlaylist.id) && playlistLoadPromises.has(drawerPlaylist.id));
  if (isHydrating) {
    if (DOM.drawerAllCount) DOM.drawerAllCount.textContent = '...';
    if (DOM.drawerFavCount) DOM.drawerFavCount.textContent = '...';
    renderDrawerMessage(null, 'Loading playlist...', true);
  } else {
    refreshDrawerList({ scrollTo: 'active-or-keep' });
  }
  requestAnimationFrame(() => {
    if (!drawerOpen) return;
    DOM.drawerBackdrop.classList.add('open');
    DOM.drawer.classList.add('open');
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
// Wire up switcher controls, Multi-View, drawer interactions, and browser history navigation
function bindSwitcherAndDrawer() {
  DOM.prevBtn?.addEventListener('click', () => stepChannel(-1));
  DOM.nextBtn?.addEventListener('click', () => stepChannel(1));
  DOM.openDrawerBtn?.addEventListener('click', () => (drawerOpen ? closeDrawer() : openDrawer(mvFocusedSlot)));
  DOM.mvToggleBtn?.addEventListener('click', () => {
    mvBarOpen = !mvBarOpen;
    syncMultiViewToolbarUI();
  });
  DOM.mvToolbarHide?.addEventListener('click', () => {
    mvBarOpen = false;
    syncMultiViewToolbarUI();
  });
  DOM.mvToolbar?.addEventListener('click', e => {
    const btn = e.target.closest('.mv-layout-btn');
    if (!btn) return;
    setMultiViewLayout(Number(btn.dataset.layout));
  });
  DOM.mvGrid?.addEventListener('click', e => {
    const actionBtn = e.target.closest('[data-mv-action]');
    if (actionBtn) {
      const action = actionBtn.dataset.mvAction;
      const slotIdx = Number(actionBtn.dataset.slot);
      if (action === 'audio') setFocusedSlot(slotIdx, { toggleMuteIfSame: true });
      else if (action === 'swap') openDrawer(slotIdx);
      else if (action === 'expand') expandSlotToSingle(slotIdx);
      else if (action === 'clear') clearSlot(slotIdx);
      return;
    }
    if (mvLayout <= 1 || e.target.closest('button, a')) return;
    const slotEl = e.target.closest('.mv-slot');
    if (!slotEl) return;
    const slotIdx = Number(slotEl.dataset.slot);
    if (mvSlots[slotIdx]?.channel && slotIdx !== mvFocusedSlot) setFocusedSlot(slotIdx);
  });
  DOM.video?.addEventListener('volumechange', () => {
    if (mvLayout <= 1 || mvSyncingAudio || !mvSlots[0].channel) return;
    if (!DOM.video.muted && mvFocusedSlot !== 0) setFocusedSlot(0);
    else if (mvFocusedSlot === 0) syncMultiViewSlotUI();
  });
  DOM.drawerCloseBtn?.addEventListener('click', () => closeDrawer());
  DOM.drawerBackdrop?.addEventListener('click', () => closeDrawer());
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && drawerOpen) closeDrawer();
  });
  DOM.drawerPlaylistSelect?.addEventListener('change', e => switchDrawerPlaylist(e.target.value));
  DOM.drawerTabAll?.addEventListener('click', () => {
    if (drawerMode === 'all') return;
    drawerMode = 'all';
    refreshDrawerList({ scrollTo: 'active-or-top' });
  });
  DOM.drawerTabFav?.addEventListener('click', () => {
    if (drawerMode === 'fav') return;
    drawerMode = 'fav';
    refreshDrawerList({ scrollTo: 'active-or-top' });
  });
  let searchTimer;
  DOM.drawerSearch?.addEventListener('input', e => {
    const val = e.target.value;
    if (DOM.drawerSearchClear) DOM.drawerSearchClear.hidden = val.length === 0;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      drawerQuery = val;
      refreshDrawerList({ scrollTo: 'top' });
    }, 120);
  });
  DOM.drawerSearchClear?.addEventListener('click', () => {
    if (DOM.drawerSearch) {
      DOM.drawerSearch.value = '';
      DOM.drawerSearch.focus();
    }
    if (DOM.drawerSearchClear) DOM.drawerSearchClear.hidden = true;
    drawerQuery = '';
    refreshDrawerList({ scrollTo: 'active-or-top' });
  });
  window.addEventListener('resize', () => {
    drawerViewHeight = 0;
    if (drawerOpen) renderDrawerVirtualWindow(false);
  });
  window.addEventListener('storage', e => {
    if (e.key === 'open-iptv-favorites' || e.key === null) {
      syncFavoriteButton();
      if (drawerOpen) refreshDrawerList({ scrollTo: 'keep' });
    }
  });
  window.addEventListener('pageshow', e => {
    if (e.persisted) {
      syncFavoriteButton();
      if (drawerOpen) refreshDrawerList({ scrollTo: 'keep' });
    }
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
    const targetSlot = mvSlots[drawerTargetSlot];
    if (ch.id === targetSlot?.channel?.id && drawerPlaylist.id === targetSlot?.playlist?.id) {
      closeDrawer();
      return;
    }
    assignChannelToSlot(drawerTargetSlot, ch, drawerPlaylist, drawerChannels);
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
        if (mvLayout > 1) {
          for (let i = 1; i < mvSlots.length; i++) destroySecondarySlot(i);
          mvLayout = 1;
          if (DOM.mvGrid) DOM.mvGrid.className = 'mv-grid mv-layout-1';
          DOM.mainContent?.classList.remove('is-multiview');
          primaryController?.setMultiView(false);
          syncMultiViewToolbarUI();
        }
        loadChannelIntoPlayer(ch, playlist, chs, { pushHistory: false, refreshDrawer: false });
        syncDrawerToCurrentPlaylist();
      }
    } catch { /* ignore */ }
  });
}
// Initialize player page with instant sessionStorage handoff and async playlist hydration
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
      if (mvSlots[0].channel) startPlayback(mvSlots[0].channel);
    });
  }
  const route = parseWatchPath(window.location.pathname);
  if (!route) {
    window.location.replace('/');
    return;
  }
  const { isCustomRoute, playlistKey, channelSlug } = route;
  const resolvedPlaylist = isCustomRoute ? findPlaylistByKey(playlistKey) : null;
  const handoff = resolvedPlaylist ? consumePlayerHandoff(route, resolvedPlaylist) : null;
  if (handoff) {
    const channel = handoff.channel;
    if (resolvedPlaylist.slug && (resolvedPlaylist.slug !== playlistKey || channel.slug !== channelSlug)) {
      window.history.replaceState(null, '', `/watch/${encodeURIComponent(resolvedPlaylist.slug)}/${encodeURIComponent(channel.slug)}`);
    }
    loadChannelIntoPlayer(channel, resolvedPlaylist, [channel], { pushHistory: false });
    if (resolvedPlaylist.url || resolvedPlaylist.source === 'local') {
      if (DOM.openDrawerBtn) DOM.openDrawerBtn.hidden = false;
      if (DOM.mvToggleBtn) DOM.mvToggleBtn.hidden = false;
      getPlaylistChannels(resolvedPlaylist)
        .then(fullChannels => {
          applyHydratedPlaylistChannels(resolvedPlaylist, fullChannels);
        })
        .catch(err => {
          console.warn('Background playlist hydration failed:', err?.message || err);
          updateSwitcherControls();
          if (drawerOpen && drawerPlaylist?.id === resolvedPlaylist.id) {
            refreshDrawerList({ scrollTo: 'active-or-keep' });
          }
        });
    }
    return;
  }
  showLoading();
  try {
    let allChannels = [];
    if (isCustomRoute) {
      if (resolvedPlaylist && (resolvedPlaylist.url || resolvedPlaylist.source === 'local')) {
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
  epgLoaded = false;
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
  if (epgActiveListener) {
    window.removeEventListener('message', epgActiveListener);
    epgActiveListener = null;
  }
  if (epgActiveTimer) {
    clearTimeout(epgActiveTimer);
    epgActiveTimer = null;
  }
  const reqId = ++epgRequestId;
  const targetOrigin = getMessageOrigin();
  const listener = event => {
    if (event.source !== window || !event.data) return;
    if (targetOrigin !== '*' && event.origin !== targetOrigin) return;
    if (event.data.type === 'OPEN_IPTV_EPG_RESPONSE' && event.data.tvgId === tvgId) {
      window.removeEventListener('message', listener);
      if (epgActiveListener === listener) epgActiveListener = null;
      if (epgActiveTimer) {
        clearTimeout(epgActiveTimer);
        epgActiveTimer = null;
      }
      if (reqId !== epgRequestId) return;
      isExtensionReady = true;
      if (event.data.response?.success) {
        epgLoaded = true;
        renderEpg(event.data.response);
      }
    }
  };
  epgActiveListener = listener;
  window.addEventListener('message', listener);
  window.postMessage({ type: 'OPEN_IPTV_GET_EPG', tvgId }, targetOrigin);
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
// Populate channel info panel metadata, logo fallback, badges, and stream URL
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
  const safeLogo = isSafeImageUrl(ch.logo) && !hasFailedLogo(ch.logo) ? ch.logo.trim() : '';
  if (safeLogo && DOM.infoLogo) {
    DOM.infoLogo.src = safeLogo;
    DOM.infoLogo.alt = `${ch.name} logo`;
    DOM.infoLogo.onerror = function () {
      markLogoFailed(safeLogo);
      this.classList.add('errored');
      if (DOM.infoInitials) {
        DOM.infoInitials.style.display = 'flex';
        DOM.infoInitials.textContent = initials;
      }
    };
  } else {
    if (DOM.infoLogo) {
      DOM.infoLogo.removeAttribute('src');
      DOM.infoLogo.style.display = 'none';
    }
    if (DOM.infoInitials) {
      DOM.infoInitials.style.display = 'flex';
      DOM.infoInitials.textContent = initials;
    }
  }
  // Badges
  if (DOM.infoBadges) {
    const badges = [];
    if (mvLayout > 1) {
      badges.push(`<span class="mv-slot-badge"><i class="fa-solid fa-volume-high fa-xs" aria-hidden="true"></i>Screen ${mvFocusedSlot + 1}</span>`);
    }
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
// Lazily initialize and return the primary stream playback controller
function getPrimaryController() {
  if (!primaryController && DOM.video) {
    primaryController = createStreamController({
      video: DOM.video,
      iframe: DOM.iframe,
      isMultiView: mvLayout > 1,
      getExtensionReady: () => isExtensionReady,
      onLoading: showLoading,
      onReady: hideLoading,
      onStatusChange: status => handleSlotStatusChange(0, status),
      onError: (msg, showRetry) => showPlayerError(msg, showRetry),
      onErrorUpdate: msg => { if (DOM.errorDesc) DOM.errorDesc.innerHTML = msg; },
      onToast: showToast,
    });
  }
  return primaryController;
}
// Start playback on primary Slot 0 via the unified stream engine
function startPlayback(channel, options = {}) {
  getPrimaryController()?.play(channel, options);
}
// Loading / Error Overlays
let loadingTimeout;
// Show primary video loading overlay with slow-stream hint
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
// Hide primary video loading overlay
function hideLoading() {
  DOM.loadingOverlay?.classList.add('hidden');
  clearTimeout(loadingTimeout);
}
// Display an error overlay on primary Slot 0
function showPlayerError(message, showRetry = true) {
  hideLoading();
  if (DOM.errorOverlay) DOM.errorOverlay.classList.add('visible');
  if (DOM.errorDesc) DOM.errorDesc.innerHTML = message;
  if (DOM.retryBtn) DOM.retryBtn.style.display = showRetry ? '' : 'none';
}
// Hide primary video error overlay
function hideError() {
  DOM.errorOverlay?.classList.remove('visible');
}
// Boot
document.addEventListener('DOMContentLoaded', init);