// Tests for readSafeAreaInsets (viewport.js).
//
// The insets exist only inside CSS, so the reader measures a probe element.
// jsdom resolves no env(), so getComputedStyle is stubbed with the readings a
// device would give; the probe's own rule is pinned against style.css.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readSafeAreaInsets } from '../src/viewport.js';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, '../src/style.css'), 'utf8');

function stubPaddings(paddings) {
    return vi.spyOn(window, 'getComputedStyle').mockImplementation(() => paddings);
}

afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('readSafeAreaInsets', () => {
    it('returns the four paddings as numbers', () => {
        stubPaddings({
            paddingTop: '58.67px', paddingRight: '0px', paddingBottom: '34px', paddingLeft: '2px',
        });
        expect(readSafeAreaInsets()).toEqual({ top: 58.67, right: 0, bottom: 34, left: 2 });
    });

    it('measures an attached .safeAreaProbe and removes it afterwards', () => {
        let measured = null;
        vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
            measured = { className: el.className, attached: el.isConnected };
            return { paddingTop: '0px', paddingRight: '0px', paddingBottom: '0px', paddingLeft: '0px' };
        });
        readSafeAreaInsets();
        expect(measured).toEqual({ className: 'safeAreaProbe', attached: true });
        expect(document.querySelector('.safeAreaProbe')).toBeNull();
    });

    it('returns null and still removes the probe when the read throws', () => {
        vi.spyOn(window, 'getComputedStyle').mockImplementation(() => { throw new Error('no style'); });
        expect(readSafeAreaInsets()).toBeNull();
        expect(document.querySelector('.safeAreaProbe')).toBeNull();
    });

    it('returns null rather than a partial reading when a side does not parse', () => {
        stubPaddings({
            paddingTop: '59px', paddingRight: '', paddingBottom: '34px', paddingLeft: '0px',
        });
        expect(readSafeAreaInsets()).toBeNull();
    });
});

describe('.safeAreaProbe rule', () => {
    const rule = css.match(/\.safeAreaProbe\s*\{([^}]*)\}/);

    it('pads each side with its own inset', () => {
        expect(rule).not.toBeNull();
        const sides = [...rule[1].matchAll(/env\(safe-area-inset-(\w+), 0px\)/g)].map((m) => m[1]);
        expect(sides).toEqual(['top', 'right', 'bottom', 'left']);
    });

    it('takes no space and cannot be seen or tapped', () => {
        expect(rule[1]).toMatch(/position:\s*fixed/);
        expect(rule[1]).toMatch(/width:\s*0/);
        expect(rule[1]).toMatch(/height:\s*0/);
        expect(rule[1]).toMatch(/visibility:\s*hidden/);
        expect(rule[1]).toMatch(/pointer-events:\s*none/);
    });
});
