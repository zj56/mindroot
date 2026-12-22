/**
 * Extra local JSON copy of every map: one `<title>.json` per map, in the same format as
 * "导出 → Mindroot 文件" (full backup, images inline).
 *
 * - Desktop: `<app-data>/json/<title>.json`, written by the `save_json_copy` command.
 * - Browser: a folder chosen once through the File System Access API. The folder handle is kept
 *   in IndexedDB, so later saves write there automatically (Chrome may ask once per session).
 */
import { exportJson } from '../core/outline'
import type { MapDoc } from '../core/types'
import { isTauri } from './env'
import { safeFileName } from './files'

const NAMES_KEY = 'mindroot.jsonMirror.names'
const HANDLE_DB = 'mindroot-json-mirror'
const HANDLE_STORE = 'handles'
const HANDLE_KEY = 'dir'

interface Writable {
  write(data: string): Promise<void>
  close(): Promise<void>
}

interface DirHandle {
  name: string
  queryPermission(opts: { mode: 'readwrite' }): Promise<PermissionState>
  requestPermission(opts: { mode: 'readwrite' }): Promise<PermissionState>
  getFileHandle(name: string, opts: { create: boolean }): Promise<{ createWritable(): Promise<Writable> }>
  removeEntry(name: string): Promise<void>
}

type Picker = (opts?: { id?: string; mode?: 'readwrite' }) => Promise<DirHandle>

export interface MirrorStatus {
  mode: 'desktop' | 'browser'
  supported: boolean
  connected: boolean
  /** Selected folder name (browser) or target folder path (desktop). */
  label: string
  /** Browser: a folder is remembered but writing permission must be granted again. */
  needsPermission?: boolean
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: call } = await import('@tauri-apps/api/core')
  return call<T>(cmd, args)
}

// ---------- file names ----------

