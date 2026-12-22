import { describe, expect, it } from 'vitest'
import * as T from '../src/core/tree'
import { Device, assetName, edit, newMap, nid, textOf, texts } from './helpers/cloudDevice'
import { FakeCloudServer } from './helpers/fakeCloud'

/** Two devices of one account that have both synced `outline` once. */
async function pair(outline = '# Trip\n- One\n- Two', opts?: ConstructorParameters<typeof FakeCloudServer>[0]) {
  const server = new FakeCloudServer(opts)
  const a = new Device(server)
  const b = new Device(server)
  const doc = newMap(outline)
  a.save(doc)
  await a.sync()
  await b.sync()
  return { server, a, b, doc, id: doc.meta.id }
}

describe('cloudSyncOnce: first sync and a second device', () => {
  it('first_sync_uploads_all_local_maps_and_assets_before_map_text', async () => {
    const server = new FakeCloudServer()
    const a = new Device(server)
    const withImage = edit(newMap('# Pics\n- Cat'), 1000, (x) => void (x.nodes[nid(x, 'Cat')].image = { src: 'data:image/png;base64,AAAA', w: 1, h: 1 }))
    const name = assetName(7)
    a.save(withImage, () => name)
    a.assets.set(name, new Uint8Array([1, 2, 3]))
    const plain = newMap('# Plain')
    a.save(plain)
    const r = await a.sync()
    expect(r).toMatchObject({ ok: true, pushed: true, pulled: false })
    expect(server.mapRev(withImage.meta.id)).toBe(1)
    expect(server.mapRev(plain.meta.id)).toBe(1)
    expect(server.assetNames()).toEqual([name])
    const assetAt = server.calls.indexOf(`PUT /assets/${name}`)
    const mapAt = server.calls.indexOf(`PUT /maps/${withImage.meta.id}`)
    expect(assetAt).toBeGreaterThan(-1)
    expect(assetAt).toBeLessThan(mapAt)
  })

  it('second_device_downloads_everything', async () => {
    const server = new FakeCloudServer()
    const a = new Device(server)
    const doc = edit(newMap('# Pics\n- Cat'), 1000, (x) => void (x.nodes[nid(x, 'Cat')].image = { src: 'data:image/png;base64,AAAA', w: 1, h: 1 }))
    const name = assetName(9)
    a.save(doc, () => name)
    a.assets.set(name, new Uint8Array([9, 9]))
    await a.sync()
    const b = new Device(server)
    const r = await b.sync()
    expect(r).toMatchObject({ ok: true, pulled: true, pushed: false, changedMapIds: [doc.meta.id] })
    expect(b.files.get(doc.meta.id)).toBe(a.files.get(doc.meta.id))
    expect(Array.from(b.assets.get(name)!)).toEqual([9, 9])
    server.calls.length = 0
    const idle = await b.sync()
    expect(idle).toMatchObject({ ok: true, pulled: false, pushed: false, changedMapIds: [] })
    expect(server.calls).toEqual(['GET /changes'])
  })

  it('a_second_sync_after_our_own_push_only_asks_for_changes', async () => {
    const { server, a } = await pair()
    server.calls.length = 0
    expect(await a.sync()).toMatchObject({ ok: true, pulled: false, pushed: false })
    expect(server.calls).toEqual(['GET /changes'])
  })

  it('pulls_every_page_of_changes_in_one_run', async () => {
    const server = new FakeCloudServer({ pageSize: 2 })
    const a = new Device(server)
    for (let i = 0; i < 5; i++) a.save(newMap(`# Map ${i}`))
    await a.sync()
    const b = new Device(server)
    const r = await b.sync()
    expect(r.changedMapIds).toHaveLength(5)
    expect(b.files.size).toBe(5)
    expect(b.cursorValue).toBe(5)
  })
})

