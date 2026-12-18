// @AI-Begin Gp1aB 20261126 Claude Code
/**
 * 代码图谱数据层：只读打开 `.codegraph/codegraph.db`，把 nodes / edges / files
 * 组织成浏览器可渲染的「节点 + 边 + 预算说明」。
 *
 * 为什么直读 sqlite 而不是拼 CLI：codegraph CLI 没有 graph 类子命令（已实测
 * `--help`），而索引库结构稳定、全表扫 8088 行只要 65ms，直读比解析 CLI 文本可靠。
 *
 * 为什么失败一律返回 `{ ok:false }` 而不抛错：图谱是面板的增强功能，宿主没有
 * node:sqlite、索引正在重建、schema 变了，都不该让整个插件或面板失效。
 */
import { readdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
// @AI-End Gp1aB 20261126 Claude Code

// @AI-Begin Gp2cD 20261126 Claude Code
/** 单次响应的硬上限：再大浏览器也画不动。 */
const HARD_MAX_NODES = 4000
const HARD_MAX_EDGES = 32000
/** 响应体字节上限：超过就继续降级，避免宿主 JSON 序列化与浏览器解析被拖死。 */
const MAX_BODY_BYTES = 4 * 1024 * 1024
/** 符号签名截断长度：完整签名对图谱节点没有意义，只会撑大响应体。 */
const SIGNATURE_LIMIT = 120
const DEFAULT_SYMBOL_LIMIT = 1200
const DEFAULT_FILE_LIMIT = 2000

/**
 * 默认边类型：排除 contains。
 * contains 是「文件 → 符号」的包含关系；在文件级会全部变成自环，在符号级会让
 * 每个符号都连回自己的文件，图谱会糊成一团毛球。
 */
const DEFAULT_EDGE_KINDS = Object.freeze([
  'calls', 'imports', 'references', 'extends', 'implements', 'instantiates', 'decorates',
])

let sqliteCache

/**
 * 动态、可选地加载 node:sqlite。
 * 用 import 而不是 require：插件是 ESM；旧运行时没有该内置模块时静默回落 null，
 * 由调用方翻译成 ok:false，绝不能让插件加载失败。
 */
async function loadSqlite() {
  if (sqliteCache !== undefined) return sqliteCache
  try {
    sqliteCache = await import('node:sqlite')
  } catch {
    sqliteCache = null
  }
  return sqliteCache
}
// @AI-End Gp2cD 20261126 Claude Code

// @AI-Begin Gp3eF 20261126 Claude Code
/** 统一失败响应；status 固定 200 的路由层会原样写出。 */
function failure(status, error, hint) {
  return {
    status,
    body: { ok: false, error, ...(typeof hint === 'string' && hint !== '' ? { hint } : {}) },
  }
}

/** 取错误消息（任何值都不抛错）。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error ?? '')
}

/** 字符串比较器：不用 localeCompare，避免不同 ICU 数据导致顺序漂移。 */
function compareText(left, right) {
  const a = String(left)
  const b = String(right)
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/** 把 reason 片段拼成一句；空片段自动省略。 */
function appendReason(current, extra) {
  if (typeof extra !== 'string' || extra === '') return current
  if (typeof current !== 'string' || current === '') return extra
  return current + '；' + extra
}
// @AI-End Gp3eF 20261126 Claude Code

// @AI-Begin Gp4gH 20261126 Claude Code
/**
 * 找项目里的索引数据库。
 *
 * 不写死 `codegraph.db`：`locateIndex` 判定项目时看的是「任意 *.db」，说明上游
 * 允许库名变化；优先 codegraph.db，找不到再按名字排序取第一个，保证确定性。
 *
 * @param {string} projectRoot 项目根绝对路径
 * @returns {string | undefined} 数据库绝对路径
 */
function databasePathOf(projectRoot) {
  const indexDir = join(projectRoot, '.codegraph')
  let stat
  try {
    stat = statSync(indexDir)
  } catch {
    return undefined
  }
  if (stat.isDirectory() !== true) return undefined
  let entries
  try {
    entries = readdirSync(indexDir)
  } catch {
    return undefined
  }
  const databases = entries.filter((name) => name.toLowerCase().endsWith('.db')).sort(compareText)
  if (databases.length === 0) return undefined
  const preferred = databases.find((name) => name.toLowerCase() === 'codegraph.db')
  return join(indexDir, preferred ?? databases[0])
}

/**
 * 以只读方式打开索引库。
 * @param {Function} DatabaseSync node:sqlite 的构造器
 * @param {string} dbPath 数据库路径
 * @returns {{ db?: object, failure?: object }} 打开结果
 */
function openDatabase(DatabaseSync, dbPath) {
  if (typeof DatabaseSync !== 'function') {
    return { failure: failure(200, '当前宿主没有可用的 node:sqlite', '升级 DSH 运行时，或改用 codegraph CLI 查看') }
  }
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    // 索引可能正被 codegraph 写入：给出 3 秒等待窗口，避免一次瞬时锁就报失败。
    db.exec('PRAGMA busy_timeout = 3000')
    return { db }
  } catch (error) {
    // PRAGMA 失败时连接已经建好，先关掉再返回，避免只读句柄泄漏。
    if (db !== undefined) {
      try {
        db.close()
      } catch {
        // 关闭失败没有补救手段。
      }
    }
    return {
      failure: failure(200, '无法读取代码图谱索引', dbPath + '：' + messageOf(error)),
    }
  }
}

/**
 * 三张必需表是否齐全。
 * 旧版 schema 或缺表的库直接给 ok:false，而不是让后续 SQL 抛错。
 */
function hasRequiredTables(db) {
  const rows = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('nodes', 'edges', 'files')",
  ).all()
  const names = new Set(rows.map((row) => row.name))
  return names.has('nodes') && names.has('edges') && names.has('files')
}
// @AI-End Gp4gH 20261126 Claude Code

