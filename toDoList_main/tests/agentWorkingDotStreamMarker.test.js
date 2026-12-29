import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// The "agent working" dot went with the STREAM tab. The watch still sets
// `body.agentWorking`, but nothing paints it any more, while the PIPELINE tab's own
// dot keeps its marker and its breathing.
const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');
const read = (rel) => readFileSync(resolve(srcDir, rel), 'utf8');

describe('the agent-working dot after the STREAM tab', () => {
    const css = read('style.css');

    it('has no marker on the STREAM pill or phone tab, and no rule', () => {
        expect(read('main.js')).not.toMatch(/WorkingDot|agentWorkingMarker/);
        expect(read('mobileUtilitySheet.js')).not.toMatch(/WorkingDot|agentWorkingMarker/);
        expect(css).not.toMatch(/body\.agentWorking/);
    });

    it('leaves the PIPELINE tab its own dot, hidden by default and breathing only when motion is allowed', () => {
        expect(css).toMatch(/\.agentWorkingMarker\s*\{\s*display:\s*none;\s*\}/);
        expect(css).toMatch(/#viewPillPipeline\.viewPill--running \.agentWorkingMarker \{\s*display: inline-block;/);
        expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*#viewPillPipeline\.viewPill--running \.agentWorkingMarker,[^{]*\{\s*animation: agentDotBreathe/);
        expect(css).toMatch(/@keyframes\s+agentDotBreathe/);
    });
});
