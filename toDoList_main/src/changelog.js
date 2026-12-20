// Hardcoded changelog entries for the footer version modal. Newest-first.
// Each entry: { version, date (ISO YYYY-MM-DD), added?, fixed?, changed? }.
// Add new releases to the top of the array; the modal renders order as-is
// and the footer unseen-dot compares `date` against todoapp_changelogLastSeen.
export const changelog = [
    {
        version: '1.1',
        date: '2026-12-20',
        added: [
            'The desktop project dropdown now groups foldered projects under collapsible folder headers showing each folder\'s project count and open todos, remembers which folders are collapsed on this device, and shows a running spinner on a collapsed folder when any of its projects has a run in flight.',
        ],
        changed: [
            'In focus mode, "Ready for review" notices now stay until closed with ×, the newest three show at once, and any older ones wait behind a "+N more waiting" row with a Dismiss all button.',
        ],
    },
    {
        version: '1.1',
        date: '2026-12-09',
        added: [
            'In focus mode, a small "Ready for review" notice now appears in the lower-right when a todo\'s run finishes and it moves to Review, fading after a few seconds or closing with ×.',
        ],
    },
    {
        version: '1.1',
        date: '2026-12-08',
        fixed: [
            'Tapping Play on focus music now starts audio on the first tap, including on phones, and a play the browser blocks returns the button to Play instead of sitting on "buffering".',
        ],
    },
    {
        version: '1.1',
        date: '2026-12-02',
        fixed: [
            'On networks that block GitHub Pages, other repos\' books, tours, tap-to-trace and file browse lists now load through the app\'s Worker instead of showing "No book yet" or staying empty.',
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
