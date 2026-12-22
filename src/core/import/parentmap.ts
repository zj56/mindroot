import { uid } from '../ids'
import { SCHEMA_VERSION, type MapDoc, type MindNode, type NodeImage } from '../types'

const LAYOUTS = ['mindmap', 'right', 'left', 'down', 'up', 'radial']
const HEX = /^#[0-9a-fA-F]{6}$/
const IMAGE_DATA_URL = /^data:image\/(?:png|jpe?g|webp|gif);base64,/i
/** Root texts that only say "the central idea"; the file's own `title` is more useful there. */
const PLACEHOLDER_ROOT = new Set(['中心主题', 'Central idea', '未命名', '未命名导图', 'Untitled', 'Untitled map'])

export interface ParentMapNode {
  id?: unknown
  parent?: unknown
  text?: unknown
  x?: unknown
  y?: unknown
  collapsed?: unknown
  color?: unknown
  side?: unknown
  image?: unknown
  imageWidth?: unknown
  imageHeight?: unknown
}

export interface ParentMap {
  rootId: string
  title?: unknown
  layout?: unknown
  nodes: Record<string, ParentMapNode>
}

/** True for JSON maps that store nodes as `{ id: { parent, text, ... } }` with a top-level `rootId`. */
export function isParentMap(data: unknown): data is ParentMap {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  const d = data as Record<string, unknown>
  if (typeof d.rootId !== 'string' || !d.nodes || typeof d.nodes !== 'object' || Array.isArray(d.nodes)) return false
  const root = (d.nodes as Record<string, unknown>)[d.rootId]
  return !!root && typeof root === 'object' && 'parent' in (root as object)
}

/** Plain text of a node; inline HTML (some editors wrap text in `<font>`/`<span>`) is reduced to its text. */
function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  let s = raw.replace(/\r\n?/g, '\n')
  if (/<[a-z][^>]*>/i.test(s)) {
    s = s
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:div|p|li|h[1-6])>/gi, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&amp;/gi, '&')
  }
  return s.trim()
}

function toImage(src: unknown, width: unknown, height: unknown): NodeImage | undefined {
  if (typeof src !== 'string' || !IMAGE_DATA_URL.test(src)) return undefined
  const dim = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.max(1, Math.min(4000, Math.round(v))) : fallback
  return { src, w: dim(width, 200), h: dim(height, 120) }
}

const coord = (n: ParentMapNode | undefined, axis: 'x' | 'y') => {
  const v = n?.[axis]
  return typeof v === 'number' && Number.isFinite(v) ? v : Number.MAX_SAFE_INTEGER
}

/**
 * Import a mind map whose JSON stores every node as `{ parent, text, x, y, collapsed, color, image }`
 * under a `nodes` object and names the root in `rootId`. Children are rebuilt from the `parent`
 * links and sorted by their vertical position (the order they appear on screen in the source app).
 * Inline images (data URLs) are kept as node images; anything disconnected is kept under the root.
 */
export function fromParentMap(data: unknown): MapDoc {
  if (!isParentMap(data)) throw new Error('不是有效的导图 JSON')
  const { rootId, nodes } = data
  const rootSrc = nodes[rootId]
  const keys = Object.keys(nodes)
  const title = cleanText(data.title)

  let rootText = cleanText(rootSrc.text)
  if (!rootText || (PLACEHOLDER_ROOT.has(rootText) && title && !PLACEHOLDER_ROOT.has(title))) rootText = title || rootText || '导入的导图'

  const kidsOf = new Map<string, string[]>()
  for (const key of keys) {
    const parent = nodes[key]?.parent
    if (key === rootId || typeof parent !== 'string' || parent === key || !nodes[parent]) continue
    let list = kidsOf.get(parent)
    if (!list) kidsOf.set(parent, (list = []))
    list.push(key)
  }
  for (const list of kidsOf.values()) {
    list.sort((a, b) => coord(nodes[a], 'y') - coord(nodes[b], 'y') || coord(nodes[a], 'x') - coord(nodes[b], 'x'))
  }

  const out: Record<string, MindNode> = {}
  const rootNewId = uid()
  const rootNode: MindNode = { id: rootNewId, parentId: null, children: [], text: rootText }
  if (rootSrc.collapsed === true) rootNode.collapsed = true
  if (typeof rootSrc.color === 'string' && HEX.test(rootSrc.color)) rootNode.color = rootSrc.color
  const rootImage = toImage(rootSrc.image, rootSrc.imageWidth, rootSrc.imageHeight)
  if (rootImage) rootNode.image = rootImage
  out[rootNewId] = rootNode

  const seen = new Set<string>([rootId])
  const makeNode = (key: string, parentId: string, isRootChild: boolean): MindNode => {
    const src = nodes[key]
    const node: MindNode = { id: uid(), parentId, children: [], text: cleanText(src.text) }
    if (src.collapsed === true) node.collapsed = true
    if (typeof src.color === 'string' && HEX.test(src.color)) node.color = src.color
    if (isRootChild && (src.side === 'left' || src.side === 'right')) node.side = src.side
    const img = toImage(src.image, src.imageWidth, src.imageHeight)
    if (img) node.image = img
    out[node.id] = node
    return node
  }

  /** Breadth-first so a malformed cycle in the parent links cannot recurse forever. */
  const drain = (startSrc: string, startNew: string) => {
    const queue: [string, string][] = [[startSrc, startNew]]
    while (queue.length) {
      const [srcId, newId] = queue.shift()!
      for (const kid of kidsOf.get(srcId) ?? []) {
        if (seen.has(kid)) continue
        seen.add(kid)
        const node = makeNode(kid, newId, newId === rootNewId)
        out[newId].children.push(node.id)
        queue.push([kid, node.id])
      }
    }
  }
  drain(rootId, rootNewId)
  // nodes with no parent, a missing parent or inside a cycle: keep them as branches of the root
  for (const key of keys) {
    if (seen.has(key)) continue
    seen.add(key)
    const node = makeNode(key, rootNewId, true)
    out[rootNewId].children.push(node.id)
    drain(key, node.id)
  }

  const layout = LAYOUTS.includes(data.layout as string) ? (data.layout as MapDoc['layout']) : 'mindmap'
  const now = Date.now()
  return {
    v: SCHEMA_VERSION,
    meta: { id: uid(12), title: rootText, createdAt: now, updatedAt: now, nodeCount: Object.keys(out).length, tags: [] },
    root: rootNewId,
    nodes: out,
    relations: [],
    layout,
    edge: 'curve',
    themeId: 'mint',
    bg: 'dots',
  }
}
