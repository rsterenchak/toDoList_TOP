// What a test's stand-in for a Supabase table answers a read with. It is awaited like
// the promise it is given, and can be sorted and asked for a part like a real query,
// which is how src/readAllRows.js reads. Every part is the whole answer, so this is for
// fewer than 1,000 rows.
export function answerInParts(answer) {
    answer.order = () => answer;
    answer.range = () => answer;
    return answer;
}

// The same for a table's rows, however many, with Supabase's limit: one request gives
// 1,000 rows at most, whatever it asks for.
export function serveRows(rows) {
    const read = (from, to) => Promise.resolve({
        data: rows.slice(from, Math.min(to + 1, from + 1000)),
        error: null,
    });
    const query = read(0, Infinity);
    query.order = () => query;
    query.range = read;
    return query;
}
