/** Minimal deterministic task decomposition contract; planning intelligence remains host/model work. */
export function normalizeBreakdown(items = []) {
  return items.map((item, index) => ({ id: item.id ?? `I-${index + 1}`, title: String(item.title ?? ''), scope: [...(item.scope ?? [])], deps: [...(item.deps ?? [])], verification: [...(item.verification ?? [])] }));
}
