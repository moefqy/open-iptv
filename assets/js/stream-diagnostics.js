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

// Check whether an insecure HTTP stream is blocked on an HTTPS page
function isMixedContentUrl(url) {
  return typeof window !== 'undefined' && window.location.protocol === 'https:' && /^http:\/\//i.test(url);
}

// Diagnose why a stream failed to load and return an HTML explanation
async function diagnoseStreamFailure(url, { isKey = false, isExtensionReady = false } = {}) {
  if (isMixedContentUrl(url)) {
    return 'Stream blocked by Mixed Content.<br><br>Browsers block insecure <code>http://</code> streams on HTTPS websites. Copy the Stream URL below to play in VLC.';
  }

  try {
    const response = await probeGetHeaders(url, {}, 5000);
    if (!response.ok) return formatHttpError(response.status, isKey);
    return isKey
      ? 'Stream decryption failed.<br><br>This stream uses unsupported encryption or DRM.'
      : 'Stream format is unsupported, encrypted (DRM), or returned invalid stream data.';
  } catch (err) {
    if (err?.name === 'AbortError') {
      return 'Connection timed out.<br><br>This stream server is not responding and may be offline.';
    }
    try {
      await probeGetHeaders(url, { mode: 'no-cors' }, 5000);
      const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
      if (isExtensionReady) {
        return 'Stream blocked by CORS (or server returned an error without CORS headers).<br><br>Make sure CORS Bypass is turned <strong>ON</strong> in the Companion extension, then click Retry.';
      }
      if (isLocal) {
        return 'Stream blocked by browser security (CORS), or server returned an error without CORS headers.<br><br>Note: The Companion extension only runs on <code>iptv.moefqy.com</code>.';
      }
      return 'Stream blocked by browser security (CORS), or server returned an error without CORS headers.<br><br><strong>Fix:</strong> Install and turn ON the Companion extension to play.';
    } catch (deadErr) {
      if (deadErr?.name === 'AbortError') {
        return 'Connection timed out.<br><br>This stream server is not responding and may be offline.';
      }
      return 'Unable to reach this stream server.<br><br>The server may be offline, blocked by your network/ISP, or unreachable.';
    }
  }
}

export { formatHttpError, probeGetHeaders, isMixedContentUrl, diagnoseStreamFailure };
