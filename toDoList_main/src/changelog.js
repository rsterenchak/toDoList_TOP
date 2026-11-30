// Hardcoded changelog entries for the footer version modal. Newest-first.
// Each entry: { version, date (ISO YYYY-MM-DD), added?, fixed?, changed? }.
// Add new releases to the top of the array; the modal renders order as-is
// and the footer unseen-dot compares `date` against todoapp_changelogLastSeen.
export const changelog = [
    {
        version: '1.1',
        date: '2026-11-29',
        fixed: [
            'On networks that block GitHub Pages, the Understanding book, tours, tap-to-trace, the Structure view and the file picker\'s browse list now load from the app\'s own address instead of staying empty.',
        ],
    },
    {
        version: '1.1',
        date: '2026-11-25',
        fixed: [
            'Focus music no longer gets stuck on "buffering": a stream that never starts falls back after a short wait, and tapping play again retries without refreshing the page.',
        ],
    },
    {
        version: '1.1',
        date: '2026-11-20',
        added: [
            'The Understanding book\'s chapter on the Understanding tab now covers bookmarks, flags, notes and asking about a chapter, with a tour for each.',
        ],
        fixed: [
            'The app lock no longer offers "Never" as an auto-lock time, and a lock saved with it is turned off, so an app lock that reads ON always locks after its idle time.',
        ],
    },
    {
        version: '1.1',
        date: '2026-11-18',
        added: [
            'The Understanding book\'s chat chapter now walks a chat turn that fails, a reply that asks you to choose, shipping a drafted entry, iterating on a shipped change, and a conversation kept on two devices.',
            'The Understanding book has a new chapter on the Understanding tab itself, with tours for opening the tab, reading a chapter, generating or regenerating the book, and following a tour.',
        ],
    },
];

// Convenience for the footer unseen-dot logic. Returns the ISO date string
// of the newest entry, or null when the array is empty.
export function getNewestChangelogDate() {
    if (!changelog.length) return null;
    return changelog[0].date;
}

// Build the changelog entry DOM (one <section.changelogEntry> per release,
// newest-first) and append it into `container`. Shared by the desktop
// footer changelog modal (modals.js) and the mobile Settings → Version
// changelog sheet (mobileSheets.js) so both surfaces render identically
// from a single source of truth. Returns the container for chaining.
export function renderChangelogEntries(container) {
    if (!container) return container;
    changelog.forEach(function(entry) {
        const block = document.createElement('section');
        block.className = 'changelogEntry';

        const heading = document.createElement('div');
        heading.className = 'changelogEntryHeading';

        const ver = document.createElement('span');
        ver.className = 'changelogEntryVersion';
        ver.textContent = 'v' + entry.version;

        const date = document.createElement('span');
        date.className = 'changelogEntryDate';
        date.textContent = entry.date;

        heading.appendChild(ver);
        heading.appendChild(date);
        block.appendChild(heading);

        [
            ['Added',   entry.added],
            ['Changed', entry.changed],
            ['Fixed',   entry.fixed]
        ].forEach(function(pair) {
            const label = pair[0];
            const bullets = pair[1];
            if (!bullets || !bullets.length) return;

            const groupLabel = document.createElement('div');
            groupLabel.className = 'changelogGroupLabel';
            groupLabel.textContent = label;

            const list = document.createElement('ul');
            list.className = 'changelogBullets';
            bullets.forEach(function(text) {
                const li = document.createElement('li');
                li.textContent = text;
                list.appendChild(li);
            });

            block.appendChild(groupLabel);
            block.appendChild(list);
        });

        container.appendChild(block);
    });
    return container;
}
