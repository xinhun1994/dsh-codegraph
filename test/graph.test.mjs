// @AI-Begin Tg1aB 20261126 Claude Code
/**
 * Host 图谱数据层测试（任务书 §4.1）。
 *
 * 所有用例都用 os.tmpdir() 里的临时 sqlite：不碰 ~/.dsh，也不碰真实项目索引。
 * 表结构与 §1.1 一致，列名照抄，避免「测试通过但真实库读不出来」。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { buildGraph } from '../lib/graph.js'

// node:sqlite 是可选能力；旧运行时上跳过而不是让整个测试文件失败。
const sqlite = await import('node:sqlite').catch(() => null)
const SKIP = sqlite === null ? '当前 Node 运行时没有 node:sqlite' : false
// @AI-End Tg1aB 20261126 Claude Code

// @AI-Begin Tg2bC 20261126 Claude Code
/** 与 §1.1 完全一致的建表语句（列名必须照抄，真实库才能被同一套代码读取）。 */
const SCHEMA = `
CREATE TABLE nodes (
  id TEXT PRIMARY KEY, kind TEXT, name TEXT, qualified_name TEXT, file_path TEXT,
  language TEXT, start_line INT, end_line INT, start_column INT, end_column INT,
  docstring TEXT, signature TEXT, visibility TEXT, is_exported INT, is_async INT,
  is_static INT, is_abstract INT, decorators TEXT, type_parameters TEXT,
  return_type TEXT, updated_at INT
);
CREATE TABLE edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT, target TEXT, kind TEXT,
  metadata TEXT, line INT, col INT, provenance TEXT
);
CREATE TABLE files (
  path TEXT PRIMARY KEY, content_hash TEXT, language TEXT, size INT,
  modified_at INT, indexed_at INT, node_count INT, errors TEXT
);
`

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-codegraph-graph-'))
}

/**
 * 造一个最小可用的 codegraph.db。
 *
 * @param {string[]} files files 表路径
 * @param {Array<[string, string, string, string, number, number]>} nodes
 *   [id, kind, name, file_path, start_line, end_line]
 * @param {Array<[string, string, string]>} edges [source, target, kind]
 * @returns {{ dir: string, dbPath: string }}
 */
function createProject(files, nodes, edges) {
  const dir = tempDir()
  mkdirSync(join(dir, '.codegraph'), { recursive: true })
  const dbPath = join(dir, '.codegraph', 'codegraph.db')
  const db = new sqlite.DatabaseSync(dbPath)
  try {
    db.exec(SCHEMA)
    db.exec('BEGIN')
    const insertFile = db.prepare('INSERT INTO files (path, language, node_count) VALUES (?, ?, ?)')
    for (const path of files) insertFile.run(path, 'javascript', 1)
    const insertNode = db.prepare(
      'INSERT INTO nodes (id, kind, name, file_path, start_line, end_line, signature) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    for (const [id, kind, name, filePath, startLine, endLine] of nodes) {
      insertNode.run(id, kind, name, filePath, startLine, endLine, kind + ' ' + name)
    }
    const insertEdge = db.prepare('INSERT INTO edges (source, target, kind) VALUES (?, ?, ?)')
    for (const [source, target, kind] of edges) insertEdge.run(source, target, kind)
    db.exec('COMMIT')
  } finally {
    db.close()
  }
  return { dir, dbPath }
}

/** 执行用例并在结束后删掉临时目录。 */
async function withProject(files, nodes, edges, run) {
  const project = createProject(files, nodes, edges)
  try {
    return await run(project)
  } finally {
    rmSync(project.dir, { recursive: true, force: true })
  }
}

/**
 * 小图夹具：
 *   a.js: alpha / beta / import:react
 *   b.js: gamma
 *   c.js: delta
 * 覆盖「跨文件多符号合并」「同文件自环」「跨文件 contains」「import 节点」四种情况。
 */
const FIXTURE_FILES = ['a.js', 'b.js', 'c.js']
const FIXTURE_NODES = [
  ['file:a.js', 'file', 'a.js', 'a.js', 1, 40],
  ['file:b.js', 'file', 'b.js', 'b.js', 1, 20],
  ['file:c.js', 'file', 'c.js', 'c.js', 1, 10],
  ['function:f1', 'function', 'alpha', 'a.js', 2, 6],
  ['function:f2', 'function', 'beta', 'a.js', 8, 12],
  ['function:f3', 'function', 'gamma', 'b.js', 2, 8],
  ['function:f4', 'function', 'delta', 'c.js', 2, 5],
  ['import:i1', 'import', 'react', 'a.js', 1, 1],
]
const FIXTURE_EDGES = [
  ['function:f1', 'function:f3', 'calls'],
  ['function:f2', 'function:f3', 'calls'],
  ['function:f3', 'function:f1', 'references'],
  ['function:f3', 'function:f3', 'calls'],
  ['file:a.js', 'function:f3', 'contains'],
  ['file:a.js', 'function:f1', 'contains'],
  ['function:f4', 'function:f3', 'calls'],
  ['import:i1', 'function:f1', 'references'],
]
// @AI-End Tg2bC 20261126 Claude Code

