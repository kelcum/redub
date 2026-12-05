const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmt = n => Number(n || 0).toLocaleString();
const q = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString();
const MATCH_MIN = 0.6;
const STEPS = ['source', 'playlists', 'dest', 'run'];

const store = {
  get(k, d = null) { try { const v = localStorage.getItem('redub.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('redub.' + k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { localStorage.removeItem('redub.' + k); }
};
const keys = () => {
  const d = window.REDUB_DEFAULTS || {};
  const k = store.get('keys', {}) || {};
  return { spotify: k.spotify || d.spotify || '', google: k.google || d.google || '', apple: k.apple || d.apple || '' };
};
const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');

class Halt extends Error {
  constructor(msg, kind) { super(msg); this.kind = kind; }
}

const rand = n => {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return [...a].map(x => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[x % 62]).join('');
};
async function pkce(v) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v));
  return btoa(String.fromCharCode(...new Uint8Array(h))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const decode = s => { const t = document.createElement('textarea'); t.innerHTML = s; return t.value; };
async function waitFor(fn, ms, msg) {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error(msg); await sleep(100); }
  return fn();
}
function jsonp(url) {
  return new Promise((res, rej) => {
    const cb = 'redubJsonp' + rand(10);
    const s = document.createElement('script');
    const timer = setTimeout(() => { cleanup(); rej(new Error('Deezer took too long to answer. Try again.')); }, 15000);
    const cleanup = () => { clearTimeout(timer); delete window[cb]; s.remove(); };
    window[cb] = d => { cleanup(); res(d); };
    s.onerror = () => { cleanup(); rej(new Error('Could not reach Deezer. Check your connection.')); };
    s.src = url + (url.includes('?') ? '&' : '?') + 'output=jsonp&callback=' + cb;
    document.head.append(s);
  });
}
function isoDur(d) {
  const m = String(d || '').match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  return m ? ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000 : 0;
}

const norm = s => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const cleanTitle = s => {
  const raw = String(s || '').trim();
  const out = raw
    .replace(/\s*[\(\[][^\)\]]*\b(feat|ft|with|remaster|remastered|version|edit|mono|stereo|official|video|audio|lyrics?|visuali[sz]er|explicit|clean|bonus|deluxe)\b[^\)\]]*[\)\]]/gi, '')
    .replace(/\s+[-–]\s+[^-–]*\b(remaster|remastered|version|edit|mono|stereo|single|bonus)\b.*$/i, '')
    .replace(/\s+(feat|ft)\.?\s.*$/i, '')
    .trim();
  return out || raw;
};
const firstArtist = s => String(s || '').split(/\s*(?:,|;|&|\/|\sx\s|\sfeat\.?\s|\sft\.?\s|\sand\s)\s*/i)[0].trim();

function sim(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))) return 0.9;
  if (a.length < 2 || b.length < 2) return 0;
  const bg = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const A = bg(a), B = bg(b);
  let inter = 0;
  for (const [g, c] of A) inter += Math.min(c, B.get(g) || 0);
  return (2 * inter) / (a.length - 1 + b.length - 1);
}
function scoreSp(t, c) {
  const ts = sim(cleanTitle(t.title), cleanTitle(c.name));
  const names = (c.artists || []).map(a => a.name);
  const as = t.artist ? Math.max(sim(t.artist, names.join(' ')), ...names.map(n => sim(firstArtist(t.artist), n)), 0) : 0.5;
  const ds = t.duration && c.duration_ms ? Math.max(0, 1 - Math.abs(t.duration - c.duration_ms) / 30000) : 0.5;
  return 0.55 * ts + 0.33 * as + 0.12 * ds;
}
const NOISE = /\b(cover|karaoke|instrumental|8d|slowed|sped up|nightcore|reaction|tutorial|lesson)\b/i;
function scoreYt(t, s) {
  const text = new Set(norm(decode(s.title) + ' ' + (s.channelTitle || '')).split(' '));
  const cov = str => { const toks = norm(str).split(' ').filter(Boolean); return toks.length ? toks.filter(x => text.has(x)).length / toks.length : 0.5; };
  let sc = 0.6 * cov(cleanTitle(t.title)) + 0.4 * cov(firstArtist(t.artist));
  if (/ - Topic$/.test(s.channelTitle || '')) sc += 0.05;
  if (NOISE.test(decode(s.title)) && !NOISE.test(t.title)) sc -= 0.3;
  return Math.min(1, sc);
}

function parseVideo(raw, channel, dur) {
  const ch = String(channel || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
  const t = decode(raw)
    .replace(/\s*[\(\[【][^\)\]】]*(official|video|audio|lyric|visuali[sz]er|\bmv\b|m\/v|\bhd\b|4k|explicit|clean)[^\)\]】]*[\)\]】]/gi, '')
    .replace(/\s*\|.*$/, '')
    .trim();
  const m = t.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return m
    ? { title: m[2].trim(), artist: m[1].trim(), album: '', isrc: '', duration: isoDur(dur) }
    : { title: t, artist: ch, album: '', isrc: '', duration: isoDur(dur) };
}

const SP_API = 'https://api.spotify.com/v1';
const SP_TOKEN = 'https://accounts.spotify.com/api/token';
const SP_SCOPES = 'playlist-read-private playlist-read-collaborative playlist-modify-private playlist-modify-public user-library-read';
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };

const spResult = (c, score) => ({
  status: 'matched', id: c.uri, score,
  label: c.name,
  sub: [(c.artists || []).map(a => a.name).join(', '), c.album?.name].filter(Boolean).join(' · ')
});

const spotify = {
  id: 'spotify', name: 'Spotify', picker: 'stream', write: true, batch: 100, keyName: 'spotify',
  hint: 'Your playlists and Liked Songs',
  get tok() { return store.get('sp', null); },
  connected() { const t = this.tok; return !!(t && (t.refresh || t.exp > Date.now())); },
  async connect() {
    const cid = keys().spotify;
    if (!cid) throw new Halt('Add your Spotify Client ID first.', 'nokey');
    const verifier = rand(64);
    const challenge = await pkce(verifier);
    sessionStorage.setItem('redub.spv', verifier);
    saveUi();
    location.assign('https://accounts.spotify.com/authorize?' + q({
      client_id: cid, response_type: 'code', redirect_uri: redirectUri(),
      code_challenge_method: 'S256', code_challenge: challenge, scope: SP_SCOPES, state: 'redub-sp'
    }));
    await new Promise(() => {});
  },
  async finish(code) {
    const r = await fetch(SP_TOKEN, {
      method: 'POST', headers: FORM,
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(), client_id: keys().spotify, code_verifier: sessionStorage.getItem('redub.spv') || '' })
    });
    const d = await r.json().catch(() => ({}));
    sessionStorage.removeItem('redub.spv');
    if (!r.ok) throw new Error(d.error_description || d.error || 'Spotify sign-in failed.');
    this.saveTok(d);
  },
  saveTok(d) {
    const prev = this.tok || {};
    store.set('sp', { access: d.access_token, refresh: d.refresh_token || prev.refresh, exp: Date.now() + (d.expires_in - 60) * 1000 });
  },
  async access() {
    const t = this.tok;
    if (!t) throw new Halt('Spotify is not connected.', 'auth');
    if (t.exp > Date.now()) return t.access;
    if (!t.refresh) { store.del('sp'); throw new Halt('Your Spotify session expired. Connect again to continue.', 'auth'); }
    const r = await fetch(SP_TOKEN, { method: 'POST', headers: FORM, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: keys().spotify }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { store.del('sp'); throw new Halt('Your Spotify session expired. Connect again to continue.', 'auth'); }
    this.saveTok(d);
    return d.access_token;
  },
  disconnect() { store.del('sp'); this._me = null; },
  async api(path, opts = {}, attempt = 0) {
    const url = path.startsWith('http') ? path : SP_API + path;
    const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + await this.access(), 'Content-Type': 'application/json' } });
    if (r.status === 429 && attempt < 10) {
      const w = Number(r.headers.get('Retry-After')) || 2 ** attempt;
      if (w > 600) throw new Halt(`Spotify asked Redub to wait ${Math.ceil(w / 60)} minutes. Progress is saved; resume later.`, 'quota');
      ui.now = `Spotify asked for a ${w}s breather…`; tick();
      await sleep(w * 1000 + 250);
      return this.api(path, opts, attempt + 1);
    }
    if (r.status === 401 && attempt < 1) { const t = this.tok; if (t) { t.exp = 0; store.set('sp', t); } return this.api(path, opts, attempt + 1); }
    if (r.status >= 500 && attempt < 4) { await sleep(1200 * (attempt + 1)); return this.api(path, opts, attempt + 1); }
    if (r.status === 204) return null;
    const d = await r.json().catch(() => null);
    if (!r.ok) {
      if (r.status === 401) throw new Halt('Spotify rejected the session. Connect again to continue.', 'auth');
      const e = new Error(d?.error?.message || `Spotify answered with error ${r.status}.`);
      e.status = r.status;
      throw e;
    }
    return d;
  },
  async me() { if (!this._me) this._me = await this.api('/me'); return this._me; },
  async playlists() {
    const out = [];
    const liked = await this.api('/me/tracks?limit=1');
    out.push({ key: 'sp:liked', id: '__liked', name: 'Liked Songs', count: liked.total, image: null, owner: 'You' });
    let url = '/me/playlists?limit=50';
    while (url) {
      const d = await this.api(url);
      for (const p of d.items || []) {
        if (!p) continue;
        out.push({ key: 'sp:' + p.id, id: p.id, name: p.name, count: p.tracks?.total ?? p.items?.total ?? null, image: p.images?.[p.images.length - 1]?.url || null, owner: p.owner?.display_name || '' });
      }
      url = d.next;
    }
    return out;
  },
  async itemsPath(id) {
    try { await this.api(`/playlists/${id}/items?limit=1`); return `/playlists/${id}/items?limit=100`; }
    catch (e) { if ([400, 403, 404].includes(e.status)) return `/playlists/${id}/tracks?limit=100`; throw e; }
  },
  async tracks(pl, onProgress) {
    const out = [];
    let url = pl.id === '__liked' ? '/me/tracks?limit=50' : await this.itemsPath(pl.id);
    while (url) {
      const d = await this.api(url);
      for (const it of d.items || []) {
        const t = it?.track || it?.item;
        if (!t || !t.name || (t.type && t.type !== 'track')) continue;
        out.push({ title: t.name, artist: (t.artists || []).map(a => a.name).join(', '), album: t.album?.name || '', isrc: t.external_ids?.isrc || '', duration: t.duration_ms || 0 });
      }
      onProgress?.(out.length, d.total);
      url = d.next;
    }
    return out;
  },
  async search(t) {
    if (t.isrc) {
      const d = await this.api('/search?' + q({ q: 'isrc:' + t.isrc, type: 'track', limit: 3 }));
      const hit = d?.tracks?.items?.[0];
      if (hit) return spResult(hit, 1);
    }
    const title = cleanTitle(t.title), artist = firstArtist(t.artist);
    const queries = [artist ? `track:${title} artist:${artist}` : `track:${title}`, `${title} ${artist}`.trim()];
    let best = null;
    for (const qs of queries) {
      const d = await this.api('/search?' + q({ q: qs, type: 'track', limit: 8 }));
      for (const c of d?.tracks?.items || []) { const s = scoreSp(t, c); if (!best || s > best.score) best = { c, score: s }; }
      if (best && best.score >= 0.82) break;
    }
    return best && best.score >= MATCH_MIN ? spResult(best.c, best.score) : { status: 'missing' };
  },
  async searchRaw(query) {
    const d = await this.api('/search?' + q({ q: query, type: 'track', limit: 6 }));
    return (d?.tracks?.items || []).map(c => spResult(c, 1));
  },
  async create(name, description) {
    const body = JSON.stringify({ name, description, public: false });
    try { return (await this.api('/me/playlists', { method: 'POST', body })).id; }
    catch (e) {
      if (![403, 404, 405].includes(e.status)) throw e;
      const me = await this.me();
      return (await this.api(`/users/${encodeURIComponent(me.id)}/playlists`, { method: 'POST', body })).id;
    }
  },
  async add(id, uris) {
    const body = JSON.stringify({ uris });
    if (this._addPath !== 'tracks') {
      try { await this.api(`/playlists/${id}/items`, { method: 'POST', body }); this._addPath = 'items'; return; }
      catch (e) { if (this._addPath === 'items' || ![403, 404, 405].includes(e.status)) throw e; this._addPath = 'tracks'; }
    }
    await this.api(`/playlists/${id}/tracks`, { method: 'POST', body });
  },
  link: id => 'https://open.spotify.com/playlist/' + id
};

