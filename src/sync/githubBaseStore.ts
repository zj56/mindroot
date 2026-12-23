/**
 * What GitHub sync last agreed on, kept next to the cloud sync base in IndexedDB (`syncbase` store) under a
 * namespace for each repository/branch/folder. Never synced and never exported; if lost, the next run still
 * merges without a base.
 */
import { idbTx } from '../io/storage'
import type { GitHubBaseEntry, GitHubBaseStore } from './github'

const prefixOf = (namespace: string) => `gh:${namespace}:map:`

export function idbGitHubBaseStore(namespace: string): GitHubBaseStore {
  const prefix = prefixOf(namespace)
  const read = (id: string) => idbTx<GitHubBaseEntry | undefined>('syncbase', 'readonly', (s) => s.get(prefix + id))
  const write = async (key: string, value: unknown) => void (await idbTx('syncbase', 'readwrite', (s) => s.put(value, key)))
  return {
    get: async (id) => (await read(id)) ?? null,
    set: (id, v) => write(prefix + id, v),
    delete: async (id) => void (await idbTx('syncbase', 'readwrite', (s) => s.delete(prefix + id))),
    ids: async () =>
      (await idbTx<IDBValidKey[]>('syncbase', 'readonly', (s) => s.getAllKeys()))
        .map(String)
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length)),
  }
}

/** Forget the base of one repository/branch/folder (switching targets or signing out). */
export async function clearGitHubBase(namespace: string): Promise<void> {
  const prefix = prefixOf(namespace)
  const keys = (await idbTx<IDBValidKey[]>('syncbase', 'readonly', (s) => s.getAllKeys())).map(String).filter((k) => k.startsWith(prefix))
  for (const key of keys) await idbTx('syncbase', 'readwrite', (s) => s.delete(key))
}