function readNames(): Record<string, string> {
  try {
    const raw = localStorage.getItem(NAMES_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
}

function writeNames(names: Record<string, string>) {
  try {
    localStorage.setItem(NAMES_KEY, JSON.stringify(names))
  } catch {
    /* private window: names are rebuilt on the next save */
  }
}

/** Pick `<title>.json` for a map, avoiding names used by other maps. */
function nameFor(id: string, title: string, names: Record<string, string>): { name: string; prev?: string } {
  const prev = names[id]
  const taken = new Set(Object.entries(names).filter(([k]) => k !== id).map(([, v]) => v))
  const base = safeFileName(title)
  let name = `${base}.json`
  for (let i = 2; taken.has(name); i++) name = `${base} (${i}).json`
  return { name, prev }
}

/** The full backup JSON of a map, without derived dashboard data. */
function backupJson(doc: MapDoc): string {
  const meta = { ...doc.meta }
  delete meta.thumb
  delete meta.search
  return exportJson({ ...doc, meta })
}

// ---------- browser folder handle ----------

function pickerSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker === 'function' && window.isSecureContext
}

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(HANDLE_STORE)) db.createObjectStore(HANDLE_STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function readHandle(): Promise<DirHandle | null> {
  try {
    const db = await openHandleDb()
    return await new Promise<DirHandle | null>((resolve, reject) => {
      const req = db.transaction(HANDLE_STORE, 'readonly').objectStore(HANDLE_STORE).get(HANDLE_KEY)
      req.onsuccess = () => resolve((req.result as DirHandle | undefined) ?? null)
      req.onerror = () => reject(req.error)
    })
  } catch {
    return null
  }
}

async function writeHandle(handle: DirHandle) {
  const db = await openHandleDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, 'readwrite')
    tx.objectStore(HANDLE_STORE).put(handle, HANDLE_KEY)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

/** `prompt` = try to (re)grant permission when the browser allows it (needs a user gesture). */
async function writable(handle: DirHandle, prompt: boolean): Promise<boolean> {
  try {
    const opts = { mode: 'readwrite' as const }
    if ((await handle.queryPermission(opts)) === 'granted') return true
    if (!prompt) return false
    return (await handle.requestPermission(opts)) === 'granted'
  } catch {
    return false
  }
}

async function writeBrowser(name: string, text: string): Promise<boolean> {
  const dir = await readHandle()
  if (!dir || !(await writable(dir, true))) return false
  const file = await dir.getFileHandle(name, { create: true })
  const w = await file.createWritable()
  await w.write(text)
  await w.close()
  return true
}

async function deleteBrowser(name: string) {
  const dir = await readHandle()
  if (!dir || !(await writable(dir, true))) return
  try {
    await dir.removeEntry(name)
  } catch {
    /* already gone */
  }
}

// ---------- public API ----------

/** Write the JSON copy of a saved map and keep its file name in sync with the title. */
export async function mirrorSave(doc: MapDoc): Promise<boolean> {
  try {
    const names = readNames()
    const { name, prev } = nameFor(doc.meta.id, doc.meta.title || '', names)
    const text = backupJson(doc)
    if (isTauri) {
      await invoke('save_json_copy', { name, text })
    } else if (!(await writeBrowser(name, text))) {
      return false
    }
    if (prev && prev !== name) {
      if (isTauri) await invoke('delete_json_copy', { name: prev }).catch(() => {})
      else await deleteBrowser(prev)
    }
    if (names[doc.meta.id] !== name) {
      names[doc.meta.id] = name
      writeNames(names)
    }
    return true
  } catch (e) {
    console.warn('json copy failed', e)
    return false
  }
}

/** Remove the JSON copy of a deleted map. */
export async function mirrorRemove(id: string) {
  try {
    const names = readNames()
    const name = names[id]
    if (!name) return
    if (isTauri) await invoke('delete_json_copy', { name })
    else await deleteBrowser(name)
    delete names[id]
    writeNames(names)
  } catch (e) {
    console.warn('json copy remove failed', e)
  }
}

export async function getMirrorStatus(): Promise<MirrorStatus> {
  if (isTauri) {
    let label = ''
    try {
      label = await invoke<string>('json_copies_path')
    } catch {
      /* older backend without the command */
    }
    return { mode: 'desktop', supported: true, connected: true, label }
  }
  if (!pickerSupported()) return { mode: 'browser', supported: false, connected: false, label: '' }
  const dir = await readHandle()
  if (!dir) return { mode: 'browser', supported: true, connected: false, label: '' }
  let perm: PermissionState = 'prompt'
  try {
    perm = await dir.queryPermission({ mode: 'readwrite' })
  } catch {
    /* treat as needing permission */
  }
  return { mode: 'browser', supported: true, connected: perm === 'granted', label: dir.name, needsPermission: perm !== 'granted' }
}

/** Browser: let the user pick the folder for the JSON copies. Resolves with its name. */
export async function chooseMirrorDir(): Promise<string> {
  const picker = (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker
  if (!picker) throw new Error('当前浏览器不支持写入本地文件夹')
  const dir = await picker.call(window, { id: 'mindroot-json-mirror', mode: 'readwrite' })
  if (!(await writable(dir, true))) throw new Error('没有获得该文件夹的写入权限')
  await writeHandle(dir)
  return dir.name
}

/** Browser: grant write permission again for the remembered folder (call from a user gesture). */
export async function reauthorizeMirrorDir(): Promise<boolean> {
  const dir = await readHandle()
  return dir ? writable(dir, true) : false
}

/**
 * Browser: after a restart Chrome forgets folder permission. Ask for it again on the first
 * pointer/key gesture, then let the caller write everything that was missed.
 */
export function installMirrorAutoAuth(onReady: () => void) {
  if (isTauri || !pickerSupported()) return
  void (async () => {
    const dir = await readHandle()
    if (!dir) return
    let perm: PermissionState
    try {
      perm = await dir.queryPermission({ mode: 'readwrite' })
    } catch {
      return
    }
    if (perm !== 'prompt') return
    let fired = false
    const cleanup = () => {
      removeEventListener('pointerdown', gesture, true)
      removeEventListener('keydown', gesture, true)
    }
    const gesture = () => {
      if (fired) return
      fired = true
      cleanup()
      void dir
        .requestPermission({ mode: 'readwrite' })
        .then((res) => {
          if (res === 'granted') onReady()
        })
        .catch(() => {})
    }
    addEventListener('pointerdown', gesture, true)
    addEventListener('keydown', gesture, true)
  })()
}
