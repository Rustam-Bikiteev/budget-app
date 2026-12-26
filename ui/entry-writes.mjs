import { api, state, upsert } from '../shared/core.js';
import { contextToken } from '../shared/period-state.mjs';

export async function writeEntryPatch(eid, patch) {
  const monthId = state.monthId, context = contextToken;
  const current = state.entries.find(row => row.id === eid);
  if (!current) return false;
  const saved = await api.updateEntry(eid, patch, current.revision);
  if (context !== contextToken || state.monthId !== monthId) return; // confirmed in another period
  const entry = state.entries.find(row => row.id === eid);
  if (!entry) return false;
  if (Number(saved?.revision) < Number(entry.revision)) return false;
  upsert(state.entries, { ...entry, ...patch, ...saved });
  return true;
}

export async function createBlankEntry(type, cat) {
  const monthId = state.monthId, context = contextToken;
  const entry = await api.createEntry({
    month_id: monthId, type, category: cat, name: '', planned: 0, actual: 0,
  });
  if (context !== contextToken || state.monthId !== monthId) return;
  upsert(state.entries, entry);
  return entry;
}