const YT_API = 'https://www.googleapis.com/youtube/v3';
const ytResult = (it, score) => ({
  status: 'matched', id: it.id.videoId, score,
  label: decode(it.snippet.title),
  sub: decode(it.snippet.channelTitle || '')
});

const youtube = {
  id: 'youtube', name: 'YouTube Music', picker: 'stream', write: true, batch: 1, keyName: 'google',
  hint: 'Your playlists and liked videos',
  get tok() { return store.get('yt', null); },
  connected() { const t = this.tok; return !!(t && t.exp > Date.now()); },
  async connect() {
    const cid = keys().google;
    if (!cid) throw new Halt('Add your Google Client ID first.', 'nokey');
    await waitFor(() => window.google?.accounts?.oauth2, 8000, 'Google sign-in did not load. A content blocker may be stopping accounts.google.com.');
    await new Promise((res, rej) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: cid,
        scope: 'https://www.googleapis.com/auth/youtube',
        callback: d => {
          if (d.error) return rej(new Error(d.error_description || d.error));
          store.set('yt', { access: d.access_token, exp: Date.now() + (Number(d.expires_in) - 60) * 1000 });
          res();
        },
        error_callback: e => rej(new Error(e?.type === 'popup_closed' ? 'The Google sign-in window was closed.' : (e?.message || 'Google sign-in failed.')))
      });
      client.requestAccessToken({ prompt: '' });
    });
  },
  disconnect() {
    const t = this.tok;
    if (t && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(t.access, () => {});
    store.del('yt');
  },
  async api(path, opts = {}, attempt = 0) {
    const t = this.tok;
    if (!t || t.exp < Date.now()) throw new Halt('Your YouTube session expired. Reconnect to continue.', 'auth');
    const r = await fetch(YT_API + path, { ...opts, headers: { Authorization: 'Bearer ' + t.access, 'Content-Type': 'application/json' } });
    if (r.status === 204) return null;
    const d = await r.json().catch(() => null);
    if (r.ok) return d;
    const reason = d?.error?.errors?.[0]?.reason || '';
    if (r.status === 401) { store.del('yt'); throw new Halt('Your YouTube session expired. Reconnect to continue.', 'auth'); }
    if (r.status === 403 && /quota|dailyLimit/i.test(reason)) throw new Halt("Google's daily YouTube API quota for your project is used up. Your place is saved: come back after it resets at midnight Pacific time and press Resume.", 'quota');
    if ((r.status === 409 || r.status === 429 || r.status >= 500 || /rateLimit/i.test(reason)) && attempt < 5) { await sleep(1500 * (attempt + 1)); return this.api(path, opts, attempt + 1); }
    const e = new Error(d?.error?.message ? decode(d.error.message.replace(/<[^>]+>/g, '')) : `YouTube answered with error ${r.status}.`);
    e.status = r.status;
    throw e;
  },
  async playlists() {
    const out = [{ key: 'yt:liked', id: '__liked', name: 'Liked videos', count: null, image: null, owner: 'You' }];
    let token = '';
    do {
      const d = await this.api('/playlists?' + q({ part: 'snippet,contentDetails', mine: 'true', maxResults: 50, pageToken: token }));
      for (const p of d.items || []) out.push({ key: 'yt:' + p.id, id: p.id, name: decode(p.snippet.title), count: p.contentDetails?.itemCount ?? null, image: p.snippet.thumbnails?.default?.url || null, owner: p.snippet.channelTitle || '' });
      token = d.nextPageToken || '';
    } while (token);
    return out;
  },
  async tracks(pl, onProgress) {
    const out = [];
    let token = '';
    do {
      const d = pl.id === '__liked'
        ? await this.api('/videos?' + q({ part: 'snippet,contentDetails', myRating: 'like', maxResults: 50, pageToken: token }))
        : await this.api('/playlistItems?' + q({ part: 'snippet', playlistId: pl.id, maxResults: 50, pageToken: token }));
      for (const it of d.items || []) {
        const s = it.snippet;
        if (!s || s.title === 'Deleted video' || s.title === 'Private video') continue;
        out.push(parseVideo(s.title, s.videoOwnerChannelTitle || s.channelTitle, it.contentDetails?.duration));
      }
      onProgress?.(out.length, d.pageInfo?.totalResults);
      token = d.nextPageToken || '';
    } while (token);
    return out;
  },
  async search(t) {
    const d = await this.api('/search?' + q({ part: 'snippet', type: 'video', videoCategoryId: '10', maxResults: 5, q: `${firstArtist(t.artist)} ${cleanTitle(t.title)}`.trim() }));
    let best = null;
    for (const it of d.items || []) { if (!it.id?.videoId) continue; const s = scoreYt(t, it.snippet); if (!best || s > best.score) best = { it, score: s }; }
    return best && best.score >= MATCH_MIN ? ytResult(best.it, best.score) : { status: 'missing' };
  },
  async searchRaw(query) {
    const d = await this.api('/search?' + q({ part: 'snippet', type: 'video', maxResults: 6, q: query }));
    return (d.items || []).filter(it => it.id?.videoId).map(it => ytResult(it, 1));
  },
  async create(name, description) {
    const d = await this.api('/playlists?part=snippet,status', { method: 'POST', body: JSON.stringify({ snippet: { title: name.slice(0, 150), description }, status: { privacyStatus: 'private' } }) });
    return d.id;
  },
  async add(id, ids) {
    for (const videoId of ids) {
      await this.api('/playlistItems?part=snippet', { method: 'POST', body: JSON.stringify({ snippet: { playlistId: id, resourceId: { kind: 'youtube#video', videoId } } }) });
    }
  },
  link: id => 'https://music.youtube.com/playlist?list=' + id
};

const deezer = {
  id: 'deezer', name: 'Deezer', picker: 'link', hint: 'Any public playlist link, no sign-in',
  async fromLink(url) {
    const m = String(url).match(/playlist\/(\d+)/) || String(url).match(/^\s*(\d+)\s*$/);
    if (!m) throw new Error('Paste a full Deezer playlist link, like deezer.com/playlist/1234567. Short link.deezer.com links need opening in a browser first.');
    const d = await jsonp(`https://api.deezer.com/playlist/${m[1]}`);
    if (d.error) throw new Error(d.error.message === 'no data' ? 'Deezer has no public playlist at that link.' : (d.error.message || 'Deezer could not open that playlist.'));
    return { key: 'dz:' + d.id, id: String(d.id), name: d.title, count: d.nb_tracks, image: d.picture_small || null, owner: d.creator?.name || '' };
  },
  async tracks(pl, onProgress) {
    const out = [];
    let index = 0;
    for (;;) {
      const d = await jsonp(`https://api.deezer.com/${pl.kind || 'playlist'}/${pl.id}/tracks?index=${index}&limit=100`);
      if (d.error) throw new Error(d.error.message || 'Deezer stopped answering.');
      const rows = d.data || [];
      for (const t of rows) out.push({ title: t.title, artist: t.artist?.name || '', album: t.album?.title || pl.name || '', isrc: t.isrc || '', duration: (t.duration || 0) * 1000 });
      onProgress?.(out.length, d.total);
      if (!d.next || !rows.length) break;
      index += rows.length;
    }
    return out;
  }
};

const AM_API = 'https://api.music.apple.com';
function loadMusicKit() {
  if (window.MusicKit || document.getElementById('musickit')) return;
  const s = document.createElement('script');
  s.id = 'musickit';
  s.src = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';
  s.async = true;
  s.setAttribute('data-web-components', '');
  document.head.append(s);
}
const art = (a, size) => a?.url ? a.url.replace('{w}', size).replace('{h}', size) : null;
const amSong = (c, score) => ({ status: 'matched', id: c.id, score, label: c.attributes?.name || '', sub: [c.attributes?.artistName, c.attributes?.albumName].filter(Boolean).join(' · ') });
const amAsSp = c => ({ name: c.attributes?.name, artists: [{ name: c.attributes?.artistName || '' }], duration_ms: c.attributes?.durationInMillis });
const amTrack = c => { const a = c.attributes || {}; return { title: a.name || '', artist: a.artistName || '', album: a.albumName || '', isrc: a.isrc || '', duration: a.durationInMillis || 0 }; };