describe('cloudSyncOnce: edits on two devices', () => {
  it('edits_to_different_ideas_merge_without_conflict', async () => {
    const { a, b, id } = await pair()
    a.save(edit(a.load(id), 2000, (x) => void T.addChild(x, nid(x, 'One'), 'from A')))
    b.save(edit(b.load(id), 3000, (x) => void T.addChild(x, nid(x, 'Two'), 'from B')))
    await a.sync()
    const r = await b.sync()
    expect(r).toMatchObject({ ok: true, merged: 1, conflicts: 0, pushed: true, changedMapIds: [id] })
    expect(texts(b.load(id))).toEqual(['from A', 'from B', 'One', 'Trip', 'Two'].sort())
    await a.sync()
    expect(a.files.get(id)).toBe(b.files.get(id))
  })

  it('same_field_edit_counts_one_conflict_newer_wins', async () => {
    const { a, b, id } = await pair()
    a.save(edit(a.load(id), 2000, (x) => T.setText(x, nid(x, 'One'), 'A says')))
    b.save(edit(b.load(id), 3000, (x) => T.setText(x, nid(x, 'One'), 'B says')))
    await a.sync()
    const r = await b.sync()
    expect(r).toMatchObject({ ok: true, merged: 1, conflicts: 1 })
    expect(texts(b.load(id))).toContain('B says')
    expect(texts(b.load(id))).not.toContain('A says')
  })

  it('conflict_409_merges_and_retries_then_converges', async () => {
    const { server, a, b, id } = await pair()
    const c = new Device(server)
    await c.sync()
    a.save(edit(a.load(id), 2000, (x) => void T.addChild(x, nid(x, 'One'), 'from A')))
    b.save(edit(b.load(id), 3000, (x) => void T.addChild(x, nid(x, 'Two'), 'from B')))
    // A saves between B's look at the changes and B's save: B's save is refused with 409
    server.before(`PUT /maps/${id}`, async () => void (await a.sync()))
    server.calls.length = 0
    const r = await b.sync()
    expect(r).toMatchObject({ ok: true, pushed: true, merged: 1 })
    expect(server.calls.filter((x) => x === `PUT /maps/${id}`)).toHaveLength(3) // A's, B's refused, B's again
    c.save(edit(c.load(id), 4000, (x) => void T.addChild(x, x.root, 'from C')))
    await c.sync()
    await a.sync()
    await b.sync()
    await c.sync()
    for (const d of [a, b, c]) expect(texts(d.load(id))).toEqual(expect.arrayContaining(['from A', 'from B', 'from C']))
    expect(a.files.get(id)).toBe(b.files.get(id))
    expect(b.files.get(id)).toBe(c.files.get(id))
  })

  it('offline_for_days_old_base_merge_loses_nothing', async () => {
    const { server, a, b, id } = await pair()
    for (let i = 1; i <= 5; i++) {
      a.save(edit(a.load(id), 2000 + i, (x) => void T.addChild(x, nid(x, 'One'), `a${i}`)))
      await a.sync()
    }
    b.save(edit(b.load(id), 9000, (x) => void T.addChild(x, nid(x, 'Two'), 'offline note')))
    const r = await b.sync()
    expect(r).toMatchObject({ ok: true, merged: 1, conflicts: 0 })
    expect(texts(b.load(id))).toEqual(expect.arrayContaining(['a1', 'a2', 'a3', 'a4', 'a5', 'offline note']))
    expect(server.mapRev(id)).toBe(7)
    await a.sync()
    expect(a.files.get(id)).toBe(b.files.get(id))
  })

  it('missing_base_after_storage_wipe_merges_with_null_base', async () => {
    const { a, b, id } = await pair()
    a.save(edit(a.load(id), 2000, (x) => void T.addChild(x, nid(x, 'One'), 'from A')))
    await a.sync()
    b.save(edit(b.load(id), 3000, (x) => void T.addChild(x, nid(x, 'Two'), 'from B')))
    b.wipeBase() // the browser forgot its sync data
    const r = await b.sync()
    expect(r.ok).toBe(true)
    expect(texts(b.load(id))).toEqual(expect.arrayContaining(['from A', 'from B', 'One', 'Two']))
    await a.sync()
    expect(a.files.get(id)).toBe(b.files.get(id))
  })
})