// @AI-Begin Gp5iJ 20261126 Claude Code
/** 把签名截断到固定长度；非字符串按空串处理。 */
function truncateSignature(text) {
  return typeof text === 'string' ? text.slice(0, SIGNATURE_LIMIT) : ''
}

/** 由 nodes 行构造符号级节点（字段形状与响应契约一致）。 */
function toSymbolNode(row) {
  const id = typeof row.id === 'string' ? row.id : ''
  return {
    id,
    label: typeof row.name === 'string' && row.name !== '' ? row.name : id,
    kind: typeof row.kind === 'string' ? row.kind : '',
    file: typeof row.file_path === 'string' ? row.file_path : '',
    startLine: row.start_line ?? null,
    endLine: row.end_line ?? null,
    signature: truncateSignature(row.signature),
    degree: 0,
    weight: 0,
  }
}

/** 节点优先级：度数高的先保留，同分按 id，保证输出确定。 */
function compareNodes(left, right) {
  if (right.degree !== left.degree) return right.degree - left.degree
  return compareText(left.id, right.id)
}

/** 边优先级：权重高的先保留，同分按 kind / s / t，保证输出确定。 */
function compareEdges(left, right) {
  if (right.weight !== left.weight) return right.weight - left.weight
  const kind = compareText(left.kind, right.kind)
  if (kind !== 0) return kind
  const source = compareText(left.s, right.s)
  if (source !== 0) return source
  return compareText(left.t, right.t)
}

/** 统计各类别数量，供 stats 使用。 */
function countBy(items, key) {
  const counts = {}
  for (const item of items) {
    const value = typeof item?.[key] === 'string' ? item[key] : ''
    if (value === '') continue
    counts[value] = (counts[value] ?? 0) + 1
  }
  return counts
}
// @AI-End Gp5iJ 20261126 Claude Code

// @AI-Begin Gp6kL 20261126 Claude Code
/**
 * 解析生效的边类型白名单。
 * 显式传了 edgeKinds 就以它为准；`includeContains` 是「追加」而不是「覆盖」，
 * 这样用户勾上「包含关系」时不会把原本选中的调用边一起弄丢。
 */