const apple = {
  id: 'apple', name: 'Apple Music', picker: 'stream', write: true, batch: 50, keyName: 'apple',
  hint: 'Your library playlists',
  get tok() { return store.get('am', null); },
  connected() { return !!(keys().apple && this.tok?.user); },
  async kit() {
    const dev = keys().apple;
    if (!dev) throw new Halt('Add your Apple Music developer token first.', 'nokey');
    loadMusicKit();
    await waitFor(() => window.MusicKit?.configure, 10000, 'Apple MusicKit did not load. A content blocker may be stopping js-cdn.music.apple.com.');
    if (!this._kit || this._dev !== dev) {
      this._kit = await MusicKit.configure({ developerToken: dev, app: { name: 'Redub', build: '1.0.0' } });
      this._dev = dev;
    }
    return this._kit;
  },
  async connect() {
    const k = await this.kit();
    const user = await k.authorize();
    if (!user) throw new Error('Apple Music sign-in was cancelled.');
    store.set('am', { user, sf: 'us' });
    try { const d = await this.api('/v1/me/storefront'); const sf = d?.data?.[0]?.id; if (sf) store.set('am', { user, sf }); } catch {}
  },
  disconnect() { store.del('am'); try { this._kit?.unauthorize(); } catch {} },
  sf() { return this.tok?.sf || 'us'; },
  async api(path, opts = {}, attempt = 0) {
    const dev = keys().apple;
    if (!dev) throw new Halt('Add your Apple Music developer token first.', 'nokey');
    const h = { Authorization: 'Bearer ' + dev, 'Content-Type': 'application/json' };
    if (this.tok?.user) h['Music-User-Token'] = this.tok.user;
    const r = await fetch(AM_API + path, { ...opts, headers: h });
    if (r.status === 429 && attempt < 8) {
      const w = Number(r.headers.get('Retry-After')) || 2 ** attempt;
      ui.now = `Apple Music asked for a ${w}s breather…`; tick();
      await sleep(w * 1000 + 250);
      return this.api(path, opts, attempt + 1);
    }
    if (r.status >= 500 && attempt < 4) { await sleep(1200 * (attempt + 1)); return this.api(path, opts, attempt + 1); }
    if (r.status === 204 || r.status === 202) return null;
    const d = await r.json().catch(() => null);
    if (r.status === 401) throw new Halt('Apple Music rejected the developer token. Check it under Keys & connections; tokens last six months at most.', 'nokey');
    if (r.status === 403 && path.includes('/me/')) { store.del('am'); throw new Halt('Your Apple Music session expired. Connect again to continue.', 'auth'); }
    if (!r.ok) {
      const e = new Error(d?.errors?.[0]?.detail || d?.errors?.[0]?.title || `Apple Music answered with error ${r.status}.`);
      e.status = r.status;
      throw e;
    }
    return d;
  },
  async pages(path, onPage) {
    let next = path;
    while (next) {
      let d;
      try { d = await this.api(next); }
      catch (e) { if (e.status === 404) return; throw e; }
      onPage(d?.data || []);
      next = d?.next ? d.next + (d.next.includes('limit=') ? '' : (d.next.includes('?') ? '&' : '?') + 'limit=100') : null;
    }
  },
  async playlists() {
    const out = [];
    await this.pages('/v1/me/library/playlists?limit=100', rows => {
      for (const p of rows) out.push({ key: 'am:' + p.id, id: p.id, name: p.attributes?.name || 'Untitled playlist', count: null, image: art(p.attributes?.artwork, 88), owner: '' });
    });
    return out;
  },
  async tracks(pl, onProgress) {
    const out = [];
    await this.pages(`/v1/me/library/playlists/${pl.id}/tracks?limit=100`, rows => { for (const c of rows) out.push(amTrack(c)); onProgress?.(out.length); });
    return out;
  },
  async search(t) {
    const sf = this.sf();
    if (t.isrc) {
      const d = await this.api(`/v1/catalog/${sf}/songs?` + q({ 'filter[isrc]': t.isrc }));
      const hit = d?.data?.[0];
      if (hit) return amSong(hit, 1);
    }
    let best = null;
    for (const term of [`${cleanTitle(t.title)} ${firstArtist(t.artist)}`.trim(), cleanTitle(t.title)]) {
      const d = await this.api(`/v1/catalog/${sf}/search?` + q({ term, types: 'songs', limit: 10 }));
      for (const c of d?.results?.songs?.data || []) { const s = scoreSp(t, amAsSp(c)); if (!best || s > best.score) best = { c, score: s }; }
      if (best && best.score >= 0.82) break;
    }
    return best && best.score >= MATCH_MIN ? amSong(best.c, best.score) : { status: 'missing' };
  },
  async searchRaw(term) {
    const d = await this.api(`/v1/catalog/${this.sf()}/search?` + q({ term, types: 'songs', limit: 6 }));
    return (d?.results?.songs?.data || []).map(c => amSong(c, 1));
  },
  async create(name, description) {
    const d = await this.api('/v1/me/library/playlists', { method: 'POST', body: JSON.stringify({ attributes: { name, description } }) });
    return d.data[0].id;
  },
  async add(id, ids) {
    await this.api(`/v1/me/library/playlists/${id}/tracks`, { method: 'POST', body: JSON.stringify({ data: ids.map(x => ({ id: x, type: 'songs' })) }) });
  },
  link: id => 'https://music.apple.com/library/playlist/' + id
};

const linkSrc = {
  id: 'link', name: 'Playlist link', picker: 'link', hint: 'Spotify, Apple Music, YouTube or Deezer',
  parse(raw) {
    let u;
    try { u = new URL(String(raw).trim()); } catch { throw new Error('That doesn’t look like a link. Paste the full address, starting with https://'); }
    const h = u.hostname.replace(/^(www|m|geo)\./, '');
    const parts = u.pathname.split('/').filter(Boolean);
    const at = () => parts.findIndex(p => p === 'playlist' || p === 'album');
    if (h === 'open.spotify.com' || h === 'play.spotify.com') { const i = at(); if (i >= 0 && parts[i + 1]) return { via: 'spotify', kind: parts[i], id: parts[i + 1] }; }
    if (h.endsWith('youtube.com') || h === 'youtu.be') { const list = u.searchParams.get('list'); if (list) return { via: 'youtube', kind: 'playlist', id: list }; }
    if (h === 'music.apple.com' || h === 'itunes.apple.com') { const i = at(); if (i >= 0) return { via: 'apple', kind: parts[i], id: parts[parts.length - 1], sf: /^[a-z]{2}$/.test(parts[0]) ? parts[0] : 'us' }; }
    if (h.endsWith('deezer.com')) { const i = at(); if (i >= 0 && parts[i + 1]) return { via: 'deezer', kind: parts[i], id: parts[i + 1] }; }
    if (['link.deezer.com', 'deezer.page.link', 'spotify.link'].includes(h)) throw new Error('Short share links can’t be opened from here. Open it in your browser first, then paste the full address.');
    throw new Error('Redub reads playlist and album links from Spotify, Apple Music, YouTube, YouTube Music and Deezer.');
  },
  need(s) { if (!s.connected()) throw new Halt(`Connect ${s.name} first to read its links. It’s under Keys & connections.`, 'nokey'); },
  async fromLink(raw) {
    const p = this.parse(raw);
    const base = { key: `${p.via}:${p.kind}:${p.id}`, id: p.id, via: p.via, kind: p.kind, sf: p.sf };
    if (p.via === 'spotify') {
      this.need(spotify);
      const d = await spotify.api(`/${p.kind}s/${p.id}`);
      return { ...base, name: d.name, count: d.tracks?.total ?? d.items?.total ?? d.total_tracks ?? null, image: d.images?.[d.images.length - 1]?.url || null, owner: p.kind === 'album' ? (d.artists || []).map(a => a.name).join(', ') : d.owner?.display_name || '' };
    }
    if (p.via === 'youtube') {
      this.need(youtube);
      const d = await youtube.api('/playlists?' + q({ part: 'snippet,contentDetails', id: p.id }));
      const x = d.items?.[0];
      if (!x) throw new Error('YouTube has no public playlist at that link.');
      return { ...base, name: decode(x.snippet.title), count: x.contentDetails?.itemCount ?? null, image: x.snippet.thumbnails?.default?.url || null, owner: x.snippet.channelTitle || '' };
    }
    if (p.via === 'apple') {
      const d = await apple.api(`/v1/catalog/${p.sf}/${p.kind}s/${encodeURIComponent(p.id)}`);
      const x = d?.data?.[0];
      if (!x) throw new Error('Apple Music has nothing public at that link.');
      const a = x.attributes || {};
      return { ...base, name: a.name, count: a.trackCount ?? x.relationships?.tracks?.data?.length ?? null, image: art(a.artwork, 88), owner: a.curatorName || a.artistName || '' };
    }
    const d = await jsonp(`https://api.deezer.com/${p.kind}/${p.id}`);
    if (d.error) throw new Error(d.error.message === 'no data' ? 'Deezer has nothing public at that link.' : (d.error.message || 'Deezer could not open that link.'));
    return { ...base, name: d.title, count: d.nb_tracks ?? null, image: d.picture_small || d.cover_small || null, owner: d.creator?.name || d.artist?.name || '' };
  },
  async tracks(pl, onProgress) {
    if (pl.via === 'spotify') {
      if (pl.kind === 'playlist') return spotify.tracks({ id: pl.id }, onProgress);
      const out = [];
      let url = `/albums/${pl.id}/tracks?limit=50`;
      while (url) {
        const d = await spotify.api(url);
        for (const t of d.items || []) out.push({ title: t.name, artist: (t.artists || []).map(a => a.name).join(', '), album: pl.name, isrc: '', duration: t.duration_ms || 0 });
        onProgress?.(out.length, d.total);
        url = d.next;
      }
      return out;
    }
    if (pl.via === 'youtube') return youtube.tracks({ id: pl.id }, onProgress);
    if (pl.via === 'apple') {
      const out = [];
      await apple.pages(`/v1/catalog/${pl.sf}/${pl.kind}s/${encodeURIComponent(pl.id)}/tracks?limit=100`, rows => { for (const c of rows) out.push(amTrack(c)); onProgress?.(out.length, pl.count); });
      return out;
    }
    return deezer.tracks(pl, onProgress);
  }
};

const fileSrc = { id: 'file', name: 'Track file', picker: 'file', hint: 'CSV, TXT, M3U, JSON or Apple Music export', async tracks(pl) { return pl.tracks || []; } };
const pasteSrc = { id: 'paste', name: 'Pasted list', picker: 'paste', hint: 'Type or paste “Artist - Song” lines', async tracks(pl) { return pl.tracks || []; } };
const csvDst = { id: 'csv', name: 'CSV file', exportFmt: 'csv', hint: 'Spreadsheets and other tools' };
const txtDst = { id: 'txt', name: 'Text list', exportFmt: 'txt', hint: 'Plain “Artist - Song” lines' };
const jsonDst = { id: 'json', name: 'JSON file', exportFmt: 'json', hint: 'Full detail, re-importable' };

