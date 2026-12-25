// Focus-music controller. Mirrors the shape of pomodoro.js and companion.js —
// `createMusic(doc)` returns an opaque controller and the singleton accessor
// at the bottom of the file gives every importer the same instance. The
// controller owns its own player iframe target (created on demand inside the
// popover wrapper main.js mounts), the YouTube IFrame Player API loader, the
// curated/custom station registry, and the persisted last-station / volume
// preferences.
//
// State machine: IDLE → BUFFERING → PLAYING → PAUSED → PLAYING → IDLE.
// All audio is driven by the YouTube IFrame Player API loaded lazily on first
// play. No API key, no OAuth, no backend. The iframe is rendered visibly
// inside the popover (240×135) so YouTube's TOS embed-visibility terms are
// honoured and the lofi/ambient stream artwork shows through as ambient
// visual feedback.
//
// The module is testable in jsdom because the controller exposes a
// `getState()` method along with imperative setters that mutate state without
// requiring an actual YT player. The `_loadIframeApi()` helper short-circuits
// in environments where `window.YT` (or the API script tag) cannot land.

import {
    isMusicVisualizerEnabled,
    setMusicVisualizerEnabled,
    getMusicVisualizerStyle,
    setMusicVisualizerStyle,
} from './prefs.js';
import {
    VISUALIZER_STYLES,
    ensureVisualizer,
    destroyVisualizer,
    setVisualizerStyle,
    setVisualizerPlaying,
} from './musicVisualizer.js';
import {
    focusMenuAfterOutsideClick,
    isFocusInTextInput,
    popoverAnchor,
    popoverArrowNav,
} from './popoverNav.js';

export const MUSIC_STATE_KEY = 'todoapp_music_state';

export const DEFAULT_VOLUME = 0.5;

const VALID_STATUS = ['IDLE', 'BUFFERING', 'PLAYING', 'PAUSED'];

// Curated lofi / ambient starter stations. Hardcoded so the picker has
// useful entries on first run. `kind` is `live` (single video) or
// `playlist` (rotating list); the play path branches on it.
export const CURATED_STATIONS = [
    { id: 'curated:lofigirl-beats',     name: 'Lofi Girl — beats to relax/study',    genre: 'Lofi',     kind: 'live',     sourceId: 'jfKfPfyJRdk' },
    { id: 'curated:lofigirl-synthwave', name: 'Lofi Girl — synthwave radio',         genre: 'Synthwave', kind: 'live',    sourceId: '4xDzrJKXOOY' },
    { id: 'curated:chillhop-jazzy',     name: 'Chillhop — jazzy beats radio',        genre: 'Lofi',     kind: 'live',     sourceId: '5yx6BWlEVcY' },
    { id: 'curated:bootleg-boy',        name: 'The Bootleg Boy — chill lofi hiphop', genre: 'Lofi',     kind: 'live',     sourceId: 'rUxyKA_-grg' },
    { id: 'curated:ambient-drone',      name: 'Ambient drone — pure ambient',        genre: 'Ambient',  kind: 'playlist', sourceId: 'PLOzDu-MXXLljn7nM-NLFhhRYNb1qaR-bn' },
    { id: 'curated:synthwave-radio',    name: 'Synthwave radio — beats to drive to', genre: 'Synthwave', kind: 'live',    sourceId: 'MVPTGNGiI-4' },
];

// Recognised URL shapes for the paste-URL flow.
const VIDEO_ID_RE     = /^[a-zA-Z0-9_-]{11}$/;
const PLAYLIST_ID_RE  = /^(?:PL|OL|UU|LL|FL|RD)[a-zA-Z0-9_-]{10,}$/;