function effectiveEdgeKinds(options) {
  const base = Array.isArray(options.edgeKinds) && options.edgeKinds.length > 0
    ? [...options.edgeKinds]
    : [...DEFAULT_EDGE_KINDS]
  if (options.includeContains === true && base.includes('contains') !== true) {
    base.push('contains')
  }
  return base
}

/** 拼 SQL 占位符；空数组提前由调用方处理。 */
function placeholdersOf(values) {
  return values.map(() => '?').join(', ')
}

/**
 * 读取符号级候选节点。
 * 默认排除 file / import：前言已说明 import 会把图变成噪声；file 节点只在
 * files 级充当节点，混进符号级会与 contains 边重复表达同一种关系。
 *
 * @param {object} db 数据库连接
 * @param {string[]} kinds 显式 node kind 白名单；空数组表示默认排除规则
 * @returns {Array<object>} nodes 行
 */
function loadSymbolRows(db, kinds) {
  const columns = 'id, kind, name, file_path, start_line, end_line, signature'
  if (!Array.isArray(kinds) || kinds.length === 0) {
    return db.prepare(
      `SELECT ${columns} FROM nodes WHERE kind NOT IN ('file', 'import')`,
    ).all()
  }
  return db.prepare(
    `SELECT ${columns} FROM nodes WHERE kind IN (${placeholdersOf(kinds)})`,
  ).all(...kinds)
}

/** 读取指定类型的边（不聚合，保留每一行）。 */
function loadEdgeRows(db, edgeKinds) {
  return db.prepare(
    'SELECT source, target, kind FROM edges WHERE kind IN (' + placeholdersOf(edgeKinds) + ')',
  ).all(...edgeKinds)
}

/** 符号级图：节点来自 nodes，边两端都必须落在节点集合内。 */
function collectSymbolGraph(db, options) {
  const nodeMap = new Map()
  for (const row of loadSymbolRows(db, options.kinds)) {
    const node = toSymbolNode(row)
    if (node.id !== '') nodeMap.set(node.id, node)
  }

  const edgeKinds = effectiveEdgeKinds(options)
  // 同 (source, target, kind) 的多行边合并成一条并累加权重：sqlite 里一次调用
  // 可能对应多行（不同行号/证据），图上看一条就够，权重表达频次。
  const merged = new Map()
  for (const row of loadEdgeRows(db, edgeKinds)) {
    const source = row.source
    const target = row.target
    if (nodeMap.has(source) !== true || nodeMap.has(target) !== true) continue
    const key = source + '\u0000' + target + '\u0000' + row.kind
    const existing = merged.get(key)
    if (existing === undefined) {
      merged.set(key, { s: source, t: target, kind: row.kind, weight: 1 })
    } else {
      existing.weight += 1
    }
  }

  const edges = [...merged.values()]
  for (const edge of edges) {
    const source = nodeMap.get(edge.s)
    const target = nodeMap.get(edge.t)
    source.degree += 1
    source.weight += edge.weight
    target.degree += 1
    target.weight += edge.weight
  }

  return {
    level: 'symbols',
    nodeMap,
    edges,
    requestedNodes: nodeMap.size,
    degraded: null,
    reasons: [],
    truncated: false,
  }
}
// @AI-End Gp6kL 20261126 Claude Code

// @AI-Begin Gp7mN 20261126 Claude Code
/** files 表里的全部路径；表为空时回落到 nodes 里的 file 节点。 */
function loadFilePathRows(db) {
  const rows = db.prepare('SELECT path FROM files').all()
  const paths = rows
    .map((row) => row.path)
    .filter((path) => typeof path === 'string' && path !== '')
  if (paths.length > 0) return paths
  return db.prepare(
    "SELECT DISTINCT file_path AS path FROM nodes WHERE kind = 'file' AND file_path IS NOT NULL",
  ).all().map((row) => row.path)
}