const SVC = { spotify, apple, youtube, deezer, link: linkSrc, file: fileSrc, paste: pasteSrc, csv: csvDst, txt: txtDst, json: jsonDst };
const SOURCES = ['spotify', 'apple', 'youtube', 'link', 'file', 'paste'];
const DESTS = ['spotify', 'apple', 'youtube', 'csv', 'txt', 'json'];

function parseDuration(v) {
  const s = String(v || '').trim();
  if (!s) return 0;
  if (s.includes(':')) return s.split(':').reduce((a, x) => a * 60 + (Number(x) || 0), 0) * 1000;
  const n = Number(s);
  return !n ? 0 : n < 10000 ? n * 1000 : n;
}
function parseCSV(text) {
  const first = text.split(/\r\n|\r|\n/)[0] || '';
  const delim = [',', ';', '\t'].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}
function splitLine(line) {
  const tab = line.split('\t');
  if (tab.length >= 2) return { artist: tab[0].trim(), title: tab[1].trim() };
  const m = line.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: '', title: line.trim() };
}
const blank = t => ({ title: '', artist: '', album: '', isrc: '', duration: 0, ...t });
function fromTable(rows, fallback) {
  const head = rows[0].map(h => h.trim().toLowerCase().replace(/^﻿/, ''));
  const used = new Set();
  const col = (...names) => {
    for (const n of names) { const i = head.findIndex((h, j) => !used.has(j) && h === n); if (i >= 0) { used.add(i); return i; } }
    for (const n of names) { const i = head.findIndex((h, j) => !used.has(j) && h.includes(n)); if (i >= 0) { used.add(i); return i; } }
    return -1;
  };
  const pi = col('playlist name', 'playlist');
  const ai = col('artist name(s)', 'artist name', 'artists', 'artist');
  const li = col('album name', 'album');
  const ii = col('isrc');
  const di = col('duration (ms)', 'track duration (ms)', 'duration_ms', 'duration', 'length', 'time');
  const ti = col('track name', 'title', 'song name', 'song', 'track', 'name');
  const groups = new Map();
  const push = (name, t) => { if (!t.title) return; if (!groups.has(name)) groups.set(name, []); groups.get(name).push(blank(t)); };
  if (ti < 0) {
    for (const r of rows) {
      if (r.length >= 2) push(fallback, { artist: r[0].trim(), title: r[1].trim() });
      else push(fallback, splitLine(r[0]));
    }
  } else {
    for (const r of rows.slice(1)) {
      push(pi >= 0 && r[pi]?.trim() ? r[pi].trim() : fallback, {
        title: (r[ti] || '').trim(),
        artist: ai >= 0 ? (r[ai] || '').trim() : '',
        album: li >= 0 ? (r[li] || '').trim() : '',
        isrc: ii >= 0 ? (r[ii] || '').trim().toUpperCase() : '',
        duration: di >= 0 ? parseDuration(r[di]) : 0
      });
    }
  }
  return [...groups].map(([name, tracks]) => ({ name, tracks }));
}
function fromLines(text, fallback) {
  const lists = [];
  let cur = { name: fallback, tracks: [] };
  let pendingDur = 0, skipNext = false;
  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#EXTM3U/i.test(line)) continue;
    if (/^#EXTINF:/i.test(line)) {
      const m = line.match(/^#EXTINF:\s*(-?\d+)[^,]*,(.*)$/i);
      if (m) { pendingDur = Math.max(0, +m[1]) * 1000; cur.tracks.push(blank({ ...splitLine(m[2]), duration: pendingDur })); skipNext = true; }
      continue;
    }
    if (line.startsWith('#')) {
      const name = line.replace(/^#+\s*/, '').trim();
      if (name) { if (cur.tracks.length) lists.push(cur); cur = { name, tracks: [] }; }
      continue;
    }
    if (skipNext) { skipNext = false; if (/[\\/]|\.(mp3|flac|m4a|ogg|wav|aac|opus)$/i.test(line) || /^https?:/i.test(line)) continue; }
    if (/^https?:/i.test(line)) continue;
    const s = splitLine(line.replace(/^\d+[.)]\s+/, ''));
    if (s.title) cur.tracks.push(blank(s));
  }
  if (cur.tracks.length) lists.push(cur);
  return lists;
}
function fromJSON(data, fallback) {
  const toTrack = o => blank({
    title: String(o.title ?? o.name ?? o.track ?? o.song ?? '').trim(),
    artist: Array.isArray(o.artists) ? o.artists.map(a => a?.name ?? a).join(', ') : String(o.artist ?? o.artists ?? '').trim(),
    album: String(o.album?.name ?? o.album ?? '').trim(),
    isrc: String(o.isrc ?? '').trim(),
    duration: Number(o.duration ?? o.duration_ms ?? 0) || 0
  });
  if (Array.isArray(data)) return [{ name: fallback, tracks: data.map(toTrack).filter(t => t.title) }];
  if (Array.isArray(data?.playlists)) return data.playlists.map((p, i) => ({ name: p.name || `${fallback} ${i + 1}`, tracks: (p.tracks || []).map(toTrack).filter(t => t.title) }));
  if (Array.isArray(data?.tracks)) return [{ name: data.name || fallback, tracks: data.tracks.map(toTrack).filter(t => t.title) }];
  throw new Error('That JSON has no track list Redub recognises.');
}
async function readText(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  return new TextDecoder('utf-8').decode(buf).replace(/^\ufeff/, '');
}
function fromPlist(text, fallback) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const root = doc.querySelector('plist > dict');
  if (!root) throw new Error('That XML isn’t an Apple Music or iTunes export.');
  const val = n => {
    switch (n.tagName) {
      case 'dict': { const o = {}; const k = [...n.children]; for (let i = 0; i < k.length; i += 2) o[k[i].textContent] = val(k[i + 1]); return o; }
      case 'array': return [...n.children].map(val);
      case 'integer': case 'real': return Number(n.textContent);
      case 'true': return true;
      case 'false': return false;
      default: return n.textContent;
    }
  };
  const lib = val(root);
  const all = lib.Tracks || {};
  const toT = t => blank({ title: t.Name || '', artist: t.Artist || '', album: t.Album || '', duration: t['Total Time'] || 0 });
  const pls = (lib.Playlists || []).filter(p => !p.Master && !p['Distinguished Kind'] && (p['Playlist Items'] || []).length);
  if (pls.length) return pls.map(p => ({ name: p.Name || fallback, tracks: p['Playlist Items'].map(i => all[i['Track ID']]).filter(Boolean).map(toT).filter(t => t.title) }));
  return [{ name: fallback, tracks: Object.values(all).map(toT).filter(t => t.title) }];
}
async function parseFile(file) {
  const text = await readText(file);
  const base = file.name.replace(/\.[^.]+$/, '') || 'Imported playlist';
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext === 'xml' || /^\s*<\?xml[\s\S]{0,600}<plist/.test(text)) return fromPlist(text, base);
  if (ext === 'json') return fromJSON(JSON.parse(text), base);
  const firstLine = text.split(/\r\n|\r|\n/)[0] || '';
  if (ext === 'csv' || ext === 'tsv' || (firstLine.includes('\t') && /\bname\b/i.test(firstLine) && /\bartist\b/i.test(firstLine))) return fromTable(parseCSV(text), base);
  return fromLines(text, base);
}

