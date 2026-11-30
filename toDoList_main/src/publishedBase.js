// Resolves the base URL a repo's published files (src-manifest.json,
// src-book.json, src-tours.json, src-symbols.json) are fetched from.
//
// Every repo publishes those files to its GitHub Pages site, so the base is
// `https://owner.github.io/name/` by convention. This app is also deployed to a
// second origin for networks that cannot reach `*.github.io`, and there the
// Pages URL times out. So for this app's own repo the base is the app's own
// origin whenever that origin actually serves the files — checked once per page
// load by fetching its src-manifest.json — and the Pages URL otherwise (a local
// dev server, which does not generate them). Every other repo keeps the Pages
// URL with no check at all.
//
// No imports: codeTrace.js uses this, and borrowing a helper from a module in
// the structure graph would close the import cycle its header comment describes.

export const SELF_PUBLISHED_REPO = 'rsterenchak/toDoList_TOP';

// The probe's verdict, shared by every loader for the rest of the page load.
let ownBasePromise = null;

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
export function publishedBaseFor(repo) {
    const pages = pagesBaseFor(repo);
    if (!pages || pages !== pagesBaseFor(SELF_PUBLISHED_REPO)) return Promise.resolve(pages);
    return selfBase();
}

// Forget the probe's verdict — a test seam.
export function resetPublishedBase() {
    ownBasePromise = null;
}
