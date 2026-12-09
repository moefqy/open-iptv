// playlist-channels.test.js — Unit tests for M3U parsing, filtering, favorites, and handoff
import assert from 'node:assert/strict';
import { createSuite, resetBrowserGlobals } from './helpers.js';
import { normalizeQuality, getCategories, getCountries, getQualities, filterChannels, paginate, formatCategory } from '../assets/js/channels.js';
import { getFavorites, getFavoritesVersion, toggleFavorite, isFavorite, countPlaylistFavorites, removePlaylistFavorites } from '../assets/js/favorites.js';
import { parseM3U, getPlaylists, addPlaylist, updatePlaylist, deletePlaylist, savePlayerHandoff, consumePlayerHandoff } from '../assets/js/playlist.js';

// Run all playlist, channel aggregation, and favorites tests
async function runPlaylistChannelsTests() {
  const { test, run } = createSuite('Playlist, Channels & Favorites');

  test('parseM3U handles BOM, CRLF, Unicode NFKD slugs, and duplicate collisions', () => {
    const raw = [
      '\uFEFF#EXTM3U',
      '#EXTINF:-1 tvg-country="FR" group-title="News",Café TV',
      'https://hd.example.com/1080p/live.m3u8',
      '#EXTINF:-1 tvg-country="FR" group-title="News",Café TV',
      'https://example.com/live2.m3u8',
      '#EXTINF:-1 tvg-country="FR" group-title="News",Café TV 2',
      'https://example.com/live3.m3u8',
      '#EXTINF:-1 tvg-id="NHK.jp@HD" group-title="Culture;Music",東京テレビ (720p)',
      'https://example.com/nhk.m3u8',
    ].join('\r\n');

    const chs = parseM3U(raw);
    assert.equal(chs.length, 4);
    assert.equal(chs[0].slug, 'fr-cafe-tv');
    assert.deepEqual(chs[0].tags, ['1080P']); // Preserves highest quality priority over earlier 'hd'
    assert.equal(chs[1].slug, 'fr-cafe-tv-2');
    assert.equal(chs[2].slug, 'fr-cafe-tv-2-2');
    assert.equal(chs[3].country, 'JP');
    assert.match(chs[3].slug, /^jp-ch-[0-9a-f]{6}$/);
    assert.deepEqual(chs[3].categories, ['culture', 'music']);
    assert.equal(chs[0].searchIndex, 'café tv\nfr\nnews');
  });

  test('channels.js normalizes qualities (including LQ) and filters with bitmask/Set/newline boundary', () => {
    assert.equal(normalizeQuality('LQ'), 'LQ');
    assert.equal(normalizeQuality('360p'), 'LQ');
    assert.equal(normalizeQuality('720p'), 'HD');
    assert.equal(normalizeQuality('1080p'), 'FHD');
    assert.equal(normalizeQuality('4K'), 'UHD');
    assert.equal(formatCategory('sci-fi_movies'), 'Sci Fi Movies');

    const chs = parseM3U([
      '#EXTM3U',
      '#EXTINF:-1 tvg-country="US" group-title="News",CNN [1080p]',
      'https://example.com/cnn.m3u8',
      '#EXTINF:-1 tvg-country="ID" group-title="Sports",Garuda TV LQ',
      'https://example.com/garuda.m3u8',
      '#EXTINF:-1 group-title="Undefined",Mystery Feed',
      'https://example.com/mystery.m3u8',
    ].join('\n'));
    chs[0].playlistId = 'p1';
    chs[1].playlistId = 'p1';
    chs[2].playlistId = 'p2';

    const countries = getCountries('ID', chs);
    assert.equal(countries[0].id, 'ID');
    assert.equal(countries[countries.length - 1].id, 'XX');

    const categories = getCategories(chs);
    assert.equal(categories[categories.length - 1].id, 'undefined');

    assert.deepEqual(getQualities(chs), [
      { id: 'FHD', count: 1 },
      { id: 'LQ', count: 1 },
      { id: 'Unknown', count: 1 },
    ]);

    assert.equal(filterChannels({ channelsList: chs, quality: 'lq' }).length, 1);
    assert.equal(filterChannels({ channelsList: chs, quality: ['p1::fhd', 'p2::unknown'] }).length, 2);
    assert.equal(filterChannels({ channelsList: chs, category: ['p1::sports'] }).length, 1);
    assert.equal(filterChannels({ channelsList: chs, search: 'sports' }).length, 1);
    assert.equal(filterChannels({ channelsList: chs, search: 'cnnus' }).length, 0);

    const page = paginate(chs, 2, 2);
    assert.equal(page.totalPages, 2);
    assert.equal(page.items.length, 1);
  });

  test('favorites.js caches Set, tracks versions, and invalidates on cross-tab storage event', () => {
    resetBrowserGlobals();
    const v0 = getFavoritesVersion();
    const res = toggleFavorite('p1', 'c1');
    assert.equal(res.active, true);
    assert.equal(isFavorite('p1', 'c1'), true);
    assert.equal(getFavoritesVersion(), v0 + 1);
    assert.equal(getFavorites(), getFavorites());
    assert.equal(countPlaylistFavorites('p1'), 1);

    localStorage.setItem('open-iptv-favorites', JSON.stringify(['p1:c1', 'p1:c2', 'p2:c9']));
    window.dispatchEvent('storage', { key: 'open-iptv-favorites' });
    assert.equal(getFavorites().size, 3);
    assert.equal(removePlaylistFavorites('p1'), 2);
    assert.equal(getFavorites().size, 1);
  });

  test('playlist.js caches playlists, tracks slugHistory, and validates one-shot handoff', () => {
    resetBrowserGlobals();
    const id = addPlaylist('Sports List', 'https://example.com/sports.m3u');
    assert.equal(getPlaylists(), getPlaylists());
    const pl = getPlaylists()[0];
    assert.equal(pl.slug, 'sports-list');

    const ch = parseM3U('#EXTM3U\n#EXTINF:-1 tvg-country="US",ESPN\nhttps://example.com/espn.m3u8')[0];
    savePlayerHandoff(pl, ch);
    assert.equal(consumePlayerHandoff({ isCustomRoute: true, playlistKey: pl.slug, channelSlug: 'wrong-slug' }, pl), null);

    savePlayerHandoff(pl, ch);
    const hit = consumePlayerHandoff({ isCustomRoute: true, playlistKey: pl.slug, channelSlug: ch.slug }, pl);
    assert.equal(hit?.channel?.id, ch.id);
    assert.equal(consumePlayerHandoff({ isCustomRoute: true, playlistKey: pl.slug, channelSlug: ch.slug }, pl), null);

    savePlayerHandoff(pl, ch);
    updatePlaylist(id, 'Renamed Sports', 'https://example.com/sports-v2.m3u');
    const updated = getPlaylists()[0];
    assert.equal(updated.slug, 'renamed-sports');
    assert.ok(updated.slugHistory.includes('sports-list'));
    assert.equal(sessionStorage.getItem('open-iptv-player-handoff'), null);

    deletePlaylist(id);
    assert.equal(getPlaylists().length, 0);
  });

  return run();
}

export { runPlaylistChannelsTests };