const csvCell = v => /[",\n;\r]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? '');
function serialize(fmtId, lists) {
  if (fmtId === 'csv') {
    const rows = [['Playlist', 'Title', 'Artist', 'Album', 'ISRC', 'Duration (ms)']];
    for (const l of lists) for (const t of l.tracks) rows.push([l.name, t.title, t.artist, t.album, t.isrc, t.duration || '']);
    return { text: '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n'), type: 'text/csv' };
  }
  if (fmtId === 'txt') {
    return { text: lists.map(l => `# ${l.name}\n` + l.tracks.map(t => t.artist ? `${t.artist} - ${t.title}` : t.title).join('\n')).join('\n\n') + '\n', type: 'text/plain' };
  }
  return { text: JSON.stringify({ app: 'redub', exported: new Date().toISOString(), playlists: lists.map(l => ({ name: l.name, tracks: l.tracks })) }, null, 2), type: 'application/json' };
}
function download(name, { text, type }) {
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
const fileStamp = () => new Date().toISOString().slice(0, 10);
const safeName = s => String(s || 'playlist').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'playlist';

const ui = {
  step: 'source', source: null, dest: null, lists: [], selected: new Set(),
  loading: false, now: '', feed: [], filter: 'missing', shown: 150, combine: false, combineName: '',
  pending: null, cands: {}, lastStep: null
};
let job = store.get('job', null);

function saveUi() {
  try {
    sessionStorage.setItem('redub.ui', JSON.stringify({ step: ui.step, source: ui.source, dest: ui.dest, lists: ui.lists, selected: [...ui.selected], pending: ui.pending, combine: ui.combine, combineName: ui.combineName }));
  } catch {
    sessionStorage.setItem('redub.ui', JSON.stringify({ step: ui.step, source: ui.source, dest: ui.dest, pending: ui.pending }));
  }
}
function restoreUi() {
  const raw = sessionStorage.getItem('redub.ui');
  sessionStorage.removeItem('redub.ui');
  if (!raw) return;
  try {
    const s = JSON.parse(raw);
    Object.assign(ui, { step: s.step || 'source', source: s.source || null, dest: s.dest || null, lists: s.lists || [], selected: new Set(s.selected || []), pending: s.pending || null, combine: !!s.combine, combineName: s.combineName || '' });
  } catch {}
}
function saveJob() {
  if (!job) return;
  if (!store.set('job', job)) {
    const slim = { ...job, lists: job.lists.map(l => ({ ...l, meta: { ...l.meta, tracks: undefined } })) };
    store.set('job', slim);
  }
}

const idsFor = l => (l.results || []).filter(r => r && r.status === 'matched' && !r.skip).map(r => r.id);

const runner = {
  running: false,
  stopFlag: false,
  async go() {
    if (this.running || !job) return;
    this.running = true;
    this.stopFlag = false;
    job.error = null;
    ui.feed = [];
    render();
    try {
      if (job.phase === 'load') await this.load();
      if (job.phase === 'match') await this.match();
      if (job.phase === 'write') await this.write();
    } catch (e) {
      job.error = { msg: e.message, kind: e.kind || 'error' };
      saveJob();
    } finally {
      this.running = false;
      ui.now = '';
      render();
    }
  },
  checkStop() {
    if (this.stopFlag) { this.stopFlag = false; throw new Halt('Paused. Your place is saved, so you can resume now or later.', 'paused'); }
  },
  async load() {
    const src = SVC[job.source];
    for (const l of job.lists) {
      if (l.loaded) continue;
      this.checkStop();
      ui.now = `Reading “${l.name}”`;
      tick();
      l.tracks = await src.tracks(l.meta, (n, t) => { ui.now = `Reading “${l.name}” · ${fmt(n)}${t ? ' of ' + fmt(t) : ''} songs`; tick(); });
      l.loaded = true;
      delete l.meta.tracks;
      saveJob();
      tick();
    }
    if (job.combine && job.lists.length > 1) {
      const seen = new Set(), tracks = [];
      for (const l of job.lists) for (const t of l.tracks) {
        const k = norm(cleanTitle(t.title)) + '|' + norm(firstArtist(t.artist));
        if (!seen.has(k)) { seen.add(k); tracks.push(t); }
      }
      job.lists = [{ key: 'combined', name: job.combineName || 'Combined playlist', meta: {}, tracks, loaded: true, results: null, destId: null, written: 0 }];
    }
    for (const l of job.lists) l.results = l.results || new Array(l.tracks.length).fill(null);
    job.phase = SVC[job.dest].exportFmt ? 'done' : 'match';
    saveJob();
  },
  async match() {
    const dest = SVC[job.dest];
    const queue = [];
    job.lists.forEach((l, li) => l.tracks.forEach((_, ti) => { if (!l.results[ti]) queue.push([li, ti]); }));
    let halt = null, lastSave = 0;
    const work = async () => {
      while (queue.length && !halt) {
        if (this.stopFlag) { halt = new Halt('Paused. Your place is saved, so you can resume now or later.', 'paused'); break; }
        const [li, ti] = queue.shift();
        const l = job.lists[li], t = l.tracks[ti];
        ui.now = `Looking for “${t.title}”${t.artist ? ' by ' + t.artist : ''}`;
        let res;
        try { res = await dest.search(t); }
        catch (e) {
          try { await sleep(1500); res = await dest.search(t); }
          catch (e2) { halt = e2 instanceof Halt ? e2 : new Halt(e2.message, 'error'); queue.unshift([li, ti]); break; }
        }
        l.results[ti] = res;
        ui.feed.unshift({ ok: res.status === 'matched', src: t.title, by: t.artist, dst: res.label || '' });
        ui.feed.length = Math.min(ui.feed.length, 6);
        ui.feedVer = (ui.feedVer || 0) + 1;
        tick();
        if (Date.now() - lastSave > 1500) { saveJob(); lastSave = Date.now(); }
      }
    };
    await Promise.all(Array.from({ length: dest.id === 'spotify' ? 4 : 1 }, work));
    this.stopFlag = false;
    saveJob();
    if (halt) throw halt;
    job.phase = 'review';
    ui.filter = job.lists.some(l => l.results.some(r => r?.status === 'missing')) ? 'missing' : 'all';
    ui.shown = 150;
    saveJob();
  },
  async write() {
    const dest = SVC[job.dest];
    const batch = dest.batch || 100;
    for (const l of job.lists) {
      const ids = idsFor(l);
      if (!ids.length) continue;
      this.checkStop();
      if (!l.destId) {
        ui.now = `Creating “${l.name}” on ${dest.name}`;
        tick();
        l.destId = await dest.create(l.name, `Moved with Redub from ${SVC[job.source].name}.`);
        saveJob();
      }
      while (l.written < ids.length) {
        this.checkStop();
        const chunk = ids.slice(l.written, l.written + batch);
        ui.now = `Adding to “${l.name}” · ${fmt(l.written)} of ${fmt(ids.length)}`;
        tick();
        await dest.add(l.destId, chunk);
        l.written += chunk.length;
        saveJob();
        tick();
      }
    }
    job.phase = 'done';
    saveJob();
  }
};

function counts() {
  if (!job) return { done: 0, total: 0 };
  if (job.phase === 'load') return { done: job.lists.filter(l => l.loaded).length, total: job.lists.length };
  if (job.phase === 'write' || job.phase === 'done') {
    let d = 0, t = 0;
    for (const l of job.lists) { t += idsFor(l).length; d += l.written || 0; }
    return { done: d, total: t };
  }
  let d = 0, t = 0;
  for (const l of job.lists) { t += l.tracks.length; for (const r of l.results || []) if (r) d++; }
  return { done: d, total: t };
}
function tally() {
  let matched = 0, missing = 0, kept = 0, total = 0;
  for (const l of job?.lists || []) {
    total += l.tracks.length;
    for (const r of l.results || []) {
      if (r?.status === 'matched') { matched++; if (!r.skip) kept++; }
      else if (r?.status === 'missing') missing++;
    }
  }
  return { matched, missing, kept, total };
}
function overall() {
  if (!job || ui.step !== 'run') return 0;
  const c = counts();
  const f = c.total ? c.done / c.total : 0;
  return { load: f * 0.1, match: 0.1 + f * 0.6, review: 0.7, write: 0.7 + f * 0.3, done: 1 }[job.phase] ?? 0;
}
function setReels(p) {
  const min = 21, max = 50;
  $('#packFrom').style.r = `${max - (max - min) * p}px`;
  $('#packTo').style.r = `${min + (max - min) * p}px`;
}
function headText() {
  if (ui.step !== 'run' || !job) return ui.source && ui.dest ? 'Cued up' : 'Ready';
  if (runner.running) return { load: 'Reading', match: 'Matching', write: 'Recording' }[job.phase] || 'Working';
  if (job.error) return job.error.kind === 'paused' ? 'Paused' : 'Stopped';
  return { review: 'Review', done: 'Done' }[job.phase] || 'Paused';
}

let tickQueued = false;
function tick() {
  if (tickQueued) return;
  tickQueued = true;
  requestAnimationFrame(() => { tickQueued = false; paintRun(); });
}
function paintRun() {
  setReels(overall());
  $('#headText').textContent = headText();
  const d = $('#runDone');
  if (!d) return;
  const c = counts();
  d.textContent = fmt(c.done);
  $('#runTotal').textContent = fmt(c.total);
  $('#runBar').style.setProperty('--p', c.total ? c.done / c.total : 0);
  $('#runNow').textContent = ui.now || ' ';
  const feed = $('#feed');
  if (feed && feed.dataset.v !== String(ui.feedVer || 0)) feed.dataset.v = String(ui.feedVer || 0), feed.innerHTML = ui.feed.map(f => `<li class="${f.ok ? 'ok' : 'miss'}">${f.ok ? I.check : I.x}<span class="feed-src">${esc(f.src)}${f.by ? ` <em>${esc(f.by)}</em>` : ''}</span><span class="feed-dst">${f.ok ? esc(f.dst) : 'Not found'}</span></li>`).join('');
}

const ico = p => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const I = {
  check: ico('<path d="M5 12.5l4.2 4.2L19 7"/>'),
  x: ico('<path d="M7 7l10 10M17 7 7 17"/>'),
  arrow: ico('<path d="M5 12h14M13 6l6 6-6 6"/>'),
  back: ico('<path d="M19 12H5M11 6l-6 6 6 6"/>'),
  search: ico('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>'),
  pause: ico('<path d="M9 5v14M15 5v14"/>'),
  play: ico('<path d="M7 4.5v15l12.5-7.5z"/>'),
  download: ico('<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>'),
  ext: ico('<path d="M14 5h5v5M19 5l-8 8M17 14v5H5V7h5"/>'),
  upload: ico('<path d="M12 16V5M7 9.5l5-5 5 5M5 20h14"/>'),
  plus: ico('<path d="M12 5v14M5 12h14"/>'),
  trash: ico('<path d="M5 7h14M10 11v6M14 11v6M7 7l1 13h8l1-13M9.5 7V4.5h5V7"/>'),
  note: ico('<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>'),
  redo: ico('<path d="M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5"/>')
};
const GLYPH = {
  spotify: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.5" fill="currentColor"/><path d="M6.6 9.4c3.7-1.1 7.8-.8 10.8 1M7.3 12.6c3-.8 6.3-.5 9 1M7.9 15.7c2.4-.6 4.9-.4 6.9.8" fill="none" stroke="var(--cut)" stroke-width="1.7" stroke-linecap="round"/></svg>',
  youtube: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="4.8" width="21" height="14.4" rx="4.6" fill="currentColor"/><path d="M10 8.9v6.2l5.4-3.1z" fill="var(--cut)"/></svg>',
  apple: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="currentColor"/><path d="M15.6 6.2v8.6a2.3 2.3 0 1 1-1.4-2.1V8.6l-4.6 1.1v6.6a2.3 2.3 0 1 1-1.4-2.1V8.4z" fill="var(--cut)"/></svg>',
  link: ico('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  deezer: '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor"><rect x="2" y="15" width="4" height="4.5" rx="1"/><rect x="7.3" y="11" width="4" height="8.5" rx="1"/><rect x="12.6" y="7" width="4" height="12.5" rx="1"/><rect x="17.9" y="3.5" width="4" height="16" rx="1"/></g></svg>',
  file: ico('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>'),
  paste: ico('<rect x="5" y="4.5" width="14" height="16.5" rx="2"/><path d="M9 4.5V3h6v1.5M9 10h6M9 14h6M9 18h3"/>'),
  csv: ico('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M8.5 12.5h7v5h-7zM12 12.5v5M8.5 15h7"/>'),
  txt: ico('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 12h6M9 15h6M9 18h4"/>'),
  json: ico('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M10 12c-1 0-1.3.5-1.3 1.3v.5c0 .6-.3.9-.9.9.6 0 .9.3.9.9v.5c0 .8.3 1.3 1.3 1.3M14 12c1 0 1.3.5 1.3 1.3v.5c0 .6.3.9.9.9-.6 0-.9.3-.9.9v.5c0 .8-.3 1.3-1.3 1.3"/>')
};

function status(s) {
  if (s.picker !== 'stream') return '';
  if (s.connected()) return '<span class="pill pill-on">Connected</span>';
  if (!keys()[s.keyName]) return '<span class="pill">Needs a key</span>';
  return '<span class="pill">Sign in</span>';
}
function tile(id, act, selected) {
  const s = SVC[id];
  return `<button type="button" class="tile tile-${id}${selected ? ' is-picked' : ''}" data-act="${act}" data-id="${id}" aria-pressed="${selected ? 'true' : 'false'}">
    <span class="glyph">${GLYPH[id]}</span>
    <span class="tile-text"><strong>${esc(s.name)}</strong><span>${esc(s.hint)}</span></span>
    ${status(s)}
  </button>`;
}
const head = (title, sub) => `<div class="bay-head"><h2 tabindex="-1">${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div>`;

function viewSource() {
  let banner = '';
  if (job && job.phase !== 'done') {
    const t = tally();
    const where = job.phase === 'review' ? 'waiting for your review' : job.phase === 'write' ? `${fmt(counts().done)} of ${fmt(counts().total)} songs added` : job.phase === 'match' ? `${fmt(t.matched + t.missing)} of ${fmt(t.total)} songs checked` : 'still reading playlists';
    banner = `<div class="banner">
      <div><strong>Unfinished transfer: ${esc(SVC[job.source].name)} to ${esc(SVC[job.dest].name)}</strong><span>${job.lists.length === 1 ? esc(job.lists[0].name) : fmt(job.lists.length) + ' playlists'}, ${where}.</span></div>
      <div class="banner-acts"><button class="btn btn-quiet" type="button" data-act="discard">Discard</button><button class="btn" type="button" data-act="resume">${I.play}Pick up where it stopped</button></div>
    </div>`;
  }
  return head('Where is the music now?', 'Pick the service or file that holds the playlists you want to move.') + banner +
    `<div class="tiles">${SOURCES.map(id => tile(id, 'src', ui.source === id)).join('')}</div>`;
}

function thumb(p) {
  return p.image ? `<img class="thumb" src="${esc(p.image)}" alt="" loading="lazy" width="44" height="44">` : `<span class="thumb thumb-blank">${I.note}</span>`;
}
function listRow(p, removable) {
  const on = ui.selected.has(p.key);
  return `<li class="pl" data-name="${esc(norm(p.name))}">
    <label>
      <input type="checkbox" data-sel="${esc(p.key)}" ${on ? 'checked' : ''}>
      <span class="box" aria-hidden="true">${I.check}</span>
      ${thumb(p)}${p.via ? `<span class="via via-${p.via}" title="${esc(SVC[p.via].name)}">${GLYPH[p.via]}</span>` : ''}
      <span class="pl-text"><strong>${esc(p.name)}</strong><span>${p.count != null ? fmt(p.count) + ' songs' : 'Song count shown after reading'}${p.owner ? ' · ' + esc(p.owner) : ''}</span></span>
    </label>
    ${removable ? `<button type="button" class="icon-btn" data-act="remove" data-key="${esc(p.key)}" aria-label="Remove ${esc(p.name)}">${I.trash}</button>` : ''}
  </li>`;
}
function selectedSummary() {
  const sel = ui.lists.filter(p => ui.selected.has(p.key));
  const songs = sel.reduce((a, p) => a + (p.count || 0), 0);
  return sel.length ? `<strong>${fmt(sel.length)}</strong> ${sel.length === 1 ? 'playlist' : 'playlists'}${songs ? ` · <strong>${fmt(songs)}</strong> songs` : ''}` : 'Nothing selected yet';
}
function viewLists() {
  const s = SVC[ui.source];
  if (!s) { ui.step = 'source'; return viewSource(); }
  let top = '';
  if (s.picker === 'link') {
    top = `<form class="inline-form" data-form="link">
      <label class="field grow"><span>Playlist or album link</span><input name="url" inputmode="url" autocomplete="off" placeholder="https://music.apple.com/us/playlist/…" required></label>
      <button class="btn" type="submit">${I.plus}Add playlist</button>
    </form>`;
  } else if (s.picker === 'file') {
    top = `<label class="drop" id="drop">
      <input type="file" multiple accept=".csv,.tsv,.txt,.m3u,.m3u8,.json,.xml" data-file>
      <span class="drop-icon">${I.upload}</span>
      <strong>Drop track files here, or choose them</strong>
      <span>Apple Music exports (File › Library › Export Playlist, as text or XML), CSV with title and artist columns, M3U playlists, “Artist - Song” lines, or a Redub JSON export.</span>
    </label>`;
  } else if (s.picker === 'paste') {
    top = `<form class="paste-form" data-form="paste">
      <label class="field"><span>Playlist name</span><input name="name" autocomplete="off" placeholder="Road trip" required></label>
      <label class="field"><span>Songs, one per line</span><textarea name="songs" rows="7" placeholder="Fleetwood Mac - Dreams&#10;Kendrick Lamar - Alright&#10;Björk - Hyperballad" required></textarea></label>
      <div class="row-end"><button class="btn" type="submit">${I.plus}Add this list</button></div>
    </form>`;
  }
  let body;
  if (ui.loading) {
    body = `<div class="loading"><span class="spinner" aria-hidden="true"></span>Fetching your ${esc(s.name)} playlists…</div>`;
  } else if (!ui.lists.length) {
    body = s.picker === 'stream'
      ? `<div class="empty"><p>No playlists came back from ${esc(s.name)}.</p><button class="btn btn-quiet" type="button" data-act="reload">${I.redo}Try again</button></div>`
      : '';
  } else {
    const removable = s.picker !== 'stream';
    body = `<div class="list-tools">
      ${ui.lists.length > 6 ? `<label class="search">${I.search}<input type="search" placeholder="Filter playlists" data-filter aria-label="Filter playlists"></label>` : '<span></span>'}
      <button type="button" class="link" data-act="all">${ui.lists.every(p => ui.selected.has(p.key)) ? 'Clear all' : 'Select all'}</button>
    </div>
    <ul class="pls">${ui.lists.map(p => listRow(p, removable)).join('')}</ul>`;
  }
  return head(s.picker === 'stream' ? `Which ${esc(s.name)} playlists?` : s.picker === 'link' ? 'Paste playlist links' : s.picker === 'file' ? 'Import track files' : 'Paste a track list',
    s.picker === 'stream' ? 'Select as many as you like. There is no cap on playlists or songs.' : s.picker === 'link' ? 'Spotify, Apple Music, YouTube, YouTube Music and Deezer playlist or album links. Mix services freely; add as many as you want.' : s.picker === 'file' ? 'Bring an export from any app. Each file becomes a playlist you can move.' : 'Write one song per line as “Artist - Song”.') +
    top + body +
    `<div class="bay-foot">
      <button class="btn btn-quiet" type="button" data-act="back">${I.back}Back</button>
      <span class="foot-sum" id="selSum">${selectedSummary()}</span>
      <button class="btn" type="button" data-act="to-dest" ${ui.selected.size ? '' : 'disabled'}>Choose destination${I.arrow}</button>
    </div>`;
}

function viewDest() {
  const n = ui.selected.size;
  const opts = n > 1 ? `<div class="combine">
      <label class="switch"><input type="checkbox" data-combine ${ui.combine ? 'checked' : ''}><span class="switch-track" aria-hidden="true"></span>Merge the ${fmt(n)} playlists into one, without duplicates</label>
      <label class="field combine-name" ${ui.combine ? '' : 'hidden'}><span>Name of the merged playlist</span><input data-combine-name autocomplete="off" value="${esc(ui.combineName)}" placeholder="Everything"></label>
    </div>` : '';
  const toYt = ui.dest === 'apple' ? '<p class="note">Songs are added to your Apple Music library playlists. Your Apple Music subscription needs to be active for Apple to accept them.</p>' : ui.dest === 'youtube' ? '<p class="note">YouTube takes about 65 songs a day on a standard Google project. Larger transfers pause when the quota runs out and resume the next day from the same place.</p>' : '';
  return head('Where should it go?', 'Streaming services get real playlists. Files download straight to this computer.') +
    `<div class="tiles">${DESTS.map(id => tile(id, 'dst', ui.dest === id)).join('')}</div>` + toYt + opts +
    `<div class="bay-foot">
      <button class="btn btn-quiet" type="button" data-act="back">${I.back}Back</button>
      <span class="foot-sum">${selectedSummary()}</span>
      <button class="btn btn-go" type="button" data-act="start" ${ui.dest ? '' : 'disabled'}>${I.play}Start transfer</button>
    </div>`;
}

function viewProgress() {
  const dest = SVC[job.dest];
  const title = { load: `Reading from ${esc(SVC[job.source].name)}`, match: `Finding every song on ${esc(dest.name)}`, write: `Adding songs to ${esc(dest.name)}` }[job.phase];
  const sub = { load: 'Collecting the full track list of each playlist.', match: 'Each song is matched by ISRC where possible, then by title, artist and length.', write: 'Creating your playlists and filling them in order.' }[job.phase];
  const c = counts();
  return head(title, sub) + `<div class="run">
      <div class="run-count"><span id="runDone">${fmt(c.done)}</span><span class="of">of <span id="runTotal">${fmt(c.total)}</span> ${job.phase === 'load' ? 'playlists' : 'songs'}</span></div>
      <div class="meter"><span id="runBar" style="--p:${c.total ? c.done / c.total : 0}"></span></div>
      <p class="run-now" id="runNow">${esc(ui.now) || ' '}</p>
      <ol class="feed" id="feed"></ol>
    </div>
    <div class="bay-foot">
      <span class="foot-sum">You can leave this tab open in the background.</span>
      ${runner.running ? `<button class="btn btn-quiet" type="button" data-act="pause">${I.pause}Pause</button>` : `<button class="btn" type="button" data-act="resume">${I.play}Resume</button>`}
    </div>`;
}

function viewHalt() {
  const e = job.error;
  const title = { paused: 'Paused', quota: 'Daily limit reached', auth: 'Sign-in needed', error: 'Transfer stopped' }[e.kind] || 'Transfer stopped';
  const c = counts();
  return head(title, esc(e.msg)) +
    `<div class="halt"><span class="halt-n">${fmt(c.done)}</span><span>of ${fmt(c.total)} ${job.phase === 'load' ? 'playlists read' : job.phase === 'write' ? 'songs added' : 'songs checked'} so far</span></div>
    <div class="bay-foot">
      <button class="btn btn-quiet" type="button" data-act="discard">${I.trash}Discard transfer</button>
      <button class="btn" type="button" data-act="resume">${I.play}${e.kind === 'auth' ? 'Reconnect and resume' : 'Resume'}</button>
    </div>`;
}

function reviewRow(l, li, ti) {
  const t = l.tracks[ti], r = l.results[ti];
  const key = `${li}:${ti}`;
  const src = `<div class="rv-src"><strong>${esc(t.title)}</strong><span>${esc(t.artist || 'Unknown artist')}</span></div>`;
  if (r?.status === 'matched') {
    const unsure = r.score < 0.75;
    return `<li class="rv${r.skip ? ' is-skipped' : ''}">
      ${src}<span class="rv-arrow">${I.arrow}</span>
      <div class="rv-dst"><strong>${esc(r.label)}${unsure ? ' <span class="tag">Check this</span>' : ''}</strong><span>${esc(r.sub)}</span></div>
      <label class="keep"><input type="checkbox" data-keep="${key}" ${r.skip ? '' : 'checked'}><span class="box" aria-hidden="true">${I.check}</span><span class="sr">Keep this song</span></label>
    </li>`;
  }
  const cands = ui.cands[key];
  return `<li class="rv is-missing">
    ${src}<span class="rv-arrow">${I.arrow}</span>
    <div class="rv-dst">
      <form class="refind" data-form="refind" data-key="${key}">
        <input name="q" value="${esc([firstArtist(t.artist), cleanTitle(t.title)].filter(Boolean).join(' '))}" aria-label="Search ${esc(SVC[job.dest].name)} for ${esc(t.title)}">
        <button class="btn btn-small" type="submit">${I.search}Search</button>
      </form>
      ${cands ? (cands.length ? `<ul class="cands">${cands.map((c, i) => `<li><button type="button" data-act="pick" data-key="${key}" data-i="${i}"><strong>${esc(c.label)}</strong><span>${esc(c.sub)}</span></button></li>`).join('')}</ul>` : '<p class="cands-none">Nothing came up. Try fewer words.</p>') : ''}
    </div>
    <span class="tag tag-miss">Not found</span>
  </li>`;
}
function viewReview() {
  const t = tally();
  const dest = SVC[job.dest];
  const rows = [];
  let shown = 0, more = false;
  job.lists.forEach((l, li) => {
    const idx = [];
    l.tracks.forEach((_, ti) => {
      const r = l.results[ti];
      if (ui.filter === 'missing' && r?.status !== 'missing') return;
      if (ui.filter === 'matched' && r?.status !== 'matched') return;
      idx.push(ti);
    });
    if (!idx.length) return;
    if (job.lists.length > 1 && shown < ui.shown) rows.push(`<li class="rv-group">${esc(l.name)}</li>`);
    for (const ti of idx) {
      if (shown >= ui.shown) { more = true; break; }
      rows.push(reviewRow(l, li, ti));
      shown++;
    }
  });
  const tab = (f, label, n) => `<button type="button" role="tab" class="tab${ui.filter === f ? ' is-on' : ''}" data-act="filter" data-f="${f}" aria-selected="${ui.filter === f}">${label} <span>${fmt(n)}</span></button>`;
  return head(`Found ${fmt(t.matched)} of ${fmt(t.total)} songs`, t.missing ? `Search again for the ${fmt(t.missing)} that didn't match, or untick anything that looks wrong. Nothing is written to ${esc(dest.name)} until you confirm.` : `Everything matched. Untick anything that looks wrong, then add it to ${esc(dest.name)}.`) +
    `<div class="tabs" role="tablist">${tab('missing', 'Not found', t.missing)}${tab('matched', 'Matched', t.matched)}${tab('all', 'All', t.total)}</div>
    ${rows.length ? `<ul class="rvs">${rows.join('')}</ul>` : `<div class="empty"><p>${ui.filter === 'missing' ? 'No missing songs. Everything found a match.' : 'Nothing here.'}</p></div>`}
    ${more ? `<div class="more"><button class="btn btn-quiet" type="button" data-act="more">Show more</button></div>` : ''}
    <div class="bay-foot">
      <button class="btn btn-quiet" type="button" data-act="discard">${I.trash}Discard</button>
      <span class="foot-sum"><strong>${fmt(t.kept)}</strong> songs ready${t.missing ? ` · ${fmt(t.missing)} not found` : ''}</span>
      <button class="btn btn-go" type="button" data-act="commit" ${t.kept ? '' : 'disabled'}>${I.play}Add ${fmt(t.kept)} songs to ${esc(dest.name)}</button>
    </div>`;
}

function viewDone() {
  const dest = SVC[job.dest];
  if (dest.exportFmt) {
    const total = job.lists.reduce((a, l) => a + l.tracks.length, 0);
    return head(`${fmt(total)} songs ready to download`, `From ${job.lists.length === 1 ? '“' + esc(job.lists[0].name) + '”' : fmt(job.lists.length) + ' playlists'} on ${esc(SVC[job.source].name)}. Pick a format; you can download as many as you need.`) +
      `<div class="exports">${['csv', 'txt', 'json'].map(f => `<button type="button" class="tile tile-${f}${job.dest === f ? ' is-picked' : ''}" data-act="dl" data-fmt="${f}"><span class="glyph">${GLYPH[f]}</span><span class="tile-text"><strong>Download ${SVC[f].name}</strong><span>${SVC[f].hint}</span></span><span class="tile-dl">${I.download}</span></button>`).join('')}</div>
      <div class="bay-foot"><span class="foot-sum"></span><button class="btn" type="button" data-act="new">${I.redo}Start another transfer</button></div>`;
  }
  const t = tally();
  const added = job.lists.reduce((a, l) => a + (l.written || 0), 0);
  return head(`${fmt(added)} songs are on ${esc(dest.name)}`, t.missing ? `${fmt(t.missing)} songs had no match. Download them as a list to look up by hand.` : 'Every song made it across.') +
    `<ul class="done-list">${job.lists.map(l => {
      const kept = idsFor(l).length, miss = l.results.filter(r => r?.status === 'missing').length;
      return `<li><span class="done-check">${I.check}</span><span class="pl-text"><strong>${esc(l.name)}</strong><span>${fmt(kept)} added${miss ? ` · ${fmt(miss)} not found` : ''}</span></span>${l.destId ? `<a class="btn btn-small btn-quiet" href="${dest.link(l.destId)}" target="_blank" rel="noopener">Open${I.ext}</a>` : ''}</li>`;
    }).join('')}</ul>
    <div class="bay-foot">
      ${t.missing ? `<button class="btn btn-quiet" type="button" data-act="dl-missing">${I.download}Songs not found (CSV)</button>` : '<span></span>'}
      <span class="foot-sum"></span>
      <button class="btn" type="button" data-act="new">${I.redo}Start another transfer</button>
    </div>`;
}

function viewRun() {
  if (!job) { ui.step = 'source'; return viewSource(); }
  if (job.error && !runner.running) return viewHalt();
  if (job.phase === 'review') return viewReview();
  if (job.phase === 'done') return viewDone();
  return viewProgress();
}

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let enterTimer;
function render() {
  const changed = ui.lastStep !== ui.step;
  const back = ui.lastStep && STEPS.indexOf(ui.step) < STEPS.indexOf(ui.lastStep);
  if (changed && ui.lastStep && document.startViewTransition && !reduced()) {
    document.documentElement.dataset.dir = back ? 'back' : 'fwd';
    const vt = document.startViewTransition(() => paint(true));
    vt.ready.catch(() => {});
    vt.finished.catch(() => {});
  } else paint(changed);
}
function paint(changed) {
  const step = ui.step;
  const cur = STEPS.indexOf(step);
  $$('#steps li').forEach(li => {
    const i = STEPS.indexOf(li.dataset.step);
    li.classList.toggle('is-on', i === cur);
    li.classList.toggle('is-done', i < cur);
    if (i === cur) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  });
  const inRun = step === 'run' && job;
  const src = inRun ? job.source : ui.source, dst = inRun ? job.dest : ui.dest;
  $('#fromName').textContent = src ? SVC[src].name : 'Choose a source';
  $('#toName').textContent = dst ? SVC[dst].name : 'Choose a destination';
  $('#deck').classList.toggle('is-running', runner.running);
  $('#deck').classList.toggle('is-done', !!(inRun && job.phase === 'done'));
  $('#deck').classList.toggle('is-cued', !!(src && dst) && !runner.running && !(inRun && job.phase === 'done'));
  const bay = $('#bay');
  bay.innerHTML = { source: viewSource, playlists: viewLists, dest: viewDest, run: viewRun }[step]();
  if (changed) {
    if (ui.lastStep) $('#bay h2')?.focus({ preventScroll: true });
    ui.lastStep = step;
    bay.classList.add('enter');
    clearTimeout(enterTimer);
    enterTimer = setTimeout(() => bay.classList.remove('enter'), 900);
  } else {
    clearTimeout(enterTimer);
    bay.classList.remove('enter');
  }
  renderDots();
  paintRun();
}
function renderDots() {
  $('#dots').innerHTML = ['spotify', 'apple', 'youtube'].map(id => `<span class="dot dot-${id}${SVC[id].connected() ? ' is-on' : ''}"></span>`).join('');
}

let toastTimer;
function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast is-shown' + (kind ? ' toast-' + kind : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, kind === 'err' ? 6500 : 3500);
}
function connectErr(e) {
  if (e?.kind === 'nokey') { openKeys(); toast(e.message, 'err'); }
  else toast(e?.message || 'Could not connect.', 'err');
}

async function loadLists() {
  const s = SVC[ui.source];
  ui.loading = true;
  render();
  try { ui.lists = await s.playlists(); }
  catch (e) { if (e.kind === 'auth') s.disconnect?.(); toast(e.message, 'err'); ui.lists = []; }
  finally { ui.loading = false; render(); }
}
async function chooseSource(id) {
  const s = SVC[id];
  if (s.picker === 'stream' && !s.connected()) {
    ui.pending = { role: 'source', id };
    try { await s.connect(); } catch (e) { ui.pending = null; return connectErr(e); }
    ui.pending = null;
    toast(`${s.name} connected`);
  }
  if (ui.source !== id) { ui.lists = []; ui.selected = new Set(); }
  ui.source = id;
  ui.step = 'playlists';
  render();
  if (s.picker === 'stream' && !ui.lists.length) loadLists();
}
async function chooseDest(id) {
  const s = SVC[id];
  if (s.picker === 'stream' && !s.connected()) {
    ui.pending = { role: 'dest', id };
    try { await s.connect(); } catch (e) { ui.pending = null; return connectErr(e); }
    ui.pending = null;
    toast(`${s.name} connected`);
  }
  ui.dest = id;
  ui.step = 'dest';
  render();
}
function start() {
  if (!ui.dest || !ui.selected.size) return;
  const sel = ui.lists.filter(p => ui.selected.has(p.key));
  job = {
    id: rand(8), created: Date.now(), source: ui.source, dest: ui.dest, phase: 'load', error: null,
    combine: ui.combine && sel.length > 1, combineName: ui.combineName.trim(),
    lists: sel.map(p => ({ key: p.key, name: p.name, meta: { ...p }, tracks: [], loaded: false, results: null, destId: null, written: 0 }))
  };
  saveJob();
  ui.step = 'run';
  runner.go();
}
async function resume() {
  if (!job) return;
  ui.step = 'run';
  ui.source = job.source;
  ui.dest = job.dest;
  const need = job.phase === 'load' ? SVC[job.source] : ['match', 'write'].includes(job.phase) ? SVC[job.dest] : null;
  if (need?.picker === 'stream' && !need.connected()) {
    ui.pending = { role: 'resume' };
    render();
    try { await need.connect(); } catch (e) { ui.pending = null; return connectErr(e); }
    ui.pending = null;
  }
  job.error = null;
  render();
  if (['load', 'match', 'write'].includes(job.phase)) runner.go();
}
function discard() {
  if (runner.running) runner.stopFlag = true;
  if (!confirm('Discard this transfer? Playlists already created stay where they are; only Redub\'s progress is cleared.')) return;
  store.del('job');
  job = null;
  ui.step = 'source';
  render();
}
function reset() {
  store.del('job');
  job = null;
  Object.assign(ui, { step: 'source', source: null, dest: null, lists: [], selected: new Set(), combine: false, combineName: '', cands: {}, feed: [] });
  render();
}
function addLists(lists, prefix) {
  let added = 0;
  for (const l of lists) {
    if (!l.tracks.length) continue;
    const key = prefix + ':' + rand(6);
    ui.lists.push({ key, id: key, name: l.name, count: l.tracks.length, image: null, owner: '', tracks: l.tracks });
    ui.selected.add(key);
    added++;
  }
  return added;
}
async function takeFiles(files) {
  let added = 0;
  for (const f of files) {
    try { added += addLists(await parseFile(f), 'file'); }
    catch (e) { toast(`Couldn't read ${f.name}: ${e.message}`, 'err'); }
  }
  if (added) toast(`Added ${added} ${added === 1 ? 'playlist' : 'playlists'}`);
  else if (files.length) toast('No songs found in those files.', 'err');
  render();
}

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  if (act === 'keys') return openKeys();
  if (act === 'copy') {
    const text = el.dataset.copy === 'origin' ? location.origin : redirectUri();
    try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast(text); }
    return;
  }
  if (act === 'disconnect') { SVC[el.dataset.id].disconnect(); renderConn(); render(); toast(`${SVC[el.dataset.id].name} disconnected`); return; }
  if (act === 'connect') { const s = SVC[el.dataset.id]; try { saveKeysFromForm(); await s.connect(); renderConn(); render(); toast(`${s.name} connected`); } catch (err) { connectErr(err); } return; }
  if (runner.running && !['pause'].includes(act)) return;
  switch (act) {
    case 'src': return chooseSource(el.dataset.id);
    case 'dst': return chooseDest(el.dataset.id);
    case 'reload': return loadLists();
    case 'back': ui.step = STEPS[Math.max(0, STEPS.indexOf(ui.step) - 1)]; return render();
    case 'to-dest': ui.step = 'dest'; return render();
    case 'start': return start();
    case 'pause': runner.stopFlag = true; el.disabled = true; el.textContent = 'Pausing…'; return;
    case 'resume': return resume();
    case 'discard': return discard();
    case 'new': return reset();
    case 'all': {
      const all = ui.lists.every(p => ui.selected.has(p.key));
      ui.selected = all ? new Set() : new Set(ui.lists.map(p => p.key));
      return render();
    }
    case 'remove': ui.lists = ui.lists.filter(p => p.key !== el.dataset.key); ui.selected.delete(el.dataset.key); return render();
    case 'filter': ui.filter = el.dataset.f; ui.shown = 150; return render();
    case 'more': ui.shown += 300; return render();
    case 'commit': job.phase = 'write'; job.lists.forEach(l => { l.written = l.written || 0; }); saveJob(); return resume();
    case 'pick': {
      const [li, ti] = el.dataset.key.split(':').map(Number);
      const c = ui.cands[el.dataset.key]?.[+el.dataset.i];
      if (!c) return;
      job.lists[li].results[ti] = { ...c, score: 1 };
      delete ui.cands[el.dataset.key];
      saveJob();
      toast(`Matched “${c.label}”`);
      return render();
    }
    case 'dl': {
      const f = el.dataset.fmt;
      const name = job.lists.length === 1 ? safeName(job.lists[0].name) : `redub-${fileStamp()}`;
      return download(`${name}.${f}`, serialize(f, job.lists));
    }
    case 'dl-missing': {
      const lists = job.lists.map(l => ({ name: l.name, tracks: l.tracks.filter((_, i) => l.results[i]?.status === 'missing') })).filter(l => l.tracks.length);
      return download(`redub-not-found-${fileStamp()}.csv`, serialize('csv', lists));
    }
  }
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.matches('[data-sel]')) {
    if (t.checked) ui.selected.add(t.dataset.sel); else ui.selected.delete(t.dataset.sel);
    $('#selSum').innerHTML = selectedSummary();
    $('[data-act="to-dest"]').disabled = !ui.selected.size;
    const all = $('[data-act="all"]');
    if (all) all.textContent = ui.lists.every(p => ui.selected.has(p.key)) ? 'Clear all' : 'Select all';
  } else if (t.matches('[data-keep]')) {
    const [li, ti] = t.dataset.keep.split(':').map(Number);
    const r = job.lists[li].results[ti];
    r.skip = !t.checked;
    t.closest('.rv').classList.toggle('is-skipped', r.skip);
    saveJob();
    const k = tally();
    const btn = $('[data-act="commit"]');
    btn.disabled = !k.kept;
    btn.innerHTML = `${I.play}Add ${fmt(k.kept)} songs to ${esc(SVC[job.dest].name)}`;
    $('.bay-foot .foot-sum').innerHTML = `<strong>${fmt(k.kept)}</strong> songs ready${k.missing ? ` · ${fmt(k.missing)} not found` : ''}`;
  } else if (t.matches('[data-combine]')) {
    ui.combine = t.checked;
    $('.combine-name').hidden = !t.checked;
    if (t.checked) $('[data-combine-name]').focus();
  } else if (t.matches('[data-file]')) {
    takeFiles([...t.files]);
  }
});

