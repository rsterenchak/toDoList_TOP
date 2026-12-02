import { vi } from 'vitest';

// publishedBase.js decides where a repo's published files (src-manifest.json,
// src-book.json, src-tours.json, src-symbols.json) are fetched from. For this
// app's own repo that is the app's own origin when it serves them (the
// Cloudflare deploy, for networks that block *.github.io), else the Pages URL;
// every other repo uses Pages while Pages answers this page load, and the
// Worker's `published` relay once it has not. Each test re-imports the modules
// so the one-shot probe, the Pages check and the loaders' per-session caches
// start empty.
//
// A request for this app's own repo also starts the Pages check, as a HEAD
// request to its Pages copy; `urls` leaves those out and `checks` counts them.

const SELF = 'rsterenchak/toDoList_TOP';
const PAGES = 'https://rsterenchak.github.io/toDoList_TOP/';
const OWN = 'https://void.rsterenchak.workers.dev/';

const BOOK = { title: 'Void', chapters: [{ id: 'one', title: 'One', paragraphs: [] }] };
const TOURS = { sections: [], tours: [{ id: 't', steps: [{ file: 'a.js' }] }] };
const SYMBOLS = { files: { 'a.js': { defs: [] } } };
const MANIFEST = { files: ['a.js'], srcRoot: 'toDoList_main/src' };

function json(data, extra) {
    return Promise.resolve(Object.assign({
        ok: true, status: 200,
        headers: { get: function () { return null; } },
        json: function () { return Promise.resolve(data); },
    }, extra || {}));
}

// Serves every published file at `base`; anything else is a 404.
function serving(base) {
    return vi.fn(function (url) {
        if (url === base + 'src-manifest.json') return json(MANIFEST);
        if (url === base + 'src-book.json') return json(BOOK);
        if (url === base + 'src-tours.json') return json(TOURS);
        if (url === base + 'src-symbols.json') return json(SYMBOLS);
        return Promise.resolve({ ok: false, status: 404 });
    });
}

function setBase(href) {
    document.head.querySelectorAll('base').forEach(function (b) { b.remove(); });
    if (!href) return;
    const b = document.createElement('base');
    b.href = href;
    document.head.appendChild(b);
}

async function fresh() {
    vi.resetModules();
    return {
        base: await import('../src/publishedBase.js'),
        book: await import('../src/codeBook.js'),
        tours: await import('../src/codeTours.js'),
        trace: await import('../src/codeTrace.js'),
    };
}

function isCheck(call) {
    return !!(call[1] && call[1].method === 'HEAD');
}

// The file requests a fetch mock saw, Pages-check HEAD requests left out.
function urls(fetchMock) {
    return fetchMock.mock.calls.filter(function (c) { return !isCheck(c); }).map(function (c) { return c[0]; });
}

function checks(fetchMock) {
    return fetchMock.mock.calls.filter(isCheck).map(function (c) { return c[0]; });
}

afterEach(() => {
    setBase(null);
    vi.unstubAllGlobals();
});

describe('self repo on an origin that serves the published files', () => {
    test('book, tours and symbols load from the own origin, never a github.io file', async () => {
        setBase(OWN + 'index.html');
        const fetchMock = serving(OWN);
        vi.stubGlobal('fetch', fetchMock);
        const m = await fresh();

        expect((await m.book.loadBook(SELF)).title).toBe('Void');
        expect((await m.tours.loadTours(SELF)).tours).toHaveLength(1);
        expect(await m.trace.loadSymbols(SELF)).toEqual(SYMBOLS);

        const called = urls(fetchMock);
        expect(called).toContain(OWN + 'src-book.json');
        expect(called).toContain(OWN + 'src-tours.json');
        expect(called).toContain(OWN + 'src-symbols.json');
        expect(called.some(function (u) { return u.includes('github.io'); })).toBe(false);
        // One probe, shared by all three loaders, and one Pages check.
        expect(called.filter(function (u) { return u === OWN + 'src-manifest.json'; })).toHaveLength(1);
        expect(checks(fetchMock)).toEqual([PAGES + 'src-book.json']);
    });

    test('the manifest loads from the own origin too', async () => {
        setBase(OWN);
        const fetchMock = serving(OWN);
        vi.stubGlobal('fetch', fetchMock);
        vi.resetModules();
        const { loadManifest } = await import('../src/claudeSheet.js');

        const result = await loadManifest(SELF);
        expect(result.ok).toBe(true);
        expect(result.files).toEqual(['a.js']);
        const called = urls(fetchMock);
        expect(called.every(function (u) { return u === OWN + 'src-manifest.json'; })).toBe(true);
    });

    test('revalidateBook sends If-None-Match to the base loadBook used', async () => {
        setBase(OWN);
        const fetchMock = vi.fn(function (url, init) {
            if (url === OWN + 'src-manifest.json') return json(MANIFEST);
            if (url === OWN + 'src-book.json') {
                if (init && init.headers && init.headers['If-None-Match'] === '"v1"') {
                    return Promise.resolve({ ok: false, status: 304 });
                }
                return json(BOOK, { headers: { get: function () { return '"v1"'; } } });
            }
            return Promise.resolve({ ok: false, status: 404 });
        });
        vi.stubGlobal('fetch', fetchMock);
        const m = await fresh();

        await m.book.loadBook(SELF);
        const res = await m.book.revalidateBook(SELF);
        expect(res.changed).toBe(false);
        expect(res.failed).toBeUndefined();
        const last = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
        expect(last[0]).toBe(OWN + 'src-book.json');
        expect(last[1].headers['If-None-Match']).toBe('"v1"');
    });
});

