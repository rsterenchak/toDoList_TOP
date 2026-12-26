// Which linked repos count as enabled: the rule and the count behind the Pipeline view's Repos section.
//
// deps.getTargets() returns the cached inject targets.

// Rows from before the `enabled` column carry no value and count as enabled.
// The registry's '*' row holds the model defaults and is never a repo.
export function enabledTargets(deps) {
    return deps.getTargets().filter(function(t) {
        return t && t.enabled !== false && t.repo !== '*';
    });
}

export function countEnabledRepos(deps) {
    return enabledTargets(deps).length;
}