document.addEventListener('input', e => {
  const t = e.target;
  if (t.matches('[data-filter]')) {
    const v = norm(t.value);
    $$('.pls .pl').forEach(li => { li.hidden = !!v && !li.dataset.name.includes(v); });
  } else if (t.matches('[data-combine-name]')) ui.combineName = t.value;
});

document.addEventListener('submit', async e => {
  const f = e.target.closest('[data-form]');
  if (!f) return;
  e.preventDefault();
  const kind = f.dataset.form;
  const btn = f.querySelector('button[type="submit"]');
  if (kind === 'link') {
    btn.disabled = true;
    try {
      const p = await linkSrc.fromLink(f.url.value);
      if (ui.lists.some(x => x.key === p.key)) toast('That playlist is already on the list.');
      else { ui.lists.push(p); ui.selected.add(p.key); toast(`Added “${p.name}”`); }
      render();
      $('[data-form="link"] input')?.focus();
    } catch (err) { btn.disabled = false; if (err.kind === 'nokey' && !/token/.test(err.message)) { openKeys(); } toast(err.message, 'err'); }
  } else if (kind === 'paste') {
    const lists = fromLines(f.songs.value, f.name.value.trim() || 'Pasted playlist');
    if (lists.length > 1 && !/^\s*#/.test(f.songs.value)) lists.forEach(l => { l.name = f.name.value.trim() || l.name; });
    lists[0] && !/^\s*#/.test(f.songs.value) && (lists[0].name = f.name.value.trim() || lists[0].name);
    const n = addLists(lists, 'paste');
    if (!n) return toast('Add at least one song, one per line.', 'err');
    toast(`Added ${lists.reduce((a, l) => a + l.tracks.length, 0)} songs`);
    render();
  } else if (kind === 'refind') {
    const key = f.dataset.key;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner" aria-hidden="true"></span>Searching`;
    try { ui.cands[key] = await SVC[job.dest].searchRaw(f.q.value.trim()); }
    catch (err) { if (err.kind) { job.error = { msg: err.message, kind: err.kind }; saveJob(); } toast(err.message, 'err'); }
    render();
  }
});

document.addEventListener('dragover', e => {
  const d = $('#drop');
  if (!d) return;
  e.preventDefault();
  d.classList.add('is-over');
});
document.addEventListener('dragleave', e => { if (!e.relatedTarget) $('#drop')?.classList.remove('is-over'); });
document.addEventListener('drop', e => {
  const d = $('#drop');
  if (!d) return;
  e.preventDefault();
  d.classList.remove('is-over');
  takeFiles([...(e.dataTransfer?.files || [])]);
});

function renderConn() {
  const row = (s, el) => {
    el.innerHTML = s.connected()
      ? `<span class="pill pill-on">Connected</span><button type="button" class="link" data-act="disconnect" data-id="${s.id}">Disconnect</button>`
      : `<span class="pill">Not connected</span><button type="button" class="link" data-act="connect" data-id="${s.id}">Connect now</button>`;
  };
  row(spotify, $('#spConn'));
  row(apple, $('#amConn'));
  row(youtube, $('#ytConn'));
}
function saveKeysFromForm() {
  store.set('keys', { spotify: $('#spKey').value.trim(), google: $('#gKey').value.trim(), apple: $('#amKey').value.trim() });
  if (keys().apple) loadMusicKit();
}
function openKeys() {
  const k = keys();
  $('#spKey').value = k.spotify || '';
  $('#gKey').value = k.google || '';
  $('#amKey').value = k.apple || '';
  $('#redirectUri').textContent = redirectUri();
  $('#originUri').textContent = location.origin;
  renderConn();
  const d = $('#keysSheet');
  if (!d.open) d.showModal();
  $('#saveKeys').focus();
}
$('#keysSheet').addEventListener('close', () => {
  if ($('#keysSheet').returnValue === 'save') { saveKeysFromForm(); toast('Keys saved'); }
  render();
});
$('#keysSheet').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });

window.addEventListener('beforeunload', e => {
  if (runner.running) { e.preventDefault(); e.returnValue = ''; }
});

async function boot() {
  if (keys().apple) loadMusicKit();
  const p = new URLSearchParams(location.search);
  if (p.get('state') === 'redub-sp') {
    history.replaceState(null, '', redirectUri());
    restoreUi();
    if (p.get('code')) {
      try {
        await spotify.finish(p.get('code'));
        toast('Spotify connected');
        const pend = ui.pending;
        ui.pending = null;
        if (pend?.role === 'source') await chooseSource(pend.id);
        else if (pend?.role === 'dest') await chooseDest(pend.id);
        else if (pend?.role === 'resume') await resume();
        else render();
        return;
      } catch (e) { toast(e.message, 'err'); }
    } else toast(p.get('error') === 'access_denied' ? 'Spotify sign-in was cancelled.' : `Spotify sign-in failed: ${p.get('error') || 'unknown error'}`, 'err');
    ui.pending = null;
  }
  render();
}
boot();