describe('self repo on an origin without the published files', () => {
    test('a 404 probe falls back to the Pages URL', async () => {
        setBase('http://localhost:8080/');
        const fetchMock = serving(PAGES);
        vi.stubGlobal('fetch', fetchMock);
        const m = await fresh();

        expect((await m.book.loadBook(SELF)).title).toBe('Void');
        expect(await m.trace.loadSymbols(SELF)).toEqual(SYMBOLS);
        expect(urls(fetchMock)).toEqual([
            'http://localhost:8080/src-manifest.json',
            PAGES + 'src-book.json',
            PAGES + 'src-symbols.json',
        ]);
    });

    test('an HTML answer to the probe (dev-server fallback page) is not trusted', async () => {
        setBase('http://localhost:8080/');
        const fetchMock = vi.fn(function (url) {
            if (url.startsWith('http://localhost:8080/')) {
                return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.reject(new SyntaxError('html')); } });
            }
            return serving(PAGES)(url);
        });
        vi.stubGlobal('fetch', fetchMock);
        const m = await fresh();

        expect(await m.base.publishedBaseFor(SELF)).toBe(PAGES);
        expect((await m.tours.loadTours(SELF)).tours).toHaveLength(1);
        expect(urls(fetchMock)).toContain(PAGES + 'src-tours.json');
    });
});

describe('served from Pages itself', () => {
    test('no probe is needed; the own origin is the Pages URL', async () => {
        setBase(PAGES);
        const fetchMock = serving(PAGES);
        vi.stubGlobal('fetch', fetchMock);
        const m = await fresh();

        await m.tours.loadTours(SELF);
        expect(urls(fetchMock)).toEqual([PAGES + 'src-tours.json']);
    });
});

