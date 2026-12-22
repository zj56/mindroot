/** A simulated device for the cloud sync tests: its map files, its image files and its merge base, all in memory. */
import { produce } from 'immer'
import { parseDocText, serializeDoc } from '../../src/core/format'
import { docFromOutline, parseOutline, sanitizeDoc } from '../../src/core/outline'
import type { MapDoc } from '../../src/core/types'
import { CloudApi } from '../../src/sync/cloudApi'
import { assetNamesOf, cloudSyncOnce, type BaseStore, type CloudLocal, type CloudSyncResult } from '../../src/sync/cloud'
import type { FakeCloudServer } from './fakeCloud'

export const newMap = (outline: string, at = 1000): MapDoc => {
  const d = docFromOutline(parseOutline(outline))
  d.meta.updatedAt = at
  return d
}
export const edit = (d: MapDoc, at: number, fn: (x: MapDoc) => void) => produce(d, (x) => { fn(x); x.meta.updatedAt = at })
export const nid = (d: MapDoc, t: string) => Object.values(d.nodes).find((n) => n.text === t)!.id
export const texts = (d: MapDoc) => Object.values(d.nodes).map((n) => n.text).sort()
export const textOf = (d: MapDoc, ref: (src: string) => string | undefined = () => undefined) => serializeDoc(d, ref)

/** `name` for the image of a node: a real name is `<sha256>.png`; the tests make some up. */
export const assetName = (n: number) => `${n.toString(16).padStart(64, '0')}.png`

export class Device {
  files = new Map<string, string>()
  assets = new Map<string, Uint8Array>()
  bases = new Map<string, { text: string; rev: number }>()
  cursorValue = 0
  api: CloudApi
  paused = 0

  constructor(public server: FakeCloudServer) {
    this.api = new CloudApi(server)
  }

  local: CloudLocal = {
    ids: async () => [...this.files.keys()],
    readText: async (id) => this.files.get(id) ?? null,
    writeText: async (id, text) => void this.files.set(id, text),
    remove: async (id) => void this.files.delete(id),
    assetNames: assetNamesOf,
    hasAsset: async (name) => this.assets.has(name),
    readAsset: async (name) => this.assets.get(name)!,
    writeAsset: async (name, bytes) => void this.assets.set(name, bytes),
  }

  base: BaseStore = {
    get: async (id) => this.bases.get(id) ?? null,
    set: async (id, v) => void this.bases.set(id, v),
    delete: async (id) => void this.bases.delete(id),
    ids: async () => [...this.bases.keys()],
    cursor: async () => this.cursorValue,
    setCursor: async (n) => void (this.cursorValue = n),
  }

  /** Save a map on this device, as the app does. `ref` names the image files of its nodes. */
  save(doc: MapDoc, ref?: (src: string) => string | undefined) {
    this.files.set(doc.meta.id, textOf(doc, ref))
  }
  load(id: string): MapDoc {
    return sanitizeDoc(parseDocText(this.files.get(id)!))
  }
  wipeBase() {
    this.bases.clear()
    this.cursorValue = 0
  }
  sync(): Promise<CloudSyncResult> {
    return cloudSyncOnce({ api: this.api, local: this.local, base: this.base, pauseSaves: () => { this.paused++; return () => { this.paused-- } } })
  }
}