/** file 节点的结束行；files 表没有行号，只能从 nodes 补齐。 */
function loadFileEndLines(db) {
  const lines = new Map()
  try {
    const rows = db.prepare(
      "SELECT file_path, MAX(end_line) AS end_line FROM nodes WHERE kind = 'file' AND file_path IS NOT NULL GROUP BY file_path",
    ).all()
    for (const row of rows) {
      if (typeof row.file_path === 'string' && typeof row.end_line === 'number') {
        lines.set(row.file_path, row.end_line)
      }
    }
  } catch {
    // 行号只是展示用，补不到就退化成 null，不影响图结构。
  }
  return lines
}

/**
 * 文件级图：节点 = 全部文件，边 = 符号级边聚合到 file_path。
 *
 * 用 SQL 做聚合而不是在 JS 里过 2 万条边：join nodes 两次就能拿到两端文件，
 * GROUP BY 后同 (s,t,kind) 的权重由 COUNT(*) 直接算好，内存只跟聚合结果成正比。
 */
function collectFileGraph(db, options) {
  const nodeMap = new Map()
  const endLines = loadFileEndLines(db)
  for (const path of loadFilePathRows(db)) {
    if (nodeMap.has(path)) continue
    nodeMap.set(path, {
      id: path,
      label: basename(path),
      kind: 'file',
      file: path,
      startLine: 1,
      endLine: endLines.get(path) ?? null,
      degree: 0,
      weight: 0,
    })
  }

  const edgeKinds = effectiveEdgeKinds(options)
  const rows = db.prepare(
    'SELECT s.file_path AS source, t.file_path AS target, e.kind AS kind, COUNT(*) AS weight '
    + 'FROM edges e '
    + 'JOIN nodes s ON s.id = e.source '
    + 'JOIN nodes t ON t.id = e.target '
    + 'WHERE e.kind IN (' + placeholdersOf(edgeKinds) + ') '
    + 'AND s.file_path IS NOT NULL AND t.file_path IS NOT NULL '
    + 'AND s.file_path <> t.file_path '
    + 'GROUP BY s.file_path, t.file_path, e.kind',
  ).all(...edgeKinds)

  const edges = []
  for (const row of rows) {
    // 索引可能落后于文件系统：文件被删了但边还在，按节点集合过滤掉。
    if (nodeMap.has(row.source) !== true || nodeMap.has(row.target) !== true) continue
    const weight = Number(row.weight)
    const edge = {
      s: row.source,
      t: row.target,
      kind: row.kind,
      weight: Number.isFinite(weight) && weight > 0 ? weight : 1,
    }
    edges.push(edge)
    const source = nodeMap.get(edge.s)
    const target = nodeMap.get(edge.t)
    source.degree += 1
    source.weight += edge.weight
    target.degree += 1
    target.weight += edge.weight
  }

  return {
    level: 'files',
    nodeMap,
    edges,
    requestedNodes: nodeMap.size,
    degraded: null,
    reasons: [],
    truncated: false,
  }
}
// @AI-End Gp7mN 20261126 Claude Code

// @AI-Begin Gp8oP 20261126 Claude Code
/**
 * 解析 focus 种子：按任务书顺序「name → file_path → id」逐级兜底。
 * 回退顺序是硬约定：同名函数很常见，先按名字才能做到「聚焦某个符号」。
 */
function resolveFocusSeeds(db, focus) {
  const columns = 'id, kind, name, file_path, start_line, end_line, signature'
  // 不设 LIMIT：同名符号可能分布在很多文件里，截断会让「聚焦」少画一部分种子。
  const byName = db.prepare(`SELECT ${columns} FROM nodes WHERE name = ?`).all(focus)
  if (byName.length > 0) return byName

  // Windows 用户可能敲反斜杠，索引里统一是正斜杠：两种写法都试。
  const normalized = focus.replace(/\\/g, '/')
  const byFile = db.prepare(
    `SELECT ${columns} FROM nodes WHERE file_path = ? OR replace(file_path, '\\', '/') = ?`,
  ).all(focus, normalized)
  if (byFile.length > 0) return byFile

  return db.prepare(`SELECT ${columns} FROM nodes WHERE id = ?`).all(focus)
}

