/**
 * GitHub sync: keep the maps of this browser (or desktop app) and a GitHub repository in step.
 *
 * The repository is the shared place: each map is a file under `<dir>/<id>.json` (the app's own text format) and
 * its images are files under `<dir>/assets/<sha256>.<ext>`. One run lists the branch tree, brings remote changes
 * in, then commits local changes with the Git Data API (blobs + tree + commit + ref) in one commit per map.
 *
 * The rules are the same as cloud sync (`src/sync/cloud.ts`):
 *  - no work is lost: an edit wins over a delete on the other side;
 *  - two edits of the same map are merged node by node with `mergeMapTexts`; if the branch moved while we were
 *    committing, we read the new version, merge again and retry;
 *  - a map that cannot sync is listed in `failed` and the others go on;
 *  - a failure of the connection (bad token, no permission, rate limit, network) stops the run;
 *  - the base is stored only after GitHub accepted the file.
 */
import { assetNamesOf, type CloudLocal } from './cloud'
import type { SyncResult } from './engine'
import { mergeMapTexts } from './merge'

export interface GitHubRemoteFile {
  path: string
  sha: string
  size?: number
}

export interface GitHubPutChange {
  path: string
  /** UTF-8 text of a map file. */
  text?: string
  /** Raw bytes of an image or another binary file. */
  bytes?: Uint8Array
  /** Remove the file. */
  delete?: boolean
}

export interface GitHubRemote {
  /** Every blob below `dir/` in the branch, with its blob sha. */
  list(dir: string): Promise<GitHubRemoteFile[]>
  readText(sha: string): Promise<string>
  readBytes(sha: string): Promise<Uint8Array>
  /** Commit all changes at once. Throws `GitHubConflictError` when the branch moved meanwhile. */
  putFiles(changes: GitHubPutChange[], message: string): Promise<{ commitSha: string; shas: Record<string, string> }>
}

/** The branch moved while we were committing. The caller reads the new version, merges and tries again. */
export class GitHubConflictError extends Error {
  constructor(message = '远端分支已更新') {
    super(message)
    this.name = 'GitHubConflictError'
  }
}

/** A failure of the connection to GitHub. `fatal` stops the whole run. */
export class GitHubError extends Error {
  constructor(message: string, public status = 0, public fatal = true) {
    super(message)
    this.name = 'GitHubError'
  }
}

/** The remote version of a map at the last successful sync, and where it lives in the repository. */
export interface GitHubBaseEntry {
  text: string
  sha: string
  path: string
}

export interface GitHubBaseStore {
  get(id: string): Promise<GitHubBaseEntry | null>
  set(id: string, v: GitHubBaseEntry): Promise<void>
  delete(id: string): Promise<void>
  ids(): Promise<string[]>
}

export interface GitHubFailure {
  id: string
  error: string
}

export interface GitHubSyncResult extends SyncResult {
  /** Maps that could not sync. The run itself went on. */
  failed?: GitHubFailure[]
  pulledMaps?: number
  pushedMaps?: number
  uploadedAssets?: number
}

export interface GitHubDeps {
  remote: GitHubRemote
  local: CloudLocal
  base: GitHubBaseStore
  /** Folder in the repository, no leading or trailing slash (for example `maps`). */
  dir: string
  /** Called before files change; the returned function resumes autosave. */
  pauseSaves?(): () => void
  onProgress?(text: string): void
}

const MAX_ATTEMPTS = 3
const blank = (): GitHubSyncResult => ({
  ok: true, committed: false, pulled: false, pushed: false, merged: 0, conflicts: 0, rescued: 0, copies: 0, changedMapIds: [],
  pulledMaps: 0, pushedMaps: 0, uploadedAssets: 0,
})

export async function githubSyncOnce(deps: GitHubDeps): Promise<GitHubSyncResult> {
  const resume = deps.pauseSaves?.()
  const run = new Run(deps)
  try {
    await run.refreshRemote()
    await run.pull()
    await run.push()
  } catch (e) {
    run.result.ok = false
    run.result.error = e instanceof Error ? e.message : String(e)
  } finally {
    resume?.()
  }
  return run.finish()
}

/** Read `meta.id` and `meta.title` from a map file without parsing every node when it is version 3. */
export function mapIdentity(text: string): { id?: string; title?: string } {
  try {
    const nl = text.indexOf('\n')
    const first = JSON.parse(nl === -1 ? text : text.slice(0, nl))
    if (first && first.t === 'map') return { id: first.meta?.id, title: first.meta?.title }
    if (first && first.meta) return { id: first.meta.id, title: first.meta.title }
  } catch {
    /* the caller reports the bad file */
  }
  return {}
}

function isBadId(id: unknown): boolean {
  return typeof id !== 'string' || !id || id === '.' || id === '..' || /[/\\\0]/.test(id) || id.length > 200
}

interface RemoteInfo {
  path: string
  sha: string
}

