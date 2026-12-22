import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { docFromOutline, parseOutline } from '../src/core/outline'

// a real 1x1 PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

async function fresh() {
  globalThis.indexedDB = new IDBFactory()
  vi.resetModules()
  const storage = await import('../src/io/storage')
  const { storeLocal } = await import('../src/sync/cloudLocal')
  return { storage, local: storeLocal() }
}

const mapWithImage = () => {
  const d = docFromOutline(parseOutline('# Pics\n- Cat'))
  const cat = Object.values(d.nodes).find((n) => n.text === 'Cat')!
  cat.image = { src: PNG, w: 1, h: 1 }
  d.meta.updatedAt = 1000
  return d
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})

describe('storeLocal (browser)', () => {
  it('ids lists the maps and remove deletes one', async () => {
    const { storage, local } = await fresh()
    const a = docFromOutline(parseOutline('# A'))
    const b = docFromOutline(parseOutline('# B'))
    await storage.store.save(storage.prepareForSave(a))
    await storage.store.save(storage.prepareForSave(b))
    expect((await local.ids()).sort()).toEqual([a.meta.id, b.meta.id].sort())
    await local.remove(a.meta.id)
    expect(await local.ids()).toEqual([b.meta.id])
    expect(await local.readText(a.meta.id)).toBeNull()
  })

  it('readText gives the file text with image names, and the image bytes are readable', async () => {
    const { storage, local } = await fresh()
    const d = mapWithImage()
    await storage.store.save(storage.prepareForSave(d))
    const text = (await local.readText(d.meta.id))!
    const names = local.assetNames(text)
    expect(names).toHaveLength(1)
    expect(names[0]).toMatch(/^[0-9a-f]{64}\.png$/)
    expect(text).not.toContain('data:image') // the file never holds the picture itself
    expect(await local.hasAsset(names[0])).toBe(true)
    const bytes = await local.readAsset(names[0])
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47])
  })

  it('writeText then readText round-trips, with the image coming back as a picture', async () => {
    const { storage, local } = await fresh()
    const d = mapWithImage()
    await storage.store.save(storage.prepareForSave(d))
    const text = (await local.readText(d.meta.id))!
    await local.remove(d.meta.id)
    await local.writeText(d.meta.id, text) // the image file is still there
    expect(await local.readText(d.meta.id)).toBe(text)
    const back = await storage.store.load(d.meta.id)
    const cat = Object.values(back!.nodes).find((n) => n.text === 'Cat')!
    expect(cat.image?.src).toBe(PNG)
  })

  it('writeNewAsset stores the bytes under the name', async () => {
    const { local } = await fresh()
    const name = 'a'.repeat(64) + '.png'
    expect(await local.hasAsset(name)).toBe(false)
    await local.writeAsset(name, new Uint8Array([1, 2, 3]))
    expect(Array.from(await local.readAsset(name))).toEqual([1, 2, 3])
  })

  it('writeText keeps the updatedAt of the file (a sync is not an edit)', async () => {
    const { storage, local } = await fresh()
    const d = docFromOutline(parseOutline('# Dated'))
    d.meta.updatedAt = 123456
    await storage.store.save(storage.prepareForSave(d))
    const text = (await local.readText(d.meta.id))!
    await local.remove(d.meta.id)
    await local.writeText(d.meta.id, text)
    expect((await storage.store.load(d.meta.id))!.meta.updatedAt).toBe(123456)
  })
})