describe('cloudSyncOnce: deleting and the trash', () => {
  it('local_delete_forever_becomes_remote_tombstone_and_other_device_removes_it', async () => {
    const { server, a, b, id } = await pair()
    a.files.delete(id)
    await a.sync()
    expect(server.isDeleted(id)).toBe(true)
    expect(a.bases.has(id)).toBe(false)
    const r = await b.sync()
    expect(r).toMatchObject({ ok: true, pulled: true, changedMapIds: [id] })
    expect(b.files.has(id)).toBe(false)
    expect(b.bases.has(id)).toBe(false)
    server.calls.length = 0
    expect(await b.sync()).toMatchObject({ pulled: false, pushed: false })
    expect(server.calls).toEqual(['GET /changes'])
  })

  it('a_delete_never_removes_an_edit_that_arrived_during_the_run', async () => {
    // A deleted the map. While A's run is going, B saves an edit. A's delete must not throw that edit away.
    const { server, a, b, id } = await pair()
    a.files.delete(id)
    server.before(`DELETE /maps/${id}`, async () => {
      b.save(edit(b.load(id), 7000, (x) => void T.addChild(x, nid(x, 'One'), 'saved while A was deleting')))
      await b.sync()
    })
    const r = await a.sync()
    expect(r).toMatchObject({ ok: true })
    expect(server.isDeleted(id)).toBe(false) // the edit wins
    expect(texts(a.load(id))).toContain('saved while A was deleting') // and A has the map back, with that edit
    expect(a.files.get(id)).toBe(server.mapText(id))
    expect(a.bases.get(id)?.rev).toBe(server.mapRev(id))
    expect(r.changedMapIds).toContain(id)
  })

  it('a delete of a map that was already deleted elsewhere just forgets it', async () => {
    const { server, a, b, id } = await pair()
    b.files.delete(id)
    await b.sync() // B deleted it first
    a.files.delete(id)
    const r = await a.sync()
    expect(r.ok).toBe(true)
    expect(server.isDeleted(id)).toBe(true)
    expect(a.bases.has(id)).toBe(false)
  })

  it('edit_beats_remote_delete_and_map_is_uploaded_again', async () => {
    const { server, a, b, id } = await pair()
    a.files.delete(id)
    await a.sync()
    b.save(edit(b.load(id), 5000, (x) => void T.addChild(x, x.root, 'still working on it')))
    const r = await b.sync()
    expect(r).toMatchObject({ ok: true, pushed: true })
    expect(b.files.has(id)).toBe(true)
    expect(server.isDeleted(id)).toBe(false)
    expect(server.mapText(id)).toBe(b.files.get(id))
    await a.sync()
    expect(texts(a.load(id))).toContain('still working on it')
  })

  it('trashed_state_syncs_as_a_field_and_nothing_is_deleted', async () => {
    const { server, a, b, id } = await pair()
    a.save(edit(a.load(id), 2000, (x) => void (x.meta.trashedAt = 2000)))
    await a.sync()
    await b.sync()
    expect(b.files.has(id)).toBe(true)
    expect(b.load(id).meta.trashedAt).toBe(2000)
    expect(server.isDeleted(id)).toBe(false)
    // restored on A while B adds an idea: both changes survive
    a.save(edit(a.load(id), 3000, (x) => void (x.meta.trashedAt = null)))
    b.save(edit(b.load(id), 3500, (x) => void T.addChild(x, nid(x, 'One'), 'added in the trash')))
    await a.sync()
    await b.sync()
    expect(b.load(id).meta.trashedAt ?? null).toBeNull()
    expect(texts(b.load(id))).toContain('added in the trash')
  })
})

