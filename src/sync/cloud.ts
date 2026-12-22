/**
 * Cloud sync: one run keeps this device's maps in step with the sync server (docs/sync-protocol.md).
 *
 * Pull: ask the server what changed since the saved cursor, and bring each changed map in. Push: save every
 * local map that differs from the text it had at the last sync (its *base*). A save names the revision it
 * started from; if the server is further, it answers 409 with its current text, and we merge (the same
 * three-way merge as Git sync, `mergeMapTexts`) and save again, up to 4 times.
 *
 * Rules that never change:
 *  - no work is lost: if one side deleted a map and the other edited it, the edit wins;
 *  - a map that cannot sync (too large, over the plan, cannot merge) is listed in `failed` and the others go on;
 *  - a lost connection or an ended session stops the run at once, changes nothing that was half done, and the
 *    cursor does not move, so the next run starts again;
 *  - the base of a map is stored only after the server accepted that version.
 */
import { CloudApi, CloudError, type CloudErrorCode } from './cloudApi'
import type { SyncResult } from './engine'
import { mergeMapTexts } from './merge'

/** The text and revision of each map at the last successful sync, and the change cursor. Never synced itself. */
export interface BaseStore {
  get(id: string): Promise<{ text: string; rev: number } | null>
  set(id: string, v: { text: string; rev: number }): Promise<void>
  delete(id: string): Promise<void>
  /** Ids of every map that has a base. A map with a base and no local file was deleted here. */
  ids(): Promise<string[]>
  cursor(): Promise<number>
  setCursor(n: number): Promise<void>
}

/** This device's maps and image files. */
export interface CloudLocal {
  ids(): Promise<string[]>
  readText(id: string): Promise<string | null>
  writeText(id: string, text: string): Promise<void>
  remove(id: string): Promise<void>
  /** The image file names a map text refers to. */
  assetNames(text: string): string[]
  hasAsset(name: string): Promise<boolean>
  readAsset(name: string): Promise<Uint8Array>
  writeAsset(name: string, bytes: Uint8Array): Promise<void>
}

export interface CloudDeps {
  api: CloudApi
  local: CloudLocal
  base: BaseStore
  /** Called before files change; the returned function resumes autosave. */
  pauseSaves?(): () => void
}

export interface CloudFailure {
  id: string
  code: CloudErrorCode | 'merge'
  error: string
}

export interface CloudSyncResult extends SyncResult {
  errorCode?: CloudErrorCode
  /** Maps that could not sync. The run itself went on. */
  failed?: CloudFailure[]
}

const MAX_ATTEMPTS = 4
const ASSET_REF = /"asset":"([0-9a-f]{64}\.(?:png|jpg|webp|gif))"/g

/** The image files a map text refers to (`{"asset":"<sha256>.png",...}` in the file format). */
export function assetNamesOf(text: string): string[] {
  return [...new Set([...text.matchAll(ASSET_REF)].map((m) => m[1]))]
}

/** What stops the whole run. Anything else that fails belongs to one map. */
const STOPS_THE_RUN = new Set<CloudErrorCode>(['unauthorized', 'network', 'rate_limited', 'server'])

const blank = (): CloudSyncResult => ({ ok: true, committed: false, pulled: false, pushed: false, merged: 0, conflicts: 0, rescued: 0, copies: 0, changedMapIds: [] })

function describe(e: CloudError): string {
  return e.code === 'unauthorized' ? '请重新登录以继续同步。' : e.message
}

export async function cloudSyncOnce(deps: CloudDeps): Promise<CloudSyncResult> {
  const resume = deps.pauseSaves?.()
  const run = new Run(deps)
  try {
    await run.pull()
    await run.push()
  } catch (e) {
    const code: CloudErrorCode | undefined = e instanceof CloudError ? e.code : undefined
    run.result.ok = false
    run.result.errorCode = code
    run.result.error = e instanceof CloudError ? describe(e) : e instanceof Error ? e.message : String(e)
  } finally {
    resume?.()
  }
  return run.finish()
}

class Run {
  result = blank()
  private failed: CloudFailure[] = []
  private uploaded = new Set<string>()
  private changed = new Set<string>()

  constructor(private d: CloudDeps) {}

  finish(): CloudSyncResult {
    this.result.changedMapIds = [...this.changed]
    if (this.failed.length) this.result.failed = this.failed
    return this.result
  }

  /** A failure of one map is recorded and the run goes on; a failure of the whole connection stops the run. */
  private async perMap(id: string, fn: () => Promise<void>): Promise<boolean> {
    try {
      await fn()
      return true
    } catch (e) {
      if (!(e instanceof CloudError) || STOPS_THE_RUN.has(e.code)) throw e
      this.failed.push({ id, code: e.code, error: e.message })
      return false
    }
  }

  // ---- pull ----

  async pull() {
    const { api, base } = this.d
    let cursor = await base.cursor()
    const changes = []
    for (;;) {
      const page = await api.changes(cursor)
      changes.push(...page.changes)
      cursor = page.cursor
      if (!page.more) break
    }
    let allOk = true
    for (const c of changes) {
      if (!(await this.perMap(c.id, () => this.pullOne(c)))) allOk = false
    }
    // If one map could not come in, the cursor stays: the next run looks at the same changes again.
    if (allOk) await base.setCursor(cursor)
  }

