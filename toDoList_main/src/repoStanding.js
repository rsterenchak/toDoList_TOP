// Where one repo stands: what runs there, what is held, what merged lately, which build is the newest and what is tested, in the words the Pipeline view shows.
//
// readStanding() works on plain data and touches no page. Every fact it returns is
// { label, figure, detail, tail, tone, tailTone, title }: `figure` is the number or word
// that stands out, `detail` may be cut short, and `tail` may not. A tone is '', 'amber' or
// 'danger', and `title` is a name that the words leave out or that can be cut. Now also
// has `state` ('running' or 'queued') while there is a run, and Tested has `shares`, how
// many checks stand in each state. Held has `week`, how the repo's runs of the last 7 days
// went, null until that is known.
import { formatElapsed } from './runBanner.js';
import { isInBuild } from './testChecks.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// The onboard shapes whose merges go live by themselves.
const LIVE_SHAPES = ['build-pipeline', 'served-from-source'];

function buildFact(label, figure, rest) {
    return Object.assign({
        label: label, figure: String(figure), detail: '', tail: '', tone: '', tailTone: '', title: '',
    }, rest);
}

function joinParts(parts) {
    return parts.filter(Boolean).join(' · ');
}

function describeAge(ms) {
    if (ms < HOUR_MS) return Math.max(1, Math.floor(ms / MINUTE_MS)) + ' min';
    if (ms < 2 * DAY_MS) return Math.floor(ms / HOUR_MS) + ' h';
    return Math.floor(ms / DAY_MS) + ' days';
}

// A time of day for today, a short date before that, '' for no time at all.
function describeMoment(iso, now) {
    const moment = new Date(iso || NaN);
    if (isNaN(moment)) return '';
    return moment.toDateString() === new Date(now).toDateString()
        ? moment.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        : moment.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

// '54%', of the share summarizeHeld() gives.
export function formatShare(share) {
    return Math.round(share * 100) + '%';
}

function newestBy(list, field) {
    return list.reduce(function(newest, entry) {
        return newest && Date.parse(newest[field]) >= Date.parse(entry[field]) ? newest : entry;
    }, null);
}

function readNow(input, now) {
    const ready = input.ready === null ? '' : input.ready + ' ready';
    const run = input.runs.find(function(r) { return r.running; }) || input.runs[0];
    if (!run) return buildFact('Now', 'Nothing running', { tail: ready });
    const elapsed = typeof run.startedAt === 'number' ? formatElapsed(now - run.startedAt) : '';
    return buildFact('Now', run.running ? 'Running' : 'Queued', {
        state: run.running ? 'running' : 'queued',
        detail: run.title,
        tail: joinParts([elapsed, ready]),
        title: run.title,
    });
}

// { figure, unit, runs, waits, days }: '54%', 'held first', '15 of 28 runs', 'waited 3 min,
// longest 1 h' and the seven days of `held`, a summarizeHeld() answer. With no run to take
// a share of, `figure` says so in words and the rest is empty.
function readWeek(held) {
    const week = { figure: 'No runs this week', unit: '', runs: '', waits: '', days: [] };
    if (held.share === null) {
        if (held.failed) week.figure = held.failed + (held.failed === 1 ? ' run failed' : ' runs failed');
        return week;
    }
    const judged = held.merged + held.held;
    return {
        figure: formatShare(held.share),
        unit: 'held first',
        runs: held.held + ' of ' + judged + (judged === 1 ? ' run' : ' runs'),
        waits: held.medianWaitMs === null ? ''
            : 'waited ' + describeAge(held.medianWaitMs) + ', longest ' + describeAge(held.longestWaitMs),
        days: held.days,
    };
}

function readHeld(input, now) {
    const held = input.waiting.filter(function(entry) { return entry.phase === 'held'; });
    const stuckCount = input.waiting.length - held.length;
    const ends = held.map(function(entry) { return Date.parse(entry.endedAt); }).filter(Number.isFinite);
    const oldest = ends.length ? 'oldest ' + describeAge(now - Math.min(...ends)) : '';
    const week = input.heldWeek ? readWeek(input.heldWeek) : null;
    // The week makes the line long. Its count is then whole in the figure, so only the age is cut.
    return buildFact('Held', week ? held.length + ' held' : held.length, {
        week: week,
        detail: week ? oldest && '· ' + oldest : joinParts(['held', oldest]),
        tail: stuckCount ? stuckCount + ' stuck' : '',
        tone: held.length ? 'amber' : '',
        tailTone: 'danger',
    });
}

function readMerged(input, now) {
    const newest = newestBy(input.shipped, 'shippedAt');
    if (!newest) return buildFact('Merged', 'None yet');
    const recent = input.shipped.filter(function(item) { return now - Date.parse(item.shippedAt) <= DAY_MS; });
    return buildFact('Merged', recent.length, {
        detail: 'in 24 h',
        tail: 'last ' + describeMoment(newest.shippedAt, now),
        title: newest.tit,
    });
}

function readBuild(input, now) {
    const newest = newestBy(input.builds, 'committed_at');
    if (!newest) {
        return LIVE_SHAPES.includes(input.shape)
            ? buildFact('Live', 'Live after each merge')
            : buildFact('Build', 'No build recorded');
    }
    // An older build may name an entry that the newest one doesn't list.
    const later = input.shipped.filter(function(item) {
        return !input.builds.some(function(build) { return isInBuild(build, item.entryId, item.shippedAt); });
    });
    return buildFact('Build', newest.build, {
        detail: describeMoment(newest.uploaded_at, now),
        tail: later.length ? later.length + ' merged after it' : 'holds every merge',
        tailTone: later.length ? 'amber' : '',
    });
}

// A pass from before `tested_on` was recorded was marked by hand, so it counts as the phone.
function readCheckState(check) {
    if (!check.result) return 'untried';
    if (check.result === 'fails') return 'fails';
    return check.testedOn === 'simulator' ? 'simulator' : 'phone';
}

function readTested(input) {
    const shares = { phone: 0, simulator: 0, untried: 0, fails: 0 };
    const checks = input.checks.filter(function(check) { return check.result !== 'skipped'; });
    checks.forEach(function(check) { shares[readCheckState(check)] += 1; });
    if (!checks.length) {
        return input.reviewCount
            ? buildFact('Tested', input.reviewCount, { detail: 'merged, not reviewed', shares: shares })
            : buildFact('Tested', 'Nothing to test', { shares: shares });
    }
    return buildFact('Tested', shares.phone, {
        detail: joinParts(['phone', shares.simulator + ' simulator', shares.untried + ' not tried']),
        tail: shares.fails ? shares.fails + ' don\'t work' : '',
        tailTone: 'danger',
        shares: shares,
    });
}

// input:
//   runs         — the repo's runs in flight, as { running, title, startedAt }
//   ready        — how many of its entries are ready to run, null while that is not known
//   waiting      — its held and stuck entries, as { phase, endedAt }, the time its run ended
//   heldWeek     — summarizeHeld()'s answer for its last 7 days, null while that is not known
//   shipped      — its items that have shipped, accepted or not
//   builds       — its rows of `app_builds`
//   checks       — the checks Testing lists for it
//   reviewCount  — how many of its merged entries wait for Accept outside Testing
//   shape        — its inject target's onboard shape
export function readStanding(input, now) {
    return {
        now: readNow(input, now),
        held: readHeld(input, now),
        merged: readMerged(input, now),
        build: readBuild(input, now),
        tested: readTested(input),
    };
}
