import { describe, expect, it } from 'vitest'
import { parseDocText } from '../src/core/format'
import { sanitizeDoc } from '../src/core/outline'
import type { MapDoc } from '../src/core/types'
import * as T from '../src/core/tree'
import { assetNamesOf, type CloudLocal } from '../src/sync/cloud'
import {
  GitHubConflictError,
  githubSyncOnce,
  mapIdentity,
  type GitHubBaseEntry,
  type GitHubBaseStore,
  type GitHubPutChange,
  type GitHubRemote,
  type GitHubRemoteFile,
  type GitHubSyncResult,
} from '../src/sync/github'
import { GitHubApi, bytesToBase64 } from '../src/sync/githubApi'
import { assetName, edit, newMap, nid, textOf, texts } from './helpers/cloudDevice'

/** An in-memory GitHub repository behind the `GitHubRemote` interface. */
class FakeRepo implements GitHubRemote {
  files = new Map<string, { text?: string; bytes?: Uint8Array; sha: string }>()
  calls: string[] = []
  commits: { message: string; changes: GitHubPutChange[] }[] = []
  beforePut: (() => void) | null = null
  conflictNext = false
  private seq = 0

  private sha() {
    return `sha${++this.seq}`
  }

  /** Write a file on the remote directly (as another device would). */
  put(path: string, value: string | Uint8Array) {
    const entry = typeof value === 'string' ? { text: value, sha: this.sha() } : { bytes: value, sha: this.sha() }
    this.files.set(path, entry)
  }

  delete(path: string) {
    this.files.delete(path)
  }

  async list(dir: string): Promise<GitHubRemoteFile[]> {
    const prefix = `${dir}/`
    return [...this.files.entries()]
      .filter(([p]) => p.startsWith(prefix))
      .map(([path, f]) => ({ path, sha: f.sha, size: f.text?.length ?? f.bytes?.length }))
  }

  async readText(sha: string): Promise<string> {
    const f = [...this.files.values()].find((x) => x.sha === sha)
    if (!f || f.text === undefined) throw new Error(`no text for ${sha}`)
    return f.text
  }

  async readBytes(sha: string): Promise<Uint8Array> {
    const f = [...this.files.values()].find((x) => x.sha === sha)
    if (!f || f.bytes === undefined) throw new Error(`no bytes for ${sha}`)
    return f.bytes
  }

  async putFiles(changes: GitHubPutChange[], message: string): Promise<{ commitSha: string; shas: Record<string, string> }> {
    if (this.beforePut) {
      const hook = this.beforePut
      this.beforePut = null
      hook()
    }
    this.calls.push(changes.map((c) => `${c.delete ? 'delete' : 'put'} ${c.path}`).join(', '))
    if (this.conflictNext) {
      this.conflictNext = false
      throw new GitHubConflictError()
    }
    const shas: Record<string, string> = {}
    for (const c of changes) {
      if (c.delete) {
        this.files.delete(c.path)
        continue
      }
      if (c.text !== undefined) {
        this.files.set(c.path, { text: c.text, sha: this.sha() })
        shas[c.path] = this.files.get(c.path)!.sha
      } else if (c.bytes) {
        this.files.set(c.path, { bytes: c.bytes, sha: this.sha() })
        shas[c.path] = this.files.get(c.path)!.sha
      }
    }
    this.commits.push({ message, changes })
    return { commitSha: this.sha(), shas }
  }
}

/** A simulated device: its maps, its images and its merge base, all in memory. */
class Device {
  files = new Map<string, string>()
  assets = new Map<string, Uint8Array>()
  bases = new Map<string, GitHubBaseEntry>()
  paused = 0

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

  base: GitHubBaseStore = {
    get: async (id) => this.bases.get(id) ?? null,
    set: async (id, v) => void this.bases.set(id, v),
    delete: async (id) => void this.bases.delete(id),
    ids: async () => [...this.bases.keys()],
  }

  constructor(public repo: FakeRepo) {}

  save(doc: MapDoc, ref?: (src: string) => string | undefined) {
    this.files.set(doc.meta.id, textOf(doc, ref))
  }

  load(id: string): MapDoc {
    return sanitizeDoc(parseDocText(this.files.get(id)!))
  }

