import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '../src');

function read(relative) {
    return readFileSync(resolve(srcDir, relative), 'utf8');
}

// Pins the sibling-span title rendering used at ≤1023px so long titles can
// wrap into multi-line text when a row is active. The previous CSS-only
// attempt unclamped #toDoInput, which has no visual effect because an
// <input type="text"> is single-line by HTML spec. The fix introduces a
// <span id="toDoTitleDisplay"> that takes over the visible title slot on
// phones and tablets and swaps back to the input on focus for editing.

describe('Mobile tap-to-expand uses a wrappable span for the title', () => {

    const toDoRow = read('toDoRow.js');

    it('buildToDoRow creates a toDoTitleDisplay span element', () => {
        expect(toDoRow).toMatch(/toDoTitleDisplay\.id\s*=\s*["']toDoTitleDisplay["']/);
        expect(toDoRow).toMatch(/toDoTitleDisplay\.className\s*=\s*["']toDoTitleDisplay["']/);
    });

    it('the span is inserted immediately before #toDoInput, after the leading controls', () => {
        // DOM order matters for the visual title slot — the span needs to
        // occupy the same flex column the input does. The checkbox, phase
        // badge, and status glyph all insertBefore(#toDoInput), so the span
        // must be slotted in AFTER them (also via insertBefore) or it strands
        // ahead of the checkbox while the edit-mode input sits after the badge,
        // making read↔edit visibly reorder the row. Superseded criterion: the
        // span used to be appended before the input at construction, which the
        // later insertBefore calls then split apart.
        const fnIdx = toDoRow.indexOf('export function buildToDoRow');
        const fn = toDoRow.slice(fnIdx);
        // The span is never plain-appended anymore — that was the bug.
        expect(fn).not.toMatch(/toDoChild\.appendChild\(toDoTitleDisplay\)/);
        const spanInsertIdx = fn.indexOf('toDoChild.insertBefore(toDoTitleDisplay, toDoInput)');
        const inputAppendIdx = fn.indexOf('toDoChild.appendChild(toDoInput)');
        const checkboxIdx = fn.indexOf('wireCheckbox(');
        const indicatorIdx = fn.indexOf('toDoChild.insertBefore(descIndicator, toDoInput)');
        const badgeIdx = fn.indexOf('buildStatusLabel(');
        expect(spanInsertIdx).toBeGreaterThan(-1);
        // The span slot is established after the input exists and after every
        // leading control has been inserted ahead of the input.
        expect(spanInsertIdx).toBeGreaterThan(inputAppendIdx);
        expect(spanInsertIdx).toBeGreaterThan(checkboxIdx);
        expect(spanInsertIdx).toBeGreaterThan(indicatorIdx);
        expect(spanInsertIdx).toBeGreaterThan(badgeIdx);
    });

    it('the span seeds its textContent from item.tit on construction', () => {
        expect(toDoRow).toMatch(/toDoTitleDisplay\.textContent\s*=\s*item\.tit\s*\|\|\s*["']["']/);
    });

    it('blank placeholder rows hide the span via inline display:none', () => {
        // The input's "Add a task — press Enter" placeholder is the
        // affordance on a blank row; the span would otherwise paint as
        // an empty element competing with the input for the visual slot.
        expect(toDoRow).toMatch(
            /if\s*\(\s*!item\.tit\s*\)\s*toDoTitleDisplay\.style\.display\s*=\s*["']none["']/
        );
    });
});


describe('span textContent stays in sync with item.tit', () => {

    const toDoRow = read('toDoRow.js');

    // Each of these four write sites mutates item.tit and so must also
    // update the span so the visible title doesn't drift from the model.
    // The acceptance criteria call this out explicitly: "Typing in the
    // input updates the displayed title on blur."

    it('Enter-commit handler updates toDoTitleDisplay.textContent', () => {
        const commitIdx = toDoRow.indexOf('toDoInput keydown — Enter to commit title');
        expect(commitIdx).toBeGreaterThan(-1);
        const block = toDoRow.slice(commitIdx, commitIdx + 2500);
        expect(block).toMatch(/toDoTitleDisplay\.textContent\s*=\s*val/);
    });

    it('Enter-commit handler clears the inline display:none on first commit', () => {
        // The blank-row hide is set inline at construction; without
        // explicitly clearing it, a row that started as a placeholder
        // would never surface its span on mobile after commit.
        const commitIdx = toDoRow.indexOf('toDoInput keydown — Enter to commit title');
        const block = toDoRow.slice(commitIdx, commitIdx + 2500);
        expect(block).toMatch(/toDoTitleDisplay\.style\.display\s*=\s*["']["']/);
    });

    it('keyup persistence handler updates the span when val is non-empty', () => {
        const keyupIdx = toDoRow.indexOf('toDoInput keyup');
        expect(keyupIdx).toBeGreaterThan(-1);
        const block = toDoRow.slice(keyupIdx, keyupIdx + 1500);
        expect(block).toMatch(/toDoTitleDisplay\.textContent\s*=\s*val/);
    });

    it('blur snap-back path updates the span to item.tit', () => {
        const blurIdx = toDoRow.indexOf('toDoInput.addEventListener("blur"');
        expect(blurIdx).toBeGreaterThan(-1);
        const block = toDoRow.slice(blurIdx, blurIdx + 800);
        expect(block).toMatch(/toDoTitleDisplay\.textContent\s*=\s*item\.tit/);
    });

    it('Escape revert handler updates the span to savedTitle', () => {
        // The Escape branch lives in a second keydown listener on
        // toDoInput further down in the function. Grep for the savedTitle
        // restoration block and assert the span is restored alongside.
        const escIdx = toDoRow.indexOf('Escape on the title cancels');
        expect(escIdx).toBeGreaterThan(-1);
        const block = toDoRow.slice(escIdx, escIdx + 1200);
        expect(block).toMatch(/toDoTitleDisplay\.textContent\s*=\s*savedTitle/);
    });
});


describe('CSS surfaces the span on phones and tablets', () => {

    const css = read('style.css');

    // Every top-level media block whose rules show the span on committed rows,
    // with the widths it covers.
    function spanBlocks() {
        const re = /^@media ([^{]+?) \{\n[\s\S]*?^\}/gm;
        const shown = /#toDoChild:not\(\[data-original-blank="true"\]\)\s+\.toDoTitleDisplay\s*\{[^}]*display:/;
        return Array.from(css.matchAll(re))
            .filter((m) => shown.test(m[0]))
            .map((m) => {
                const min = m[1].match(/min-width:\s*(\d+)px/);
                const max = m[1].match(/max-width:\s*(\d+)px/);
                return {
                    text: m[0],
                    min: min ? Number(min[1]) : 0,
                    max: max ? Number(max[1]) : Infinity,
                };
            });
    }

    // The block that shows the span on two lines, up to 1023px.
    function titleBlock() {
        const block = spanBlocks().find((b) => b.min === 0 && b.max === 1023);
        expect(block).toBeTruthy();
        return block.text;
    }

    it('the span is hidden by default at the top-level cascade', () => {
        // Default display:none; the ≤1023px title block and the ≥1024px
        // rail block flip it on for committed rows, each in its own way.
        expect(css).toMatch(/\.toDoTitleDisplay\s*\{[\s\S]{0,80}display:\s*none/);
    });

    it('no width is left without a rule for the span', () => {
        // From 421 to 1023px nothing used to show the span, so those rows
        // showed the raw input, which cuts a long title off with no ellipsis.
        const blocks = spanBlocks();
        const bare = [];
        for (let width = 320; width <= 1400; width++) {
            const covering = blocks.filter((b) => b.min <= width && width <= b.max);
            if (covering.length !== 1) bare.push(width);
        }
        expect(bare).toEqual([]);
    });

    it('the ≤1023px title block shows the span on committed rows', () => {
        const block = titleBlock();
        // The span is surfaced as a -webkit-box (line-clamp needs that
        // display value); it's still a shown, laid-out element on the row.
        expect(block).toMatch(
            /#toDoChild:not\(\[data-original-blank="true"\]\)\s+\.toDoTitleDisplay\s*\{[\s\S]{0,400}display:\s*-webkit-box/
        );
    });

    it('collapsed span clamps the title to two lines', () => {
        // Superseded criterion: the collapsed row used to truncate to a
        // single ellipsis line; it now clamps to two lines so a long task
        // reads without a tap-to-expand. -webkit-box + line-clamp:2 +
        // overflow:hidden paints the ellipsis on the 2nd line, and the
        // ~1.45 line-height keeps both lines inside the fixed row height.
        const block = titleBlock();
        const spanRule = block.match(
            /#toDoChild:not\(\[data-original-blank="true"\]\)\s+\.toDoTitleDisplay\s*\{([\s\S]{0,600}?)\}/
        );
        expect(spanRule).toBeTruthy();
        const body = spanRule[1];
        expect(body).toMatch(/display:\s*-webkit-box/);
        expect(body).toMatch(/-webkit-line-clamp:\s*2/);
        expect(body).toMatch(/-webkit-box-orient:\s*vertical/);
        expect(body).toMatch(/overflow:\s*hidden/);
        expect(body).toMatch(/line-height:\s*1\.45/);
    });

    it('active mobile-read row unclamps the span so titles wrap multi-line', () => {
        // The four properties together (white-space:normal, overflow:visible,
        // text-overflow:clip, line-height:1.4) are what take the span from
        // single-line ellipsis to wrapped paragraph rendering.
        const block = titleBlock();
        const activeRule = block.match(
            /#toDoChild\[data-mobile-read="true"\][^{]*\.toDoTitleDisplay\s*\{([\s\S]{0,400}?)\}/
        );
        expect(activeRule).toBeTruthy();
        const body = activeRule[1];
        expect(body).toMatch(/white-space:\s*normal/);
        expect(body).toMatch(/overflow:\s*visible/);
        expect(body).toMatch(/text-overflow:\s*clip/);
        expect(body).toMatch(/line-height:\s*1\.4/);
    });

    it('the input is opacity-hidden and pulled out of normal flow on committed rows', () => {
        // Hide-via-opacity keeps the input in the layout flow so the
        // existing focus management (focus(), setSelectionRange, blur
        // listeners) still works. Position:absolute lifts it off the
        // span so clicks fall through to the row click handler.
        const block = titleBlock();
        const inputRule = block.match(
            /#toDoChild:not\(\[data-original-blank="true"\]\)\s+#toDoInput\s*\{([\s\S]{0,400}?)\}/
        );
        expect(inputRule).toBeTruthy();
        const body = inputRule[1];
        expect(body).toMatch(/opacity:\s*0/);
        expect(body).toMatch(/position:\s*absolute/);
        expect(body).toMatch(/pointer-events:\s*none/);
    });

    it('the input becomes visible when the row carries data-title-edit', () => {
        // Second tap on the active row sets data-title-edit="true" on
        // #toDoChild before calling toDoInput.focus() — at that moment
        // the span hides and the input takes over the visual slot for
        // editing. The previous implementation keyed the swap on the
        // input's own :focus and the row's :focus-within, which broke
        // because the first-tap descToggle.click() landed focus on the
        // synthetic button and so spuriously matched :focus-within,
        // hiding the title behind an empty band before the input had
        // received focus. The attribute-keyed swap eliminates that race.
        const block = titleBlock();
        const inputEditRule = block.match(
            /#toDoChild\[data-title-edit="true"\]:not\(\[data-original-blank="true"\]\)\s+#toDoInput\s*\{([\s\S]{0,400}?)\}/
        );
        expect(inputEditRule).toBeTruthy();
        const body = inputEditRule[1];
        expect(body).toMatch(/opacity:\s*1/);
        expect(body).toMatch(/position:\s*static/);
        expect(body).toMatch(/pointer-events:\s*auto/);
        // Sibling cascade hides the span when the row is in edit mode.
        expect(block).toMatch(
            /#toDoChild\[data-title-edit="true"\]:not\(\[data-original-blank="true"\]\)\s+\.toDoTitleDisplay\s*\{[\s\S]{0,120}display:\s*none/
        );
        // The buggy :focus-within rule on .toDoTitleDisplay must be gone
        // — its presence was the root cause of the read-mode title vanish.
        expect(block).not.toMatch(
            /#toDoChild:not\(\[data-original-blank="true"\]\):focus-within\s+\.toDoTitleDisplay/
        );
        // The companion :focus rule that un-hid the input is also gone
        // — replaced by the attribute-keyed rule above.
        expect(block).not.toMatch(
            /#toDoChild:not\(\[data-original-blank="true"\]\)\s+#toDoInput:focus\s*\{/
        );
    });

    it('a row in read mode does not show the span while its title is edited', () => {
        // A mouse click on a row in read mode opens the input with
        // data-mobile-read still set. The read rule comes after the edit
        // rule, so without the exclusion it showed the title twice.
        const block = titleBlock();
        const readRules = block.match(/#toDoChild\[data-mobile-read="true"\][^{,]*\.toDoTitleDisplay\s*\{/g);
        expect(readRules).toHaveLength(1);
        expect(readRules[0]).toContain(':not([data-title-edit="true"])');
    });

    it('the global ≤420px ellipsis rule on #toDoInput is preserved', () => {
        // The title rules moved to the ≤1023px block; this one stayed at
        // 420px, where the blank row's input still uses it.
        const phoneIdx = css.indexOf('@media (max-width: 420px)');
        const phoneBlock = css.slice(phoneIdx);
        expect(phoneBlock).toMatch(
            /#toDoInput\s*\{[\s\S]{0,200}text-overflow:\s*ellipsis[\s\S]{0,200}white-space:\s*nowrap/
        );
    });
});