class Run {
  result = blank()
  private failed: GitHubFailure[] = []
  private changed = new Set<string>()
  private skip = new Set<string>()
  private rawFiles: { stem: string; path: string; sha: string }[] = []
  private assets = new Map<string, RemoteInfo>()
  private uploadedAssets = new Set<string>()

  constructor(private d: GitHubDeps) {}

  finish(): GitHubSyncResult {
    this.result.changedMapIds = [...this.changed]
    if (this.failed.length) this.result.failed = this.failed
    return this.result
  }

  private get dir(): string {
    return this.d.dir.replace(/^\/+|\/+$/g, '')
  }

  private async perMap(id: string, fn: () => Promise<void>): Promise<boolean> {
    try {
      await fn()
      return true
    } catch (e) {
      if (e instanceof GitHubError && e.fatal) throw e
      if (e instanceof GitHubConflictError) throw e
      this.failed.push({ id, error: e instanceof Error ? e.message : String(e) })
      return false
    }
  }

  private merge(base: string | null, ours: string, theirs: string) {
    try {
      return mergeMapTexts(base, ours, theirs)
    } catch (e) {
      throw new Error(`无法合并此导图：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** List the branch tree: map files (`<dir>/*.json`) and image files (`<dir>/assets/*`). */
  async refreshRemote() {
    const list = await this.d.remote.list(this.dir)
    const prefix = `${this.dir}/`
    this.rawFiles = []
    this.assets = new Map()
    for (const f of list) {
      if (!f.path.startsWith(prefix)) continue
      const rel = f.path.slice(prefix.length)
      if (rel.startsWith('assets/')) {
        const name = rel.slice('assets/'.length)
        if (name && !name.includes('/')) this.assets.set(name, { path: f.path, sha: f.sha })
      } else if (!rel.includes('/') && rel.toLowerCase().endsWith('.json')) {
        this.rawFiles.push({ stem: rel.slice(0, -5), path: f.path, sha: f.sha })
      }
    }
  }

  private setPulled() {
    this.result.pulled = true
    this.result.pulledMaps = (this.result.pulledMaps ?? 0) + 1
  }

  private setPushed() {
    this.result.pushed = true
    this.result.pushedMaps = (this.result.pushedMaps ?? 0) + 1
  }

  // ---- pull ----

  async pull() {
    const { base } = this.d
    const baseById = new Map<string, GitHubBaseEntry>()
    for (const id of await base.ids()) {
      const entry = await base.get(id)
      if (entry) baseById.set(id, entry)
    }
    const byPath = new Map<string, { id: string; entry: GitHubBaseEntry }>()
    for (const [id, entry] of baseById) byPath.set(entry.path, { id, entry })

    const seen = new Set<string>()
    for (const f of [...this.rawFiles]) {
      // The same content as a map we already synced: nothing changed on this side.
      const pathMatch = byPath.get(f.path)
      if (pathMatch && pathMatch.entry.sha === f.sha) {
        seen.add(pathMatch.id)
        continue
      }
      const shaMatch = [...baseById].find(([, entry]) => entry.sha === f.sha)
      if (shaMatch) {
        const [id, entry] = shaMatch
        if (entry.path !== f.path) await base.set(id, { ...entry, path: f.path })
        seen.add(id)
        continue
      }
      let id = f.stem
      const ok = await this.perMap(id, async () => {
        const text = await this.d.remote.readText(f.sha)
        const ident = mapIdentity(text)
        if (!ident.id && !ident.title && !text.trimStart().startsWith('{')) throw new Error('文件不是有效的导图 JSON')
        const found = isBadId(ident.id) ? f.stem : ident.id!
        id = found
        if (seen.has(id)) throw new Error('仓库中有多个文件使用同一个导图 ID')
        if (this.d.onProgress) this.d.onProgress(`正在下载「${ident.title || id}」…`)
        const known = baseById.get(id)
        const ours = await this.d.local.readText(id)
        if (ours === null || (known && ours === known.text)) {
          // Nothing changed here (or deleted here and edited there: the edit wins): take theirs.
          await this.writeRemote(id, text)
          await this.d.base.set(id, { text, sha: f.sha, path: f.path })
          this.changed.add(id)
          this.setPulled()
          seen.add(id)
          return
        }
        const merged = this.merge(known?.text ?? null, ours, text)
        await this.writeRemote(id, merged.text)
        // The base is the repository's version: the push below sends the merge on top of it.
        await this.d.base.set(id, { text, sha: f.sha, path: f.path })
        this.result.merged++
        this.result.conflicts += merged.conflicts
        this.result.rescued += merged.rescued
        this.changed.add(id)
        this.setPulled()
        seen.add(id)
      })
      if (!ok) this.skip.add(id)
    }

    // Maps we synced before that are no longer in the repository: someone deleted them there.
    for (const [id, known] of baseById) {
      if (seen.has(id) || this.skip.has(id)) continue
      const ok = await this.perMap(id, async () => {
        const ours = await this.d.local.readText(id)
        if (ours === null) {
          await this.d.base.delete(id)
          return
        }
        if (ours === known.text) {
          await this.d.local.remove(id)
          await this.d.base.delete(id)
          this.changed.add(id)
          this.setPulled()
          return
        }
        // Deleted there, edited here: the edit wins. Forget the base so the push saves it again.
        await this.d.base.delete(id)
      })
      if (!ok) this.skip.add(id)
    }
  }

  /** Download the images of `text` that this device does not have, then write the map. */
  private async writeRemote(id: string, text: string) {
    const { local, remote } = this.d
    for (const name of local.assetNames(text)) {
      if (await local.hasAsset(name)) continue
      const info = this.assets.get(name)
      if (!info) throw new Error(`仓库中缺少图片文件 assets/${name}`)
      await local.writeAsset(name, await remote.readBytes(info.sha))
    }
    await local.writeText(id, text)
  }

  // ---- push ----

  async push() {
    const { local, base } = this.d
    const here = new Set(await local.ids())
    const ids = [...new Set([...here, ...(await base.ids())])].sort()
    for (const id of ids) {
      if (this.skip.has(id)) continue
      await this.perMap(id, () => (here.has(id) ? this.pushOne(id) : this.pushDelete(id)))
    }
  }

  private mapPath(id: string): string {
    return `${this.dir}/${id}.json`
  }

  private assetPath(name: string): string {
    return `${this.dir}/assets/${name}`
  }

  private findRemote(id: string, path: string) {
    return this.rawFiles.find((f) => f.path === path) ?? this.rawFiles.find((f) => f.stem === id) ?? null
  }

  private async pushOne(id: string) {
    const { local, base } = this.d
    const ours = await local.readText(id)
    if (ours === null) return
    const known = await base.get(id)
    if (known && known.text === ours) return

    let path = known?.path ?? this.mapPath(id)
    let text = ours
    let mergeBase: string | null = known?.text ?? null
    const title = mapIdentity(ours).title || id

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const changes: GitHubPutChange[] = [{ path, text }]
      const assetPaths = new Map<string, string>()
      for (const name of assetNamesOf(text)) {
        if (this.assets.has(name) || this.uploadedAssets.has(name)) continue
        if (!(await local.hasAsset(name))) continue
        const assetPath = this.assetPath(name)
        assetPaths.set(name, assetPath)
        changes.push({ path: assetPath, bytes: await local.readAsset(name) })
      }
      const images = changes.length - 1
      if (this.d.onProgress) this.d.onProgress(images ? `正在上传「${title}」及 ${images} 张图片…` : `正在上传「${title}」…`)

      let res: { commitSha: string; shas: Record<string, string> }
      try {
        res = await this.d.remote.putFiles(changes, `更新导图：${title}`)
      } catch (e) {
        if (!(e instanceof GitHubConflictError)) throw e
        // Someone else committed while we were preparing: read their version, merge, and try again.
        await this.refreshRemote()
        const remoteFile = this.findRemote(id, path)
        if (!remoteFile) {
          // Deleted there, edited here: the edit wins, save it again.
          await base.delete(id)
          mergeBase = null
          continue
        }
        const theirs = await this.d.remote.readText(remoteFile.sha)
        const merged = this.merge(mergeBase, text, theirs)
        await this.writeRemote(id, merged.text)
        await base.set(id, { text: theirs, sha: remoteFile.sha, path: remoteFile.path })
        this.result.merged++
        this.result.conflicts += merged.conflicts
        this.result.rescued += merged.rescued
        this.changed.add(id)
        path = remoteFile.path
        text = merged.text
        mergeBase = theirs
        continue
      }

      await base.set(id, { text, sha: res.shas[path], path })
      for (const [name, assetPath] of assetPaths) {
        this.assets.set(name, { path: assetPath, sha: res.shas[assetPath] })
        this.uploadedAssets.add(name)
        this.result.uploadedAssets = (this.result.uploadedAssets ?? 0) + 1
      }
      this.setPushed()
      return
    }
    throw new Error('此导图在仓库中不断变化，将在下次同步时再次尝试。')
  }

  private async pushDelete(id: string) {
    const { base, remote } = this.d
    const known = await base.get(id)
    if (!known) return
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const file = this.findRemote(id, known.path)
      if (!file) {
        await base.delete(id)
        return
      }
      if (file.sha !== known.sha) {
        // Changed there, deleted here: the edit wins, bring it back.
        const text = await remote.readText(file.sha)
        await this.writeRemote(id, text)
        await base.set(id, { text, sha: file.sha, path: file.path })
        this.changed.add(id)
        this.setPulled()
        return
      }
      try {
        await remote.putFiles([{ path: known.path, delete: true }], '删除导图')
        await base.delete(id)
        this.setPushed()
        return
      } catch (e) {
        if (!(e instanceof GitHubConflictError)) throw e
        await this.refreshRemote()
      }
    }
    throw new Error('此导图在仓库中不断变化，将在下次同步时再次尝试。')
  }
}
