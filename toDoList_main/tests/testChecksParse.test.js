// parseHandChecks (entryParse.js): the checks an entry asks a person to try, and the
// titles of the entries whose checks it takes over, read from the entry's own text.

import { parseHandChecks } from '../src/entryParse.js';

const NOTHING = { checks: [], replaces: [] };

function entry(...lines) {
    return ['- [x] **[MEDIUM]** Skip button in the routine widget — Completed: 2026-12-29', '  - Type: feature', ...lines].join('\n');
}

describe('parseHandChecks', () => {
    test('reads the list and the replaced title among the other lines', () => {
        const text = entry(
            '  - Try by hand:',
            '    - Skip moves on to the next habit',
            '    - The widget still updates at midnight',
            '  - Replaces checks of: Routine widget',
            '  - File: `a.js`',
            '  <!-- id: 1 -->',
        );
        expect(parseHandChecks(text)).toEqual({
            checks: ['Skip moves on to the next habit', 'The widget still updates at midnight'],
            replaces: ['Routine widget'],
        });
    });

    test('a list at the end of the entry stops at the id marker right after it', () => {
        const text = entry('  - Try by hand:', '    - One', '    - Two', '  <!-- id: b9d1d8c7 -->');
        expect(parseHandChecks(text).checks).toEqual(['One', 'Two']);
    });

    test('a list stops at the first line indented no deeper than its own line', () => {
        const text = entry('  - Try by hand:', '    - One', '', '    - Not a check', '  - Try by hand:', '      - Two', '- Out', '    - Not one either');
        expect(parseHandChecks(text).checks).toEqual(['One', 'Two']);
    });

    test('the lines quoted in a description count for nothing', () => {
        const text = entry(
            '  - Description: An entry carries its checks in its own text.',
            '      `  - Try by hand:` with one check a line under it, as `    - Skip moves on`',
            '      `  - Replaces checks of: Skip button` with the title of an earlier entry',
            '    > - Try by hand:',
            '        - Quoted',
            '\t- Replaces checks of: Tabbed',
        );
        expect(parseHandChecks(text)).toEqual(NOTHING);
    });

    test('drops empty and repeated checks and titles', () => {
        const text = entry('  - Try by hand:', '    - One', '    -', '    -   ', '    - One  ', '  - Replaces checks of:', '  - Replaces checks of: A', '  - Replaces checks of: A ', '  - Replaces checks of: B');
        expect(parseHandChecks(text)).toEqual({ checks: ['One'], replaces: ['A', 'B'] });
    });

    test('a deeper list and Windows line ends read the same', () => {
        const text = entry('    - Try by hand:', '      - One', '    - Replaces checks of: A').replace(/\n/g, '\r\n');
        expect(parseHandChecks(text)).toEqual({ checks: ['One'], replaces: ['A'] });
    });

    test('text without the lines gives empty results', () => {
        [entry('  - Description: Try by hand: this'), '', null, undefined].forEach((text) => {
            expect(parseHandChecks(text)).toEqual(NOTHING);
        });
    });
});
