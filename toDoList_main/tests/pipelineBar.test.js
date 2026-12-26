import { describe, expect, it } from 'vitest';

import { countEnabledRepos, enabledTargets } from '../src/pipelineBar.js';

const depsFor = (targets) => ({ getTargets: () => targets });

describe('enabled inject targets', () => {
    it('keeps enabled targets and legacy rows with no enabled value, in order', () => {
        const targets = [{ id: 1, enabled: true }, { id: 2, enabled: false }, { id: 3 }, null];
        expect(enabledTargets(depsFor(targets)).map((t) => t.id)).toEqual([1, 3]);
        expect(countEnabledRepos(depsFor(targets))).toBe(2);
    });

    it("leaves out the registry's '*' model-defaults row", () => {
        const targets = [
            { id: 1, repo: 'o/a', enabled: true },
            { id: 2, repo: '*', enabled: true },
            { id: 3, repo: 'o/b' },
            { id: 4, repo: '*' },
            { id: 5, repo: 'o/c', enabled: false },
        ];
        expect(enabledTargets(depsFor(targets)).map((t) => t.repo)).toEqual(['o/a', 'o/b']);
        expect(countEnabledRepos(depsFor(targets))).toBe(2);
    });

    it('counts none when no target is cached', () => {
        expect(enabledTargets(depsFor([]))).toEqual([]);
        expect(countEnabledRepos(depsFor([]))).toBe(0);
    });
});
