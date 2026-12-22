/**
 * What Cloud sync last agreed on, kept in the browser database (IndexedDB) on every platform: for each map the
 * text and revision at the last successful sync (the *base* of the next three-way merge), and the change
 * cursor. It is never synced and never exported. If it is lost, the next run merges without a base (it still
 * loses nothing, it may only report more conflicts).
 */
import { idbTx } from '../io/storage'
import type { BaseStore } from './cloud'

const MAP = 'map:'
const CURSOR = 'meta:cursor'

const read = <T>(key: string) => idbTx<T | undefined>('syncbase', 'readonly', (s) => s.get(key))
const write = async (key: string, value: unknown) => void (await idbTx('syncbase', 'readwrite', (s) => s.put(value, key)))

export function idbBaseStore(): BaseStore {
  return {
    get: async (id) => (await read<{ text: string; rev: number }>(MAP + id)) ?? null,
    set: (id, v) => write(MAP + id, v),
    delete: async (id) => void (await idbTx('syncbase', 'readwrite', (s) => s.delete(MAP + id))),
    ids: async () => (await idbTx<IDBValidKey[]>('syncbase', 'readonly', (s) => s.getAllKeys())).map(String).filter((k) => k.startsWith(MAP)).map((k) => k.slice(MAP.length)),
    cursor: async () => (await read<number>(CURSOR)) ?? 0,
    setCursor: (n) => write(CURSOR, n),
  }
}

/** Forget everything (signing out, or switching to another account or server). */
export async function clearSyncBase(): Promise<void> {
  await idbTx('syncbase', 'readwrite', (s) => s.clear())
}
