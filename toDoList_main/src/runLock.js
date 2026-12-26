// Whether a project already has a run or a redeploy in flight, which every button that starts a run asks first.
//
// A run that names one entry already in TODO.md is the exception: GitHub keeps it
// waiting behind the run that is going, so only a redeploy blocks it, and its
// buttons ask isEntryRunBlocked. Every other start asks isProjectRunLocked.
//
// It sees more than runState.js, whose record is this device's own and expires
// after 20 minutes: queue rows reach every device, so a run started elsewhere
// locks here too. It makes no Worker call. dispatchRun in inject.js asks GitHub
// before it sends anything that may not wait.
import { getInFlightRuns } from './agentQueueStore.js';
import { selectShownRuns } from './runBanner.js';
import { readActiveRun, readActiveRedeploy } from './runState.js';

const REDEPLOY_REASON = 'A redeploy is in progress for this project';

// The queue runs are the ones the Pipeline view's Running strip shows, so the
// project is locked for as long as the strip lists a run for it.
export function isProjectRunLocked(projectName) {
    if (readActiveRun(projectName) || readActiveRedeploy(projectName)) return true;
    return selectShownRuns(getInFlightRuns(), readActiveRun, Date.now()).some(function(entry) {
        return entry.run.projectName === projectName;
    });
}

// What a refused tap says, or '' when the project is free.
export function describeProjectRunLock(projectName) {
    if (!isProjectRunLocked(projectName)) return '';
    return readActiveRedeploy(projectName)
        ? REDEPLOY_REASON
        : 'A run is already in progress for this project';
}

// Whether a run that names one entry has to be refused.
export function isEntryRunBlocked(projectName) {
    return !!readActiveRedeploy(projectName);
}

// What its refused tap says, or '' when it can be sent.
export function describeEntryRunBlock(projectName) {
    return isEntryRunBlocked(projectName) ? REDEPLOY_REASON : '';
}