  private markChanged(id: string) {
    this.result.pulled = true
    this.changed.add(id)
  }

  /** Download the images of `text` that this device does not have, then write the map. */
  private async writeRemote(id: string, text: string) {
    const { api, local } = this.d
    for (const name of local.assetNames(text)) {
      if (!(await local.hasAsset(name))) await local.writeAsset(name, await api.getAsset(name))
    }
    await local.writeText(id, text)
  }

  private async pullOne(c: { id: string; rev: number; deleted: boolean }) {
    const { api, local, base } = this.d
    const known = await base.get(c.id)
    if (known && known.rev === c.rev) return // our own save, or already here
    const ours = await local.readText(c.id)

    if (c.deleted) {
      if (ours === null) return void (await base.delete(c.id))
      if (known && ours === known.text) {
        await local.remove(c.id)
        await base.delete(c.id)
        this.markChanged(c.id)
        return
      }
      // Edited here since the last sync: the edit wins. The tombstone becomes the base, so the next push
      // saves the map against it and brings the map back.
      await base.set(c.id, { text: '', rev: c.rev })
      return
    }

    const remote = await api.getMap(c.id)
    if (ours === null || (known && ours === known.text)) {
      // Nothing changed here (or the map was deleted here and edited elsewhere: the edit wins): take theirs.
      await this.writeRemote(c.id, remote.text)
      await base.set(c.id, { text: remote.text, rev: remote.rev })
      this.markChanged(c.id)
      return
    }
    const merged = this.merge(known?.text ?? null, ours, remote.text)
    await this.writeRemote(c.id, merged.text)
    // The base is the server's version: the push below sends the merge on top of it.
    await base.set(c.id, { text: remote.text, rev: remote.rev })
    this.result.merged++
    this.result.conflicts += merged.conflicts
    this.result.rescued += merged.rescued
    this.markChanged(c.id)
  }

  private merge(base: string | null, ours: string, theirs: string) {
    try {
      return mergeMapTexts(base, ours, theirs)
    } catch (e) {
      // Nothing was written: both versions stay as they are.
      throw new CloudError('bad_request', `无法合并此导图：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  // ---- push ----

  async push() {
    const { local, base } = this.d
    const here = new Set(await local.ids())
    const ids = new Set([...here, ...(await base.ids())])
    for (const id of [...ids].sort()) {
      await this.perMap(id, () => (here.has(id) ? this.pushOne(id) : this.pushDelete(id)))
    }
  }

  private async pushDelete(id: string) {
    const { api, base } = this.d
    const known = await base.get(id)
    if (!known) return
    if (known.text === '') return void (await base.delete(id)) // a tombstone we already know of: nothing to tell the server
    try {
      const r = await api.deleteMap(id, known.rev)
      if ('conflict' in r) {
        const { conflict } = r
        if (conflict.deleted) return void (await base.delete(id)) // deleted elsewhere too
        // Another device saved this map after we last looked. Our delete would throw its edit away: the edit wins,
        // and the map is here again.
        await this.writeRemote(id, conflict.text)
        await base.set(id, { text: conflict.text, rev: conflict.rev })
        this.markChanged(id)
        return
      }
      this.result.pushed = true
    } catch (e) {
      if (!(e instanceof CloudError) || e.code !== 'not_found') throw e
    }
    await base.delete(id)
  }

  private async uploadAssets(text: string) {
    const { api, local } = this.d
    for (const name of local.assetNames(text)) {
      if (this.uploaded.has(name) || !(await local.hasAsset(name))) continue
      if (!(await api.hasAsset(name))) await api.putAsset(name, await local.readAsset(name))
      this.uploaded.add(name)
    }
  }

  private async pushOne(id: string) {
    const { api, local, base } = this.d
    const ours = await local.readText(id)
    const known = await base.get(id)
    if (ours === null || (known && known.text === ours)) return
    await this.uploadAssets(ours)

    let text = ours
    let baseRev = known?.rev ?? 0
    let mergeBase: string | null = known?.text ?? null
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const r = await api.putMap(id, text, baseRev)
      if ('rev' in r) {
        await base.set(id, { text, rev: r.rev })
        this.result.pushed = true
        return
      }
      const { conflict } = r
      if (conflict.deleted) {
        baseRev = conflict.rev // deleted elsewhere, edited here: save against the tombstone, the edit wins
        mergeBase = null
        continue
      }
      const merged = this.merge(mergeBase, text, conflict.text)
      await this.writeRemote(id, merged.text)
      await this.uploadAssets(merged.text)
      this.result.merged++
      this.result.conflicts += merged.conflicts
      this.result.rescued += merged.rescued
      this.changed.add(id)
      text = merged.text
      baseRev = conflict.rev
      mergeBase = conflict.text
    }
    throw new CloudError('conflict', '此导图在另一台设备上不断变化，将在下次同步时再次尝试。')
  }
}
