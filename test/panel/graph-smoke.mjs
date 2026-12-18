// @AI-Begin Fx2tW 20261126 Claude Code
/**
 * 图谱页签冒烟（任务书 §4.2）。
 *
 * 三条独立路径：
 * 1. 布局纯函数：同一份 nodes/edges 两次结果逐点相等、坐标有限且落在 bbox 内、边端点可解析；
 * 2. 用带 state 的迷你 React 运行时挂 `GraphSection`，假 `fetch` 返回固定 `/graph` 响应，
 *    验证 `<svg>` 里的可交互节点数与响应一致，且 `/graph` 请求带上了 path/level；
 * 3. `ok:false` 与 `nodes:[]` 两种降级路径分别渲染错误条与空态，全程不抛错。
 *
 * 不启动浏览器、不读写真实索引；退出码：全部通过 0，否则 1。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
// @AI-End Fx2tW 20261126 Claude Code

// @AI-Begin Gy6uX 20261126 Claude Code
const here = dirname(fileURLToPath(import.meta.url));
const clientPath = join(here, '..', '..', 'client.js');
const source = readFileSync(clientPath, 'utf8');

let checks = 0;
let failures = 0;

/**
 * 记录一条断言。
 * @param name - 断言名。
 * @param condition - 是否通过。
 * @param detail - 失败时的细节。
 * @returns void
 */
function check(name, condition, detail) {
  checks += 1;
  if (condition) {
    console.log('ok   ' + name);
    return;
  }
  failures += 1;
  console.error('FAIL ' + name + (detail === undefined || detail === '' ? '' : ' — ' + detail));
}

/**
 * 深度收集元素节点。
 * @param node - 元素、数组或标量。
 * @param out - 收集结果。
 * @returns void
 */
function collectElements(node, out) {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out);
    return;
  }
  if ('type' in node) {
    out.push(node);
    collectElements(node.children, out);
  }
}

/**
 * 深度收集文本节点。
 * @param node - 元素、数组或标量。
 * @param out - 收集结果。
 * @returns void
 */
function collectText(node, out) {
  if (node === null || node === undefined || node === true || node === false) return;
  if (typeof node === 'string') {
    out.push(node);
    return;
  }
  if (typeof node === 'number') {
    out.push(String(node));
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, out);
    return;
  }
  if (typeof node === 'object' && 'type' in node) collectText(node.children, out);
}

/**
 * 把函数组件展开成最终元素树。图谱 section 里的 Field / GraphChip / GraphCanvas 都不带 hook，
 * 所以可以像 mount-smoke 一样直接调用；带 hook 的 GraphSection 由下面的运行时负责。
 * @param node - 元素、数组或标量。
 * @returns 展开后的树。
 */
function expand(node) {
  if (Array.isArray(node)) {
    const out = [];
    for (const child of node) {
      const rendered = expand(child);
      if (Array.isArray(rendered)) out.push(...rendered);
      else out.push(rendered);
    }
    return out;
  }
  if (node !== null && typeof node === 'object' && 'type' in node) {
    if (typeof node.type === 'function') return expand(node.type(node.props));
    return { type: node.type, props: node.props, children: expand(node.children) };
  }
  return node;
}

/**
 * 展开当前元素树并拍平成可断言的数组。
 * @param runtime - 迷你 React 运行时。
 * @returns {*} 展开后的树。
 */
function renderedTree(runtime) {
  return expand(runtime.tree);
}
// @AI-End Gy6uX 20261126 Claude Code

// @AI-Begin Hz9vY 20261126 Claude Code
/**
 * 迷你 React 运行时：只实现图谱 section 用到的五个 hook。
 *
 * 与 mount-smoke 的桩不同，这里 useState 真的保存状态并标记 dirty，
 * 配合 `settle()` 反复 flush，才能观察"请求返回 → 再渲染 → 出现 SVG"的完整链路。
 * @returns 运行时句柄。
 */
