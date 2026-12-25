// Whether a project already has a run or a redeploy in flight, which every button that starts a run asks first.
//
// It sees more than runState.js, whose record is this device's own and expires
// after 20 minutes: queue rows reach every device, so a run started elsewhere
// locks here too. It makes no Worker call. dispatchRun in inject.js asks GitHub
// before it sends anything.
import { getInFlightRuns } from './agentQueueStore.js';
import { selectShownRuns } from './runBanner.js';
import { readActiveRun, readActiveRedeploy } from './runState.js';

// The queue runs are the ones the Pipeline view's Running strip shows, so a
// button is locked for as long as the strip lists a run for its project.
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
        ? 'A redeploy is in progress for this project'
        : 'A run is already in progress for this project';
}
