import { useDeferredValue, useState } from 'react';

/**
 * Search as every tool does it: a name matches when it contains the text, ignoring case and the spaces around it.
 * Searching only filters what is shown; what a tool acts on is still what is selected.
 */
export function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** [q] is normalized (normalizeQuery); an empty one matches everything. */
export function nameMatches(name: string, q: string): boolean {
  return q === '' || name.toLowerCase().includes(q);
}

/** How well a name matches [q], best first: 0 the whole name, 1 its start, 2 anywhere in it. */
export function matchRank(name: string, q: string): number {
  const lower = name.toLowerCase();
  return lower === q ? 0 : lower.startsWith(q) ? 1 : 2;
}

/** The text field's value, and the normalized query the list filters by (deferred, so typing stays smooth). */
export function useSearch() {
  const [query, setQuery] = useState('');
  const q = normalizeQuery(useDeferredValue(query));
  return { query, setQuery, q, searching: q !== '' };
}
