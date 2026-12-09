// stream.test.js — Unit tests for stream diagnostics, type detection, and runtime status
import assert from 'node:assert/strict';
import { createSuite, resetBrowserGlobals, setNavigatorOnline } from './helpers.js';
import { classifyHttpStatus, diagnoseStreamFailure } from '../assets/js/stream-diagnostics.js';
import { detectStreamType, normalizeStreamUrl, classifyMediaDuration, createStreamController } from '../assets/js/stream-engine.js';

// Create a mock HTMLVideoElement with event dispatching and AbortSignal cleanup
function makeMockVideo() {
  const listeners = new Map();
  return {
    style: {},
    muted: false,
    duration: Number.NaN,
    seekable: { length: 0, start: () => 0 },
    readyState: 0,
    pause() { },
    load() { },
    removeAttribute() { },
    play() { return Promise.resolve(); },
    canPlayType() { return ''; },
    addEventListener(type, fn, opts) {
      const list = listeners.get(type) || [];
      const entry = { fn, once: Boolean(opts?.once) };
      list.push(entry);
      listeners.set(type, list);
      opts?.signal?.addEventListener('abort', () => {
        const cur = listeners.get(type) || [];
        listeners.set(type, cur.filter(x => x !== entry));
      });
    },
    emit(type) {
      const list = [...(listeners.get(type) || [])];
      for (const entry of list) {
        if (entry.once) listeners.set(type, (listeners.get(type) || []).filter(x => x !== entry));
        entry.fn();
      }
    },
  };
}