/**
 * focus 级图：在无向图上做 BFS 取 depth 跳邻域，输出诱导子图。
 *
 * 为什么要无向：用户点「聚焦」是想看「谁和它有关」，只沿出边会漏掉调用者；
 * 但输出时保留原始方向，否则调用关系就被抹掉了。
 */
function collectFocusGraph(db, options) {
  const focus = typeof options.focus === 'string' ? options.focus.trim() : ''
  if (focus === '') return { failure: failure(404, '没有找到符号或文件：' + String(options.focus ?? '')) }
  const seeds = resolveFocusSeeds(db, focus)
  if (seeds.length === 0) {
    return { failure: failure(404, '没有找到符号或文件：' + options.focus) }
  }

  const nodeMap = new Map()
  for (const row of loadSymbolRows(db, options.kinds)) {
    const node = toSymbolNode(row)
    if (node.id !== '') nodeMap.set(node.id, node)
  }
  const seedIds = new Set()
  for (const row of seeds) {
    if (typeof row.id !== 'string' || row.id === '') continue
    seedIds.add(row.id)
    // 种子即使被 kinds 过滤掉也要保留：用户明确点名了它。
    if (nodeMap.has(row.id) !== true) nodeMap.set(row.id, toSymbolNode(row))
  }

  const edgeKinds = effectiveEdgeKinds(options)
  const adjacency = new Map()
  const allowed = new Set(nodeMap.keys())
  const rawEdges = []
  for (const row of loadEdgeRows(db, edgeKinds)) {
    if (allowed.has(row.source) !== true || allowed.has(row.target) !== true) continue
    rawEdges.push(row)
    if (adjacency.has(row.source) !== true) adjacency.set(row.source, [])
    if (adjacency.has(row.target) !== true) adjacency.set(row.target, [])
    adjacency.get(row.source).push(row.target)
    adjacency.get(row.target).push(row.source)
  }

  // 路由层已把 depth 限制在 1–3；这里再钳一次，防止直接调用本模块时传入巨大值。
  const requestedDepth = Number.isInteger(options.depth) ? options.depth : 1
  const depth = Math.max(1, Math.min(requestedDepth, 3))
  const visited = new Set(seedIds)
  let frontier = [...seedIds].sort(compareText)
  for (let hop = 0; hop < depth && frontier.length > 0; hop += 1) {
    const next = []
    for (const id of frontier) {
      for (const neighbor of adjacency.get(id) ?? []) {
        if (visited.has(neighbor)) continue
        visited.add(neighbor)
        next.push(neighbor)
      }
    }
    frontier = next.sort(compareText)
  }

  // 诱导子图：两端都在邻域内的原始边；方向保持 source → target。
  const merged = new Map()
  for (const row of rawEdges) {
    if (visited.has(row.source) !== true || visited.has(row.target) !== true) continue
    const key = row.source + '\u0000' + row.target + '\u0000' + row.kind
    const existing = merged.get(key)
    if (existing === undefined) {
      merged.set(key, { s: row.source, t: row.target, kind: row.kind, weight: 1 })
    } else {
      existing.weight += 1
    }
  }

  const focusNodes = new Map()
  for (const id of visited) {
    const node = nodeMap.get(id)
    if (node !== undefined) focusNodes.set(id, node)
  }

  const edges = [...merged.values()]
  for (const edge of edges) {
    const source = focusNodes.get(edge.s)
    const target = focusNodes.get(edge.t)
    if (source === undefined || target === undefined) continue
    source.degree += 1
    source.weight += edge.weight
    target.degree += 1
    target.weight += edge.weight
  }

  return {
    level: 'focus',
    nodeMap: focusNodes,
    edges,
    requestedNodes: focusNodes.size,
    seedIds,
    degraded: null,
    reasons: [],
    truncated: false,
  }
}
// @AI-End Gp8oP 20261126 Claude Code

