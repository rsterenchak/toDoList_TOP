import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The shared "is a run in flight for this project" check. The queue store is
// stubbed down to the rows it reports; the local records are the real ones.
const h = vi.hoisted(() => ({ inFlight: [] }));
vi.mock('../src/agentQueueStore.js', () => ({ getInFlightRuns: () => h.inFlight }));

import {
    describeEntryRunBlock, describeProjectRunLock, isEntryRunBlocked, isProjectRunLocked,
} from '../src/runLock.js';
import { writeActiveRedeploy, writeActiveRun } from '../src/runState.js';

const MINUTE = 60 * 1000;
const NOW = Date.parse('2026-12-25T12:00:00Z');
const RUN_LOCKED = 'A run is already in progress for this project';

function queueRun(minutesAgo, over) {
    return Object.assign({
        id: 'q1', projectName: 'Alpha', state: 'running', createdAt: NOW - minutesAgo * MINUTE,
        startedAt: null, correlationId: 'c1',
    }, over);
}

beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    localStorage.clear();
    h.inFlight = [];
});

afterEach(() => { vi.useRealTimers(); });

describe('isProjectRunLocked', () => {
    it('is false with nothing in flight', () => {
        expect(isProjectRunLocked('Alpha')).toBe(false);
        expect(describeProjectRunLock('Alpha')).toBe('');
    });

    it('is true for a run this device started', () => {
        writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: NOW });
        expect(isProjectRunLocked('Alpha')).toBe(true);
        expect(isProjectRunLocked('Beta')).toBe(false);
        expect(describeProjectRunLock('Alpha')).toBe(RUN_LOCKED);
    });

    it('is true during a redeploy, which has its own wording', () => {
        writeActiveRedeploy('Alpha', { startedAt: NOW });
        expect(isProjectRunLocked('Alpha')).toBe(true);
        expect(describeProjectRunLock('Alpha')).toBe('A redeploy is in progress for this project');
    });

    it.each(['dispatched', 'running'])('is true for a %s run another device started', (state) => {
        h.inFlight = [queueRun(4, { state })];
        expect(isProjectRunLocked('Alpha')).toBe(true);
        expect(describeProjectRunLock('Alpha')).toBe(RUN_LOCKED);
    });

    it('ignores a queue run of another project', () => {
        h.inFlight = [queueRun(4, { projectName: 'Beta' })];
        expect(isProjectRunLocked('Alpha')).toBe(false);
    });

    it('still holds after 25 minutes, when the local record has expired', () => {
        writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: NOW });
        h.inFlight = [queueRun(0)];
        vi.setSystemTime(NOW + 25 * MINUTE);
        expect(isProjectRunLocked('Alpha')).toBe(true);
    });

    it('lets go of a queue run older than 90 minutes', () => {
        h.inFlight = [queueRun(90)];
        expect(isProjectRunLocked('Alpha')).toBe(true);
        h.inFlight = [queueRun(91)];
        expect(isProjectRunLocked('Alpha')).toBe(false);
    });

    it('holds for an older queue run that was seen alive since', () => {
        h.inFlight = [queueRun(95, { aliveAt: NOW - MINUTE })];
        expect(isProjectRunLocked('Alpha')).toBe(true);
    });
});

describe('isEntryRunBlocked', () => {
    it('is false for a run this device started and for one in the queue, which it waits behind', () => {
        writeActiveRun('Alpha', { correlationId: 'c1', dispatchedAt: NOW });
        h.inFlight = [queueRun(1)];
        expect(isProjectRunLocked('Alpha')).toBe(true);
        expect(isEntryRunBlocked('Alpha')).toBe(false);
        expect(describeEntryRunBlock('Alpha')).toBe('');
    });

    it('is true during the project\'s own redeploy', () => {
        writeActiveRedeploy('Alpha', { startedAt: NOW });
        expect(isEntryRunBlocked('Alpha')).toBe(true);
        expect(isEntryRunBlocked('Beta')).toBe(false);
        expect(describeEntryRunBlock('Alpha')).toBe('A redeploy is in progress for this project');
    });
});
