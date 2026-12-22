/**
 * This device's maps and images as the cloud engine sees them: a map is its file text (the same text on every
 * platform: `serializeDoc`, with the images named by their hash), an image is bytes under a name.
 *
 * Desktop: the vault files are read and written as they are. Browser: maps are stored as documents, so the text
 * is made with `serializeDoc` and read back with `docFromText`.
 */
import { serializeDoc } from '../core/format'
import { collectAssets } from '../io/assets'
import { isTauri } from '../io/env'
import { assetIO, docFromText, prepareForSave, store } from '../io/storage'
import { assetNamesOf, type CloudLocal } from './cloud'

const invoke = async <T,>(cmd: string, args?: Record<string, unknown>) => (await import('@tauri-apps/api/core')).invoke<T>(cmd, args)

export function storeLocal(): CloudLocal {
  return {
    ids: async () => (await store.list()).map((m) => m.id),

    readText: async (id) => {
      if (isTauri) return invoke<string | null>('load_map', { id })
      const doc = await store.load(id)
      if (!doc) return null
      const refs = await collectAssets(doc, assetIO)
      return serializeDoc(doc, (src) => refs.get(src))
    },

    writeText: async (id, text) => {
      if (isTauri) return invoke<void>('save_map', { id, text })
      const doc = await docFromText(text, assetIO)
      // a sync is not an edit: updatedAt stays what the file says
      await store.save(prepareForSave(doc))
    },

    remove: (id) => store.remove(id),
    assetNames: assetNamesOf,
    hasAsset: (name) => assetIO.exists(name),
    readAsset: (name) => assetIO.load(name),
    writeAsset: (name, bytes) => assetIO.save(name, bytes),
  }
}