describe('cloudSyncOnce: when something goes wrong', () => {
  it('unauthorized_midway_returns_error_unauthorized_and_changes_no_local_file', async () => {
    const server = new FakeCloudServer()
    const a = new Device(server)
    const docs = ['# M1', '# M2', '# M3'].map((o) => newMap(o))
    for (const d of docs) a.save(d)
    await a.sync()
    const b = new Device(server)
    server.failAt(3, 401) // changes, then the first map, then the session ends
    const r = await b.sync()
    expect(r).toMatchObject({ ok: false, errorCode: 'unauthorized' })
    expect(r.error).toMatch(/重新登录/)
    expect(b.cursorValue).toBe(0)
    expect(b.files.size).toBe(1) // only the map that was complete
    for (const [id, text] of b.files) expect(text).toBe(server.mapText(id))
    expect(server.calls.filter((c) => c.startsWith('GET /maps')).length).toBe(2) // it stopped: no retry loop
    const again = await b.sync() // the session works again
    expect(again.ok).toBe(true)
    expect(b.files.size).toBe(3)
  })

  it('network_error_leaves_base_and_cursor_unchanged', async () => {
    const { server, a, b, id } = await pair()
    a.save(edit(a.load(id), 2000, (x) => void T.addChild(x, nid(x, 'One'), 'new')))
    await a.sync()
    const before = { cursor: b.cursorValue, base: b.bases.get(id), file: b.files.get(id) }
    server.failNext('network')
    const r = await b.sync()
    expect(r).toMatchObject({ ok: false, errorCode: 'network' })
    expect({ cursor: b.cursorValue, base: b.bases.get(id), file: b.files.get(id) }).toEqual(before)
    expect((await b.sync()).ok).toBe(true)
    expect(texts(b.load(id))).toContain('new')
  })

  it('one_map_too_large_is_listed_in_failed_and_others_sync', async () => {
    const server = new FakeCloudServer({ maxMapBytes: 3000 })
    const a = new Device(server)
    const big = newMap('# Big\n' + Array.from({ length: 80 }, (_, i) => `- idea number ${i}`).join('\n'))
    const small1 = newMap('# Small one')
    const small2 = newMap('# Small two')
    for (const d of [big, small1, small2]) a.save(d)
    const r = await a.sync()
    expect(r.ok).toBe(true)
    expect(r.failed).toEqual([{ id: big.meta.id, code: 'too_large', error: expect.stringMatching(/5 MB|larger/i) }])
    expect(server.mapRev(small1.meta.id)).toBe(1)
    expect(server.mapRev(small2.meta.id)).toBe(1)
    expect(server.mapRev(big.meta.id)).toBeUndefined()
    expect(a.files.has(big.meta.id)).toBe(true) // the map itself is untouched
  })

  it('an_image_over_the_limit_fails_only_its_map', async () => {
    const server = new FakeCloudServer({ maxAssetBytes: 2 })
    const a = new Device(server)
    const pic = edit(newMap('# Pic\n- Cat'), 1000, (x) => void (x.nodes[nid(x, 'Cat')].image = { src: 'data:image/png;base64,AAAA', w: 1, h: 1 }))
    const name = assetName(3)
    a.save(pic, () => name)
    a.assets.set(name, new Uint8Array([1, 2, 3]))
    const plain = newMap('# Plain')
    a.save(plain)
    const r = await a.sync()
    expect(r.ok).toBe(true)
    expect(r.failed?.map((f) => [f.id, f.code])).toEqual([[pic.meta.id, 'too_large']])
    expect(server.mapRev(pic.meta.id)).toBeUndefined() // the map is not uploaded without its image
    expect(server.mapRev(plain.meta.id)).toBe(1)
  })

  it('quota_exceeded_on_one_map_is_listed_and_the_rest_sync', async () => {
    const server = new FakeCloudServer()
    const a = new Device(server)
    const docs = ['# Q1', '# Q2'].map((o) => newMap(o))
    for (const d of docs) a.save(d)
    server.failAt(2, 402) // changes, then the first save is refused
    const r = await a.sync()
    expect(r.ok).toBe(true)
    expect(r.failed).toHaveLength(1)
    expect(r.failed![0].code).toBe('quota_exceeded')
    expect([server.mapRev(docs[0].meta.id), server.mapRev(docs[1].meta.id)].filter(Boolean)).toHaveLength(1)
  })

  it('autosave_is_paused_during_the_run_and_resumed_after_even_on_failure', async () => {
    const { server, a } = await pair()
    server.failNext('network')
    await a.sync()
    expect(a.paused).toBe(0)
    await a.sync()
    expect(a.paused).toBe(0)
  })
})

describe('cloudSyncOnce: what is sent', () => {
  it('sends_the_same_text_the_device_has', async () => {
    const server = new FakeCloudServer()
    const a = new Device(server)
    const doc = newMap('# سلام\n- دنیا 👩‍👩‍👧')
    a.save(doc)
    await a.sync()
    expect(server.mapText(doc.meta.id)).toBe(textOf(doc))
  })
})
