// Reads every row of a Supabase query, however many there are. Supabase answers one
// request with 1,000 rows at most and doesn't say that it left any out, so the rows
// are asked for in parts of 1,000 until a part comes back short.

const PART_SIZE = 1000;

// `buildQuery` makes the query anew for each part. Resolves to `{ data, error }`, as
// one query does, and a part that fails fails the whole read. The sort by `id` comes
// after the query's own, so that rows which are equal under it stay in one order.
export async function readAllRows(buildQuery) {
    const rows = [];
    const seenIds = new Set();
    for (let from = 0; ; from += PART_SIZE) {
        const res = await buildQuery()
            .order('id', { ascending: true })
            .range(from, from + PART_SIZE - 1);
        if (res && res.error) return { data: null, error: res.error };
        const part = (res && res.data) || [];
        part.forEach(function(row) {
            // A row added between two requests pushes an earlier one into this part.
            if (seenIds.has(row.id)) return;
            seenIds.add(row.id);
            rows.push(row);
        });
        if (part.length < PART_SIZE) return { data: rows, error: null };
    }
}