  sync(dir = 'maps'): Promise<GitHubSyncResult> {
    return githubSyncOnce({
      remote: this.repo,
      local: this.local,
      base: this.base,
      dir,
      pauseSaves: () => {
        this.paused++
        return () => {
          this.paused--
        }
      },
    })
  }
}

/** Two devices that have both synced `outline` once. */
async function pair(outline = '# Trip\n- One\n- Two') {
  const repo = new FakeRepo()
  const a = new Device(repo)
  const b = new Device(repo)
  const doc = newMap(outline)
  a.save(doc)
  await a.sync()
  await b.sync()
  return { repo, a, b, doc, id: doc.meta.id }
}

const mapPath = (id: string) => `maps/${id}.json`

describe('githubSyncOnce: first sync and a second device', () => {
  it('first_sync_uploads_maps_and_images_under_the_folder', async () => {
    const repo = new FakeRepo()
    const a = new Device(repo)
    const withImage = edit(newMap('# Pics\n- Cat'), 1000, (x) => void (x.nodes[nid(x, 'Cat')].image = { src: 'data:image/png;base64,AAAA', w: 1, h: 1 }))
    const name = assetName(7)
    a.save(withImage, () => name)
    a.assets.set(name, new Uint8Array([1, 2, 3]))
    const plain = newMap('# Plain')
    a.save(plain)

    const r = await a.sync()
    expect(r).toMatchObject({ ok: true, pulled: false, pushed: true, pushedMaps: 2, uploadedAssets: 1 })
    expect(repo.files.get(mapPath(withImage.meta.id))?.text).toBe(a.files.get(withImage.meta.id))
    expect(repo.files.get(mapPath(plain.meta.id))?.text).toBe(a.files.get(plain.meta.id))
    expect(Array.from(repo.files.get(`maps/assets/${name}`)!.bytes!)).toEqual([1, 2, 3])
    expect(repo.commits.map((c) => c.message).sort()).toEqual(['更新导图：Pics', '更新导图：Plain'].sort())
    expect(a.paused).toBe(0)
  })

  it('second_device_downloads_maps_and_images', async () => {
    const repo = new FakeRepo()
    const a = new Device(repo)
    const doc = edit(newMap('# Pics\n- Cat'), 1000, (x) => void (x.nodes[nid(x, 'Cat')].image = { src: 'data:image/png;base64,AAAA', w: 1, h: 1 }))
    const name = assetName(9)
    a.save(doc, () => name)
    a.assets.set(name, new Uint8Array([9, 9]))
    await a.sync()

    const b = new Device(repo)
    const r = await b.sync()
    expect(r).toMatchObject({ ok: true, pulled: true, pushed: false, pulledMaps: 1, changedMapIds: [doc.meta.id] })
    expect(b.files.get(doc.meta.id)).toBe(a.files.get(doc.meta.id))
    expect(Array.from(b.assets.get(name)!)).toEqual([9, 9])
  })

  it('a_second_sync_without_changes_commits_nothing', async () => {
    const { repo, a } = await pair()
    repo.calls.length = 0
    const idle = await a.sync()
    expect(idle).toMatchObject({ ok: true, pulled: false, pushed: false, pushedMaps: 0, pulledMaps: 0, merged: 0, changedMapIds: [] })
    expect(repo.calls).toEqual([])
  })

  it('a_bad_file_is_listed_and_the_rest_still_sync', async () => {
    const repo = new FakeRepo()
    const a = new Device(repo)
    const doc = newMap('# Good')
    a.save(doc)
    repo.put('maps/broken.json', 'not a map')
    const r = await a.sync()
    expect(r.ok).toBe(true)
    expect(r.failed).toHaveLength(1)
    expect(r.failed![0].id).toBe('broken')
    expect(repo.files.get(mapPath(doc.meta.id))?.text).toBe(a.files.get(doc.meta.id))
  })
})

