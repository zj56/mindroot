import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { docFromOutline, parseOutline } from '../src/core/outline'

/** Each test gets an empty browser database and a fresh copy of the storage module (it keeps the open database). */
async function fresh() {
  globalThis.indexedDB = new IDBFactory()
  vi.resetModules()
  const storage = await import('../src/io/storage')
  const base = await import('../src/sync/baseStore')
  return { storage, ...base }
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})

describe('idbBaseStore', () => {
  it('set_get_delete_round_trip', async () => {
    const { idbBaseStore } = await fresh()
    const s = idbBaseStore()
    expect(await s.get('m1')).toBeNull()
    await s.set('m1', { text: 'سلام\n', rev: 3 })
    expect(await s.get('m1')).toEqual({ text: 'سلام\n', rev: 3 })
    await s.set('m1', { text: 'newer', rev: 4 })
    expect(await s.get('m1')).toEqual({ text: 'newer', rev: 4 })
    await s.delete('m1')
    expect(await s.get('m1')).toBeNull()
  })

  it('cursor_defaults_to_0', async () => {
    const { idbBaseStore } = await fresh()
    const s = idbBaseStore()
    expect(await s.cursor()).toBe(0)
    await s.setCursor(42)
    expect(await s.cursor()).toBe(42)
  })

  it('ids lists the maps with a base and never the cursor', async () => {
    const { idbBaseStore } = await fresh()
    const s = idbBaseStore()
    await s.setCursor(5)
    await s.set('b', { text: '', rev: 2 })
    await s.set('a', { text: 'x', rev: 1 })
    expect((await s.ids()).sort()).toEqual(['a', 'b'])
  })

  it('clearSyncBase forgets every base and the cursor', async () => {
    const { idbBaseStore, clearSyncBase } = await fresh()
    const s = idbBaseStore()
    await s.set('a', { text: 'x', rev: 1 })
    await s.setCursor(9)
    await clearSyncBase()
    expect(await s.ids()).toEqual([])
    expect(await s.cursor()).toBe(0)
  })

  it('survives_db_upgrade_from_version_3', async () => {
    // a browser that has the database of the last release (version 3, no sync store) and one map in it
    const doc = JSON.parse(JSON.stringify(docFromOutline(parseOutline('# Old map\n- Idea'))))
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('mindroot', 3)
      req.onupgradeneeded = () => {
        for (const name of ['maps', 'assets', 'templates']) req.result.createObjectStore(name)
      }
      req.onsuccess = () => {
        const db = req.result
        const tx = db.transaction('maps', 'readwrite')
        tx.objectStore('maps').put(doc, doc.meta.id)
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onerror = () => reject(tx.error)
      }
      req.onerror = () => reject(req.error)
    })
    vi.resetModules()
    const storage = await import('../src/io/storage')
    const { idbBaseStore } = await import('../src/sync/baseStore')
    const old = await storage.store.load(doc.meta.id)
    expect(old?.meta.title).toBe('Old map') // the map of the old version is still there
    const s = idbBaseStore()
    await s.set('x', { text: 't', rev: 1 })
    expect(await s.get('x')).toEqual({ text: 't', rev: 1 })
  })
})
