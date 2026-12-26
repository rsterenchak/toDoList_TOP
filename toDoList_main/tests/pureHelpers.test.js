import { describe, it, expect } from 'vitest';
import { taskLineTitle } from '../src/entryParse.js';
import { parseItemDue } from '../src/dueDate.js';
import { pagesBaseFor } from '../src/publishedBase.js';
import { parseImageDataUrl } from '../src/imagePrep.js';

// Pins what four small exported pure helpers return today, for inputs their
// callers rely on but only exercise indirectly.


describe('taskLineTitle', () => {
    it('strips the checkbox and the priority marker', () => {
        expect(taskLineTitle('- [ ] **[MEDIUM]** Add a thing')).toBe('Add a thing');
    });

    it('strips the completion note from a checked line', () => {
        expect(taskLineTitle('- [x] **[LOW]** Fix a thing — Completed: 2026-08-18 (PR #12)'))
            .toBe('Fix a thing');
    });

    it('accepts an indented line, a capital X and a hyphen before the completion note', () => {
        expect(taskLineTitle('  - [X] Plain title - Completed: 2026-01-02')).toBe('Plain title');
    });

    it('keeps the whole title of a line with no priority marker', () => {
        expect(taskLineTitle('- [ ] Add a thing with no marker')).toBe('Add a thing with no marker');
    });

    it.each([
        ['a sub-bullet', '  - Type: bug'],
        ['an empty string', ''],
        ['null', null],
        ['undefined', undefined],
    ])('returns an empty string for %s', (_label, line) => {
        expect(taskLineTitle(line)).toBe('');
    });
});


describe('parseItemDue', () => {
    it.each([
        ['4-30-2026', { m: 4, d: 30, y: 2026 }],
        ['12-05-2027', { m: 12, d: 5, y: 2027 }],
    ])('parses a due of %s', (due, expected) => {
        expect(parseItemDue({ due })).toEqual(expected);
    });

    it.each([
        ['a null item', null],
        ['an item with no due', {}],
        ['an empty due', { due: '' }],
        ['a "--" due', { due: '--' }],
        ['an "X-X-XXXX" due', { due: 'X-X-XXXX' }],
        ['a due that is not a date', { due: 'soon' }],
        ['a due with no year', { due: '4-30' }],
    ])('returns null for %s', (_label, item) => {
        expect(parseItemDue(item)).toBeNull();
    });
});


describe('pagesBaseFor', () => {
    it.each([
        ['owner/name'],
        ['  owner/name  '],
    ])('builds the Pages address for "%s"', (repo) => {
        expect(pagesBaseFor(repo)).toBe('https://owner.github.io/name/');
    });

    it.each([
        ['an owner alone', 'owner'],
        ['three parts', 'a/b/c'],
        ['a missing owner', '/name'],
        ['a missing name', 'owner/'],
        ['an empty string', ''],
        ['null', null],
        ['a number', 42],
    ])('returns null for %s', (_label, repo) => {
        expect(pagesBaseFor(repo)).toBeNull();
    });
});


describe('parseImageDataUrl', () => {
    it('splits a base64 data URL into its media type and data', () => {
        expect(parseImageDataUrl('data:image/png;base64,AAAA'))
            .toEqual({ media_type: 'image/png', data: 'AAAA' });
    });

    it.each([
        ['a plain https address', 'https://example.com/a.png'],
        ['a data URL with no base64 marker', 'data:image/png,AAAA'],
        ['a base64 data URL with no data', 'data:image/png;base64,'],
        ['an empty string', ''],
        ['null', null],
    ])('returns null for %s', (_label, url) => {
        expect(parseImageDataUrl(url)).toBeNull();
    });
});