// @AI-Begin Tg3cD 20261126 Claude Code
test('files 级：同文件边聚合、weight 累加、自环丢弃', { skip: SKIP }, async () => {
  await withProject(FIXTURE_FILES, FIXTURE_NODES, FIXTURE_EDGES, async ({ dir }) => {
    const result = await buildGraph({ path: dir, projectRoot: dir, level: 'files' })
    assert.equal(result.status, 200)
    assert.equal(result.body.ok, true)
    assert.equal(result.body.level, 'files')

    const calls = result.body.edges.filter((edge) => edge.s === 'a.js' && edge.t === 'b.js' && edge.kind === 'calls')
    assert.equal(calls.length, 1, 'a.js → b.js 的 calls 应合并成一条')
    assert.equal(calls[0].weight, 2, 'alpha / beta 两条调用应累加为 2')

    const loops = result.body.edges.filter((edge) => edge.s === edge.t)
    assert.equal(loops.length, 0, '文件级不应出现自环')

    const node = result.body.nodes.find((item) => item.id === 'a.js')
    assert.equal(node.degree, 2)
    assert.equal(node.weight, 3)
  })
})

test('files 级：contains 默认排除，includeContains=1 时进图', { skip: SKIP }, async () => {
  await withProject(FIXTURE_FILES, FIXTURE_NODES, FIXTURE_EDGES, async ({ dir }) => {
    const defaults = await buildGraph({ path: dir, projectRoot: dir, level: 'files' })
    assert.equal(defaults.body.edges.some((edge) => edge.kind === 'contains'), false)

    const included = await buildGraph({ path: dir, projectRoot: dir, level: 'files', includeContains: true })
    const contains = included.body.edges.filter((edge) => edge.kind === 'contains')
    assert.equal(contains.length, 1, '只有跨文件的 contains 能留下')
    assert.equal(contains[0].s, 'a.js')
    assert.equal(contains[0].t, 'b.js')
  })
})

test('symbols 级：import 默认排除，kinds=import 时包含', { skip: SKIP }, async () => {
  await withProject(FIXTURE_FILES, FIXTURE_NODES, FIXTURE_EDGES, async ({ dir }) => {
    const defaults = await buildGraph({ path: dir, projectRoot: dir, level: 'symbols' })
    assert.equal(defaults.body.nodes.some((node) => node.kind === 'import'), false)
    assert.equal(defaults.body.nodes.length, 4)

    const imports = await buildGraph({ path: dir, projectRoot: dir, level: 'symbols', kinds: ['import'] })
    assert.equal(imports.body.nodes.length, 1)
    assert.equal(imports.body.nodes[0].id, 'import:i1')
    assert.equal(imports.body.nodes[0].kind, 'import')
  })
})
// @AI-End Tg3cD 20261126 Claude Code

// @AI-Begin Tg4dE 20261126 Claude Code
test('预算：limit 压到 2 时截断节点并写清 reason', { skip: SKIP }, async () => {
  await withProject(FIXTURE_FILES, FIXTURE_NODES, FIXTURE_EDGES, async ({ dir }) => {
    const result = await buildGraph({ path: dir, projectRoot: dir, level: 'files', limit: 2 })
    assert.equal(result.body.ok, true)
    assert.equal(result.body.budget.truncated, true)
    assert.notEqual(result.body.budget.reason, '')
    assert.ok(result.body.budget.renderedNodes <= 2)
    assert.equal(result.body.nodes.length, 2)
    // 度数最高的 b.js（3）必须留下。
    assert.ok(result.body.nodes.some((node) => node.id === 'b.js'))
  })
})

test('预算：symbols 超限自动降级到 files', { skip: SKIP }, async () => {
  await withProject(FIXTURE_FILES, FIXTURE_NODES, FIXTURE_EDGES, async ({ dir }) => {
    const result = await buildGraph({ path: dir, projectRoot: dir, level: 'symbols', limit: 3 })
    assert.equal(result.body.ok, true)
    assert.equal(result.body.level, 'files')
    assert.equal(result.body.budget.degraded, 'symbols→files')
    assert.equal(result.body.budget.requestedNodes, 4)
    assert.match(result.body.budget.reason, /超过上限 3/)
  })
})
// @AI-End Tg4dE 20261126 Claude Code

