// run-all.js — Zero-dependency test suite runner for Open IPTV
import { installBrowserGlobals } from './helpers.js';

// Run all test suites and report summary
async function main() {
  installBrowserGlobals();
  const { runPlaylistChannelsTests } = await import('./playlist-channels.test.js');
  const { runStreamTests } = await import('./stream.test.js');

  const start = performance.now();
  const results = [
    await runPlaylistChannelsTests(),
    await runStreamTests(),
  ];

  const passed = results.reduce((sum, r) => sum + r.passed, 0);
  const failed = results.reduce((sum, r) => sum + r.failed, 0);
  const elapsed = (performance.now() - start).toFixed(1);

  console.log(`\nFinished in ${elapsed}ms: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main();
