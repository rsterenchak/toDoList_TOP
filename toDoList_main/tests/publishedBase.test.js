import { vi } from 'vitest';

// publishedBase.js decides where a repo's published files (src-manifest.json,
// src-book.json, src-tours.json, src-symbols.json) are fetched from. For this
// app's own repo that is the app's own origin when it serves them (the
// Cloudflare deploy, for networks that block *.github.io), else the Pages URL;
// every other repo stays on Pages. Each test re-imports the modules so the
// one-shot probe and the loaders' per-session caches start empty.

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

function urls(fetchMock) {
    return fetchMock.mock.calls.map(function (c) { return c[0]; });
}

afterEach(() => {
    setBase(null);
    vi.unstubAllGlobals();
});

describe('self repo on an origin that serves the published files', () => {
    test('book, tours and symbols load from the own origin, never github.io', async () => {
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
        // One probe, shared by all three loaders.
        expect(called.filter(function (u) { return u === OWN + 'src-manifest.json'; })).toHaveLength(1);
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