// @AI-Begin Gp9qR 20261126 Claude Code
/**
 * 按最终边集重算 degree / weight。
 *
 * 截断或 4MB 压缩之后边集已经变小，如果继续沿用截断前的度数，面板会按
 * 「本来有 50 条边」的尺寸画一个只剩 3 条边的节点，视觉上会误导。
 */
function recomputeDegrees(nodes, edges) {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  for (const node of nodes) {
    node.degree = 0
    node.weight = 0
  }
  for (const edge of edges) {
    const source = byId.get(edge.s)
    const target = byId.get(edge.t)
    if (source === undefined || target === undefined) continue
    source.degree += 1
    source.weight += edge.weight
    target.degree += 1
    target.weight += edge.weight
  }
}

/** 把请求里的 limit 收敛到合法区间（直接调用本模块时也要防越界）。 */
function normalizeLimit(raw, level) {
  const fallback = level === 'files' ? DEFAULT_FILE_LIMIT : DEFAULT_SYMBOL_LIMIT
  const value = Number.isFinite(raw) ? Math.floor(raw) : fallback
  return Math.max(1, Math.min(value, HARD_MAX_NODES))
}

/**
 * 应用节点/边预算。
 *
 * 顺序固定为「先节点、后边」：节点删掉后再裁边，才不会留下指向空气的边；
 * focus 的种子永远优先保留，否则用户点开的那个符号可能被度数排序挤掉。
 */
function capGraph(result, limit) {
  const reasons = [...result.reasons]
  let truncated = result.truncated
  let nodes = [...result.nodeMap.values()]
  let edges = [...result.edges]

  if (nodes.length > limit) {
    nodes.sort(compareNodes)
    const keep = new Set()
    if (result.seedIds !== undefined) {
      for (const id of [...result.seedIds].sort(compareText)) {
        if (keep.size >= limit) break
        keep.add(id)
      }
    }
    for (const node of nodes) {
      if (keep.size >= limit) break
      keep.add(node.id)
    }
    const dropped = nodes.length - keep.size
    nodes = nodes.filter((node) => keep.has(node.id))
    edges = edges.filter((edge) => keep.has(edge.s) && keep.has(edge.t))
    const label = result.level === 'focus' ? '邻域节点数' : '文件数'
    reasons.push(label + ' ' + String(nodes.length + dropped)
      + ' 超过上限 ' + String(limit) + '，已保留度数最高的 ' + String(keep.size)
      + ' 个（丢弃 ' + String(dropped) + ' 个）')
    truncated = true
  }

  const edgeCap = Math.min(limit * 8, HARD_MAX_EDGES)
  if (edges.length > edgeCap) {
    edges.sort(compareEdges)
    const dropped = edges.length - edgeCap
    edges = edges.slice(0, edgeCap)
    reasons.push('边数 ' + String(edges.length + dropped)
      + ' 超过上限 ' + String(edgeCap) + '，已保留权重最高的 ' + String(edgeCap)
      + ' 条（丢弃 ' + String(dropped) + ' 条）')
    truncated = true
  }

  // 输出顺序也固定下来：同一份索引每次得到同一份 JSON，便于复现与测试。
  nodes.sort(compareNodes)
  edges.sort(compareEdges)
  return { nodes, edges, reasons, truncated }
}

/**
 * 4MB 兜底：先砍边、再砍节点。
 *
 * 之所以先砍边：图的骨架是节点，边少一点只是少些关系；节点被砍会让用户
 * 以为项目里没有这些文件/符号。每次减半而不是逐条删，保证循环次数有上界。
 */