function createRuntime() {
  const slots = [];
  let cursor = 0;
  let dirty = false;
  let pendingEffects = [];
  let component = null;
  let props = null;
  let tree = null;

  /**
   * 依赖数组浅比较；`null` 视为"每次都执行"。
   * @param previous - 上次依赖。
   * @param next - 本次依赖。
   * @returns 是否变化。
   */
  function depsChanged(previous, next) {
    if (previous === null || next === null) return true;
    if (previous === undefined || next === undefined) return true;
    if (previous.length !== next.length) return true;
    for (let index = 0; index < previous.length; index += 1) {
      if (!Object.is(previous[index], next[index])) return true;
    }
    return false;
  }

  const react = {
    Fragment: Symbol.for('react.fragment'),
    createElement(type, elementProps, ...children) {
      return {
        type,
        props: elementProps === null || elementProps === undefined ? {} : elementProps,
        children: children.flat(Infinity),
      };
    },
    useState(initial) {
      const index = cursor;
      cursor += 1;
      if (slots[index] === undefined) {
        slots[index] = { kind: 'state', value: typeof initial === 'function' ? initial() : initial };
      }
      const slot = slots[index];
      const setValue = (next) => {
        const resolved = typeof next === 'function' ? next(slot.value) : next;
        if (Object.is(resolved, slot.value)) return;
        slot.value = resolved;
        dirty = true;
      };
      return [slot.value, setValue];
    },
    useRef(initial) {
      const index = cursor;
      cursor += 1;
      if (slots[index] === undefined) slots[index] = { kind: 'ref', current: initial };
      return slots[index];
    },
    useMemo(factory, deps) {
      const index = cursor;
      cursor += 1;
      const nextDeps = Array.isArray(deps) ? deps.slice() : null;
      const slot = slots[index];
      if (slot === undefined || slot.kind !== 'memo' || depsChanged(slot.deps, nextDeps)) {
        slots[index] = { kind: 'memo', value: factory(), deps: nextDeps };
      }
      return slots[index].value;
    },
    useCallback(callback, deps) {
      const index = cursor;
      cursor += 1;
      const nextDeps = Array.isArray(deps) ? deps.slice() : null;
      const slot = slots[index];
      if (slot === undefined || slot.kind !== 'callback' || depsChanged(slot.deps, nextDeps)) {
        slots[index] = { kind: 'callback', value: callback, deps: nextDeps };
      }
      return slots[index].value;
    },
    useEffect(effect, deps) {
      const index = cursor;
      cursor += 1;
      const nextDeps = Array.isArray(deps) ? deps.slice() : null;
      const slot = slots[index];
      if (slot === undefined || slot.kind !== 'effect' || depsChanged(slot.deps, nextDeps)) {
        pendingEffects.push({ index, effect, deps: nextDeps });
      }
    },
  };

  function renderOnce() {
    cursor = 0;
    dirty = false;
    pendingEffects = [];
    tree = component(props);
    const effects = pendingEffects;
    pendingEffects = [];
    for (const item of effects) {
      const previous = slots[item.index];
      if (previous !== undefined && previous.kind === 'effect' && typeof previous.cleanup === 'function') {
        previous.cleanup();
      }
      const cleanup = item.effect();
      slots[item.index] = {
        kind: 'effect',
        deps: item.deps,
        cleanup: typeof cleanup === 'function' ? cleanup : null,
      };
    }
  }

  /**
   * 渲染到稳定：effect 里的同步 setState 会继续触发下一轮渲染。
   * @returns void
   */
  function flush() {
    let guard = 0;
    do {
      renderOnce();
      guard += 1;
    } while (dirty && guard < 30);
  }

  return {
    react,
    mount(nextComponent, nextProps) {
      component = nextComponent;
      props = nextProps;
      slots.length = 0;
      cursor = 0;
      dirty = false;
      pendingEffects = [];
      flush();
    },
    flush,
    isDirty: () => dirty,
    get tree() {
      return tree;
    },
    unmount() {
      for (const slot of slots) {
        if (slot !== undefined && slot.kind === 'effect' && typeof slot.cleanup === 'function') {
          slot.cleanup();
        }
      }
      dirty = false;
    },
  };
}

/**
 * 让微任务与 `setTimeout(0)`（去抖 / 分块布局）推进到稳定，期间反复 flush。
 * @param runtime - 迷你 React 运行时。
 * @param rounds - 最多推进多少轮。
 * @returns Promise
 */