describe('githubSyncOnce: edits on two devices', () => {
  it('local_edit_pushes_and_remote_edit_pulls', async () => {
    const { repo, a, b, id } = await pair()
    a.save(edit(a.load(id), 2000, (x) => void T.addChild(x, nid(x, 'One'), 'from A')))
    const pushed = await a.sync()
    expect(pushed).toMatchObject({ ok: true, pushed: true, pushedMaps: 1, pulledMaps: 0 })
    expect(texts(a.load(id))).toContain('from A')
    expect(repo.files.get(mapPath(id))?.text).toBe(a.files.get(id))

    const pulled = await b.sync()
    expect(pulled).toMatchObject({ ok: true, pulled: true, pulledMaps: 1, changedMapIds: [id] })
    expect(texts(b.load(id))).toContain('from A')
    expect(b.files.get(id)).toBe(a.files.get(id))
  })

  it('edits_to_different_ideas_merge_without_conflict', async () => {
    const { a, b, id } = await pair()
    a.save(edit(a.load(id), 2000, (x) => void T.addChild(x, nid(x, 'One'), 'from A')))
    b.save(edit(b.load(id), 3000, (x) => void T.addChild(x, nid(x, 'Two'), 'from B')))
    await a.sync()
    const r = await b.sync()
    expect(r).toMatchObject({ ok: true, merged: 1, conflicts: 0, pushed: true })
    expect(texts(b.load(id))).toEqual(['from A', 'from B', 'One', 'Trip', 'Two'].sort())
    await a.sync()
    expect(a.files.get(id)).toBe(b.files.get(id))
  })

  it('conflict_when_the_branch_moved_merges_and_retries', async () => {
    const { repo, a, b, id } = await pair()
    b.save(edit(b.load(id), 3000, (x) => void T.addChild(x, nid(x, 'One'), 'from B')))
    const remoteText = textOf(edit(b.load(id), 2500, (x) => void T.addChild(x, nid(x, 'Two'), 'remote note')))
    repo.beforePut = () => {
      repo.put(mapPath(id), remoteText)
      repo.conflictNext = true
    }
    const r = await b.sync()
    expect(r).toMatchObject({ ok: true, pushed: true, merged: 1 })
    expect(texts(b.load(id))).toEqual(expect.arrayContaining(['from B', 'remote note']))
    expect(repo.files.get(mapPath(id))?.text).toBe(b.files.get(id))
    const pulled = await a.sync()
    expect(pulled.ok).toBe(true)
    expect(texts(a.load(id))).toEqual(expect.arrayContaining(['from B', 'remote note']))
  })
})

describe('githubSyncOnce: deletes', () => {
  it('remote_delete_removes_a_map_that_was_not_changed_here', async () => {
    const { repo, a, id } = await pair()
    repo.delete(mapPath(id))
    const r = await a.sync()
    expect(r).toMatchObject({ ok: true, pulled: true, pulledMaps: 1, changedMapIds: [id] })
    expect(a.files.has(id)).toBe(false)
    expect(a.bases.has(id)).toBe(false)
  })

  it('local_delete_deletes_the_map_in_the_repository', async () => {
    const { repo, a, id } = await pair()
    a.files.delete(id)
    const r = await a.sync()
    expect(r).toMatchObject({ ok: true, pushed: true })
    expect(repo.files.has(mapPath(id))).toBe(false)
    expect(a.bases.has(id)).toBe(false)
  })

  it('remote_delete_with_a_local_edit_uploads_the_edit_again', async () => {
    const { repo, a, id } = await pair()
    a.save(edit(a.load(id), 2000, (x) => void T.addChild(x, nid(x, 'One'), 'kept edit')))
    repo.delete(mapPath(id))
    const r = await a.sync()
    expect(r).toMatchObject({ ok: true, pushed: true })
    expect(repo.files.get(mapPath(id))?.text).toBe(a.files.get(id))
    expect(texts(a.load(id))).toContain('kept edit')
  })

  it('local_delete_with_a_remote_edit_restores_the_map', async () => {
    const { repo, b, id } = await pair()
    const remoteText = textOf(edit(b.load(id), 2500, (x) => void T.addChild(x, nid(x, 'One'), 'remote edit')))
    b.files.delete(id)
    repo.put(mapPath(id), remoteText)
    const r = await b.sync()
    expect(r).toMatchObject({ ok: true, pulled: true, pulledMaps: 1, changedMapIds: [id] })
    expect(texts(b.load(id))).toContain('remote edit')
    expect(repo.files.get(mapPath(id))?.text).toBe(b.files.get(id))
  })
})