function fitBodyWithinBudget(body) {
  let droppedEdges = 0
  let droppedNodes = 0
  let bytes = Buffer.byteLength(JSON.stringify(body), 'utf8')
  while (bytes > MAX_BODY_BYTES && (body.edges.length > 0 || body.nodes.length > 1)) {
    if (body.edges.length > 0) {
      const keep = Math.floor(body.edges.length / 2)
      droppedEdges += body.edges.length - keep
      body.edges = body.edges.slice(0, keep)
    } else {
      const keep = Math.max(1, Math.floor(body.nodes.length * 0.8))
      droppedNodes += body.nodes.length - keep
      body.nodes = body.nodes.slice(0, keep)
      const ids = new Set(body.nodes.map((node) => node.id))
      const before = body.edges.length
      body.edges = body.edges.filter((edge) => ids.has(edge.s) && ids.has(edge.t))
      droppedEdges += before - body.edges.length
    }
    bytes = Buffer.byteLength(JSON.stringify(body), 'utf8')
  }
  return { droppedEdges, droppedNodes }
}
// @AI-End Gp9qR 20261126 Claude Code

// @AI-Begin Gp0sT 20261126 Claude Code
/** 按 level 收集候选图；symbols 超限时在这里降级到 files。 */
function collectGraph(db, options) {
  if (options.level === 'focus') return collectFocusGraph(db, options)
  if (options.level === 'symbols') {
    const symbols = collectSymbolGraph(db, options)
    const limit = normalizeLimit(options.limit, 'symbols')
    if (symbols.nodeMap.size > limit) {
      const files = collectFileGraph(db, options)
      // requestedNodes 记录降级前的符号数，面板才能解释「为什么只剩文件」。
      files.requestedNodes = symbols.nodeMap.size
      files.degraded = 'symbols→files'
      files.reasons.push('符号数 ' + String(symbols.nodeMap.size)
        + ' 超过上限 ' + String(limit) + '，已聚合到文件级')
      return files
    }
    return symbols
  }
  return collectFileGraph(db, options)
}

/**
 * 构建图谱响应（Host 数据层唯一入口）。
 *
 * @param {object} options 请求参数
 * @param {string} options.path 请求命中的项目路径（原样回显）
 * @param {string | undefined} options.projectRoot 索引根；未索引时为空
 * @param {'files'|'symbols'|'focus'} [options.level]
 * @param {string} [options.focus] 符号名 / 文件路径 / 节点 id
 * @param {number} [options.depth] focus 的跳数
 * @param {string[]} [options.kinds] node kind 白名单
 * @param {string[]} [options.edgeKinds] edge kind 白名单
 * @param {boolean} [options.includeContains] 是否追加 contains 边
 * @param {number} [options.limit] 渲染节点上限
 * @returns {Promise<{ status: number, body: object }>} 统一路由返回值
 */
