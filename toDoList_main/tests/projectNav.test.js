import { describe, it, expect } from 'vitest';
import { visibleProjectNames, projectNavHeaderState, stepProjectName } from '../src/projectNav.js';

// Seven projects; three of them (c, d, e) live in folder "Work", f in "Home".
const PROJECTS = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
const FOLDERS = { c: 'Work', d: 'Work', e: 'Work', f: 'Home' };
const getFolder = (name) => FOLDERS[name] || null;

describe('visibleProjectNames', () => {
    it('returns the full list when there are no folders', () => {
        expect(visibleProjectNames(PROJECTS, () => null, [], 'a')).toEqual(PROJECTS);
        expect(visibleProjectNames(PROJECTS, () => null, ['Work'], 'a')).toEqual(PROJECTS);
    });

    it('removes the projects of a collapsed folder', () => {
        expect(visibleProjectNames(PROJECTS, getFolder, ['Work'], 'a')).toEqual(['a', 'b', 'f', 'g']);
    });

    it('keeps the projects of an expanded folder', () => {
        expect(visibleProjectNames(PROJECTS, getFolder, ['Home'], 'a')).toEqual(['a', 'b', 'c', 'd', 'e', 'g']);
        expect(visibleProjectNames(PROJECTS, getFolder, [], 'a')).toEqual(PROJECTS);
    });

    it('keeps the active project in place when its folder is collapsed', () => {
        expect(visibleProjectNames(PROJECTS, getFolder, ['Work'], 'd')).toEqual(['a', 'b', 'd', 'f', 'g']);
    });

    it('does not mutate the input list', () => {
        const list = PROJECTS.slice();
        visibleProjectNames(list, getFolder, ['Work'], 'a');
        expect(list).toEqual(PROJECTS);
    });
});

describe('stepProjectName', () => {
    it('steps from an active project inside a collapsed folder to the visible neighbours', () => {
        const visible = visibleProjectNames(PROJECTS, getFolder, ['Work'], 'd');
        expect(stepProjectName(visible, 'd', 1)).toBe('f');
        expect(stepProjectName(visible, 'd', -1)).toBe('b');
    });

    it('skips over a collapsed folder when stepping', () => {
        const visible = visibleProjectNames(PROJECTS, getFolder, ['Work'], 'b');
        expect(stepProjectName(visible, 'b', 1)).toBe('f');
        const fromF = visibleProjectNames(PROJECTS, getFolder, ['Work'], 'f');
        expect(stepProjectName(fromF, 'f', -1)).toBe('b');
    });

    it('returns null at the ends and with no active project', () => {
        const visible = ['a', 'b', 'f', 'g'];
        expect(stepProjectName(visible, 'a', -1)).toBeNull();
        expect(stepProjectName(visible, 'g', 1)).toBeNull();
        expect(stepProjectName(visible, '', 1)).toBeNull();
    });
});

describe('projectNavHeaderState', () => {
    const visible = visibleProjectNames(PROJECTS, getFolder, ['Work'], 'a');

    it('reads "PROJECT 1 OF 4" with three of seven projects collapsed away', () => {
        const s = projectNavHeaderState(visible, 'a');
        expect(s.label).toBe('PROJECT 1 OF 4');
        expect(s.atStart).toBe(true);
        expect(s.atEnd).toBe(false);
    });

    it('enables both chevrons in the middle', () => {
        const s = projectNavHeaderState(visible, 'f');
        expect(s.label).toBe('PROJECT 3 OF 4');
        expect(s.atStart).toBe(false);
        expect(s.atEnd).toBe(false);
    });

    it('disables next on the last visible project', () => {
        const s = projectNavHeaderState(visible, 'g');
        expect(s.label).toBe('PROJECT 4 OF 4');
        expect(s.atStart).toBe(false);
        expect(s.atEnd).toBe(true);
    });

    it('disables both chevrons when the active project is the only visible one', () => {
        const only = visibleProjectNames(['c', 'd', 'e'], getFolder, ['Work'], 'd');
        expect(only).toEqual(['d']);
        const s = projectNavHeaderState(only, 'd');
        expect(s.label).toBe('PROJECT 1 OF 1');
        expect(s.atStart).toBe(true);
        expect(s.atEnd).toBe(true);
    });

    it('returns an empty label with both chevrons stopped when nothing is active', () => {
        const s = projectNavHeaderState(visible, '');
        expect(s.label).toBe('');
        expect(s.atStart).toBe(true);
        expect(s.atEnd).toBe(true);
    });
});