describe('other repos', () => {
    test('the first and only request is the Pages URL, with no probe', async () => {
        setBase(OWN);
        const fetchMock = serving('https://owner.github.io/repo/');
        vi.stubGlobal('fetch', fetchMock);
        const m = await fresh();

        await m.book.loadBook('owner/repo');
        await m.tours.loadTours('owner/repo');
        await m.trace.loadSymbols('owner/repo');
        expect(urls(fetchMock)).toEqual([
            'https://owner.github.io/repo/src-book.json',
            'https://owner.github.io/repo/src-tours.json',
            'https://owner.github.io/repo/src-symbols.json',
        ]);
    });

    test('a malformed repo resolves to null and fetches nothing', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        const m = await fresh();

        expect(await m.base.publishedBaseFor('not-a-repo')).toBeNull();
        expect(await m.tours.loadTours('not-a-repo')).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

// Another repo's files on a network that blocks *.github.io: one bounded check
// per page load decides, and once Pages has not answered, the Worker's
// `published` relay serves them.
describe('other repos when Pages cannot be reached', () => {
    const REPO = 'owner/repo';
    const OTHER_PAGES = 'https://owner.github.io/repo/';
    const DOCS = {
        'src-book.json': BOOK,
        'src-tours.json': TOURS,
        'src-symbols.json': SYMBOLS,
        'src-manifest.json': MANIFEST,
    };

    // github.io never answers; anything else (the own origin's probe) 404s.
    function hangingPages() {
        return vi.fn(function (url) {
            if (url.includes('.github.io/')) return new Promise(function () {});
            return Promise.resolve({ ok: false, status: 404 });
        });
    }

    function servingRelay() {
        return vi.fn(function (payload) {
            return Promise.resolve({ found: true, doc: DOCS[payload.file], etag: '"r1"' });
        });
    }

    afterEach(() => {
        vi.useRealTimers();
    });

    test('a Pages check that times out sends concurrent and later requests through one relay', async () => {
        vi.useFakeTimers();
        setBase(OWN);
        const fetchMock = hangingPages();
        vi.stubGlobal('fetch', fetchMock);
        const m = await fresh();
        const relay = servingRelay();
        m.base.setPublishedRelay(relay);

        const pending = Promise.all([m.book.loadBook(REPO), m.tours.loadTours(REPO), m.trace.loadSymbols(REPO)]);
        await vi.advanceTimersByTimeAsync(2999);
        expect(relay).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        const [book, tours, symbols] = await pending;

        expect(book.title).toBe('Void');
        expect(tours.tours).toHaveLength(1);
        expect(symbols).toEqual(SYMBOLS);
        // One shared check, aborted at the timeout.
        expect(urls(fetchMock)).toEqual([OTHER_PAGES + 'src-book.json']);
        expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
        expect(relay.mock.calls.map(function (c) { return c[0].file; }).sort()).toEqual(['src-book.json', 'src-symbols.json', 'src-tours.json']);
        expect(relay.mock.calls[0][0]).toEqual({ published: true, repo: REPO, file: 'src-book.json', if_none_match: undefined });
        expect(relay.mock.calls[0][1]).toEqual({ timeoutMs: 12000 });

        // A later request in the same page load skips Pages entirely.
        const res = await m.base.fetchPublished('other/thing', 'src-manifest.json');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(MANIFEST);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(relay).toHaveBeenCalledTimes(4);
    });

    test('a network error is unreachable too, and the relay answers at once', async () => {
        setBase(OWN);
        const fetchMock = vi.fn(function () { return Promise.reject(new TypeError('Failed to fetch')); });
        vi.stubGlobal('fetch', fetchMock);
        const m = await fresh();
        const relay = servingRelay();
        m.base.setPublishedRelay(relay);

        expect((await m.tours.loadTours(REPO)).tours).toHaveLength(1);
        expect(relay).toHaveBeenCalledTimes(1);
    });

    test('a request for this app\'s own repo starts the check, so another repo\'s first request waits on it', async () => {
        vi.useFakeTimers();
        setBase(OWN);
        const fetchMock = vi.fn(function (url, init) {
            if (url.includes('.github.io/')) return new Promise(function () {});
            return serving(OWN)(url, init);
        });
        vi.stubGlobal('fetch', fetchMock);
        const m = await fresh();
        const relay = servingRelay();
        m.base.setPublishedRelay(relay);

        // The own repo is never relayed and never waits on the check.
        expect((await m.book.loadBook(SELF)).title).toBe('Void');
        expect(checks(fetchMock)).toEqual([PAGES + 'src-book.json']);

        const pending = m.tours.loadTours(REPO);
        await vi.advanceTimersByTimeAsync(3000);
        expect((await pending).tours).toHaveLength(1);
        expect(relay.mock.calls.map(function (c) { return c[0].repo; })).toEqual([REPO]);
        expect(urls(fetchMock).some(function (u) { return u.startsWith(OTHER_PAGES); })).toBe(false);
    });

    test('a relay 304 keeps the book; If-None-Match rides along as if_none_match', async () => {
        setBase(OWN);
        vi.stubGlobal('fetch', vi.fn(function () { return Promise.reject(new TypeError('Failed to fetch')); }));
        const m = await fresh();
        const relay = vi.fn(function (payload) {
            if (payload.if_none_match === '"r1"') return Promise.resolve({ found: true, not_modified: true });
            return Promise.resolve({ found: true, doc: BOOK, etag: '"r1"' });
        });
        m.base.setPublishedRelay(relay);

        expect((await m.book.loadBook(REPO)).title).toBe('Void');
        const res = await m.book.revalidateBook(REPO);
        expect(res).toEqual({ book: expect.objectContaining({ title: 'Void' }), changed: false });
        expect(relay.mock.calls[1][0]).toEqual({ published: true, repo: REPO, file: 'src-book.json', if_none_match: '"r1"' });
    });

    test('relay found: false is a 404 — no book, and still none is up to date', async () => {
        setBase(OWN);
        vi.stubGlobal('fetch', vi.fn(function () { return Promise.reject(new TypeError('Failed to fetch')); }));
        const m = await fresh();
        m.base.setPublishedRelay(vi.fn(function () { return Promise.resolve({ found: false }); }));

        const res = await m.base.fetchPublished(REPO, 'src-tours.json');
        expect(res.ok).toBe(false);
        expect(res.status).toBe(404);
        expect(await m.book.loadBook(REPO)).toBeNull();
        expect(await m.book.revalidateBook(REPO)).toEqual({ book: null, changed: false });
    });

    test('a relay that throws rejects, and the loaders fall into their failure paths', async () => {
        setBase(OWN);
        vi.stubGlobal('fetch', vi.fn(function () { return Promise.reject(new TypeError('Failed to fetch')); }));
        const m = await fresh();
        const err = Object.assign(new Error('HTTP 502'), { status: 502 });
        m.base.setPublishedRelay(vi.fn(function () { return Promise.reject(err); }));

        await expect(m.base.fetchPublished(REPO, 'src-symbols.json')).rejects.toBe(err);
        expect(await m.trace.loadSymbols(REPO)).toBeNull();
        expect(await m.book.loadBook(REPO)).toBeNull();
        expect(await m.book.revalidateBook(REPO)).toEqual({ book: null, changed: false, failed: true });
    });

    test('with no relay registered, or inject not configured, an unreachable Pages resolves null', async () => {
        setBase(OWN);
        vi.stubGlobal('fetch', vi.fn(function () { return Promise.reject(new TypeError('Failed to fetch')); }));
        const m = await fresh();

        expect(await m.base.fetchPublished(REPO, 'src-book.json')).toBeNull();
        expect(await m.tours.loadTours(REPO)).toBeNull();

        m.base.setPublishedRelay(vi.fn(function () {
            return Promise.reject(Object.assign(new Error('Not configured'), { notConfigured: true }));
        }));
        expect(await m.base.fetchPublished(REPO, 'src-book.json')).toBeNull();
    });

    test('inject.js registers postToWorker as the relay', async () => {
        setBase(OWN);
        localStorage.setItem('todoapp_injectWorkerUrl', 'https://worker.example/');
        localStorage.setItem('todoapp_injectSharedSecret', 'secret');
        const fetchMock = vi.fn(function (url) {
            if (url === 'https://worker.example/') {
                return Promise.resolve({ ok: true, json: function () { return Promise.resolve({ found: true, doc: TOURS, etag: '"w"' }); } });
            }
            return Promise.reject(new TypeError('Failed to fetch'));
        });
        vi.stubGlobal('fetch', fetchMock);
        vi.resetModules();
        vi.doMock('../src/supabaseClient.js', () => ({
            supabase: { auth: { getSession: function () { return Promise.resolve({ data: { session: null } }); } } },
        }));
        try {
            const inject = await import('../src/inject.js');
            inject.initInjectConfig();
            const { fetchPublished } = await import('../src/publishedBase.js');

            const res = await fetchPublished(REPO, 'src-tours.json');
            expect(res.headers.get('ETag')).toBe('"w"');
            expect(await res.json()).toEqual(TOURS);
            const sent = fetchMock.mock.calls.find(function (c) { return c[0] === 'https://worker.example/'; });
            expect(JSON.parse(sent[1].body)).toEqual({ published: true, repo: REPO, file: 'src-tours.json' });
        } finally {
            vi.doUnmock('../src/supabaseClient.js');
            localStorage.clear();
        }
    });
});

describe('other repos when Pages answers', () => {
    test('any response, a 404 included, means reachable: no relay call', async () => {
        setBase(OWN);
        const fetchMock = vi.fn(function () { return Promise.resolve({ ok: false, status: 404 }); });
        vi.stubGlobal('fetch', fetchMock);
        const m = await fresh();
        const relay = vi.fn();
        m.base.setPublishedRelay(relay);

        expect(await m.book.loadBook('owner/repo')).toBeNull();
        expect(await m.tours.loadTours('owner/repo')).toBeNull();
        expect(urls(fetchMock)).toEqual([
            'https://owner.github.io/repo/src-book.json',
            'https://owner.github.io/repo/src-tours.json',
        ]);
        expect(relay).not.toHaveBeenCalled();
    });

    test('a page served from Pages needs no check at all', async () => {
        setBase(PAGES);
        const fetchMock = serving('https://owner.github.io/repo/');
        vi.stubGlobal('fetch', fetchMock);
        const m = await fresh();
        const relay = vi.fn();
        m.base.setPublishedRelay(relay);

        await m.tours.loadTours('owner/repo');
        expect(fetchMock.mock.calls).toEqual([['https://owner.github.io/repo/src-tours.json', { cache: 'no-cache' }]]);
        expect(relay).not.toHaveBeenCalled();
    });
});
