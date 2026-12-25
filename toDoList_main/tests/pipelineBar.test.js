import { describe, expect, it } from 'vitest';

import { countEnabledRepos, enabledTargets } from '../src/pipelineBar.js';

const depsFor = (targets) => ({ getTargets: () => targets });

describe('enabled inject targets', () => {
    it('keeps enabled targets and legacy rows with no enabled value, in order', () => {
        const targets = [{ id: 1, enabled: true }, { id: 2, enabled: false }, { id: 3 }, null];
        expect(enabledTargets(depsFor(targets)).map((t) => t.id)).toEqual([1, 3]);
        expect(countEnabledRepos(depsFor(targets))).toBe(2);
    });

    it('counts none when no target is cached', () => {
        expect(enabledTargets(depsFor([]))).toEqual([]);
        expect(countEnabledRepos(depsFor([]))).toBe(0);
    });
});
