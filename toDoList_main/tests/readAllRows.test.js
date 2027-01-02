import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { serveRows } from './answerInParts.js';
import { supabase } from '../src/supabaseClient.js';
import { readAllRows } from '../src/readAllRows.js';
import { listLogic } from '../src/listLogic.js';

// Supabase gives 1,000 rows at most per request and says nothing about the rest, so a
// read of more goes out in parts.

const FAILED = { message: 'Failed to fetch' };

function makeRows(count) {
    return Array.from({ length: count }, (_, i) => ({ id: 'r' + i }));
}

describe('readAllRows', () => {
    let requests;
    let sorts;

    // A table that answers one range at a time. `answer` may replace a part's rows.
    function table(rows, answer) {
        return () => {
            const sort = [];
            const query = {
                order: (column) => { sort.push(column); return query; },
                range: (from, to) => {
                    requests.push([from, to]);
                    sorts.push(sort);
                    return (answer && answer(from)) || serveRows(rows).range(from, to);
                },
            };
            return query;
        };
    }

    beforeEach(() => {
        requests = [];
        sorts = [];
    });

    it('brings 2,500 rows back whole, once each and in order', async () => {
        const rows = makeRows(2500);
        expect(await readAllRows(table(rows))).toEqual({ data: rows, error: null });
        expect(requests).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
    });

    it('sorts every part by id, after the query\'s own sort', async () => {
        const build = table(makeRows(1500));
        await readAllRows(() => build().order('position'));
        expect(sorts).toEqual([['position', 'id'], ['position', 'id']]);
    });

    it('fails when the second part fails', async () => {
        const answer = (from) => from === 1000 && Promise.resolve({ data: null, error: FAILED });
        expect(await readAllRows(table(makeRows(2500), answer))).toEqual({ data: null, error: FAILED });
        expect(requests).toHaveLength(2);
    });

    it('takes one request for 10 rows, and for none', async () => {
        expect((await readAllRows(table(makeRows(10)))).data).toHaveLength(10);
        expect(requests).toHaveLength(1);
        expect(await readAllRows(table([]))).toEqual({ data: [], error: null });
        expect(requests).toHaveLength(2);
    });

    it('ends on an empty part when the last full one held everything', async () => {
        expect((await readAllRows(table(makeRows(1000)))).data).toHaveLength(1000);
        expect(requests).toHaveLength(2);
    });

    it('keeps a row once when one added in between pushes it into the next part', async () => {
        const rows = makeRows(1200);
        const answer = (from) => from === 1000 && Promise.resolve({ data: rows.slice(999), error: null });
        expect((await readAllRows(table(rows, answer))).data).toEqual(rows);
    });
});

describe('a sync with more than 1,000 tasks', () => {
    const PROJECT = { id: 'p1', name: 'Big', position: 0 };
    const todos = Array.from({ length: 1201 }, (_, i) => ({
        id: 't' + i, project_id: 'p1', title: 'Task ' + i, position: i + 1, completed: false,
    }));
    let secondPartFails;

    beforeEach(() => {
        listLogic._reset();
        secondPartFails = false;
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
            data: { session: { user: { id: 'user-1' } } }, error: null,
        });
        vi.spyOn(supabase, 'from').mockImplementation((name) => {
            const query = serveRows(name === 'todos' ? todos : [PROJECT]);
            const read = query.range;
            query.range = (from, to) => (secondPartFails && from === 1000
                ? Promise.resolve({ data: null, error: FAILED })
                : read(from, to));
            query.select = () => query;
            query.eq = () => query;
            return query;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        listLogic._reset();
    });

    const titles = () => listLogic.listItems('Big').map((item) => item.tit).filter(Boolean);

    it('keeps every one, in order', async () => {
        await listLogic.hydrateFromSupabase();
        expect(titles()).toEqual(todos.map((t) => t.title));
    });

    it('removes nothing here when the second part fails', async () => {
        await listLogic.hydrateFromSupabase();
        secondPartFails = true;
        await listLogic.hydrateFromSupabase();
        expect(titles()).toHaveLength(1201);
    });
});
