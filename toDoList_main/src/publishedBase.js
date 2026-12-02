// Fetches a repo's published files (src-manifest.json, src-book.json,
// src-tours.json, src-symbols.json) from wherever this network can reach them.
//
// Every repo publishes those files to its GitHub Pages site, so the base is
// `https://owner.github.io/name/` by convention. This app is also deployed to a
// second origin for networks that cannot reach `*.github.io`, and there the
// Pages URL times out. So for this app's own repo the base is the app's own
// origin whenever that origin actually serves the files — checked once per page
// load by fetching its src-manifest.json — and the Pages URL otherwise (a local
// dev server, which does not generate them).
//
// Every other repo is fetched from Pages unless Pages cannot be reached:
// once per page load a direct fetch bounded at three seconds decides, and when
// it gets no response every request for another repo goes through the Worker's
// `published` relay instead (fetchPublished). That check starts on the first
// published-file request for any repo, so the verdict is usually in before
// another repo's files are wanted.
//
// No imports: codeTrace.js uses this, and borrowing a helper from a module in
// the structure graph would close the import cycle its header comment describes.

export const SELF_PUBLISHED_REPO = 'rsterenchak/toDoList_TOP';

// The probe's verdict, shared by every loader for the rest of the page load.
let ownBasePromise = null;
// Promise<boolean>: whether Pages answered this page load's check.
let pagesReachable = null;
// The Worker call the relay goes through, registered by inject.js.
let relay = null;

const PAGES_CHECK_MS = 3000;
const RELAY_TIMEOUT_MS = 12000;

// `owner/name` → `https://owner.github.io/name/`, or null for anything else.
export function pagesBaseFor(repo) {
    const parts = typeof repo === 'string' ? repo.trim().split('/') : [];
    if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) return null;
    return 'https://' + parts[0].trim() + '.github.io/' + parts[1].trim() + '/';
}

// The directory the app's own index.html is served from, or null outside a page.
function ownBase() {
    try {
        if (typeof document === 'undefined' || !document.baseURI) return null;
        return new URL('./', document.baseURI).href;
    } catch (e) {
        return null;
    }
}

// Whether `base` serves a src-manifest.json shaped like the one the deploy
// publishes (an object with a `files` list). A dev server may answer an unknown
// path with its HTML page, so an OK status alone is not enough.
function servesPublishedFiles(base) {
    if (typeof fetch !== 'function') return Promise.resolve(false);
    return Promise.resolve()
        .then(function () { return fetch(base + 'src-manifest.json', { cache: 'no-cache' }); })
        .then(function (res) {
            if (!res || !res.ok || typeof res.json !== 'function') return false;
            return Promise.resolve(res.json()).then(function (doc) {
                return !!doc && typeof doc === 'object' && Array.isArray(doc.files);
            });
        })
        .catch(function () { return false; });
}

function selfBase() {
    if (ownBasePromise) return ownBasePromise;
    const pages = pagesBaseFor(SELF_PUBLISHED_REPO);
    const own = ownBase();
    if (!own || own === pages) {
        ownBasePromise = Promise.resolve(own || pages);
    } else {
        ownBasePromise = servesPublishedFiles(own).then(function (ok) { return ok ? own : pages; });
    }
    return ownBasePromise;
}

// Promise of the base URL (ending in `/`) to fetch `repo`'s published files
// from, or of null when `repo` is not an `owner/name` string. Never rejects.
// This is the direct-fetch base only; fetchPublished is what the loaders call.
export function publishedBaseFor(repo) {
    const pages = pagesBaseFor(repo);
    if (!pages || pages !== pagesBaseFor(SELF_PUBLISHED_REPO)) return Promise.resolve(pages);
    return selfBase();
}

// Whether the page itself is served from GitHub Pages, which settles the
// reachability check without a request.
function onPagesHost() {
    try {
        const base = ownBase();
        return !!base && /\.github\.io$/i.test(new URL(base).hostname);
    } catch (e) {
        return false;
    }
}

