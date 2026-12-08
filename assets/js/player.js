// player.js — Dedicated player page logic
import { initTheme, toggleTheme } from './theme.js';
import { getInitials, escHtml, showToast, isSafeImageUrl } from './ui.js';
import { formatCategory } from './channels.js';
import { getPlaylists, fetchAndParseM3U } from './playlist.js';
import { isFavorite, toggleFavorite } from './favorites.js';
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
  // Info panel
  infoLogo: $('info-channel-logo'),
  infoInitials: $('info-channel-initials'),
  infoName: $('info-channel-name'),
  infoBadges: $('info-channel-badges'),
  infoStreamUrl: $('info-stream-url'),
  copyUrlBtn: $('copy-url-btn'),
};
let currentChannel = null;
let isExtensionReady = false;
// Detect Companion Extension when content.js signals ready
window.addEventListener('message', event => {
  if (event.source !== window || !event.data) return;
  if (event.data.type === 'OPEN_IPTV_EXTENSION_READY') isExtensionReady = true;
});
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
// Wire up favorite button for the loaded channel
function initFavoriteButton(playlistId, channelId) {
  if (!DOM.favBtn || !playlistId || !channelId) return;
  DOM.favBtn.hidden = false;
  updateFavoriteButton(isFavorite(playlistId, channelId));
  DOM.favBtn.addEventListener('click', () => {
    const { active } = toggleFavorite(playlistId, channelId);
    updateFavoriteButton(active);
    showToast(active ? 'Added to favorites' : 'Removed from favorites');
  });
}
// Handle Back button with fallback to home when opened in a new tab or external link
function bindBackButton() {
  if (!DOM.backBtn) return;
  DOM.backBtn.addEventListener('click', e => {
    try {
      const sameOriginReferrer = document.referrer && new URL(document.referrer).origin === window.location.origin;
      if (sameOriginReferrer && window.history.length > 1) {
        e.preventDefault();
        window.history.back();
      }
    } catch { /* fall back to default href="/" */ }
  });
}
// Init
async function init() {
  initTheme();
  bindBackButton();
  DOM.themeToggle?.addEventListener('click', () => toggleTheme());
  const slugMatch = window.location.pathname.match(/\/watch\/(.+)/);
  if (!slugMatch) {
    window.location.replace('/');
    return;
  }
  const fullSlug = slugMatch[1].replace(/\/+$/, '');
  const safeDecode = str => {
    try { return decodeURIComponent(str); } catch { return str; }
  };

  // Check if it's a custom playlist route
  let isCustomRoute = false;
  let playlistKey = '';
  let channelSlug = safeDecode(fullSlug);
  const parts = fullSlug.split('/');
  if (parts.length === 2) {
    isCustomRoute = true;
    playlistKey = safeDecode(parts[0]);
    channelSlug = safeDecode(parts[1]);
  }
  showLoading();
  try {
    let allChannels = [];
    let resolvedPlaylist = null;
    if (isCustomRoute) {
      const playlists = getPlaylists();
      resolvedPlaylist =
        playlists.find(p => p.slug === playlistKey) ||
        playlists.find(p => Array.isArray(p.slugHistory) && p.slugHistory.includes(playlistKey)) ||
        playlists.find(p => p.id === playlistKey) ||
        playlists.find(p => (p.name || 'Unnamed Playlist') === playlistKey);
      if (resolvedPlaylist && resolvedPlaylist.url) {
        allChannels = await fetchAndParseM3U(resolvedPlaylist.url).catch(() => []);
      } else {
        const msg = playlistKey.startsWith('playlist-')
          ? 'Playlist not found.<br><br>This playlist may have been deleted.'
          : `Playlist not found: ${escHtml(playlistKey)}.<br><br>This playlist may have been deleted.`;
        showPlayerError(msg, false);
        return;
      }
    }
    // Find the matching channel by slug (with fallback for legacy slugs)
    const legacySlug = name => (name || 'unknown').replace(/[^a-z0-9\s]/gi, '').trim().replace(/\s+/g, '_').toLowerCase();
    const channel =
      allChannels.find(ch => ch.slug === channelSlug) ||
      allChannels.find(ch => legacySlug(ch.name) === channelSlug);
    if (!channel) {
      showPlayerError(`Channel not found for slug: ${escHtml(channelSlug)}`, false);
      return;
    }
    // Self-heal URL to canonical playlist slug and channel slug
    if (isCustomRoute && resolvedPlaylist?.slug && (resolvedPlaylist.slug !== playlistKey || channel.slug !== channelSlug)) {
      window.history.replaceState(null, '', `/watch/${encodeURIComponent(resolvedPlaylist.slug)}/${encodeURIComponent(channel.slug)}`);
    }
    currentChannel = channel;
    // Enable favorite button for this channel
    if (resolvedPlaylist?.id) initFavoriteButton(resolvedPlaylist.id, channel.id);
    // Update page title
    document.title = `${channel.name} | Open IPTV`;
    // Populate UI
    populateHeader(channel);
    populateInfoPanel(channel);
    // Start playback
    startPlayback(channel);
    // Fetch EPG data
    fetchEpgData(channel.tvgId || channel.id);
    // Listeners
    if (DOM.copyUrlBtn) {
      DOM.copyUrlBtn.addEventListener('click', () => {
        if (!DOM.infoStreamUrl.textContent) return;
        navigator.clipboard.writeText(DOM.infoStreamUrl.textContent)
          .then(() => showToast('URL Copied!'))
          .catch(() => showToast('Failed to copy', 'error'));
      });
    }
  } catch (err) {
    showPlayerError('Failed to load channel data.', false);
  }

  if (DOM.retryBtn) {
    DOM.retryBtn.addEventListener('click', () => {
      if (currentChannel) startPlayback(currentChannel);
    });
  }
}
function fetchEpgData(tvgId) {
  if (!tvgId) return;

  // Set up one-time listener
  const listener = (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === 'OPEN_IPTV_EPG_RESPONSE' && event.data.tvgId === tvgId) {
      window.removeEventListener('message', listener);
      renderEpg(event.data.response);
    }
  };

  window.addEventListener('message', listener);

  // Send request
  window.postMessage({ type: 'OPEN_IPTV_GET_EPG', tvgId }, '*');

  // Timeout in case extension isn't installed
  setTimeout(() => {
    window.removeEventListener('message', listener);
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
  // Logo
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
  // Destroy any existing HLS instance or Safari listeners
  if (hlsInstance) {
    hlsInstance.destroy();
    hlsInstance = null;
  }
  if (safariAbortController) {
    safariAbortController.abort();
    safariAbortController = null;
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
  if (iframe) {
    iframe.style.display = 'none';
    iframe.src = '';
  }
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