// @AI-Begin Tg5eF 20261126 Claude Code
test('focus：depth 1 只含种子与一跳邻居，depth 2 严格更大', { skip: SKIP }, async () => {
  await withProject(FIXTURE_FILES, FIXTURE_NODES, FIXTURE_EDGES, async ({ dir }) => {
    const one = await buildGraph({ path: dir, projectRoot: dir, level: 'focus', focus: 'alpha', depth: 1 })
    assert.equal(one.body.ok, true)
    const oneIds = one.body.nodes.map((node) => node.id).sort()
    assert.deepEqual(oneIds, ['function:f1', 'function:f3'])
    // 原始方向必须保留：alpha → gamma 与 gamma → alpha 同时存在。
    assert.ok(one.body.edges.some((edge) => edge.s === 'function:f1' && edge.t === 'function:f3'))
    assert.ok(one.body.edges.some((edge) => edge.s === 'function:f3' && edge.t === 'function:f1'))

    const two = await buildGraph({ path: dir, projectRoot: dir, level: 'focus', focus: 'alpha', depth: 2 })
    assert.equal(two.body.ok, true)
    assert.ok(two.body.nodes.length > one.body.nodes.length, 'depth=2 的节点数应严格更大')

    const missing = await buildGraph({ path: dir, projectRoot: dir, level: 'focus', focus: 'no-such-symbol' })
    assert.equal(missing.status, 404)
    assert.equal(missing.body.ok, false)
    assert.match(missing.body.error, /没有找到符号或文件/)
  })
})
// @AI-End Tg5eF 20261126 Claude Code

// @AI-Begin Tg6fG 20261126 Claude Code
test('缺库 / 表缺失：返回 ok:false 且不抛错', { skip: SKIP }, async () => {
  const empty = tempDir()
  try {
    const missingDb = await buildGraph({ path: empty, projectRoot: empty, level: 'files' })
    assert.equal(missingDb.status, 200)
    assert.equal(missingDb.body.ok, false)
    assert.notEqual(missingDb.body.error, '')
    assert.notEqual(missingDb.body.hint, '')
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }

  const broken = tempDir()
  try {
    mkdirSync(join(broken, '.codegraph'), { recursive: true })
    const db = new sqlite.DatabaseSync(join(broken, '.codegraph', 'codegraph.db'))
    db.exec('CREATE TABLE files (path TEXT)')
    db.close()
    const result = await buildGraph({ path: broken, projectRoot: broken, level: 'files' })
    assert.equal(result.status, 200)
    assert.equal(result.body.ok, false)
    assert.notEqual(result.body.error, '')
    assert.match(result.body.hint, /nodes \/ edges \/ files/)
  } finally {
    rmSync(broken, { recursive: true, force: true })
  }
})
// @AI-End Tg6fG 20261126 Claude Code

// @AI-Begin Tg7gH 20261126 Claude Code
test('4MB 预算：大图压缩后仍 <= 4 * 1024 * 1024 字节', { skip: SKIP }, async () => {
  const fileCount = 4000
  const edgeCount = 24000
  const longDir = 'src/' + 'nested/'.repeat(20) + 'module-'
  const files = []
  const nodes = []
  const edges = []
  for (let index = 0; index < fileCount; index += 1) {
    const path = longDir + String(index) + '.js'
    files.push(path)
    nodes.push(['file:' + path, 'file', 'f' + String(index), path, 1, 30])
    nodes.push(['function:x' + String(index), 'function', 'fn' + String(index), path, 2, 6])
  }
  for (let index = 0; index < edgeCount; index += 1) {
    const source = index % fileCount
    // 让 (source,target) 随批次变化，才能产生足够多的聚合边把响应撑过 4MB。
    const target = (index * 13 + Math.floor(index / fileCount) * 7 + 1) % fileCount
    if (source === target) continue
    edges.push(['function:x' + String(source), 'function:x' + String(target), 'calls'])
  }

  await withProject(files, nodes, edges, async ({ dir }) => {
    const result = await buildGraph({ path: dir, projectRoot: dir, level: 'files', limit: 4000 })
    assert.equal(result.body.ok, true)
    const bytes = Buffer.byteLength(JSON.stringify(result.body), 'utf8')
    assert.ok(bytes <= 4 * 1024 * 1024, '响应体 ' + String(bytes) + ' 字节超过 4MB')
    assert.equal(result.body.budget.truncated, true)
    assert.match(result.body.budget.reason, /4MB/)
    // 压缩后所有边仍必须指向存在的节点，否则前端会画出悬空线。
    const ids = new Set(result.body.nodes.map((node) => node.id))
    for (const edge of result.body.edges) {
      assert.ok(ids.has(edge.s) && ids.has(edge.t))
    }
  })
})
// @AI-End Tg7gH 20261126 Claude Code
