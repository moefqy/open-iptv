// player.js — Dedicated player page logic
import { initTheme, toggleTheme } from './theme.js';
import { getInitials, escHtml, showToast, isSafeImageUrl } from './ui.js';
import { formatCategory } from './channels.js';
import { getPlaylists, loadPlaylistChannels } from './playlist.js';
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
let mvLayout = 1;
let mvBarOpen = false;
let mvFocusedSlot = 0;
let mvSyncingAudio = false;
let drawerTargetSlot = 0;
const mvSlots = [
  { index: 0, channel: null, playlist: null, channels: [] },
  { index: 1, channel: null, playlist: null, channels: [], el: null, video: null, iframe: null, loadingEl: null, errorEl: null, errorDesc: null, retryBtn: null, barEl: null, emptyEl: null, hls: null, safariAbort: null },
  { index: 2, channel: null, playlist: null, channels: [], el: null, video: null, iframe: null, loadingEl: null, errorEl: null, errorDesc: null, retryBtn: null, barEl: null, emptyEl: null, hls: null, safariAbort: null },
  { index: 3, channel: null, playlist: null, channels: [], el: null, video: null, iframe: null, loadingEl: null, errorEl: null, errorDesc: null, retryBtn: null, barEl: null, emptyEl: null, hls: null, safariAbort: null },
];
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
// Fetch or read and cache channels for a playlist in memory
async function getPlaylistChannels(playlist) {
  if (!playlist || (playlist.source !== 'local' && !playlist.url)) return [];
  if (playlistCache.has(playlist.id)) return playlistCache.get(playlist.id);
  const chs = await loadPlaylistChannels(playlist);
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
// Stop playback and release HLS/iframe resources on primary Slot 0
function stopPrimaryPlayback() {
  diagnoseRunId++;
  hideLoading();
  hideError();
  if (DOM.video) {
    DOM.video.pause();
    DOM.video.removeAttribute('src');
    DOM.video.load();
  }
  if (hlsInstance) {
    hlsInstance.destroy();
    hlsInstance = null;
  }
  if (safariAbortController) {
    safariAbortController.abort();
    safariAbortController = null;
  }
  if (DOM.iframe) {
    DOM.iframe.style.display = 'none';
    DOM.iframe.src = '';
  }
}
// Stop playback and release HLS/iframe resources on a secondary slot
function stopSecondarySlotPlayback(slot) {
  if (!slot) return;
  if (slot.hls) {
    slot.hls.destroy();
    slot.hls = null;
  }
  if (slot.safariAbort) {
    slot.safariAbort.abort();
    slot.safariAbort = null;
  }
  if (slot.video) {
    slot.video.pause();
    slot.video.removeAttribute('src');
    slot.video.load();
  }
  if (slot.iframe) {
    slot.iframe.style.display = 'none';
    slot.iframe.src = '';
  }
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
// Start lightweight HLS or embed playback inside a secondary Multi-View tile
function startSecondarySlotPlayback(slot) {
  const channel = slot.channel;
  const video = slot.video;
  const iframe = slot.iframe;
  if (!channel || !video) return;
  stopSecondarySlotPlayback(slot);
  slot.loadingEl?.classList.remove('hidden');
  slot.errorEl?.classList.remove('visible');

  let url = channel.url;
  if (/^(?:rtsps?|rtp):\/\//i.test(url)) {
    video.style.display = 'none';
    showSecondarySlotError(slot, 'RTSP/RTP streams cannot play in web browsers.', false);
    return;
  }
  if (isDashUrl(url)) {
    video.style.display = 'none';
    showSecondarySlotError(slot, 'MPEG-DASH (.mpd) streams are not supported here.', false);
    return;
  }
  if (url.startsWith('http://') && url.includes('github.io')) {
    url = url.replace(/^http:\/\//i, 'https://');
  }

  const twitchMatch = url.match(/twitch\.tv\/([a-zA-Z0-9_]+)/);
  if (twitchMatch && iframe) {
    video.style.display = 'none';
    iframe.style.display = 'block';
    iframe.src = `https://player.twitch.tv/?channel=${twitchMatch[1]}&parent=${window.location.hostname}&muted=${slot.index !== mvFocusedSlot}`;
    slot.loadingEl?.classList.add('hidden');
    return;
  }
  const ytMatch = url.match(/(?:youtube\.com|youtu\.be)/i);
  if (ytMatch) {
    video.style.display = 'none';
    let embedUrl = null;
    const videoIdMatch = url.match(/(?:watch\?v=|youtu\.be\/|embed\/)([a-zA-Z0-9_-]{11})/);
    const channelIdMatch = url.match(/channel\/([a-zA-Z0-9_-]+)/);
    const muteFlag = slot.index !== mvFocusedSlot ? 1 : 0;
    if (videoIdMatch) embedUrl = `https://www.youtube.com/embed/${videoIdMatch[1]}?autoplay=1&mute=${muteFlag}`;
    else if (channelIdMatch) embedUrl = `https://www.youtube.com/embed/live_stream?channel=${channelIdMatch[1]}&autoplay=1&mute=${muteFlag}`;
    if (embedUrl && iframe) {
      iframe.style.display = 'block';
      iframe.src = embedUrl;
      slot.loadingEl?.classList.add('hidden');
    } else {
      showSecondarySlotError(slot, 'This YouTube Live stream cannot be embedded.', false);
    }
    return;
  }

  video.style.display = 'block';
  mvSyncingAudio = true;
  video.muted = slot.index !== mvFocusedSlot;
  mvSyncingAudio = false;

  if (window.Hls && Hls.isSupported()) {
    const hls = new Hls({
      enableWorker: false,
      lowLatencyMode: true,
      backBufferLength: 10,
      maxBufferLength: 15,
      maxMaxBufferLength: 30,
      maxBufferSize: 20 * 1000 * 1000,
      manifestLoadPolicy: { default: { maxTimeToFirstByteMs: 8000, maxLoadTimeMs: 10000, timeoutRetry: null, errorRetry: null } },
      playlistLoadPolicy: { default: { maxTimeToFirstByteMs: 8000, maxLoadTimeMs: 10000, timeoutRetry: null, errorRetry: null } },
    });
    hls.loadSource(url);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      slot.loadingEl?.classList.add('hidden');
      video.play().catch(() => { });
    });
    let mediaRecoveryAttempted = false;
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (!data.fatal) return;
      const httpStatus = data.response?.code || 0;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && data.details !== Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR && !mediaRecoveryAttempted) {
        mediaRecoveryAttempted = true;
        hls.recoverMediaError();
        return;
      }
      hls.destroy();
      if (slot.hls === hls) slot.hls = null;
      if (httpStatus > 0) {
        showSecondarySlotError(slot, formatHttpError(httpStatus, data.details === Hls.ErrorDetails.KEY_LOAD_ERROR), true);
      } else if (data.details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT || data.details === Hls.ErrorDetails.LEVEL_LOAD_TIMEOUT) {
        showSecondarySlotError(slot, 'Connection timed out. Stream may be offline.', true);
      } else if (data.type === Hls.ErrorTypes.KEY_SYSTEM_ERROR) {
        showSecondarySlotError(slot, 'This stream is DRM-encrypted.', false);
      } else {
        showSecondarySlotError(slot, 'Stream unavailable or blocked by CORS.', true);
      }
    });
    slot.hls = hls;
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    slot.safariAbort = new AbortController();
    const { signal } = slot.safariAbort;
    video.src = url;
    video.addEventListener('loadedmetadata', () => {
      slot.loadingEl?.classList.add('hidden');
      video.play().catch(() => { });
    }, { once: true, signal });
    video.addEventListener('error', () => {
      showSecondarySlotError(slot, 'Stream could not be loaded.', true);
    }, { once: true, signal });
  } else {
    showSecondarySlotError(slot, 'Your browser does not support HLS streaming.', false);
  }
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
  slot.el = null;
  slot.video = null;
  slot.iframe = null;
  slot.loadingEl = null;
  slot.errorEl = null;
  slot.errorDesc = null;
  slot.retryBtn = null;
  slot.barEl = null;
  slot.emptyEl = null;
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
function assignChannelToSlot(slotIndex, channel, playlist, channels) {
  if (slotIndex === 0) {
    mvSlots[0].channel = channel;
    mvSlots[0].playlist = playlist;
    mvSlots[0].channels = channels;
    if (mvLayout === 1) {
      loadChannelIntoPlayer(channel, playlist, channels, { pushHistory: true });
      return;
    }
    startPlayback(channel);
    mvSyncingAudio = true;
    if (DOM.video) DOM.video.muted = mvFocusedSlot !== 0;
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
function loadChannelIntoPlayer(channel, playlist, channels, { pushHistory = false } = {}) {
  mvSlots[0].channel = channel;
  mvSlots[0].playlist = playlist;
  mvSlots[0].channels = channels;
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
  if (drawerOpen) renderDrawerVirtualWindow(true);
}
// Align the visible drawer with the target slot playlist and scroll to active
function syncDrawerToCurrentPlaylist() {
  if (!drawerOpen) return;
  const targetSlot = mvLayout > 1 ? mvSlots[drawerTargetSlot] : mvSlots[0];
  const targetPlaylist = targetSlot?.playlist || currentPlaylist;
  const targetChannels = targetSlot?.channels?.length ? targetSlot.channels : currentPlaylistChannels;
  if (drawerPlaylist?.id !== targetPlaylist?.id) {
    drawerPlaylist = targetPlaylist;
    drawerChannels = targetChannels;
    populateDrawerPlaylistSelect();
    refreshDrawerList(false);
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
  assignChannelToSlot(slotIdx, nextCh, pl, list);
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
// Scroll drawer list so the currently active channel for the target slot is centered
function scrollDrawerToActive() {
  const targetSlot = mvLayout > 1 ? mvSlots[drawerTargetSlot] : mvSlots[0];
  const activeCh = targetSlot?.channel || currentChannel;
  const activePl = targetSlot?.playlist || currentPlaylist;
  if (!DOM.drawerList || drawerPlaylist?.id !== activePl?.id || !activeCh) return;
  const idx = drawerFiltered.findIndex(ch => ch.id === activeCh.id);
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
// Open the slide-out channel switcher drawer for the specified slot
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
          syncMultiViewToolbarUI();
        }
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
      if (mvSlots[0].channel) startPlayback(mvSlots[0].channel);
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