describe('mapIdentity', () => {
  it('reads_id_and_title_from_v3_and_v1', () => {
    const text = textOf(newMap('# Title\n- a'))
    expect(mapIdentity(text)).toMatchObject({ title: 'Title' })
    expect(mapIdentity(text).id).toBeTruthy()
    expect(mapIdentity(JSON.stringify({ meta: { id: 'x1', title: 'Old' }, nodes: {} }))).toEqual({ id: 'x1', title: 'Old' })
    expect(mapIdentity('not json')).toEqual({})
  })
})

describe('githubApi', () => {
  it('bytesToBase64_handles_long_input', () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 256)
    const bin = atob(bytesToBase64(bytes))
    expect(bin.length).toBe(bytes.length)
    expect(bin.charCodeAt(12345)).toBe(bytes[12345])
  })

  it('list_reads_the_branch_tree_below_the_folder', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const responses: Record<string, unknown> = {
      '/git/ref/heads/main': { object: { sha: 'c1' } },
      '/git/commits/c1': { tree: { sha: 't1' } },
      '/git/trees/t1?recursive=1': {
        tree: [
          { path: 'maps/a.json', type: 'blob', sha: 's1', size: 10 },
          { path: 'maps/assets/x.png', type: 'blob', sha: 's2', size: 3 },
          { path: 'maps', type: 'tree', sha: 's3' },
          { path: 'other/b.json', type: 'blob', sha: 's4', size: 5 },
          { path: 'maps/sub/c.json', type: 'blob', sha: 's5', size: 4 },
        ],
      },
    }
    const api = new GitHubApi({
      token: 'tok',
      owner: 'zj56',
      repo: 'mindroot',
      branch: 'main',
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        calls.push({ url, init })
        const path = url.replace('https://api.github.com/repos/zj56/mindroot', '')
        return new Response(JSON.stringify(responses[path] ?? {}), { status: 200 })
      }) as typeof fetch,
    })
    const files = await api.list('maps')
    expect(files.map((f) => f.path)).toEqual(['maps/a.json', 'maps/assets/x.png', 'maps/sub/c.json'])
    expect(calls[0].init?.headers).toMatchObject({ Authorization: 'Bearer tok' })
  })

  it('reports_a_bad_token_without_leaking_it', async () => {
    const api = new GitHubApi({
      token: 'secret-token',
      owner: 'zj56',
      repo: 'mindroot',
      branch: 'main',
      fetch: (async () => new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 })) as typeof fetch,
    })
    const err = await api.list('maps').catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe('GitHub Token 无效或已过期，请重新生成并填写。')
    expect((err as Error).message).not.toContain('secret-token')
  })

  it('turns_a_moved_branch_into_a_conflict', async () => {
    const api = new GitHubApi({
      token: 'tok',
      owner: 'zj56',
      repo: 'mindroot',
      branch: 'main',
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/git/blobs')) return new Response(JSON.stringify({ sha: 'b1' }), { status: 201 })
        if (url.includes('/git/trees')) return new Response(JSON.stringify({ sha: 't2' }), { status: 201 })
        if (url.includes('/git/commits') && init?.method === 'POST') return new Response(JSON.stringify({ sha: 'c2' }), { status: 201 })
        if (url.includes('/git/refs/heads/main') && init?.method === 'PATCH')
          return new Response(JSON.stringify({ message: 'Update is not a fast forward' }), { status: 422 })
        const path = url.replace('https://api.github.com/repos/zj56/mindroot', '')
        if (path.startsWith('/git/ref/')) return new Response(JSON.stringify({ object: { sha: 'c1' } }), { status: 200 })
        if (path.startsWith('/git/commits/')) return new Response(JSON.stringify({ tree: { sha: 't1' } }), { status: 200 })
        return new Response('{}', { status: 200 })
      }) as typeof fetch,
    })
    await expect(api.putFiles([{ path: 'maps/a.json', text: '{}' }], 'msg')).rejects.toBeInstanceOf(GitHubConflictError)
  })
})
