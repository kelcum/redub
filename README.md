# Redub

Move playlists between Spotify, Apple Music, YouTube Music, playlist links (Spotify, Apple Music, YouTube, Deezer) and track files (CSV, TXT, M3U, JSON, Apple Music exports). No caps, no paywall, no server: it runs in your browser on your own API keys.

**Live:** [xan.gripe/redub](https://xan.gripe/redub/)

## Keys

Open **Keys & connections** on the site for step-by-step setup.

- **Spotify:** create an app at developer.spotify.com, add `https://xan.gripe/redub/` as a Redirect URI, paste the Client ID.
- **YouTube Music:** Google Cloud project with YouTube Data API v3, OAuth client (Web) with origin `https://xan.gripe`, paste the Client ID. Google's quota allows roughly 65 songs a day; transfers resume where they stopped.
- **Apple Music:** needs a MusicKit developer token from the Apple Developer Program. Without one, export from the Music app (File › Library › Export Playlist) and import the file.

Site-wide default keys can be set in `config.js` so visitors only need to sign in.

A free tool by [k3](https://xan.gripe/k3/).