async function settle(runtime, rounds) {
  const limit = rounds ?? 30;
  for (let round = 0; round < limit; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    if (runtime.isDirty()) {
      runtime.flush();
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (runtime.isDirty()) runtime.flush();
    else return;
  }
}
// @AI-End Hz9vY 20261126 Claude Code

// @AI-Begin Ja4zA 20261126 Claude Code
const harness = { loadCalls: 0, config: null };
let currentFetch = () => new Promise(() => {});

const sandbox = createContext({
  window: {
    __ModuleLoader__: {
      load(config) {
        harness.loadCalls += 1;
        harness.config = config;
      },
    },
    setInterval: () => 0,
    clearInterval: () => {},
  },
  document: {
    head: { appendChild() {}, removeChild() {} },
    createElement() {
      return { remove() {} };
    },
    addEventListener() {},
    removeEventListener() {},
  },
  fetch: (url, init) => currentFetch(url, init),
  console,
  setTimeout,
  clearTimeout,
  setInterval: () => 0,
  clearInterval: () => {},
});

runInContext(source, sandbox, { filename: 'client.js' });

/**
 * 以某个 React 桩调用客户端 factory。
 * @param react - 迷你运行时提供的 React 实现。
 * @returns 插件导出对象。
 */
function loadPlugin(react) {
  if (harness.config === null) throw new Error('client.js 没有调用 __ModuleLoader__.load');
  return harness.config.factory((name) => {
    if (name === 'react') return react;
    throw new Error('graph-smoke 未提供模块：' + name);
  });
}

/**
 * 构造固定响应 + 记录请求的假 fetch（只服务 `/graph`）。
 * @param body - 响应体。
 * @returns `{fetch, calls}`。
 */
function makeFetch(body) {
  const calls = [];
  const fetch = (url, init) => {
    calls.push({ url: String(url), init });
    return Promise.resolve({ ok: true, status: 200, json: async () => body });
  };
  return { fetch, calls };
}

/**
 * 新建运行时并挂载 GraphSection。
 * @param body - `/graph` 响应体。
 * @returns `{runtime, graph, fetchHarness}`。
 */
function mountGraph(body) {
  const runtime = createRuntime();
  const plugin = loadPlugin(runtime.react);
  const graph = plugin.__graphInternals;
  const fetchHarness = makeFetch(body);
  currentFetch = fetchHarness.fetch;
  runtime.mount(graph.GraphSection, {
    path: 'D:/demo',
    selectedName: '',
    onPick() {},
    onClear() {},
  });
  return { runtime, graph, fetchHarness };
}
// @AI-End Ja4zA 20261126 Claude Code

// @AI-Begin Kb8bC 20261126 Claude Code
check('client.js 调用了一次 __ModuleLoader__.load', harness.loadCalls === 1, String(harness.loadCalls));
const probeRuntime = createRuntime();
const probePlugin = loadPlugin(probeRuntime.react);
const internals = probePlugin.__graphInternals;
check('客户端导出图谱内部钩子', internals !== null && typeof internals === 'object'
  && typeof internals.layoutGraph === 'function'
  && typeof internals.createGraphLayout === 'function'
  && typeof internals.GraphSection === 'function');

const FIXED_GRAPH = {
  ok: true,
  path: 'D:/demo',
  projectRoot: 'D:/demo',
  level: 'files',
  budget: { requestedNodes: 4, renderedNodes: 4, renderedEdges: 4, truncated: false, degraded: false, reason: '' },
  nodes: [
    { id: 'a.js', label: 'a.js', kind: 'file', file: 'a.js', startLine: 1, endLine: 20, degree: 3, weight: 4 },
    { id: 'b.js', label: 'b.js', kind: 'file', file: 'b.js', startLine: 1, endLine: 18, degree: 2, weight: 3 },
    { id: 'c.js', label: 'c.js', kind: 'file', file: 'c.js', startLine: 1, endLine: 12, degree: 2, weight: 2 },
    { id: 'd.js', label: 'd.js', kind: 'file', file: 'd.js', startLine: 1, endLine: 8, degree: 1, weight: 1 },
  ],
  edges: [
    { s: 'a.js', t: 'b.js', kind: 'calls', weight: 3 },
    { s: 'a.js', t: 'c.js', kind: 'imports', weight: 2 },
    { s: 'b.js', t: 'c.js', kind: 'references', weight: 1 },
    { s: 'c.js', t: 'd.js', kind: 'calls', weight: 1 },
  ],
  stats: { nodes: 4, edges: 4, nodeKinds: { file: 4 }, edgeKinds: { calls: 2, imports: 1, references: 1 }, durationMs: 12 },
  source: { db: 'D:/demo/.codegraph/codegraph.db', backend: 'node-sqlite', readOnly: true },
};

const firstLayout = internals.layoutGraph(FIXED_GRAPH.nodes, FIXED_GRAPH.edges);
const secondLayout = internals.layoutGraph(FIXED_GRAPH.nodes, FIXED_GRAPH.edges);
check('同一份 nodes/edges 两次布局逐点相等',
  JSON.stringify(firstLayout.positions) === JSON.stringify(secondLayout.positions),
  JSON.stringify(firstLayout.positions) + ' vs ' + JSON.stringify(secondLayout.positions));
check('布局迭代不超过 200',
  firstLayout.iterations <= 200 && firstLayout.iterations > 0,
  String(firstLayout.iterations));
check('布局覆盖全部节点', firstLayout.positions.length === FIXED_GRAPH.nodes.length,
  String(firstLayout.positions.length));
const bounds = firstLayout.bounds;
const finite = firstLayout.positions.every((position) => Number.isFinite(position.x) && Number.isFinite(position.y));
const inBounds = firstLayout.positions.every((position) => (
  position.x >= bounds.x && position.x <= bounds.x + bounds.width
  && position.y >= bounds.y && position.y <= bounds.y + bounds.height
));
check('所有坐标有限且落在 bbox 内', finite && inBounds,
  JSON.stringify({ finite, inBounds, bounds, positions: firstLayout.positions }));
const layoutIds = new Set(firstLayout.positions.map((position) => position.id));
check('每条边的 s/t 都能在节点集合里找到',
  FIXED_GRAPH.edges.every((edge) => layoutIds.has(edge.s) && layoutIds.has(edge.t)),
  JSON.stringify([...layoutIds]));
check('布局实现不调用 Math.random', !/Math\.random\s*\(/.test(source));
// @AI-End Kb8bC 20261126 Claude Code

// @AI-Begin Lc5dD 20261126 Claude Code
const ready = mountGraph(FIXED_GRAPH);
await settle(ready.runtime);
const readyTree = renderedTree(ready.runtime);
const readyElements = [];
collectElements(readyTree, readyElements);
const readyTexts = [];
collectText(readyTree, readyTexts);
const readyText = readyTexts.join('\n');
const svgElement = readyElements.find((element) => (
  element.type === 'svg' && element.props !== null && typeof element.props.className === 'string'
  && element.props.className.indexOf('cg-graphSvg') >= 0
));
check('固定响应渲染出图谱 <svg>', svgElement !== undefined,
  JSON.stringify(readyElements.map((element) => element.type).slice(0, 20)));
const nodeElements = readyElements.filter((element) => (
  element.type === 'g'
  && element.props !== null
  && element.props.role === 'button'
  && typeof element.props.className === 'string'
  && element.props.className.indexOf('cg-graphNode') === 0
));
check('可交互节点数与响应节点数一致',
  nodeElements.length === FIXED_GRAPH.nodes.length,
  String(nodeElements.length) + ' vs ' + String(FIXED_GRAPH.nodes.length));
check('图谱请求带 path 与 level',
  ready.fetchHarness.calls.some((call) => (
    call.url.indexOf('/api/dsh-codegraph/graph?') === 0
    && call.url.indexOf('path=') >= 0
    && call.url.indexOf('level=files') >= 0
  )),
  JSON.stringify(ready.fetchHarness.calls.map((call) => call.url)));
check('渲染出统计行与图例', readyText.includes('4 个节点') && readyText.includes('图例'));
ready.runtime.unmount();
// @AI-End Lc5dD 20261126 Claude Code

// @AI-Begin Me2eE 20261126 Claude Code
const failureBody = {
  ok: false,
  error: '当前宿主没有 node:sqlite，无法读取代码图谱',
  hint: '升级 DSH 运行时，或改用 codegraph CLI 查看',
};
const failed = mountGraph(failureBody);
await settle(failed.runtime);
const failedTree = renderedTree(failed.runtime);
const failedElements = [];
collectElements(failedTree, failedElements);
const failedTexts = [];
collectText(failedTree, failedTexts);
const failedText = failedTexts.join('\n');
check('ok:false 渲染错误条',
  failedElements.some((element) => element.props !== null && element.props.className === 'cg-error' && element.props.role === 'status'));
check('错误条带出 Host 的 error 与 hint',
  failedText.includes('当前宿主没有 node:sqlite') && failedText.includes('升级 DSH 运行时'));
check('ok:false 时图谱 section 仍然渲染', failedText.includes('代码图谱')
  || failedElements.some((element) => element.type === 'section'));
failed.runtime.unmount();
// @AI-End Me2eE 20261126 Claude Code

// @AI-Begin Nf9fF 20261126 Claude Code
const emptyBody = {
  ok: true,
  path: 'D:/demo',
  projectRoot: 'D:/demo',
  level: 'symbols',
  budget: { requestedNodes: 0, renderedNodes: 0, renderedEdges: 0, truncated: false, degraded: false, reason: '索引里还没有符号' },
  nodes: [],
  edges: [],
  stats: { nodes: 0, edges: 0, nodeKinds: {}, edgeKinds: {}, durationMs: 1 },
  source: { db: 'D:/demo/.codegraph/codegraph.db', backend: 'node-sqlite', readOnly: true },
};
const empty = mountGraph(emptyBody);
await settle(empty.runtime);
const emptyTree = renderedTree(empty.runtime);
const emptyTexts = [];
collectText(emptyTree, emptyTexts);
const emptyText = emptyTexts.join('\n');
check('节点数为 0 时渲染空态文案', emptyText.includes('这个项目还没有可渲染的图谱'));
check('空态带出 budget.reason', emptyText.includes('索引里还没有符号'));
empty.runtime.unmount();
// @AI-End Nf9fF 20261126 Claude Code

// @AI-Begin Pg3gG 20261126 Claude Code
if (failures === 0) {
  console.log('\n全部通过：' + String(checks) + ' 项断言。');
  process.exit(0);
}
console.error('\n失败：' + String(failures) + ' / ' + String(checks) + ' 项断言未通过。');
process.exit(1);
// @AI-End Pg3gG 20261126 Claude Code