// Run all stream diagnostics and playback controller tests
async function runStreamTests() {
  const { test, run } = createSuite('Stream Diagnostics & Engine');

  test('detectStreamType and normalizeStreamUrl classify all supported protocols', () => {
    assert.equal(detectStreamType('https://example.com/live.m3u8'), 'hls');
    assert.equal(detectStreamType('https://example.com/manifest.mpd'), 'dash');
    assert.equal(detectStreamType('https://example.com/stream?format=mpd'), 'dash');
    assert.equal(detectStreamType('https://example.com/feed.ts'), 'mpegts');
    assert.equal(detectStreamType('https://example.com/feed.flv'), 'mpegts');
    assert.equal(detectStreamType('https://example.com/video.mp4'), 'direct');
    assert.equal(detectStreamType('https://example.com/movie.mkv'), 'direct');
    assert.equal(detectStreamType('rtsp://example.com/cam'), 'rtsp');
    assert.equal(detectStreamType('https://www.twitch.tv/nasa'), 'twitch');
    assert.equal(detectStreamType('https://www.youtube.com/watch?v=aqz-KE-bpKQ'), 'youtube');
    assert.equal(normalizeStreamUrl('http://iptv-org.github.io/a.m3u8'), 'https://iptv-org.github.io/a.m3u8');
  });

  test('classifyHttpStatus and classifyMediaDuration avoid false LIVE/VOD/OFFLINE labels', () => {
    assert.equal(classifyHttpStatus(404), 'offline');
    assert.equal(classifyHttpStatus(410), 'offline');
    assert.equal(classifyHttpStatus(503), 'offline');
    assert.equal(classifyHttpStatus(401), 'unavailable');
    assert.equal(classifyHttpStatus(403), 'unavailable');
    assert.equal(classifyHttpStatus(429), 'unavailable');
    assert.equal(classifyHttpStatus(451), 'unavailable');
    assert.equal(classifyHttpStatus(404, true), 'unavailable');

    // Live MistServer .mp4 reports Infinity duration -> must stay 'live'
    assert.equal(classifyMediaDuration({ duration: Infinity, seekable: { length: 0 } }), 'live');
    assert.equal(classifyMediaDuration({ duration: 596.4, seekable: { length: 1, start: () => 0 } }), 'vod');
    assert.equal(classifyMediaDuration({ duration: 3600, seekable: { length: 1, start: () => 1200 } }), 'live');
    assert.equal(classifyMediaDuration({ duration: Number.NaN, seekable: { length: 0 } }), null);
    assert.equal(classifyMediaDuration({ duration: Number.NaN, seekable: { length: 0 } }, { allowUnknownLive: true }), 'live');
  });

  test('diagnoseStreamFailure distinguishes offline, CORS, Mixed Content, offline browser, and abort', async () => {
    resetBrowserGlobals();
    const prevFetch = globalThis.fetch;
    try {
      let r = await diagnoseStreamFailure('http://example.com/live.m3u8');
      assert.equal(r.status, 'unavailable');
      assert.match(r.message, /Mixed Content/);

      setNavigatorOnline(false);
      r = await diagnoseStreamFailure('https://example.com/live.m3u8');
      assert.equal(r.status, 'unavailable');
      assert.match(r.message, /No internet connection/);
      setNavigatorOnline(true);

      globalThis.fetch = async () => ({ ok: false, status: 404, body: { cancel: async () => { } } });
      r = await diagnoseStreamFailure('https://example.com/dead.m3u8');
      assert.equal(r.status, 'offline');

      globalThis.fetch = async () => ({ ok: false, status: 403, body: { cancel: async () => { } } });
      r = await diagnoseStreamFailure('https://example.com/geo.m3u8');
      assert.equal(r.status, 'unavailable');

      globalThis.fetch = async (_, opts) => {
        if (opts?.mode === 'no-cors') return { type: 'opaque', status: 0, body: null };
        throw new TypeError('Failed to fetch');
      };
      r = await diagnoseStreamFailure('https://example.com/cors.m3u8');
      assert.equal(r.status, 'unavailable');
      assert.match(r.message, /CORS/);

      globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
      r = await diagnoseStreamFailure('https://example.com/unreachable.m3u8');
      assert.equal(r.status, 'offline');

      const ac = new AbortController();
      ac.abort();
      assert.equal(await diagnoseStreamFailure('https://example.com/x.m3u8', { signal: ac.signal }), null);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  test('createStreamController emits verified runtime status and dynamically retunes Multi-View', async () => {
    resetBrowserGlobals();
    class MockHls {
      static isSupported() { return true; }
      static Events = { MANIFEST_PARSED: 'mp', LEVEL_LOADED: 'll', FRAG_BUFFERED: 'fb', ERROR: 'err' };
      static ErrorTypes = { NETWORK_ERROR: 'net', MEDIA_ERROR: 'media', KEY_SYSTEM_ERROR: 'key' };
      static ErrorDetails = {
        MANIFEST_LOAD_TIMEOUT: 'mlt', LEVEL_LOAD_TIMEOUT: 'llt', FRAG_LOAD_TIMEOUT: 'flt',
        KEY_LOAD_TIMEOUT: 'klt', LEVEL_EMPTY_ERROR: 'empty', MANIFEST_PARSING_ERROR: 'parse',
        KEY_LOAD_ERROR: 'kle', MANIFEST_INCOMPATIBLE_CODECS_ERROR: 'codecs',
      };
      constructor(cfg) { this.config = cfg; this.handlers = new Map(); MockHls.last = this; }
      loadSource() { }
      attachMedia() { }
      destroy() { this.destroyed = true; }
      recoverMediaError() { }
      on(ev, fn) { this.handlers.set(ev, fn); }
      fire(ev, data) { this.handlers.get(ev)?.(ev, data); }
    }
    globalThis.Hls = MockHls;
    globalThis.window.Hls = MockHls;

    const statuses = [];
    const video = makeMockVideo();
    const iframe = { style: {}, src: '' };
    const ctrl = createStreamController({ video, iframe, onStatusChange: s => statuses.push(s) });

    // Live HLS: stays hidden until FRAG_BUFFERED, retunes on setMultiView, switches to offline on fatal 502
    ctrl.play({ url: 'https://example.com/live.m3u8' }, { muted: true });
    assert.equal(video.muted, true);
    assert.equal(MockHls.last.config.enableWorker, true);
    assert.equal(MockHls.last.config.capLevelToPlayerSize, true);
    assert.equal(MockHls.last.config.maxBufferLength, 30);
    ctrl.setMultiView(true);
    assert.equal(MockHls.last.config.lowLatencyMode, false);
    assert.equal(MockHls.last.config.maxBufferLength, 15);
    ctrl.setMultiView(false);
    assert.equal(MockHls.last.config.maxBufferLength, 30);

    MockHls.last.fire('ll', { details: { live: true } });
    assert.deepEqual(statuses, ['loading']);
    MockHls.last.fire('fb', {});
    assert.deepEqual(statuses, ['loading', 'live']);
    MockHls.last.fire('err', { fatal: true, type: 'net', response: { code: 502 } });
    assert.deepEqual(statuses, ['loading', 'live', 'offline']);

    // Dead-segment HLS never flashes 'live'
    statuses.length = 0;
    ctrl.play({ url: 'https://example.com/dead.m3u8' });
    MockHls.last.fire('ll', { details: { live: true } });
    MockHls.last.fire('err', { fatal: true, type: 'net', response: { code: 404 } });
    assert.deepEqual(statuses, ['loading', 'offline']);

    // VOD HLS & HEVC unavailable
    statuses.length = 0;
    ctrl.play({ url: 'https://example.com/vod.m3u8' });
    MockHls.last.fire('ll', { details: { live: false, type: 'VOD' } });
    MockHls.last.fire('fb', {});
    assert.deepEqual(statuses, ['loading', 'vod']);

    statuses.length = 0;
    ctrl.play({ url: 'https://example.com/hevc.m3u8' });
    MockHls.last.fire('err', { fatal: true, type: 'media', details: 'codecs' });
    assert.deepEqual(statuses, ['loading', 'unavailable']);

    // Direct live MistServer .mp4 vs finite VOD .mp4
    statuses.length = 0;
    video.duration = Infinity;
    ctrl.play({ url: 'https://nd106.republicaservers.com:4433/c7827.mp4' });
    video.emit('loadedmetadata');
    assert.deepEqual(statuses, ['loading', 'live']);

    statuses.length = 0;
    video.duration = 120;
    video.seekable = { length: 1, start: () => 0 };
    ctrl.play({ url: 'https://example.com/movie.mp4' });
    video.emit('loadedmetadata');
    assert.deepEqual(statuses, ['loading', 'vod']);

    // RTSP & YouTube /channel/ vs @somechannel/live
    statuses.length = 0;
    ctrl.play({ url: 'rtsp://example.com/cam' });
    assert.deepEqual(statuses, ['loading', 'unavailable']);

    statuses.length = 0;
    ctrl.play({ url: 'https://www.youtube.com/channel/UC1234567890' });
    assert.deepEqual(statuses, ['loading']);

    statuses.length = 0;
    ctrl.play({ url: 'https://www.youtube.com/@somechannel/live' });
    assert.deepEqual(statuses, ['loading', 'unavailable']);

    ctrl.stop();
  });

  return run();
}

export { runStreamTests };
