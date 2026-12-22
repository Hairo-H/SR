/** Build the structured information Core must preserve across a host compaction. */
export function createMemorySnapshot({ task, projectConstraints = [], decisions = [], ledger = [] } = {}) {
  return {
    current_task: task ?? null,
    project_constraints: [...projectConstraints],
    decisions: [...decisions],
    changed_files: [...(task?.changedFiles ?? [])],
    verification_results: [...(task?.verification ?? [])],
    unresolved_issues: [...(task?.unresolved ?? [])],
    ledger: [...ledger],
  };
}