// `fetch(url, init)` aborted after PAGES_CHECK_MS unless the response has
// arrived by then. Rejects on a network error or the timeout.
function boundedFetch(url, init) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const opts = Object.assign({}, init || {});
    if (controller) opts.signal = controller.signal;
    let timer = null;
    const timeout = new Promise(function (resolve, reject) {
        timer = setTimeout(function () {
            if (controller) controller.abort();
            reject(new Error('Pages check timed out'));
        }, PAGES_CHECK_MS);
    });
    const request = Promise.resolve().then(function () { return fetch(url, opts); });
    return Promise.race([request, timeout]).then(
        function (res) { clearTimeout(timer); return res; },
        function (err) { clearTimeout(timer); throw err; }
    );
}

// Start the once-per-page-load Pages check with a request to `url`, unless one
// is already under way. Returns that request (so the caller that started it can
// use its response), or null when the check had already started or needed no
// request. Any HTTP response, a 404 included, means reachable.
function startPagesCheck(url, init) {
    if (pagesReachable) return null;
    if (onPagesHost() || typeof fetch !== 'function') {
        pagesReachable = Promise.resolve(true);
        return null;
    }
    const probe = boundedFetch(url, init);
    pagesReachable = probe.then(function () { return true; }, function () { return false; });
    return probe;
}

// A Response-shaped answer built from the relay's reply: enough `ok`, `status`,
// `headers.get('ETag')` and `json()` for every loader.
function relayResponse(status, doc, etag) {
    return {
        ok: status >= 200 && status < 300,
        status: status,
        headers: {
            get: function (name) {
                return String(name).toLowerCase() === 'etag' && etag ? etag : null;
            },
        },
        json: function () { return Promise.resolve(doc); },
    };
}

function ifNoneMatchOf(init) {
    const headers = init && init.headers;
    if (!headers) return undefined;
    if (typeof headers.get === 'function') return headers.get('If-None-Match') || undefined;
    return headers['If-None-Match'] || headers['if-none-match'] || undefined;
}

// `file` from `repo` through the Worker's published relay. Resolves null with
// no relay registered or inject not configured; any other relay failure
// (502, timeout, no session) rejects.
function viaRelay(repo, file, init) {
    if (!relay) return Promise.resolve(null);
    const payload = { published: true, repo: repo, file: file, if_none_match: ifNoneMatchOf(init) };
    return Promise.resolve()
        .then(function () { return relay(payload, { timeoutMs: RELAY_TIMEOUT_MS }); })
        .then(function (reply) {
            if (reply && reply.found === true && reply.not_modified) return relayResponse(304, null, null);
            if (reply && reply.found === true) return relayResponse(200, reply.doc, reply.etag || null);
            if (reply && reply.found === false) return relayResponse(404, null, null);
            throw new Error('Unexpected relay reply');
        }, function (err) {
            if (err && err.notConfigured) return null;
            throw err;
        });
}

// Fetch `file` (src-manifest.json, src-book.json, src-tours.json or
// src-symbols.json) of `repo`. Resolves a Response — or an object exposing the
// same `ok`, `status`, `headers.get('ETag')` and `json()` — or null when there
// is nowhere to fetch it from (a malformed repo, or Pages unreachable with no
// relay). This app's own repo uses publishedBaseFor's base; any other repo uses
// Pages while Pages answers this page load, and the Worker relay once it has
// not.
export function fetchPublished(repo, file, init) {
    const pages = pagesBaseFor(repo);
    if (!pages || typeof fetch !== 'function') return Promise.resolve(null);
    if (pages === pagesBaseFor(SELF_PUBLISHED_REPO)) {
        // The verdict is usually in before another repo's tab is opened.
        const probe = startPagesCheck(pages + file, { method: 'HEAD', cache: 'no-store' });
        if (probe) probe.catch(function () {});
        return selfBase().then(function (base) { return fetch(base + file, init); });
    }
    const probe = startPagesCheck(pages + file, init);
    if (probe) return probe.catch(function () { return viaRelay(repo, file, init); });
    return pagesReachable.then(function (ok) {
        return ok ? fetch(pages + file, init) : viaRelay(repo, file, init);
    });
}

// Register the Worker call fetchPublished relays through when Pages cannot be
// reached — `postToWorker`, registered by inject.js. A setter rather than an
// import keeps this module a leaf.
export function setPublishedRelay(fn) {
    relay = typeof fn === 'function' ? fn : null;
}

// Forget the probe's and the Pages check's verdicts — a test seam.
export function resetPublishedBase() {
    ownBasePromise = null;
    pagesReachable = null;
}
