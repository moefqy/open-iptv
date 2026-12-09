// stream-engine.js — Unified stream playback controller (HLS, MPEG-DASH, MPEG-TS, Direct, Embeds)
import { escHtml } from './ui.js';
import { formatHttpError, classifyHttpStatus, isBrowserOffline, isMixedContentUrl, diagnoseStreamFailure } from './stream-diagnostics.js';

const HLS_CDN = 'https://cdn.jsdelivr.net/npm/hls.js@1.7.4/dist/hls.min.js';
const MPEGTS_CDN = 'https://cdn.jsdelivr.net/npm/mpegts.js@1.7.3/dist/mpegts.min.js';
const DASH_CDN = 'https://cdn.jsdelivr.net/npm/dashjs@4.7.4/dist/dash.all.min.js';
const loadedScripts = new Map();

// Lazy-load an external UMD player script once and cache its promise
function loadScriptOnce(src, globalCheck) {
  if (globalCheck()) return Promise.resolve();
  if (loadedScripts.has(src)) return loadedScripts.get(src);
  const promise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => {
      if (globalCheck()) {
        resolve();
      } else {
        loadedScripts.delete(src);
        script.remove();
        reject(new Error('Playback library loaded without expected global'));
      }
    };
    script.onerror = () => {
      loadedScripts.delete(src);
      script.remove();
      reject(new Error('Failed to load playback library'));
    };
    document.head.appendChild(script);
  });
  loadedScripts.set(src, promise);
  return promise;
}