export async function buildGraph(options = {}) {
  const started = Date.now()
  const level = options.level === 'symbols' || options.level === 'focus' ? options.level : 'files'
  const projectRoot = typeof options.projectRoot === 'string' ? options.projectRoot : ''
  if (projectRoot === '') {
    return failure(200, '该项目还没有 CodeGraph 索引', '先在面板里执行 init 或 index')
  }

  const dbPath = databasePathOf(projectRoot)
  if (dbPath === undefined) {
    return failure(200, '没有找到 CodeGraph 索引数据库', join(projectRoot, '.codegraph', 'codegraph.db'))
  }

  const sqlite = await loadSqlite()
  if (sqlite === null) {
    return failure(200, '当前宿主没有 node:sqlite，无法读取代码图谱', '升级 DSH 运行时，或改用 codegraph CLI 查看')
  }

  const opened = openDatabase(sqlite.DatabaseSync, dbPath)
  if (opened.db === undefined) return opened.failure
  const db = opened.db

  try {
    if (hasRequiredTables(db) !== true) {
      return failure(200, '代码图谱索引结构不完整', '缺少 nodes / edges / files 表，请重新执行 codegraph index')
    }

    const result = collectGraph(db, { ...options, level })
    if (result.failure !== undefined) return result.failure

    const capped = capGraph(result, normalizeLimit(options.limit, result.level))
    const body = {
      ok: true,
      path: typeof options.path === 'string' && options.path !== '' ? options.path : projectRoot,
      projectRoot,
      level: result.level,
      budget: {
        requestedNodes: result.requestedNodes,
        renderedNodes: capped.nodes.length,
        renderedEdges: capped.edges.length,
        truncated: capped.truncated,
        degraded: result.degraded,
        reason: capped.reasons.join('；'),
      },
      nodes: capped.nodes,
      edges: capped.edges,
      stats: {},
      source: { db: dbPath, backend: 'node-sqlite', readOnly: true },
    }

    const fitted = fitBodyWithinBudget(body)
    if (fitted.droppedEdges > 0 || fitted.droppedNodes > 0) {
      body.budget.truncated = true
      body.budget.reason = appendReason(
        body.budget.reason,
        '响应体超过 4MB，已进一步压缩（丢弃 ' + String(fitted.droppedEdges)
          + ' 条边、' + String(fitted.droppedNodes) + ' 个节点）',
      )
    }

    // 统计按「实际渲染」而不是「读到的」计数，面板上的数字才和图对得上。
    recomputeDegrees(body.nodes, body.edges)
    body.budget.renderedNodes = body.nodes.length
    body.budget.renderedEdges = body.edges.length
    body.stats = {
      nodes: body.nodes.length,
      edges: body.edges.length,
      nodeKinds: countBy(body.nodes, 'kind'),
      edgeKinds: countBy(body.edges, 'kind'),
      durationMs: Date.now() - started,
    }
    return { status: 200, body }
  } catch (error) {
    return failure(200, '读取代码图谱失败', messageOf(error))
  } finally {
    try {
      db.close()
    } catch {
      // 只读连接关闭失败没有补救手段，也不影响已经得到的响应。
    }
  }
}

/**
 * 诊断用的轻量探测：只报「能不能读、库在哪、三张表各多少行」。
 * 与 buildGraph 分开，避免诊断请求触发整图聚合。
 *
 * @param {{ projectRoot?: string }} options 项目根
 * @returns {Promise<{ sqliteAvailable: boolean, dbPath: string, nodes: number | null,
 *   edges: number | null, files: number | null, error: string }>} 探测结果
 */
export async function inspectIndex(options = {}) {
  const result = {
    sqliteAvailable: false,
    dbPath: '',
    nodes: null,
    edges: null,
    files: null,
    error: '',
  }
  const projectRoot = typeof options.projectRoot === 'string' ? options.projectRoot : ''
  if (projectRoot === '') {
    result.error = '没有可用项目路径'
    return result
  }

  const dbPath = databasePathOf(projectRoot)
  if (dbPath === undefined) {
    result.error = '没有找到 CodeGraph 索引数据库'
    return result
  }
  result.dbPath = dbPath

  const sqlite = await loadSqlite()
  if (sqlite === null) {
    result.error = '当前宿主没有 node:sqlite'
    return result
  }
  result.sqliteAvailable = true

  const opened = openDatabase(sqlite.DatabaseSync, dbPath)
  if (opened.db === undefined) {
    result.error = opened.failure.body.hint ?? opened.failure.body.error
    return result
  }
  const db = opened.db
  try {
    if (hasRequiredTables(db) !== true) {
      result.error = '缺少 nodes / edges / files 表'
      return result
    }
    const countOf = (table) => {
      const row = db.prepare('SELECT COUNT(*) AS c FROM ' + table).get()
      const value = Number(row?.c)
      return Number.isFinite(value) ? value : null
    }
    result.nodes = countOf('nodes')
    result.edges = countOf('edges')
    result.files = countOf('files')
  } catch (error) {
    result.error = messageOf(error)
  } finally {
    try {
      db.close()
    } catch {
      // 同上：探测失败已经写进 error，关闭异常不再覆盖。
    }
  }
  return result
}
// @AI-End Gp0sT 20261126 Claude Code
