// helpers.js — Minimal zero-dependency test runner and browser mock utilities

// Create an in-memory Storage stub matching localStorage/sessionStorage API
function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, val) => { map.set(key, String(val)); },
    removeItem: key => { map.delete(key); },
    clear: () => { map.clear(); },
  };
}

// Install lightweight browser globals once so ES modules can be imported in Node
function installBrowserGlobals() {
  const listeners = new Map();
  globalThis.localStorage = createMemoryStorage();
  globalThis.sessionStorage = createMemoryStorage();
  globalThis.window = {
    location: { protocol: 'https:', hostname: 'iptv.moefqy.com' },
    addEventListener: (event, fn) => {
      const list = listeners.get(event) || [];
      list.push(fn);
      listeners.set(event, list);
    },
    removeEventListener: (event, fn) => {
      const list = listeners.get(event);
      if (!list) return;
      listeners.set(event, list.filter(x => x !== fn));
    },
    dispatchEvent: (event, payload) => {
      const list = listeners.get(event) || [];
      for (const fn of list) fn(payload);
    },
  };
  setNavigatorOnline(true);
}

// Toggle mocked navigator.onLine state for offline diagnostic tests
function setNavigatorOnline(online) {
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: Boolean(online) }, configurable: true });
}

// Reset mocked storage and online state between tests
function resetBrowserGlobals() {
  globalThis.localStorage?.clear();
  globalThis.sessionStorage?.clear();
  if (globalThis.window?.location) {
    globalThis.window.location.protocol = 'https:';
    globalThis.window.location.hostname = 'iptv.moefqy.com';
  }
  setNavigatorOnline(true);
}

// Create a named async-capable test suite collector
function createSuite(name) {
  const cases = [];

  // Register a single test case inside the suite
  function test(label, fn) {
    cases.push({ label, fn });
  }

  // Execute all registered test cases sequentially and print results
  async function run() {
    let passed = 0;
    let failed = 0;
    console.log(`\n▶ ${name}`);
    for (const c of cases) {
      try {
        await c.fn();
        passed++;
        console.log(`  ✓ ${c.label}`);
      } catch (err) {
        failed++;
        console.error(`  ✗ ${c.label}`);
        console.error(`    ${err?.stack || err}`);
      }
    }
    return { passed, failed };
  }

  return { test, run };
}

export { installBrowserGlobals, setNavigatorOnline, resetBrowserGlobals, createSuite };