// Parses a YouTube URL (or bare ID) into `{ kind, sourceId }`. Returns null
// when nothing recognisable is found. Used by addCustomStation to validate
// user-pasted strings before they're persisted.
export function parseYouTubeUrl(input) {
    if (typeof input !== 'string') return null;
    const trimmed = input.trim();
    if (!trimmed) return null;

    // Bare 11-char video ID — accept as a shortcut.
    if (VIDEO_ID_RE.test(trimmed)) {
        return { kind: 'live', sourceId: trimmed };
    }
    // Bare playlist ID — accept too.
    if (PLAYLIST_ID_RE.test(trimmed)) {
        return { kind: 'playlist', sourceId: trimmed };
    }

    // Anything else needs to look like a URL we can parse.
    let url;
    try { url = new URL(trimmed); } catch (e) { return null; }
    const host = (url.hostname || '').toLowerCase().replace(/^www\./, '');

    if (host === 'youtu.be') {
        const id = url.pathname.replace(/^\//, '').split('/')[0];
        if (VIDEO_ID_RE.test(id)) return { kind: 'live', sourceId: id };
        return null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
        // /watch?v=ID — single video. A `list=` param on /watch is treated as
        // a video so the user-selected ID is what plays first; the playlist
        // URL form below is for /playlist.
        if (url.pathname === '/watch') {
            const v = url.searchParams.get('v');
            if (v && VIDEO_ID_RE.test(v)) return { kind: 'live', sourceId: v };
        }
        if (url.pathname === '/playlist') {
            const list = url.searchParams.get('list');
            if (list && PLAYLIST_ID_RE.test(list)) return { kind: 'playlist', sourceId: list };
        }
        // /embed/ID and /live/ID — pluck the ID off the path.
        const embedMatch = /^\/(?:embed|live|v|shorts)\/([a-zA-Z0-9_-]{11})/.exec(url.pathname);
        if (embedMatch) return { kind: 'live', sourceId: embedMatch[1] };
    }
    return null;
}


function readPersistedState() {
    try {
        const raw = localStorage.getItem(MUSIC_STATE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        return parsed;
    } catch (e) {
        return null;
    }
}

function writePersistedState(state) {
    try {
        localStorage.setItem(MUSIC_STATE_KEY, JSON.stringify({
            activeStationId: state.activeStationId,
            volume: state.volume,
            muted: state.muted,
            preMuteVolume: state.preMuteVolume,
            customStations: state.customStations,
        }));
    } catch (e) { /* quota / private mode — best-effort */ }
}

function defaultState() {
    return {
        // Default-select the first curated station so the picker isn't empty
        // on first open. Playback still requires an explicit user gesture.
        activeStationId: CURATED_STATIONS[0].id,
        volume: DEFAULT_VOLUME,
        // Mute is a user-toggled overlay on top of the slider position. While
        // muted, `volume` reads 0 (so the player and the slider stay in
        // lockstep); `preMuteVolume` holds the level to restore on unmute.
        muted: false,
        preMuteVolume: DEFAULT_VOLUME,
        customStations: [],
        status: 'IDLE',
        nowPlaying: null,
        // Used only by the pomodoro coordination — captured when a session
        // completes so the music can resume on acknowledgment if it had been
        // playing at the moment of the alert.
        wasPlayingBeforePomodoroAlert: false,
    };
}

function sanitizeRestoredState(raw) {
    const fresh = defaultState();
    if (!raw) return fresh;
    if (typeof raw.activeStationId === 'string') fresh.activeStationId = raw.activeStationId;
    if (typeof raw.volume === 'number' && raw.volume >= 0 && raw.volume <= 1) {
        fresh.volume = raw.volume;
    }
    if (typeof raw.muted === 'boolean') fresh.muted = raw.muted;
    if (typeof raw.preMuteVolume === 'number' && raw.preMuteVolume >= 0 && raw.preMuteVolume <= 1) {
        fresh.preMuteVolume = raw.preMuteVolume;
    }
    if (Array.isArray(raw.customStations)) {
        fresh.customStations = raw.customStations
            .filter(function(s) {
                return s && typeof s === 'object' &&
                       typeof s.id === 'string' &&
                       typeof s.name === 'string' &&
                       (s.kind === 'live' || s.kind === 'playlist') &&
                       typeof s.sourceId === 'string';
            })
            .slice(0, 50); // sanity cap
    }
    return fresh;
}


// Builds the canonical youtube.com URL for a station so the picker can link
// out to youtube.com in a new tab. Used as a sign-in fallback: when the
// embedded player surfaces the "Sign in to confirm you're not a bot" gate,
// the in-iframe sign-in link is silently swallowed in some browsers, so the
// user opens the stream on youtube.com proper, signs in there, and returns
// to the app — the iframe inherits the auth via cookies.
export function youTubeUrlForStation(station) {
    if (!station || typeof station.sourceId !== 'string' || !station.sourceId) return '';
    if (station.kind === 'playlist') {
        return 'https://www.youtube.com/playlist?list=' + encodeURIComponent(station.sourceId);
    }
    return 'https://www.youtube.com/watch?v=' + encodeURIComponent(station.sourceId);
}


// Combined picker list — custom first, then curated. Stable id lookups for
// `setStation` and the active-row highlight in the popover.
export function getStationById(state, id) {
    if (!id) return null;
    const all = (state.customStations || []).concat(CURATED_STATIONS);
    for (let i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
}


// The live player node and the wrap it belongs to. The YT IFrame API replaces
// `#musicPlayerTarget` with a real <iframe> inside `.musicPlayerWrap`, so the
// frame only exists once music has actually started this session. Focus mode
// probes for that node to decide whether its video scene is available, so the
// lookups are exported rather than duplicated as ad-hoc selectors. The frame
// must never be moved, destroyed or recreated: any of those reloads the embed
// and stops playback.
export function getMusicPlayerHome(doc) {
    doc = doc || document;
    return doc.querySelector('.musicPlayerWrap');
}

export function getMusicPlayerFrame(doc) {
    const home = getMusicPlayerHome(doc);
    return home ? home.querySelector('iframe') : null;
}


// Module-level loader so concurrent `play()` calls don't queue a second
// `<script>` tag. The promise resolves once `window.onYouTubeIframeAPIReady`
// fires (or immediately if `window.YT && window.YT.Player` is already there).
// Returns null when the document / window isn't usable. A failed load is not
// cached: the script's error clears the promise and removes the dead tag, so
// the next play injects a fresh one instead of reusing the rejection.
let _iframeApiPromise = null;
export function loadIframeApi(doc) {
    if (typeof window === 'undefined' || !doc) return Promise.reject(new Error('no window'));
    if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
    if (_iframeApiPromise) return _iframeApiPromise;

    const pending = new Promise(function(resolve, reject) {
        const prior = doc.getElementById('youtubeIframeApi');
        const onReady = function() {
            if (window.YT && window.YT.Player) resolve(window.YT);
            else reject(new Error('YT api loaded without Player'));
        };
        // The API calls window.onYouTubeIframeAPIReady when it finishes loading.
        // Chain to any pre-existing handler so we don't clobber a host page's
        // wiring (the app owns the page so this is defensive).
        const priorHandler = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = function() {
            if (typeof priorHandler === 'function') {
                try { priorHandler(); } catch (e) { /* ignore — defensive */ }
            }
            onReady();
        };
        if (prior) return; // already in-flight
        try {
            const tag = doc.createElement('script');
            tag.id  = 'youtubeIframeApi';
            tag.src = 'https://www.youtube.com/iframe_api';
            tag.async = true;
            tag.onerror = function() {
                if (_iframeApiPromise === pending) resetIframeApiLoader(doc);
                reject(new Error('failed to load YT iframe api'));
            };
            (doc.head || doc.body || doc.documentElement).appendChild(tag);
        } catch (e) {
            reject(e);
        }
    });
    _iframeApiPromise = pending;
    return pending;
}

// Forgets an in-flight or failed API load and removes its script tag, so the
// next loadIframeApi call starts over. Used when the script errors and when
// the buffering watchdog gives up on a load that never finished.
function resetIframeApiLoader(doc) {
    _iframeApiPromise = null;
    const tag = doc && doc.getElementById('youtubeIframeApi');
    if (tag && tag.parentNode) tag.parentNode.removeChild(tag);
}

// Test helper — resets the cached promise so subsequent loadIframeApi calls
// re-attempt the script injection.
export function _resetIframeApiPromise() { _iframeApiPromise = null; }

// How long a play may sit in BUFFERING before the controller gives up and
// returns to IDLE, so a load that never starts can't strand the status.
export const BUFFERING_WATCHDOG_MS = 20000;


export function createPomodoroSubscriber(controller, music) {
    // Pure function for testability — wires the pomodoro snapshot stream into
    // the music controller's pomodoro-aware pause/resume behaviour.
    let lastStatus = null;
    return function onPomodoroSnap(snap) {
        if (!snap) return;
        const status = snap.status;
        if (status === 'COMPLETE_UNACKED' && lastStatus !== 'COMPLETE_UNACKED') {
            music._handlePomodoroAlertStart();
        } else if (lastStatus === 'COMPLETE_UNACKED' && status !== 'COMPLETE_UNACKED') {
            music._handlePomodoroAlertEnd();
        }
        lastStatus = status;
    };
}


// Factory — every call returns an independent controller. The typical app
// creates exactly one via the singleton accessor at the bottom of the file.
export function createMusic(doc) {
    doc = doc || (typeof document !== 'undefined' ? document : null);

    let state = sanitizeRestoredState(readPersistedState());
    let player = null;
    // Flips once the player's onReady fires. Until then the YT.Player's
    // methods (playVideo, loadVideoById, ...) do not exist yet, so a play
    // that lands on a pre-warmed but not-yet-ready player is queued instead.
    let playerReady = false;
    let pendingPlayAfterReady = false;
    let bufferingWatchdog = null;
    // Bumped on every play() so a stale load failure from an earlier attempt
    // can't knock a newer play back to IDLE.
    let playAttempt = 0;
    const subscribers = [];

    function persist() { writePersistedState(state); }

    function notify() {
        for (let i = 0; i < subscribers.length; i++) {
            try { subscribers[i](getSnapshot()); } catch (e) { /* subscribers must not crash the controller */ }
        }
    }

    function getSnapshot() {
        return {
            activeStationId: state.activeStationId,
            activeStation:   getStationById(state, state.activeStationId),
            volume:          state.volume,
            muted:           state.muted,
            preMuteVolume:   state.preMuteVolume,
            status:          state.status,
            nowPlaying:      state.nowPlaying ? Object.assign({}, state.nowPlaying) : null,
            customStations:  state.customStations.slice(),
            curatedStations: CURATED_STATIONS.slice(),
        };
    }

    function setStatus(next) {
        if (VALID_STATUS.indexOf(next) === -1) return;
        if (state.status === next) return;
        if (next !== 'BUFFERING') clearBufferingWatchdog();
        state.status = next;
        notify();
    }

    function clearBufferingWatchdog() {
        if (bufferingWatchdog !== null) {
            clearTimeout(bufferingWatchdog);
            bufferingWatchdog = null;
        }
    }

    // Arms the timeout that rescues a play which never reaches PLAYING. When
    // no player exists yet the API load itself stalled, so it is reset too and
    // the next play injects the script again.
    function armBufferingWatchdog() {
        clearBufferingWatchdog();
        bufferingWatchdog = setTimeout(function() {
            bufferingWatchdog = null;
            if (state.status !== 'BUFFERING') return;
            pendingPlayAfterReady = false;
            if (!player) resetIframeApiLoader(doc);
            setStatus('IDLE');
        }, BUFFERING_WATCHDOG_MS);
    }

    function setVolume(volume) {
        if (typeof volume !== 'number' || !isFinite(volume)) return;
        state.volume = Math.max(0, Math.min(1, volume));
        // Dragging the slider above 0 while muted is an implicit unmute —
        // matches the UX of most native players.
        if (state.muted && state.volume > 0) state.muted = false;
        if (player && typeof player.setVolume === 'function') {
            try { player.setVolume(Math.round(state.volume * 100)); } catch (e) { /* defensive */ }
        }
        persist();
        notify();
    }

    function setMuted(muted) {
        muted = !!muted;
        if (muted === state.muted) return;
        if (muted) {
            if (state.volume > 0) state.preMuteVolume = state.volume;
            state.muted = true;
            state.volume = 0;
        } else {
            state.muted = false;
            state.volume = state.preMuteVolume > 0 ? state.preMuteVolume : DEFAULT_VOLUME;
        }
        if (player && typeof player.setVolume === 'function') {
            try { player.setVolume(Math.round(state.volume * 100)); } catch (e) { /* defensive */ }
        }
        persist();
        notify();
    }

    // Flips the current mute state — the one-tap mute control's entry point.
    function toggleMute() {
        setMuted(!state.muted);
    }

    function setStation(id) {
        const station = getStationById(state, id);
        if (!station) return;
        state.activeStationId = id;
        persist();
        // Selecting a station while paused stages it but doesn't auto-play.
        // Selecting while playing performs a seamless swap.
        if (state.status === 'PLAYING' || state.status === 'BUFFERING') {
            loadStationIntoPlayer(station);
        }
        notify();
    }

    function loadStationIntoPlayer(station) {
        if (!player) return;
        try {
            if (station.kind === 'playlist' && typeof player.loadPlaylist === 'function') {
                player.loadPlaylist({ list: station.sourceId, listType: 'playlist' });
            } else if (typeof player.loadVideoById === 'function') {
                player.loadVideoById(station.sourceId);
            }
        } catch (e) { /* defensive — fail silently, user can retry */ }
    }

    function addCustomStation(name, urlOrId) {
        const parsed = parseYouTubeUrl(urlOrId);
        if (!parsed) return null;
        const trimmedName = (name || '').trim() || (parsed.kind === 'playlist' ? 'Custom playlist' : 'Custom station');
        const station = {
            id:       'custom:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            name:     trimmedName,
            kind:     parsed.kind,
            sourceId: parsed.sourceId,
            genre:    'Custom',
        };
        state.customStations.unshift(station);
        state.activeStationId = station.id;
        persist();
        notify();
        return station;
    }

    function removeCustomStation(id) {
        const before = state.customStations.length;
        state.customStations = state.customStations.filter(function(s) { return s.id !== id; });
        if (state.customStations.length === before) return false;
        // If we just removed the active station, fall back to the first
        // curated entry so the picker doesn't end up pointing at a ghost.
        if (state.activeStationId === id) {
            state.activeStationId = CURATED_STATIONS[0].id;
            if (state.status === 'PLAYING' || state.status === 'BUFFERING') {
                pause();
            }
        }
        persist();
        notify();
        return true;
    }

    function setNowPlaying(info) {
        if (!info) { state.nowPlaying = null; notify(); return; }
        state.nowPlaying = {
            title:  info.title  || '',
            author: info.author || '',
        };
        notify();
    }

    // Lazy-creates the YT.Player instance bound to a target element inside
    // the popover. The target lives in the DOM at popover-build time; this
    // function ignores re-entry so subsequent calls reuse the same player.
    function ensurePlayer(targetEl) {
        if (player) return Promise.resolve(player);
        if (!targetEl) return Promise.reject(new Error('no target element for player'));
        return loadIframeApi(doc).then(function(YT) {
            if (player) return player;
            player = new YT.Player(targetEl, {
                height: '135',
                width:  '240',
                playerVars: {
                    autoplay: 0,
                    controls: 0,
                    disablekb: 1,
                    modestbranding: 1,
                    rel: 0,
                    playsinline: 1,
                },
                events: {
                    onReady: function() {
                        playerReady = true;
                        try { player.setVolume(Math.round(state.volume * 100)); } catch (e) { /* defensive */ }
                        if (pendingPlayAfterReady) {
                            pendingPlayAfterReady = false;
                            const station = getStationById(state, state.activeStationId);
                            if (station) {
                                loadStationIntoPlayer(station);
                                try { player.playVideo(); } catch (e) { /* defensive */ }
                            }
                        }
                    },
                    onStateChange: function(event) {
                        // YT.PlayerState: -1 unstarted, 0 ended, 1 playing,
                        // 2 paused, 3 buffering, 5 cued.
                        if (!event) return;
                        if (event.data === 1) {
                            setStatus('PLAYING');
                            try {
                                const data = player.getVideoData ? player.getVideoData() : null;
                                if (data) setNowPlaying({ title: data.title, author: data.author });
                            } catch (e) { /* defensive */ }
                        } else if (event.data === 2) {
                            setStatus('PAUSED');
                        } else if (event.data === 3) {
                            // Coming back from the blocked-play drop below
                            // (the -1 a fresh load always reports first), so
                            // re-arm the watchdog the drop cleared.
                            const fromIdle = state.status === 'IDLE';
                            setStatus('BUFFERING');
                            if (fromIdle) armBufferingWatchdog();
                        } else if (event.data === -1 || event.data === 5) {
                            // A play the browser refused (no user gesture,
                            // unrendered container) sits unstarted or cued.
                            // Return the button to Play so a second tap,
                            // now inside a gesture with a ready player,
                            // starts audio.
                            if (state.status === 'BUFFERING' && !pendingPlayAfterReady) {
                                setStatus('IDLE');
                            }
                        } else if (event.data === 0) {
                            setStatus('IDLE');
                            setNowPlaying(null);
                        }
                    },
                    onError: function() {
                        // Hand the user back to IDLE; the popover surfaces the
                        // status so they know to try a different station. A
                        // play queued for onReady is dropped with it.
                        pendingPlayAfterReady = false;
                        setStatus('IDLE');
                    },
                },
            });
            return player;
        });
    }

    function play(targetEl) {
        const station = getStationById(state, state.activeStationId);
        if (!station) return;
        const attempt = ++playAttempt;
        setStatus('BUFFERING');
        armBufferingWatchdog();
        if (!player || !playerReady) {
            pendingPlayAfterReady = true;
            ensurePlayer(targetEl).catch(function() {
                if (attempt !== playAttempt) return;
                pendingPlayAfterReady = false;
                setStatus('IDLE');
            });
            return;
        }
        try {
            // If the station hasn't been loaded yet (e.g., after construction
            // with a default station and no swap), load it before play.
            const data = (player.getVideoData && player.getVideoData()) || {};
            if (station.kind === 'live' && data.video_id !== station.sourceId) {
                loadStationIntoPlayer(station);
            } else if (station.kind === 'playlist') {
                loadStationIntoPlayer(station);
            }
            player.playVideo();
        } catch (e) {
            setStatus('IDLE');
        }
    }

    // Pre-warms the player into a rendered container ahead of the first tap,
    // so play() reaches player.playVideo() synchronously inside the click
    // handler — mobile browsers refuse a playVideo that arrives after the
    // gesture (an awaited API load + onReady) as unsolicited autoplay. A
    // failed load is swallowed: the next play() retries it.
    function prepare(targetEl) {
        if (player || !targetEl) return;
        ensurePlayer(targetEl).catch(function() { /* play() retries */ });
    }

    function pause() {
        if (player && typeof player.pauseVideo === 'function') {
            try { player.pauseVideo(); } catch (e) { /* defensive */ }
        }
        setStatus('PAUSED');
    }

    function _handlePomodoroAlertStart() {
        state.wasPlayingBeforePomodoroAlert = (state.status === 'PLAYING' || state.status === 'BUFFERING');
        if (state.wasPlayingBeforePomodoroAlert) pause();
    }

    function _handlePomodoroAlertEnd() {
        if (state.wasPlayingBeforePomodoroAlert) {
            state.wasPlayingBeforePomodoroAlert = false;
            // Only attempt resume when we still have a player — skipping the
            // ensurePlayer branch keeps us from forcing a fresh load on an
            // unrelated state transition.
            if (player) {
                try { player.playVideo(); } catch (e) { /* defensive */ }
            }
        }
    }

    function subscribe(fn) {
        if (typeof fn !== 'function') return function() {};
        subscribers.push(fn);
        return function unsubscribe() {
            const i = subscribers.indexOf(fn);
            if (i !== -1) subscribers.splice(i, 1);
        };
    }

    function destroy() {
        clearBufferingWatchdog();
        if (player && typeof player.destroy === 'function') {
            try { player.destroy(); } catch (e) { /* defensive */ }
        }
        player = null;
        playerReady = false;
        subscribers.length = 0;
    }

    return {
        play:                       play,
        prepare:                    prepare,
        pause:                      pause,
        setStation:                 setStation,
        setVolume:                  setVolume,
        setMuted:                   setMuted,
        toggleMute:                 toggleMute,
        addCustomStation:           addCustomStation,
        removeCustomStation:        removeCustomStation,
        subscribe:                  subscribe,
        destroy:                    destroy,
        getState:                   getSnapshot,
        // exposed for the pomodoro coordination subscriber — they're called
        // from createPomodoroSubscriber, not from external chrome.
        _handlePomodoroAlertStart:  _handlePomodoroAlertStart,
        _handlePomodoroAlertEnd:    _handlePomodoroAlertEnd,
        // exposed for tests that need to drive the YT lifecycle without an
        // actual player attached.
        _setNowPlaying:             setNowPlaying,
        _setStatus:                 setStatus,
    };
}


// Builds and wires the now-playing strip + the focus-music popover, returning
// the strip element for the host to place. Folds the popover UI out of
// main.js's component() so the audio engine and its chrome live together.
//
// Dependencies injected from main.js's component() (the only thing that can't
// be resolved locally):
//   - musicToggle:        the header button DOM node (built + placed by
//                         component()); this factory only wires its click +
//                         status sweep.
//
// The shared popover helpers are imported directly from popoverNav.js.
// Everything else (the controller, station registry, URL parsing, visualizer
// prefs) is resolved from this module's own imports. Returns `{ nowPlayingStrip }`.
export function createMusicUI(deps) {
    deps = deps || {};
    const musicToggle = deps.musicToggle;

    function syncMusicIcon() {
        const ctl = ensureMusic();
        if (!ctl) return;
        const snap = ctl.getState();
        musicToggle.setAttribute('data-music-status', snap.status);
    }

    // NOW-PLAYING STRIP — a thin horizontal row that lives directly below the
    // header and only earns its space while music is PLAYING or BUFFERING. It
    // mirrors the music controller's status through the same subscribe pattern
    // syncMusicIcon uses; when the status is anything else (PAUSED / IDLE) the
    // strip is hidden entirely.
    // The strip never owns visibility state of its own — it always follows the
    // controller — so pomodoro auto-pause/resume reflows it for free.
    const nowPlayingStrip = document.createElement('div');
    nowPlayingStrip.id = 'nowPlayingStrip';
    nowPlayingStrip.className = 'nowPlayingStrip';
    nowPlayingStrip.setAttribute('role', 'status');
    nowPlayingStrip.setAttribute('aria-live', 'polite');

    const nowPlayingIcon = document.createElement('span');
    nowPlayingIcon.className = 'nowPlayingStripIcon';
    nowPlayingIcon.setAttribute('aria-hidden', 'true');
    nowPlayingIcon.innerHTML =
        '<svg viewBox="0 0 12 12" width="12" height="12" fill="currentColor" aria-hidden="true">' +
        '<path d="M3 2.25v7.5l6-3.75z"/>' +
        '</svg>';

    const nowPlayingName = document.createElement('span');
    nowPlayingName.className = 'nowPlayingStripName';

    const nowPlayingSep = document.createElement('span');
    nowPlayingSep.className = 'nowPlayingStripSep';
    nowPlayingSep.setAttribute('aria-hidden', 'true');
    nowPlayingSep.textContent = '·';

    const nowPlayingStatus = document.createElement('span');
    nowPlayingStatus.className = 'nowPlayingStripStatus';

    const nowPlayingControls = document.createElement('div');
    nowPlayingControls.className = 'nowPlayingStripControls';

    const nowPlayingPause = document.createElement('button');
    nowPlayingPause.type = 'button';
    nowPlayingPause.className = 'nowPlayingStripPause';
    nowPlayingPause.setAttribute('aria-label', 'Pause music');
    nowPlayingPause.title = 'Pause';
    nowPlayingPause.textContent = '⏸';

    const nowPlayingDismiss = document.createElement('button');
    nowPlayingDismiss.type = 'button';
    nowPlayingDismiss.className = 'nowPlayingStripDismiss';
    nowPlayingDismiss.setAttribute('aria-label', 'Dismiss now playing');
    nowPlayingDismiss.title = 'Dismiss';
    nowPlayingDismiss.textContent = '×';

    nowPlayingControls.appendChild(nowPlayingPause);
    nowPlayingControls.appendChild(nowPlayingDismiss);

    nowPlayingStrip.appendChild(nowPlayingIcon);
    nowPlayingStrip.appendChild(nowPlayingName);
    nowPlayingStrip.appendChild(nowPlayingSep);
    nowPlayingStrip.appendChild(nowPlayingStatus);
    nowPlayingStrip.appendChild(nowPlayingControls);

    // Pause reuses the controller's pause() — the exact call the popover's
    // primary control makes when PLAYING. The subscribe callback then flips
    // status to PAUSED and hides the strip on its own.
    nowPlayingPause.addEventListener('click', function() {
        const ctl = ensureMusic();
        if (ctl) ctl.pause();
    });

    // Dismiss is a stronger "hide this now" action: it pauses AND collapses
    // the strip immediately rather than waiting for the subscribe callback.
    nowPlayingDismiss.addEventListener('click', function() {
        const ctl = ensureMusic();
        if (ctl) ctl.pause();
        nowPlayingStrip.classList.remove('nowPlayingStrip--visible');
    });

    function syncNowPlayingStrip() {
        const ctl = ensureMusic();
        if (!ctl) return;
        const snap = ctl.getState();
        if (snap.status === 'PLAYING' || snap.status === 'BUFFERING') {
            const station = getStationById(snap, snap.activeStationId);
            nowPlayingName.textContent = station ? station.name : 'Unknown station';
            nowPlayingStatus.textContent = snap.status === 'BUFFERING' ? 'buffering' : 'playing';
            nowPlayingStrip.classList.add('nowPlayingStrip--visible');
        } else {
            nowPlayingStrip.classList.remove('nowPlayingStrip--visible');
        }
    }

    // Hidden popover lives in the DOM after the first open so the iframe
    // (and therefore the audio stream) isn't destroyed on close.
    let musicPopover = null;
    let musicSyncFromState = null;

    function hideMusicPopover() {
        if (!musicPopover) return;
        musicPopover.classList.remove('open');
        musicToggle.setAttribute('aria-expanded', 'false');
        document.removeEventListener('click', onMusicOutsideClick, true);
        document.removeEventListener('keydown', onMusicKeydown, true);
        window.removeEventListener('resize', repositionMusicPopover);
        window.removeEventListener('scroll', repositionMusicPopover, true);
    }

    function onMusicOutsideClick(event) {
        if (!musicPopover) return;
        if (musicPopover.contains(event.target) || musicToggle.contains(event.target)) return;
        hideMusicPopover();
        focusMenuAfterOutsideClick(musicToggle);
    }

    function onMusicKeydown(event) {
        if (event.key === 'Escape') {
            event.stopPropagation();
            hideMusicPopover();
            popoverAnchor(musicToggle).focus();
            return;
        }

        // Backspace closes the popover from anywhere — the volume slider's
        // native ↑↓ handling traps keyboard users with no arrow-key exit, so
        // a "back out" key is essential. Skipped when typing in the paste-
        // URL form so Backspace still deletes characters there.
        if (event.key === 'Backspace' && !isFocusInTextInput()) {
            if (!musicPopover || !musicPopover.classList.contains('open')) return;
            event.preventDefault();
            event.stopPropagation();
            hideMusicPopover();
            popoverAnchor(musicToggle).focus();
            return;
        }

        if (!musicPopover || !musicPopover.classList.contains('open')) return;
        popoverArrowNav(musicPopover, event);
    }

    function repositionMusicPopover() {
        if (!musicPopover || !musicPopover.classList.contains('open')) return;
        const rect = popoverAnchor(musicToggle).getBoundingClientRect();
        const popRect = musicPopover.getBoundingClientRect();
        let top  = rect.bottom + 4;
        let left = rect.right - popRect.width;
        if (left < 4) left = 4;
        if (top + popRect.height > window.innerHeight) {
            top = Math.max(4, window.innerHeight - popRect.height - 4);
        }
        musicPopover.style.top  = top + 'px';
        musicPopover.style.left = left + 'px';
    }

    function buildMusicPopover() {
        const ctl = ensureMusic();
        if (!ctl) return null;

        const pop = document.createElement('div');
        pop.id = 'musicPopover';
        pop.setAttribute('role', 'dialog');
        pop.setAttribute('aria-label', 'Focus music');

        const header = document.createElement('div');
        header.className = 'musicPopoverHeader';

        // Empty left slot keeps the centered title true-centered regardless
        // of the right-side icon-button width.
        const headerLeft = document.createElement('span');
        headerLeft.className = 'musicPopoverHeaderSpacer';
        headerLeft.setAttribute('aria-hidden', 'true');

        const headerTitle = document.createElement('span');
        headerTitle.className = 'musicPopoverHeaderTitle';
        headerTitle.textContent = 'Focus music';

        // Icon-only "open the active station on youtube.com" button, sitting
        // where users expect a modal control. Click resolves the URL from the
        // current controller state at click time so swapping stations doesn't
        // require rebuilding the header.
        const headerOpenExt = document.createElement('button');
        headerOpenExt.type = 'button';
        headerOpenExt.className = 'musicHeaderOpenExt';
        headerOpenExt.setAttribute('aria-label', 'Open in YouTube');
        headerOpenExt.title = 'Open in YouTube';
        headerOpenExt.innerHTML =
            '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            '<path d="M14 4h6v6"/>' +
            '<path d="M10 14 20 4"/>' +
            '<path d="M19 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h6"/>' +
            '</svg>';
        headerOpenExt.addEventListener('click', function() {
            const snap = ctl.getState();
            const station = getStationById(snap, snap.activeStationId);
            const href = youTubeUrlForStation(station) || 'https://www.youtube.com';
            window.open(href, '_blank', 'noopener');
        });

        header.appendChild(headerLeft);
        header.appendChild(headerTitle);
        header.appendChild(headerOpenExt);
        pop.appendChild(header);

        // Iframe target — the YT IFrame Player API replaces this <div> with
        // an actual iframe. Visible at 240×135 inside the popover so the
        // stream artwork shows through and YouTube's TOS embed-visibility
        // terms are honoured.
        const playerWrap = document.createElement('div');
        playerWrap.className = 'musicPlayerWrap';
        const playerTarget = document.createElement('div');
        playerTarget.id = 'musicPlayerTarget';
        playerWrap.appendChild(playerTarget);
        pop.appendChild(playerWrap);
        // Build the player now, while the popover is opening, so the first
        // Play tap finds it ready and calls playVideo inside the gesture.
        ctl.prepare(playerTarget);

        const nowPlaying = document.createElement('div');
        nowPlaying.className = 'musicNowPlaying';
        pop.appendChild(nowPlaying);

        // Station picker — custom first, curated below.
        const picker = document.createElement('div');
        picker.className = 'musicPicker';
        pop.appendChild(picker);

        function renderPicker(snap) {
            picker.textContent = '';

            if (snap.customStations && snap.customStations.length) {
                const head = document.createElement('div');
                head.className = 'musicPickerSection';
                head.textContent = 'Your stations';
                picker.appendChild(head);
                snap.customStations.forEach(function(station) {
                    picker.appendChild(stationRow(station, snap, true));
                });
            }

            const head = document.createElement('div');
            head.className = 'musicPickerSection';
            head.textContent = 'Curated';
            picker.appendChild(head);
            snap.curatedStations.forEach(function(station) {
                picker.appendChild(stationRow(station, snap, false));
            });

            // Paste-URL row at the bottom.
            const pasteRow = document.createElement('div');
            pasteRow.className = 'musicPasteRow';
            const pasteBtn = document.createElement('button');
            pasteBtn.type = 'button';
            pasteBtn.className = 'musicPasteBtn';
            pasteBtn.textContent = '+ Paste YouTube URL';
            pasteRow.appendChild(pasteBtn);

            const pasteForm = document.createElement('div');
            pasteForm.className = 'musicPasteForm';
            pasteForm.style.display = 'none';

            const nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.className = 'musicPasteNameInput';
            nameInput.placeholder = 'Station name (optional)';

            const urlInput = document.createElement('input');
            urlInput.type = 'text';
            urlInput.className = 'musicPasteUrlInput';
            urlInput.placeholder = 'https://youtube.com/watch?v=…';

            const errorMsg = document.createElement('div');
            errorMsg.className = 'musicPasteError';
            errorMsg.style.display = 'none';

            pasteForm.appendChild(nameInput);
            pasteForm.appendChild(urlInput);
            pasteForm.appendChild(errorMsg);
            pasteRow.appendChild(pasteForm);
            picker.appendChild(pasteRow);

            pasteBtn.addEventListener('click', function() {
                const open = pasteForm.style.display !== 'none';
                pasteForm.style.display = open ? 'none' : '';
                if (!open) {
                    setTimeout(function() { urlInput.focus(); }, 0);
                }
            });

            urlInput.addEventListener('keydown', function(event) {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                const parsed = parseYouTubeUrl(urlInput.value);
                if (!parsed) {
                    errorMsg.textContent = "Couldn't read that URL. Try a watch / playlist / live link.";
                    errorMsg.style.display = '';
                    return;
                }
                const station = ctl.addCustomStation(nameInput.value, urlInput.value);
                if (!station) {
                    errorMsg.textContent = "Couldn't add that station.";
                    errorMsg.style.display = '';
                    return;
                }
                nameInput.value = '';
                urlInput.value = '';
                errorMsg.style.display = 'none';
                pasteForm.style.display = 'none';
            });
        }

        function stationRow(station, snap, isCustom) {
            const row = document.createElement('div');
            row.className = 'musicStationRow' + (snap.activeStationId === station.id ? ' active' : '');
            row.dataset.stationId = station.id;

            const nameBtn = document.createElement('button');
            nameBtn.type = 'button';
            nameBtn.className = 'musicStationName';
            nameBtn.textContent = station.name;
            nameBtn.addEventListener('click', function() {
                ctl.setStation(station.id);
            });

            const genre = document.createElement('span');
            genre.className = 'musicStationGenre';
            genre.textContent = (station.genre || '').toUpperCase();

            row.appendChild(nameBtn);
            row.appendChild(genre);

            if (isCustom) {
                const removeBtn = document.createElement('button');
                removeBtn.type = 'button';
                removeBtn.className = 'musicStationRemove';
                removeBtn.setAttribute('aria-label', 'Remove ' + station.name);
                removeBtn.textContent = '×';
                removeBtn.addEventListener('click', function(event) {
                    event.stopPropagation();
                    ctl.removeCustomStation(station.id);
                });
                row.appendChild(removeBtn);
            }
            return row;
        }

        // Visualizer toggle + style picker. Sits between the station list
        // and the play/pause + slider row so the popover's top-down rhythm
        // reads as: artwork → station list → visualizer prefs → controls.
        // The checkbox shows / hides the overlay; the dropdown swaps style
        // without remounting. Both feed prefs.js so the choice persists.
        const vizRow = document.createElement('div');
        vizRow.className = 'musicVizRow';

        const vizCheckLabel = document.createElement('label');
        vizCheckLabel.className = 'musicVizCheckLabel';
        const vizCheckbox = document.createElement('input');
        vizCheckbox.type = 'checkbox';
        vizCheckbox.className = 'musicVizCheckbox';
        vizCheckbox.checked = isMusicVisualizerEnabled();
        const vizCheckText = document.createElement('span');
        vizCheckText.className = 'musicVizCheckText';
        vizCheckText.textContent = 'Visualizer';
        vizCheckLabel.appendChild(vizCheckbox);
        vizCheckLabel.appendChild(vizCheckText);

        const vizStyleLabel = document.createElement('label');
        vizStyleLabel.className = 'musicVizStyleLabel';
        const vizStyleText = document.createElement('span');
        vizStyleText.className = 'musicVizStyleText';
        vizStyleText.textContent = 'STYLE';
        const vizStyleSelect = document.createElement('select');
        vizStyleSelect.className = 'musicVizStyleSelect';
        VISUALIZER_STYLES.forEach(function(s) {
            const opt = document.createElement('option');
            opt.value = s.id;
            opt.textContent = s.label;
            vizStyleSelect.appendChild(opt);
        });
        vizStyleSelect.value = getMusicVisualizerStyle();
        vizStyleSelect.disabled = !vizCheckbox.checked;
        vizStyleLabel.appendChild(vizStyleText);
        vizStyleLabel.appendChild(vizStyleSelect);

        vizRow.appendChild(vizCheckLabel);
        vizRow.appendChild(vizStyleLabel);
        pop.appendChild(vizRow);

        function applyVisualizerFromPrefs() {
            if (isMusicVisualizerEnabled()) {
                ensureVisualizer(playerWrap, getMusicVisualizerStyle());
                const status = ctl.getState().status;
                setVisualizerPlaying(status === 'PLAYING' || status === 'BUFFERING');
            } else {
                destroyVisualizer();
            }
            vizStyleSelect.disabled = !isMusicVisualizerEnabled();
        }

        vizCheckbox.addEventListener('change', function() {
            setMusicVisualizerEnabled(!!vizCheckbox.checked);
            applyVisualizerFromPrefs();
        });
        vizStyleSelect.addEventListener('change', function() {
            setMusicVisualizerStyle(vizStyleSelect.value);
            if (isMusicVisualizerEnabled()) {
                setVisualizerStyle(vizStyleSelect.value);
            }
        });

        // Primary play/pause + volume row.
        const controls = document.createElement('div');
        controls.className = 'musicControls';

        const primaryBtn = document.createElement('button');
        primaryBtn.type = 'button';
        primaryBtn.className = 'musicPrimaryBtn';
        primaryBtn.textContent = 'Play';
        primaryBtn.addEventListener('click', function() {
            const status = ctl.getState().status;
            if (status === 'PLAYING' || status === 'BUFFERING') {
                ctl.pause();
            } else {
                ctl.play(playerTarget);
            }
        });

        const volumeWrap = document.createElement('label');
        volumeWrap.className = 'musicVolumeWrap';
        const volumeInput = document.createElement('input');
        volumeInput.type = 'range';
        volumeInput.min = '0';
        volumeInput.max = '100';
        volumeInput.className = 'musicVolume';
        volumeInput.setAttribute('aria-label', 'Volume');
        volumeInput.addEventListener('input', function() {
            const v = parseInt(volumeInput.value, 10);
            if (isFinite(v)) ctl.setVolume(v / 100);
        });
        volumeWrap.appendChild(volumeInput);

        controls.appendChild(primaryBtn);
        controls.appendChild(volumeWrap);
        pop.appendChild(controls);

        function syncFromState(snap) {
            renderPicker(snap);
            volumeInput.value = String(Math.round((snap.volume || 0) * 100));
            const playing = snap.status === 'PLAYING' || snap.status === 'BUFFERING';
            primaryBtn.textContent = playing ? 'Pause' : 'Play';
            if (snap.nowPlaying && snap.nowPlaying.title) {
                nowPlaying.textContent = snap.nowPlaying.title +
                    (snap.nowPlaying.author ? ' — ' + snap.nowPlaying.author : '');
            } else {
                nowPlaying.textContent = '';
            }
            // Match the visualizer's animation-play-state to the audio
            // status so pausing music freezes the overlay in place.
            if (isMusicVisualizerEnabled()) setVisualizerPlaying(playing);
        }
        musicSyncFromState = syncFromState;
        ctl.subscribe(syncFromState);
        // Mount the visualizer if the user opted in on a prior session, so
        // the overlay is up the moment the popover opens rather than after
        // the first status flip.
        applyVisualizerFromPrefs();
        syncFromState(ctl.getState());

        return pop;
    }

    function showMusicPopover() {
        if (!musicPopover) {
            musicPopover = buildMusicPopover();
            if (!musicPopover) return;
            document.body.appendChild(musicPopover);
        }
        musicPopover.classList.add('open');
        // Force a sync now so a station added via setStation while the
        // popover was closed shows up active on next open.
        if (musicSyncFromState) {
            const ctl = ensureMusic();
            if (ctl) musicSyncFromState(ctl.getState());
        }
        repositionMusicPopover();
        musicToggle.setAttribute('aria-expanded', 'true');
        document.addEventListener('click', onMusicOutsideClick, true);
        document.addEventListener('keydown', onMusicKeydown, true);
        window.addEventListener('resize', repositionMusicPopover);
        window.addEventListener('scroll', repositionMusicPopover, true);
    }

    musicToggle.addEventListener('click', function(event) {
        event.stopPropagation();
        if (musicPopover && musicPopover.classList.contains('open')) {
            hideMusicPopover();
        } else {
            showMusicPopover();
        }
    });

    // Keep the icon's playing/paused/idle treatment in sync regardless of
    // whether the popover is open, and keep the now-playing strip in lockstep
    // with the controller too, so it appears/disappears as status flips
    // (including pomodoro-driven auto-pause/resume, which routes through the
    // same status changes).
    setTimeout(function() {
        const ctl = ensureMusic();
        if (!ctl) return;
        ctl.subscribe(syncMusicIcon);
        syncMusicIcon();

        ctl.subscribe(syncNowPlayingStrip);
        syncNowPlayingStrip();
    }, 0);

    return { nowPlayingStrip: nowPlayingStrip };
}


// ── MODULE-LEVEL SINGLETON ──
let _musicSingleton = null;

export function ensureMusic() {
    if (_musicSingleton) return _musicSingleton;
    if (typeof document === 'undefined') return null;
    _musicSingleton = createMusic(document);
    return _musicSingleton;
}

export function destroyMusic() {
    if (_musicSingleton) {
        _musicSingleton.destroy();
        _musicSingleton = null;
    }
}
