// stream-diagnostics.js — Stream HTTP error formatting and failure diagnostics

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

// Probe stream URL headers via GET with timeout and optional caller abort signal
async function probeGetHeaders(url, options = {}, timeoutMs = 5000) {
  const { signal: externalSignal, ...fetchOptions } = options || {};
  if (externalSignal?.aborted) {
    const abortErr = new Error('The operation was aborted.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...fetchOptions, method: 'GET', cache: 'no-store', signal: controller.signal });
    response.body?.cancel().catch(() => { });
    controller.abort();
    return response;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

// Classify an HTTP status code into an honest player status ('offline' or 'unavailable')
function classifyHttpStatus(status, isKey = false) {
  if (isKey) return 'unavailable';
  if (status === 404 || status === 410 || (status >= 500 && status < 600)) return 'offline';
  return 'unavailable';
}

// Check whether the user's browser currently reports no internet connection
function isBrowserOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

// Check whether an insecure HTTP stream is blocked on an HTTPS page
function isMixedContentUrl(url) {
  return typeof window !== 'undefined' && window.location.protocol === 'https:' && /^http:\/\//i.test(url);
}

// Diagnose why a stream failed to load and return an HTML explanation plus verified status
async function diagnoseStreamFailure(url, { isKey = false, isExtensionReady = false, signal } = {}) {
  if (signal?.aborted) return null;
  if (isMixedContentUrl(url)) {
    return {
      message: 'Stream blocked by Mixed Content.<br><br>Browsers block insecure <code>http://</code> streams on HTTPS websites. Copy the Stream URL below to play in VLC.',
      status: 'unavailable',
    };
  }
  if (isBrowserOffline()) {
    return {
      message: 'No internet connection.<br><br>Check your network connection and click Retry.',
      status: 'unavailable',
    };
  }

  try {
    const response = await probeGetHeaders(url, { signal }, 5000);
    if (signal?.aborted) return null;
    if (!response.ok) {
      return { message: formatHttpError(response.status, isKey), status: classifyHttpStatus(response.status, isKey) };
    }
    return {
      message: isKey
        ? 'Stream decryption failed.<br><br>This stream uses unsupported encryption or DRM.'
        : 'Stream format is unsupported, encrypted (DRM), or returned invalid stream data.',
      status: 'unavailable',
    };
  } catch (err) {
    if (signal?.aborted) return null;
    if (isBrowserOffline()) {
      return {
        message: 'No internet connection.<br><br>Check your network connection and click Retry.',
        status: 'unavailable',
      };
    }
    if (err?.name === 'AbortError') {
      return {
        message: 'Connection timed out.<br><br>This stream server is not responding and may be offline.',
        status: 'offline',
      };
    }
    try {
      await probeGetHeaders(url, { mode: 'no-cors', signal }, 5000);
      if (signal?.aborted) return null;
      const isLocal = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
      if (isExtensionReady) {
        return {
          message: 'Stream blocked by CORS (or server returned an error without CORS headers).<br><br>Make sure CORS Bypass is turned <strong>ON</strong> in the Companion extension, then click Retry.',
          status: 'unavailable',
        };
      }
      if (isLocal) {
        return {
          message: 'Stream blocked by browser security (CORS), or server returned an error without CORS headers.<br><br>Note: The Companion extension only runs on <code>iptv.moefqy.com</code>.',
          status: 'unavailable',
        };
      }
      return {
        message: 'Stream blocked by browser security (CORS), or server returned an error without CORS headers.<br><br><strong>Fix:</strong> Install and turn ON the Companion extension to play.',
        status: 'unavailable',
      };
    } catch (deadErr) {
      if (signal?.aborted) return null;
      if (isBrowserOffline()) {
        return {
          message: 'No internet connection.<br><br>Check your network connection and click Retry.',
          status: 'unavailable',
        };
      }
      if (deadErr?.name === 'AbortError') {
        return {
          message: 'Connection timed out.<br><br>This stream server is not responding and may be offline.',
          status: 'offline',
        };
      }
      return {
        message: 'Unable to reach this stream server.<br><br>The server may be offline, blocked by your network/ISP, or unreachable.',
        status: 'offline',
      };
    }
  }
}

export { formatHttpError, classifyHttpStatus, probeGetHeaders, isBrowserOffline, isMixedContentUrl, diagnoseStreamFailure };
