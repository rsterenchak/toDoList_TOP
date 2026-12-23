// Hardcoded changelog entries for the footer version modal. Newest-first.
// Each entry: { version, date (ISO YYYY-MM-DD), added?, fixed?, changed? }.
// Add new releases to the top of the array; the modal renders order as-is
// and the footer unseen-dot compares `date` against todoapp_changelogLastSeen.
export const changelog = [
    {
        version: '1.1',
        date: '2026-12-23',
        added: [
            'A "▶ N" button in the task filter bar opens a run deck of the entries waiting to run, one card at a time: swipe right (or press →) to run one after a five-second undo window, swipe left (or press ←) to leave it for later.',
        ],
        fixed: [
            'On desktop, the blocked-on-you count above the task list is no longer hidden behind the Sort button: it sits at the left of that row, next to the run deck button, where it can be seen and clicked.',
            'On desktop, the arrow keys work across the whole task filter row again: ← and → step through the filter pills, Accept all, the run deck button and Sort, ↑ goes to the view tabs and ↓ goes into the task list.',
        ],
    },
    {
        version: '1.1',
        date: '2026-12-21',
        added: [
            'Folders can be managed from the project drawer: a project\'s menu moves it into a folder, out of one, or into a new one, and each folder header\'s ⋯ button or long-press renames the folder or dissolves it while keeping its projects.',
        ],
        changed: [
            'Swiping the project title and the ‹ › arrows on mobile now skip projects inside a collapsed folder, and the "PROJECT n OF m" label counts only the projects you can step to.',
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