// Extract lowercase pathname safely from a stream URL
function getUrlPathname(url) {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return (url || '').split(/[?#]/)[0].toLowerCase();
  }
}

// Detect which playback engine should handle a given stream URL
function detectStreamType(url) {
  if (!url) return 'hls';
  if (/^(?:rtsps?|rtp):\/\//i.test(url)) return 'rtsp';
  if (/twitch\.tv\/([a-zA-Z0-9_]+)/i.test(url)) return 'twitch';
  if (/(?:youtube\.com|youtu\.be)/i.test(url)) return 'youtube';
  const pathname = getUrlPathname(url);
  if (pathname.endsWith('.mpd') || /[?&]format=mpd\b/i.test(url)) return 'dash';
  if (pathname.endsWith('.ts') || pathname.endsWith('.m2ts') || pathname.endsWith('.flv')) return 'mpegts';
  if (/\.(mp4|webm|ogv|mov|m4v|mkv)$/.test(pathname)) return 'direct';
  return 'hls';
}

// Normalize known stream URL quirks (e.g. insecure github.io streams)
function normalizeStreamUrl(url) {
  if (url.startsWith('http://') && url.includes('github.io')) {
    return url.replace(/^http:\/\//i, 'https://');
  }
  return url;
}

// Classify native HTML5 video duration and seekable range into 'live' or 'vod'
function classifyMediaDuration(video, { allowUnknownLive = false } = {}) {
  const d = video?.duration;
  if (d === Infinity) return 'live';
  if (Number.isFinite(d) && d > 0) {
    if (video.seekable?.length > 0 && video.seekable.start(0) > 1) return 'live';
    return 'vod';
  }
  return allowUnknownLive ? 'live' : null;
}

// Build a unified playback controller bound to one <video> and <iframe> pair
function createStreamController({ video, iframe, isMultiView = false, getExtensionReady = () => false, onLoading, onReady, onStatusChange, onError, onErrorUpdate, onToast }) {
  let hlsInstance = null;
  let dashInstance = null;
  let mpegtsInstance = null;
  let mediaAbort = null;
  let diagAbort = null;
  let connectTimer = null;
  let multiView = Boolean(isMultiView);
  let runId = 0;
  let lastStatus = null;

  // Update Multi-View state and dynamically retune active engine buffer/ABR caps
  function setMultiView(enabled) {
    const next = Boolean(enabled);
    if (next === multiView) return;
    multiView = next;
    if (hlsInstance?.config) {
      hlsInstance.config.lowLatencyMode = !multiView;
      hlsInstance.config.backBufferLength = multiView ? 10 : 30;
      hlsInstance.config.maxBufferLength = multiView ? 15 : 30;
      hlsInstance.config.maxMaxBufferLength = multiView ? 30 : 60;
      hlsInstance.config.maxBufferSize = (multiView ? 20 : 50) * 1000 * 1000;
    }
    if (dashInstance) {
      try {
        dashInstance.updateSettings({
          streaming: {
            abr: {
              limitBitrateByPortal: true,
              usePixelRatioInLimitBitrateByPortal: !multiView,
            },
            buffer: {
              bufferTimeAtTopQuality: multiView ? 15 : 30,
              bufferTimeAtTopQualityLongForm: multiView ? 15 : 30,
            },
          },
        });
      } catch { /* ignore */ }
    }
    if (mpegtsInstance?._config) {
      mpegtsInstance._config.liveBufferLatencyMaxLatency = multiView ? 3.5 : 5;
      mpegtsInstance._config.autoCleanupMaxBackwardDuration = multiView ? 15 : 30;
    }
  }

  // Emit a deduplicated runtime playback status change for the active run
  function emitStatus(currentRunId, status) {
    if (currentRunId !== runId || status === lastStatus) return;
    lastStatus = status;
    onStatusChange?.(status);
  }

  // Report an error and optionally run async diagnostics to refine the cause
  function reportFailure(currentRunId, initialMsg, showRetry, { diagUrl = null, isKey = false, status = 'unavailable' } = {}) {
    if (currentRunId !== runId) return;
    if (diagAbort) {
      diagAbort.abort();
      diagAbort = null;
    }
    emitStatus(currentRunId, diagUrl ? 'loading' : status);
    onError?.(initialMsg, showRetry);
    if (!diagUrl) return;
    if (onErrorUpdate) onErrorUpdate('Diagnosing stream...');
    const controller = new AbortController();
    diagAbort = controller;
    diagnoseStreamFailure(diagUrl, { isKey, isExtensionReady: getExtensionReady(), signal: controller.signal }).then(result => {
      if (diagAbort === controller) diagAbort = null;
      if (currentRunId !== runId || !result) return;
      emitStatus(currentRunId, result.status);
      if (onErrorUpdate) onErrorUpdate(result.message);
      else onError?.(result.message, showRetry);
    }).catch(() => {
      if (diagAbort === controller) diagAbort = null;
    });
  }

  // Release all active playback engines, media listeners, diagnostic probes, and timers
  function stop() {
    runId++;
    lastStatus = null;
    clearTimeout(connectTimer);
    connectTimer = null;
    if (mediaAbort) {
      mediaAbort.abort();
      mediaAbort = null;
    }
    if (diagAbort) {
      diagAbort.abort();
      diagAbort = null;
    }
    if (hlsInstance) {
      hlsInstance.destroy();
      hlsInstance = null;
    }
    if (dashInstance) {
      try { dashInstance.reset(); } catch { /* ignore */ }
      dashInstance = null;
    }
    if (mpegtsInstance) {
      try {
        mpegtsInstance.pause();
        mpegtsInstance.unload();
        mpegtsInstance.detachMediaElement();
        mpegtsInstance.destroy();
      } catch { /* ignore */ }
      mpegtsInstance = null;
    }
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    if (iframe) {
      iframe.style.display = 'none';
      iframe.src = '';
    }
  }

  // Play an MPEG-DASH (.mpd) stream via lazy-loaded dash.js
  async function startDash(url, currentRunId) {
    if (isMixedContentUrl(url)) {
      reportFailure(currentRunId, 'Stream blocked by Mixed Content.<br><br>Browsers block insecure <code>http://</code> streams on HTTPS websites. Copy the Stream URL below to play in VLC.', false);
      return;
    }
    try {
      await loadScriptOnce(DASH_CDN, () => Boolean(window.dashjs?.MediaPlayer));
    } catch {
      reportFailure(currentRunId, 'Failed to load MPEG-DASH playback library.<br><br>Check your network connection and retry.', true);
      return;
    }
    if (currentRunId !== runId) return;

    video.style.display = 'block';

    const player = window.dashjs.MediaPlayer().create();
    player.updateSettings({
      debug: { logLevel: 0 },
      streaming: {
        abr: {
          limitBitrateByPortal: true,
          usePixelRatioInLimitBitrateByPortal: !multiView,
        },
        buffer: {
          fastSwitchEnabled: true,
          bufferTimeAtTopQuality: multiView ? 15 : 30,
          bufferTimeAtTopQualityLongForm: multiView ? 15 : 30,
        },
        retryAttempts: { MPD: 0, XLinkExpansion: 0, MediaSegment: 1, InitializationSegment: 1, BitstreamSwitchingSegment: 0, IndexSegment: 0, other: 0 },
      },
    });

    mediaAbort = new AbortController();
    const { signal } = mediaAbort;
    let detectedType = null;
    let mediaPlayable = false;
    const syncDashStatus = () => {
      if (currentRunId !== runId || !mediaPlayable) return;
      if (!detectedType && typeof player.isDynamic === 'function') {
        detectedType = player.isDynamic() ? 'live' : 'vod';
      }
      if (detectedType) emitStatus(currentRunId, detectedType);
    };
    const markReady = () => {
      if (currentRunId !== runId) return;
      clearTimeout(connectTimer);
      mediaPlayable = true;
      onReady?.();
      syncDashStatus();
    };
    video.addEventListener('playing', markReady, { once: true, signal });
    video.addEventListener('canplay', markReady, { once: true, signal });
    player.on(window.dashjs.MediaPlayer.events.CAN_PLAY, markReady);
    player.on(window.dashjs.MediaPlayer.events.STREAM_INITIALIZED, () => {
      if (currentRunId !== runId) return;
      detectedType = player.isDynamic?.() ? 'live' : 'vod';
      syncDashStatus();
    });
    if (window.dashjs.MediaPlayer.events.DYNAMIC_TO_STATIC) {
      player.on(window.dashjs.MediaPlayer.events.DYNAMIC_TO_STATIC, () => {
        if (currentRunId !== runId) return;
        detectedType = 'vod';
        syncDashStatus();
      });
    }

    player.on(window.dashjs.MediaPlayer.events.ERROR, evt => {
      if (currentRunId !== runId) return;
      clearTimeout(connectTimer);
      const errObj = evt?.error || {};
      const errType = typeof errObj === 'string' ? errObj : (errObj.message || '');
      const errCode = errObj.code || 0;
      const status = errObj.data?.response?.status || errObj.data?.status || 0;
      const failedUrl = errObj.data?.url || url;

      try { player.reset(); } catch { /* ignore */ }
      if (dashInstance === player) dashInstance = null;

      if (/key|drm|protect|eme|license/i.test(errType) || errCode === 110 || errCode === 111) {
        reportFailure(currentRunId, 'This DASH stream is DRM-encrypted.<br><br>Protected DRM streams cannot be played here.', false);
      } else if (/mediasource|capability|codec/i.test(errType)) {
        reportFailure(currentRunId, 'Unsupported DASH video/audio codec.<br><br>Your browser cannot decode this stream. Copy the Stream URL below to play in VLC.', false);
      } else if (status > 0) {
        reportFailure(currentRunId, formatHttpError(status, false), true, { status: classifyHttpStatus(status, false) });
      } else {
        reportFailure(currentRunId, 'Failed to load DASH stream...', true, { diagUrl: failedUrl, isKey: false });
      }
    });

    dashInstance = player;
    player.initialize(video, url, true);
    video.play().catch(() => { });
    connectTimer = setTimeout(() => {
      if (currentRunId !== runId || !dashInstance) return;
      if (video.readyState < 2) {
        try { player.reset(); } catch { /* ignore */ }
        dashInstance = null;
        reportFailure(currentRunId, 'Connection timed out.<br><br>This DASH stream server is not responding and may be offline.', true, { status: isBrowserOffline() ? 'unavailable' : 'offline' });
      }
    }, 12000);
  }

  // Play an MPEG-TS (.ts / .m2ts / .flv) stream via lazy-loaded mpegts.js
  async function startMpegTs(url, currentRunId, isFallback = false) {
    if (isMixedContentUrl(url)) {
      reportFailure(currentRunId, 'Stream blocked by Mixed Content.<br><br>Browsers block insecure <code>http://</code> streams on HTTPS websites. Copy the Stream URL below to play in VLC.', false);
      return;
    }
    try {
      await loadScriptOnce(MPEGTS_CDN, () => Boolean(window.mpegts?.createPlayer));
    } catch {
      reportFailure(currentRunId, 'Failed to load MPEG-TS playback library.<br><br>Check your network connection and retry.', true);
      return;
    }
    if (currentRunId !== runId) return;

    if (!window.mpegts.getFeatureList?.().mseLivePlayback) {
      reportFailure(currentRunId, 'Your browser does not support MPEG-TS live streaming.<br><br>Copy the Stream URL below to open it in VLC.', false);
      return;
    }

    const pathname = getUrlPathname(url);
    const tsType = pathname.endsWith('.flv') ? 'flv' : 'mpegts';
    video.style.display = 'block';

    const player = window.mpegts.createPlayer(
      { type: tsType, isLive: true, url },
      {
        enableWorker: false, // Keep requests on main thread so Companion CORS bypass can intercept them
        enableStashBuffer: true,
        liveBufferLatencyChasing: true,
        liveBufferLatencyMaxLatency: multiView ? 3.5 : 5,
        liveBufferLatencyMinRemain: 0.8,
        autoCleanupSourceBuffer: true,
        autoCleanupMaxBackwardDuration: multiView ? 15 : 30,
        autoCleanupMinBackwardDuration: 10,
      }
    );

    mediaAbort = new AbortController();
    const { signal } = mediaAbort;
    const markReady = () => {
      if (currentRunId !== runId) return;
      clearTimeout(connectTimer);
      onReady?.();
      emitStatus(currentRunId, 'live');
    };
    video.addEventListener('playing', markReady, { once: true, signal });
    video.addEventListener('loadeddata', markReady, { once: true, signal });
    video.addEventListener('canplay', markReady, { once: true, signal });

    player.on(window.mpegts.Events.ERROR, (errorType, errorDetail, errorInfo) => {
      if (currentRunId !== runId) return;
      clearTimeout(connectTimer);
      const status = errorInfo?.code || 0;
      try {
        player.pause();
        player.unload();
        player.detachMediaElement();
        player.destroy();
      } catch { /* ignore */ }
      if (mpegtsInstance === player) mpegtsInstance = null;

      if (status >= 400) {
        reportFailure(currentRunId, formatHttpError(status, false), true, { status: classifyHttpStatus(status, false) });
      } else if (errorType === 'MediaError') {
        reportFailure(currentRunId, 'Unsupported MPEG-TS video/audio codec (for example HEVC/H.265 or AC3).<br><br>Copy the Stream URL below to play in VLC.', false);
      } else if (isFallback) {
        reportFailure(currentRunId, 'Invalid stream manifest or unsupported stream format.<br><br>Copy the Stream URL below to test in VLC.', true, { diagUrl: url, isKey: false });
      } else {
        reportFailure(currentRunId, 'Failed to load MPEG-TS stream...', true, { diagUrl: url, isKey: false });
      }
    });

    mpegtsInstance = player;
    player.attachMediaElement(video);
    player.load();
    player.play()?.catch?.(() => { });

    connectTimer = setTimeout(() => {
      if (currentRunId !== runId || !mpegtsInstance) return;
      if (video.readyState < 2) {
        try {
          player.pause();
          player.unload();
          player.detachMediaElement();
          player.destroy();
        } catch { /* ignore */ }
        mpegtsInstance = null;
        reportFailure(currentRunId, 'Connection timed out.<br><br>This MPEG-TS stream server is not responding and may be offline.', true, { status: isBrowserOffline() ? 'unavailable' : 'offline' });
      }
    }, 12000);
  }

  // Play a direct HTML5 video file (.mp4 / .webm) natively
  function startDirectVideo(url, currentRunId) {
    if (isMixedContentUrl(url)) {
      reportFailure(currentRunId, 'Stream blocked by Mixed Content.<br><br>Browsers block insecure <code>http://</code> streams on HTTPS websites. Copy the Stream URL below to play in VLC.', false);
      return;
    }
    mediaAbort = new AbortController();
    const { signal } = mediaAbort;
    let mediaReady = false;
    const syncDirectStatus = (allowUnknownLive = false) => {
      if (currentRunId !== runId || !mediaReady) return;
      const detected = classifyMediaDuration(video, { allowUnknownLive });
      if (detected) emitStatus(currentRunId, detected);
    };
    video.style.display = 'block';
    video.src = url;
    video.addEventListener('loadedmetadata', () => {
      if (currentRunId !== runId) return;
      mediaReady = true;
      onReady?.();
      syncDirectStatus(false);
      video.play().catch(() => { });
    }, { once: true, signal });
    video.addEventListener('canplay', () => syncDirectStatus(true), { once: true, signal });
    video.addEventListener('playing', () => syncDirectStatus(true), { once: true, signal });
    video.addEventListener('durationchange', () => syncDirectStatus(false), { signal });
    video.addEventListener('error', () => {
      reportFailure(currentRunId, 'Failed to load video stream...', true, { diagUrl: url, isKey: false });
    }, { once: true, signal });
  }

  // Play an HLS (.m3u8) stream via lazy-loaded HLS.js or Safari native HLS, with raw TS fallback
  async function startHls(url, currentRunId) {
    if (isMixedContentUrl(url)) {
      reportFailure(currentRunId, 'Stream blocked by Mixed Content.<br><br>Browsers block insecure <code>http://</code> streams on HTTPS websites. Copy the Stream URL below to play in VLC.', false);
      return;
    }
    let hlsLoaded = Boolean(window.Hls);
    if (!hlsLoaded) {
      try {
        await loadScriptOnce(HLS_CDN, () => Boolean(window.Hls));
        hlsLoaded = true;
      } catch {
        hlsLoaded = false;
      }
      if (currentRunId !== runId) return;
    }
    video.style.display = 'block';

    const Hls = window.Hls;
    if (hlsLoaded && Hls?.isSupported()) {
      mediaAbort = new AbortController();
      const { signal } = mediaAbort;
      const hls = new Hls({
        enableWorker: true, // Offloads transmuxing off main thread while network requests stay on main thread for CORS bypass
        capLevelToPlayerSize: true,
        capLevelOnFPSDrop: true,
        startFragPrefetch: true,
        lowLatencyMode: !multiView,
        backBufferLength: multiView ? 10 : 30,
        maxBufferLength: multiView ? 15 : 30,
        maxMaxBufferLength: multiView ? 30 : 60,
        maxBufferSize: (multiView ? 20 : 50) * 1000 * 1000,
        manifestLoadPolicy: { default: { maxTimeToFirstByteMs: 8000, maxLoadTimeMs: 10000, timeoutRetry: null, errorRetry: null } },
        playlistLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 8000,
            maxLoadTimeMs: 10000,
            timeoutRetry: { maxNumRetry: 1, retryDelayMs: 500, maxRetryDelayMs: 1500 },
            errorRetry: { maxNumRetry: 2, retryDelayMs: 500, maxRetryDelayMs: 2000 },
          },
        },
      });
      let detectedType = null;
      let mediaPlayable = false;
      const syncHlsStatus = () => {
        if (currentRunId !== runId || !mediaPlayable || !detectedType) return;
        emitStatus(currentRunId, detectedType);
      };
      const markPlayable = () => {
        if (currentRunId !== runId) return;
        mediaPlayable = true;
        syncHlsStatus();
      };
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (currentRunId !== runId) return;
        onReady?.();
        video.play().catch(() => { });
      });
      hls.on(Hls.Events.LEVEL_LOADED, (_, data) => {
        if (currentRunId !== runId) return;
        const details = data?.details;
        if (!details) return;
        detectedType = details.live && details.type !== 'VOD' ? 'live' : 'vod';
        syncHlsStatus();
      });
      hls.on(Hls.Events.FRAG_BUFFERED, markPlayable);
      video.addEventListener('playing', markPlayable, { once: true, signal });
      video.addEventListener('canplay', markPlayable, { once: true, signal });
      let mediaRecoveryAttempted = false;
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal || currentRunId !== runId) return;
        const failedUrl = data.url || data.frag?.url || data.context?.url || url;
        const httpStatus = data.response?.code || 0;

        switch (data.type) {
          case Hls.ErrorTypes.NETWORK_ERROR:
            hls.destroy();
            if (hlsInstance === hls) hlsInstance = null;
            if (
              data.details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT ||
              data.details === Hls.ErrorDetails.LEVEL_LOAD_TIMEOUT ||
              data.details === Hls.ErrorDetails.FRAG_LOAD_TIMEOUT ||
              data.details === Hls.ErrorDetails.KEY_LOAD_TIMEOUT
            ) {
              const timeoutStatus = data.details === Hls.ErrorDetails.KEY_LOAD_TIMEOUT || isBrowserOffline() ? 'unavailable' : 'offline';
              reportFailure(currentRunId, 'Connection timed out.<br><br>This stream server is not responding and may be offline.', true, { status: timeoutStatus });
            } else if (data.details === Hls.ErrorDetails.LEVEL_EMPTY_ERROR) {
              reportFailure(currentRunId, 'This channel is currently off-air.<br><br>The playlist is online, but has no active video segments right now.', true, { status: 'offline' });
            } else if (data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR) {
              const pathname = getUrlPathname(url);
              if (!pathname.endsWith('.m3u8') && !pathname.endsWith('.m3u')) {
                mediaAbort?.abort();
                mediaAbort = null;
                startMpegTs(url, currentRunId, true);
              } else {
                reportFailure(currentRunId, 'Invalid stream manifest.<br><br>The server returned an unsupported or non-HLS playlist.', true);
              }
            } else if (httpStatus > 0) {
              const isKeyErr = data.details === Hls.ErrorDetails.KEY_LOAD_ERROR;
              reportFailure(currentRunId, formatHttpError(httpStatus, isKeyErr), true, { status: classifyHttpStatus(httpStatus, isKeyErr) });
            } else {
              reportFailure(currentRunId, 'Failed to load stream...', true, { diagUrl: failedUrl, isKey: data.details === Hls.ErrorDetails.KEY_LOAD_ERROR });
            }
            break;
          case Hls.ErrorTypes.MEDIA_ERROR:
            if (data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR) {
              hls.destroy();
              if (hlsInstance === hls) hlsInstance = null;
              reportFailure(currentRunId, 'Unsupported video/audio codec.<br><br>Your browser cannot decode this stream (commonly HEVC/H.265). Copy the Stream URL below to play in VLC.', false);
            } else if (!mediaRecoveryAttempted) {
              mediaRecoveryAttempted = true;
              onToast?.('Media error, attempting to recover...');
              hls.recoverMediaError();
            } else {
              hls.destroy();
              if (hlsInstance === hls) hlsInstance = null;
              reportFailure(currentRunId, 'Stream format is not supported by your browser (for example HEVC/H.265 or a corrupted stream).', true);
            }
            break;
          case Hls.ErrorTypes.KEY_SYSTEM_ERROR:
            hls.destroy();
            if (hlsInstance === hls) hlsInstance = null;
            reportFailure(currentRunId, 'This stream is DRM-encrypted.<br><br>Protected DRM streams cannot be played here.', false);
            break;
          default:
            hls.destroy();
            if (hlsInstance === hls) hlsInstance = null;
            reportFailure(currentRunId, 'The stream could not be loaded. It may be geo-restricted, offline, or the URL has expired.', true);
        }
      });
      hlsInstance = hls;
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      mediaAbort = new AbortController();
      const { signal } = mediaAbort;
      let mediaReady = false;
      const syncNativeHlsStatus = (allowUnknownLive = false) => {
        if (currentRunId !== runId || !mediaReady) return;
        const detected = classifyMediaDuration(video, { allowUnknownLive });
        if (detected) emitStatus(currentRunId, detected);
      };
      video.src = url;
      video.addEventListener('loadedmetadata', () => {
        if (currentRunId !== runId) return;
        mediaReady = true;
        onReady?.();
        syncNativeHlsStatus(false);
        video.play().catch(() => { });
      }, { once: true, signal });
      video.addEventListener('canplay', () => syncNativeHlsStatus(true), { once: true, signal });
      video.addEventListener('playing', () => syncNativeHlsStatus(true), { once: true, signal });
      video.addEventListener('durationchange', () => syncNativeHlsStatus(false), { signal });
      video.addEventListener('error', () => {
        reportFailure(currentRunId, 'The stream could not be loaded...', true, { diagUrl: url, isKey: false });
      }, { once: true, signal });
    } else if (!hlsLoaded) {
      reportFailure(currentRunId, 'Failed to load HLS playback library.<br><br>Check your network connection and retry.', true);
    } else {
      reportFailure(currentRunId, 'Your browser does not support HLS streaming. Try Chrome, Firefox, or Safari.', false);
    }
  }

  // Start playback for a channel using the best matching engine
  function play(channel, { muted } = {}) {
    if (!video || !channel?.url) return;
    stop();
    const currentRunId = ++runId;
    emitStatus(currentRunId, 'loading');
    onLoading?.();

    const url = normalizeStreamUrl(channel.url);
    const type = detectStreamType(url);

    if (type === 'rtsp') {
      video.style.display = 'none';
      reportFailure(currentRunId, 'RTSP/RTP streams cannot play in web browsers.<br><br>Copy the Stream URL below to open it in VLC or MPV.', false);
      return;
    }
    if (type === 'twitch') {
      const match = url.match(/twitch\.tv\/([a-zA-Z0-9_]+)/i);
      video.style.display = 'none';
      if (iframe && match) {
        iframe.style.display = 'block';
        iframe.src = `https://player.twitch.tv/?channel=${match[1]}&parent=${window.location.hostname}${muted ? '&muted=true' : ''}`;
      }
      onReady?.();
      return;
    }
    if (type === 'youtube') {
      video.style.display = 'none';
      onReady?.();
      let embedUrl = null;
      const muteParam = muted ? '&mute=1' : '';
      const videoIdMatch = url.match(/(?:watch\?v=|youtu\.be\/|embed\/)([a-zA-Z0-9_-]{11})/);
      const channelIdMatch = url.match(/\/channel\/([a-zA-Z0-9_-]+)/);
      if (videoIdMatch) embedUrl = `https://www.youtube.com/embed/${videoIdMatch[1]}?autoplay=1${muteParam}`;
      else if (channelIdMatch) embedUrl = `https://www.youtube.com/embed/live_stream?channel=${channelIdMatch[1]}&autoplay=1${muteParam}`;
      if (embedUrl && iframe) {
        iframe.style.display = 'block';
        iframe.src = embedUrl;
      } else {
        const extLink = /^https?:\/\//i.test(url)
          ? `<br><br><a href="${escHtml(url)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary" style="display:inline-flex; align-items:center; gap:8px; text-decoration:none;"><i class="fa-brands fa-youtube"></i> Watch on YouTube</a>`
          : '';
        reportFailure(currentRunId, `This YouTube Live stream cannot be embedded directly.${extLink}`, false);
      }
      return;
    }
    if (typeof muted === 'boolean') video.muted = muted;
    if (type === 'dash') {
      startDash(url, currentRunId);
      return;
    }
    if (type === 'mpegts') {
      startMpegTs(url, currentRunId, false);
      return;
    }
    if (type === 'direct') {
      startDirectVideo(url, currentRunId);
      return;
    }
    startHls(url, currentRunId);
  }

  return { play, stop, setMultiView, destroy: stop };
}

export { detectStreamType, normalizeStreamUrl, classifyMediaDuration, createStreamController };
