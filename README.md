# Open IPTV: Live TV Browser & Player

[![CI](https://github.com/moefqy/open-iptv/actions/workflows/ci.yml/badge.svg)](https://github.com/moefqy/open-iptv/actions/workflows/ci.yml)
[![Live](https://img.shields.io/badge/Live-iptv.moefqy.com-B07040.svg)](https://iptv.moefqy.com)
[![Release](https://img.shields.io/github/v/release/moefqy/open-iptv.svg)](https://github.com/moefqy/open-iptv/releases)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## Introduction

A free, open-source IPTV channel browser and player built with pure HTML, CSS, and JavaScript. Add your own custom M3U/M3U8 playlists, browse your live TV channels, organize them by category, and watch using a built-in HLS player.

## Features

- **Custom Playlists**: Seamlessly add and manage your own custom M3U/M3U8 playlist URLs or local files stored offline in your browser.
- **Smart Aggregation**: View channels from individual playlists, or aggregate all of them into a master list.
- **Advanced Filtering**: Automatically parses channel qualities (UHD, FHD, HD, SD, LQ), countries, and categories for easy filtering and real-time search.
- **Favorites**: Save favorite channels across playlists with a dedicated Favorites tab.
- **Live Stream Player**: Multi-engine player supporting HLS, MPEG-DASH, MPEG-TS/FLV, and direct video streams with verified runtime status indicators.
- **Multi-View**: Watch 1, 2, or 4 streams side-by-side with single-screen audio focus.
- **Channel Switcher Drawer**: Virtualized slide-out channel list inside the player with instant search, cross-playlist switching, and Prev/Next controls.
- **Premium Design**: Beautiful, modern aesthetic with dynamic micro-animations and system-aware light/dark themes.
- **Companion Extension**: Enhance your experience with the [Open IPTV Companion Extension](https://github.com/moefqy/open-iptv-companion-extension) to resolve cross-origin (CORS) playback restrictions and load custom XMLTV guides for real-time schedules.
- **Zero Build Step**: Pure static files with no complex build processes.

## How to use?

### Local Development

Serve with any static file server:

```bash
# Using npx serve (recommended)
cd open-iptv
npx serve .

# Or Python
python3 -m http.server 8080
```

Then open `http://localhost:3000` (or `8080`).

> **Note:** Do NOT open `index.html` directly via `file://` — CORS restrictions will prevent the API from loading.


## Data Sources

- Open IPTV is strictly a standalone client-side media player.
- Users must provide their own M3U/M3U8 playlists.
- Open IPTV does not host, provide, or distribute any media content.
- **Disclaimer**: The author is not responsible for the content users choose to load into the player. Any use of this software to access private, copyrighted, or illegal content is done entirely at the user's own risk.

## Contact

For any inquiries or feedback, you can reach me at moefqy@rocketmail.com.
