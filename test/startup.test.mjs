// @AI-Begin B1s1A 20261126 Claude Code
/**
 * 启动补挂：插件热装进运行中的宿主时，`agents.list()` 里的现存会话必须立刻拿到
 * pre-step 监听与工具；`agent/created` 路径保持可用，且两条路径共同幂等。
 *
 * 全部用假宿主 + 假 subprocess（内存版 MCP 服务端），不启动真实进程：
 * 这套断言要能在没有 codegraph 的机器上跑。
 *
 * 注：`reconcile` 本身没有注入点，所以断言的是它的可观测结果——每个会话恰好尝试
 * 注册一套工具（假注册表对同名第二次注册会抛错，相当于真实宿主）、每个项目恰好
 * 一次 MCP 握手、每个会话恰好一条 pre-step。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { apply } from '../index.js';
// @AI-End B1s1A 20261126 Claude Code

// @AI-Begin B2t2B 20261126 Claude Code
/** 隔离 DSH_HOME：设置落盘只碰临时目录，测完删除。 */
const sandbox = mkdtempSync(join(tmpdir(), 'dsh-cg-startup-'));
const dshHome = join(sandbox, 'dsh-home');
const settingsPath = join(dshHome, 'dsh-codegraph', 'settings.json');
const previousDshHome = process.env.DSH_HOME;
process.env.DSH_HOME = dshHome;
mkdirSync(dshHome, { recursive: true });

/** 假 MCP 服务端会返回的工具。 */
const FAKE_TOOLS = [
  { name: 'codegraph_explore', description: 'explore symbols', inputSchema: { type: 'object', properties: {} } },
  { name: 'codegraph_query', description: 'query symbols', inputSchema: { type: 'object', properties: {} } },
];

/** 造一个带 `.codegraph/codegraph.db` 的临时项目根。 */
function createProject(name) {
  const root = join(sandbox, name);
  mkdirSync(join(root, '.codegraph'), { recursive: true });
  writeFileSync(join(root, '.codegraph', 'codegraph.db'), '');
  return root;
}

const projectA = createProject('project-a');
const projectB = createProject('project-b');
const projectC = createProject('project-c');
/** projectA 的子目录：用来证明 recentPaths 记的是定位到的项目根，而不是会话 cwd。 */
const projectASub = join(projectA, 'src');
mkdirSync(projectASub, { recursive: true });

test.after(() => {
  if (previousDshHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousDshHome;
  rmSync(sandbox, { recursive: true, force: true });
});
// @AI-End B2t2B 20261126 Claude Code

// @AI-Begin B3u3C 20261126 Claude Code
/**
 * 内存版 `codegraph serve --mcp`：从 stdin 读 NDJSON 请求，按行回 initialize /
 * tools/list。握手、工具列表都与真实 transport 用同一套协议，只是没有子进程。
 *
 * `handshakeDelayMs > 0` 时延迟回包，用来复现「握手期间会话被销毁」的窗口。
 */
function createMcpHandle({ handshakeDelayMs = 0 } = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let finish;
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  const handle = {
    stdin,
    stdout,
    stderr,
    done,
    exitCode: null,
    terminate() {
      if (handle.exitCode !== null) return;
      handle.exitCode = 143;
      finish({ exitCode: 143, signal: 'SIGTERM' });
      stdout.end();
    },
  };

  let buffer = '';
  // 挂 data 监听会让 stdin 进入 flowing 模式，后续的 'end' 才会触发。
  stdin.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line === '') continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      // 通知（notifications/initialized）没有 id，不需要响应。
      if (message.id === undefined) continue;
      let result;
      if (message.method === 'initialize') {
        result = {
          protocolVersion: '2024-11-05',
          capabilities: {},
          serverInfo: { name: 'fake-codegraph' },
          instructions: 'FAKE-CODEGRAPH-GUIDE',
        };
      } else if (message.method === 'tools/list') {
        result = { tools: FAKE_TOOLS };
      } else {
        result = {};
      }
      const reply = `${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`;
      if (handshakeDelayMs > 0) setTimeout(() => stdout.write(reply), handshakeDelayMs);
      else stdout.write(reply);
    }
  });
  stdin.on('end', () => {
    if (handle.exitCode !== null) return;
    handle.exitCode = 0;
    finish({ exitCode: 0, signal: null });
    stdout.end();
  });
  return handle;
}

/** 一次性 CLI 的假 handle（`codegraph --version`）；只提供 collected 与 done。 */
function createCliHandle() {
  let finish;
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  queueMicrotask(() => finish({ exitCode: 0, signal: null }));
  return {
    collected: {
      stdout: { readFrom: () => Buffer.from('1.5.0\n', 'utf8') },
      stderr: { readFrom: () => Buffer.from('', 'utf8') },
    },
    stdout: { on() { return this; } },
    stderr: { on() { return this; } },
    done,
    exitCode: 0,
    terminate() {
      finish({ exitCode: null, signal: 'SIGTERM' });
    },
  };
}

// @AI-Begin M5u9X 20261126 Claude Code
/**
 * 握手必失败的假 subprocess：MCP 一 spawn 就抛错，等价于 initialize 超时/起不来。
 * 用来验证 reconcile 失败会进 lastMountFailure（而不只是 warn 日志）。
 */
function createFailingSubprocess(message) {
  return {
    async resolveExecutable(name) {
      return name;
    },
    spawn(options) {
      const argv = Array.isArray(options?.argv) ? options.argv : [];
      if (argv.includes('--mcp')) throw new Error(message);
      return createCliHandle();
    },
  };
}
// @AI-End M5u9X 20261126 Claude Code

/** 假 subprocess：按 argv 区分 MCP 长连接与一次性 CLI，并记录每次 spawn。 */
function createSubprocess({ handshakeDelayMs = 0 } = {}) {
  const spawned = [];
  return {
    spawned,
    async resolveExecutable(name) {
      return name;
    },
    spawn(options) {
      const argv = Array.isArray(options?.argv) ? options.argv : [];
      const mcp = argv.includes('--mcp');
      spawned.push({ argv, cwd: options?.cwd, mcp });
      return mcp ? createMcpHandle({ handshakeDelayMs }) : createCliHandle();
    },
  };
}
// @AI-End B3u3C 20261126 Claude Code

// @AI-Begin B4v4D 20261126 Claude Code
/**
 * 假宿主上下文：记录事件监听、effect disposer 与日志。
 * 不提供 webServer —— apply 只 warn，不影响会话挂载。
 */
function createHost({
  agents,
  subprocess = createSubprocess(),
  withOn = true,
  withInject = false,
  withWebServer = false,
} = {}) {
  const handlers = new Map();
  const disposers = [];
  const logs = [];
  // @AI-Begin M6v1Y 20261126 Claude Code
  /** agents 服务的当前值：可以晚于 apply 到货（复现真正的加载顺序）。 */
  let currentAgents = agents;
  /** 假 `ctx.inject` 收到的可选注入；真实 Cordis 也要等服务到货才回调。 */
  const injections = [];
  const scopedOf = (registry) => ({
    agents: registry,
    get(key) {
      return key === 'agents' ? registry : undefined;
    },
  });
  // @AI-End M6v1Y 20261126 Claude Code
  const record = (level) => (message) => logs.push({ level, message: String(message) });
  const logger = {
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
  };
  const ctx = {
    logger,
    subprocess,
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') disposers.push(dispose);
      return dispose;
    },
    get(key) {
      // @AI-Begin M6v2Z 20261126 Claude Code
      return key === 'agents' ? currentAgents : undefined;
      // @AI-End M6v2Z 20261126 Claude Code
    },
    agents,
  };
  // @AI-Begin M6v3A 20261126 Claude Code
  if (withInject === true) {
    ctx.inject = (deps, callback) => {
      const entry = { deps, callback };
      injections.push(entry);
      // 与 Cordis 一致：依赖已就绪时立即执行回调，否则等到 provideAgents。
      if (currentAgents !== undefined && currentAgents !== null) callback(scopedOf(currentAgents));
      return () => {
        const index = injections.indexOf(entry);
        if (index >= 0) injections.splice(index, 1);
      };
    };
  }
  // @AI-End M6v3A 20261126 Claude Code
  if (withOn) {
    ctx.on = (event, handler) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {
        const current = handlers.get(event) ?? [];
        const index = current.indexOf(handler);
        if (index >= 0) current.splice(index, 1);
      };
    };
  }
  // @AI-Begin M6v4B 20261126 Claude Code
  /** 假 webServer：记录插件注册的路由，供 /agents 自证字段断言直接调用。 */
  const routes = new Map();
  if (withWebServer === true) {
    ctx.webServer = {
      register(route) {
        routes.set(route.path, route.handler);
        return () => routes.delete(route.path);
      },
    };
  }
  // @AI-End M6v4B 20261126 Claude Code
  return {
    ctx,
    agents,
    subprocess,
    handlers,
    logs,
    // @AI-Begin M6v5C 20261126 Claude Code
    injections,
    routes,
    /** 模拟 agents 服务到货：回调所有挂起的可选注入（可重复调用）。 */
    provideAgents(registry) {
      currentAgents = registry;
      ctx.agents = registry;
      for (const entry of [...injections]) entry.callback(scopedOf(registry));
    },
    // @AI-End M6v5C 20261126 Claude Code
    /** 依次执行插件注册的 effect disposer（模拟插件卸载）。 */
    disposeAll() {
      for (const dispose of disposers.splice(0)) {
        try {
          dispose();
        } catch {
          // 卸载失败不影响断言。
        }
      }
    },
  };
}

let agentSeq = 0;

/**
 * 假 agent：带 session.header.cwd、可计数的事件监听与工具注册表。
 *
 * `tools: false` 模拟拿不到 tools 服务的旧宿主；同名工具重复注册时抛错，与真实
 * 宿主一致（lib/mounts.js 的 catch 分支正是为此存在），这样「注册了几次」和
 * 「注册了哪些」都能被观测。
 */
function createAgent(cwd, { tools = true, onThrows = false } = {}) {
  const listeners = new Map();
  const registered = new Map();
  const attempts = [];
  /** 可变状态：测试里可以把 onThrows 改回 false，验证「注册失败后仍可重试」。 */
  const flags = { onThrows };
  const agentCtx = {
    on(event, handler) {
      if (flags.onThrows === true && event === 'agent/pre-step') throw new Error('emitter disposed');
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
      return () => {
        const current = listeners.get(event) ?? [];
        const index = current.indexOf(handler);
        if (index >= 0) current.splice(index, 1);
      };
    },
    get() {
      return undefined;
    },
  };
  if (tools === true) {
    agentCtx.tools = {
      register(tool) {
        attempts.push(tool.name);
        if (registered.has(tool.name)) throw new Error('tool already registered: ' + tool.name);
        registered.set(tool.name, tool);
        return () => registered.delete(tool.name);
      },
    };
  }
  const agent = {
    session: { header: { id: `sess-${++agentSeq}`, cwd } },
    ctx: agentCtx,
  };
  return { agent, listeners, registered, attempts, flags };
}

/** 某个 agent 上注册了几条 pre-step 监听。 */
function preStepCount(bundle) {
  return (bundle.listeners.get('agent/pre-step') ?? []).length;
}

/** 轮询等待条件成立；超时直接失败，避免 CI 挂死。 */
async function waitFor(condition, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (condition()) return;
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// @AI-Begin M6w0D 20261126 Claude Code
/** 造一个假 Node 响应，收集 guardRoute 写出的状态码与 JSON。 */
function createResponse() {
  let status;
  let text = '';
  const res = {
    writableEnded: false,
    headersSent: false,
    writeHead(code) {
      status = code;
      this.headersSent = true;
    },
    end(chunk) {
      if (chunk !== undefined) text += String(chunk);
      this.writableEnded = true;
    },
  };
  return {
    res,
    result() {
      return { status, body: text === '' ? undefined : JSON.parse(text) };
    },
  };
}

/** 以本机回环身份调一次插件注册的 GET 路由（走真实 guardRoute 校验）。 */
async function callGet(host, pathname) {
  const handler = host.routes.get(pathname);
  assert.equal(typeof handler, 'function', '路由未注册：' + pathname);
  const capture = createResponse();
  await handler({
    method: 'GET',
    url: pathname,
    headers: { host: '127.0.0.1:7070' },
    socket: { remoteAddress: '127.0.0.1' },
  }, capture.res);
  return capture.result();
}
// @AI-End M6w0D 20261126 Claude Code

/** 读当前 recentPaths；文件还没落盘时算空。 */
function readRecentPaths() {
  if (existsSync(settingsPath) !== true) return [];
  try {
    const data = JSON.parse(readFileSync(settingsPath, 'utf8'));
    return Array.isArray(data.recentPaths) ? data.recentPaths : [];
  } catch {
    return [];
  }
}

/** 工具名断言用：公开名 = `mcp__<serverName>__<raw>`。 */
function expectedToolNames() {
  return FAKE_TOOLS.map((tool) => `mcp__codegraph__${tool.name}`).sort();
}
// @AI-End B4v4D 20261126 Claude Code

// @AI-Begin B5w5E 20261126 Claude Code
test('启动补挂：agents.list() 里的现存会话全部挂上工具，pre-step 只注册一次', async () => {
  // 会话 cwd 用子目录：定位到的项目根才是 projectA，能区分「记 projectRoot」与「记 cwd」。
  const bundleA = createAgent(projectASub);
  const bundleB = createAgent(projectB);
  const host = createHost({ agents: { list: () => [bundleA.agent, bundleB.agent] } });
  try {
    // 启动补挂必须是后台的：apply 返回 undefined（若被改成 async/await 握手，直接失败）。
    assert.equal(apply(host.ctx, { enabled: true }), undefined);

    await waitFor(
      () => bundleA.registered.size === FAKE_TOOLS.length && bundleB.registered.size === FAKE_TOOLS.length,
      '两个现存会话都挂上工具',
    );

    // 每个 agent 各 1 条 pre-step（attachAgent 幂等）。
    assert.equal(preStepCount(bundleA), 1);
    assert.equal(preStepCount(bundleB), 1);
    // 每个会话恰好尝试注册一套工具；假注册表对同名第二次注册会抛错，等价于真实宿主。
    assert.deepEqual([...bundleA.registered.keys()].sort(), expectedToolNames());
    assert.deepEqual([...bundleB.registered.keys()].sort(), expectedToolNames());
    assert.equal(bundleA.attempts.length, FAKE_TOOLS.length);
    assert.equal(bundleB.attempts.length, FAKE_TOOLS.length);
    assert.equal(host.logs.some((entry) => entry.level === 'error'), false, '不应出现注册冲突');
    // 每个项目恰好一次 MCP 握手（不会因为补挂而重复起进程）。
    const mcpSpawns = host.subprocess.spawned.filter((entry) => entry.mcp === true);
    assert.equal(mcpSpawns.length, 2);
    assert.deepEqual(mcpSpawns.map((entry) => entry.cwd).sort(), [projectA, projectB].sort());
    // 只有真正挂载成功后才写 recentPaths，且写的是定位到的项目根而不是会话 cwd。
    await waitFor(
      () => {
        const recent = readRecentPaths();
        return recent.includes(projectA) && recent.includes(projectB);
      },
      'recentPaths 记录两个项目根',
    );
    const recent = readRecentPaths();
    assert.equal(recent.includes(projectASub), false, 'recentPaths 不应记录会话子目录');
  } finally {
    host.disposeAll();
  }
});
// @AI-End B5w5E 20261126 Claude Code

// @AI-Begin B6x6F 20261126 Claude Code
test('agent/created 新会话仍可挂载，重复触发与迟到触发都保持幂等', async () => {
  const bundleA = createAgent(projectA);
  const host = createHost({ agents: { list: () => [bundleA.agent] } });
  try {
    // watchIntervalMs=0 关掉 2s 节流，pre-step 才能立刻重新对齐。
    apply(host.ctx, { enabled: true, watchIntervalMs: 0 });
    await waitFor(() => bundleA.registered.size === FAKE_TOOLS.length, '启动补挂完成');

    const created = host.handlers.get('agent/created') ?? [];
    assert.equal(created.length, 1, 'agent/created 应只注册一个监听');

    // 新会话：created 路径照常挂载。
    const bundleC = createAgent(projectA);
    await created[0]({ agent: bundleC.agent });
    assert.equal(preStepCount(bundleC), 1);
    assert.equal(bundleC.registered.size, FAKE_TOOLS.length);
    assert.equal(bundleC.attempts.length, FAKE_TOOLS.length);

    // 同一 agent 再触发一次 created：监听与工具都不重复。
    await created[0]({ agent: bundleC.agent });
    assert.equal(preStepCount(bundleC), 1);
    assert.equal(bundleC.registered.size, FAKE_TOOLS.length);
    assert.equal(bundleC.attempts.length, FAKE_TOOLS.length);

    // 启动路径已挂过的会话再收到迟到的 created：同样不重复。
    await created[0]({ agent: bundleA.agent });
    assert.equal(preStepCount(bundleA), 1);
    assert.equal(bundleA.registered.size, FAKE_TOOLS.length);
    assert.equal(bundleA.attempts.length, FAKE_TOOLS.length);

    // 同项目多会话共享一个 MCP 进程。
    assert.equal(host.subprocess.spawned.filter((entry) => entry.mcp === true && entry.cwd === projectA).length, 1);

    // pre-step 监听确实在「重新对齐」：会话 cd 到 projectB 后手工触发一次，
    // 必须出现 projectB 的 MCP 握手、工具被换到新项目，而不只是 next() 被调用。
    bundleC.agent.session.header.cwd = projectB;
    const handler = bundleC.listeners.get('agent/pre-step')[0];
    let nextCalled = false;
    await handler({}, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(bundleC.registered.size, FAKE_TOOLS.length);
    assert.equal(bundleC.attempts.length, FAKE_TOOLS.length * 2, '换项目应重新注册一套工具');
    assert.equal(
      host.subprocess.spawned.filter((entry) => entry.mcp === true && entry.cwd === projectB).length,
      1,
      'pre-step 应把会话对齐到新项目',
    );
    assert.equal(host.logs.some((entry) => entry.level === 'error'), false);
  } finally {
    host.disposeAll();
  }
});
// @AI-End B6x6F 20261126 Claude Code

// @AI-Begin B7y7G 20261126 Claude Code
test('拿不到 tools 服务的会话不会被写进 recentPaths', async () => {
  const broken = createAgent(projectC, { tools: false });
  const host = createHost({ agents: { list: () => [broken.agent] } });
  try {
    apply(host.ctx, { enabled: true });
    // 走到挂载分支（说明 reconcile 已经跑到了 mount）才会打出这条 warn。
    await waitFor(
      () => host.logs.some((entry) => entry.message.includes('agent 上拿不到 tools 服务')),
      'reconcile 走到挂载分支',
    );
    assert.equal(preStepCount(broken), 1);
    assert.equal(broken.registered.size, 0);

    // rememberPath 是 fire-and-forget，给它一个落盘窗口再断言「没有记录」。
    await new Promise((resolve) => setTimeout(resolve, 50));
    const recent = readRecentPaths().map((path) => path.toLowerCase());
    assert.equal(recent.includes(projectC.toLowerCase()), false, '未挂载的项目不应进入 recentPaths');
  } finally {
    host.disposeAll();
  }
});
// @AI-End B7y7G 20261126 Claude Code

// @AI-Begin B8z8H 20261126 Claude Code
test('ctx.agents 缺失时 apply 不抛错，新会话仍走 agent/created', async () => {
  const host = createHost({ agents: undefined });
  try {
    assert.doesNotThrow(() => apply(host.ctx, { enabled: true }));

    const created = host.handlers.get('agent/created') ?? [];
    assert.equal(created.length, 1);

    const bundle = createAgent(projectA);
    await created[0]({ agent: bundle.agent });
    assert.equal(preStepCount(bundle), 1);
    assert.equal(bundle.registered.size, FAKE_TOOLS.length);

    // 缺少 agents 服务是正常降级：只留 debug，不应 warn 刷屏。
    assert.equal(
      host.logs.some((entry) => entry.level === 'warn' && entry.message.includes('ctx.agents')),
      false,
    );
    assert.equal(
      host.logs.some((entry) => entry.level === 'debug' && entry.message.includes('ctx.agents')),
      true,
    );
  } finally {
    host.disposeAll();
  }
});

test('agents.list() 抛错时 apply 不抛错，只告警', () => {
  const host = createHost({
    agents: {
      list() {
        throw new Error('registry boom');
      },
    },
  });
  try {
    assert.doesNotThrow(() => apply(host.ctx, { enabled: true }));
    assert.equal(
      host.logs.some((entry) => entry.level === 'warn' && entry.message.includes('读取现存会话列表失败')),
      true,
    );
  } finally {
    host.disposeAll();
  }
});
// @AI-End B8z8H 20261126 Claude Code

// @AI-Begin B9a9J 20261126 Claude Code
test('插件卸载摘掉监听与工具；热重载后同一会话可重新挂载', async () => {
  const bundle = createAgent(projectA);
  const host1 = createHost({ agents: { list: () => [bundle.agent] } });
  apply(host1.ctx, { enabled: true });
  await waitFor(() => bundle.registered.size === FAKE_TOOLS.length, '启动补挂完成');
  assert.equal(preStepCount(bundle), 1);

  host1.disposeAll();
  assert.equal(preStepCount(bundle), 0, '卸载后不应留下 pre-step 监听');
  assert.equal(bundle.registered.size, 0, '卸载后不应留下工具注册');

  // 模拟 disable→enable：同一个 agent.ctx 仍在，新实例必须能重新挂上同一批工具名。
  const host2 = createHost({ agents: { list: () => [bundle.agent] } });
  try {
    apply(host2.ctx, { enabled: true });
    await waitFor(() => bundle.registered.size === FAKE_TOOLS.length, '重载后重新挂载');
    assert.equal(preStepCount(bundle), 1);
    assert.equal(bundle.attempts.length, FAKE_TOOLS.length * 2);
    assert.equal(host2.logs.some((entry) => entry.level === 'error'), false, '重载后不应撞同名工具');
  } finally {
    host2.disposeAll();
  }
});
// @AI-End B9a9J 20261126 Claude Code

// @AI-Begin C1b1K 20261126 Claude Code
test('agent/disposed 会摘掉 pre-step 监听并撤销工具', async () => {
  const bundle = createAgent(projectA);
  const host = createHost({ agents: { list: () => [bundle.agent] } });
  try {
    apply(host.ctx, { enabled: true });
    await waitFor(() => bundle.registered.size === FAKE_TOOLS.length, '启动补挂完成');

    const disposed = host.handlers.get('agent/disposed') ?? [];
    assert.equal(disposed.length, 1, 'agent/disposed 应只注册一个监听');
    await disposed[0]({ agent: bundle.agent });

    assert.equal(preStepCount(bundle), 0);
    assert.equal(bundle.registered.size, 0);
  } finally {
    host.disposeAll();
  }
});
// @AI-End C1b1K 20261126 Claude Code

// @AI-Begin C2c2L 20261126 Claude Code
test('某个会话的 ctx.on 抛错不影响其它会话补挂，且之后仍可重试', async () => {
  const broken = createAgent(projectA, { onThrows: true });
  const healthy = createAgent(projectB);
  const host = createHost({ agents: { list: () => [broken.agent, healthy.agent] } });
  try {
    assert.doesNotThrow(() => apply(host.ctx, { enabled: true }));

    // 坏会话不能拖垮健康会话的补挂；apply 本身也不能被它打断。
    await waitFor(() => healthy.registered.size === FAKE_TOOLS.length, '健康会话补挂完成');
    assert.equal(preStepCount(healthy), 1);
    assert.equal(preStepCount(broken), 0);
    assert.equal(
      host.logs.some((entry) => entry.message.includes('注册 pre-step 监听失败')),
      true,
    );

    // 注册失败不能把 agent 记成「已挂过」：事件总线恢复后再来一次 created 仍能挂上。
    broken.flags.onThrows = false;
    const created = host.handlers.get('agent/created') ?? [];
    await created[0]({ agent: broken.agent });
    assert.equal(preStepCount(broken), 1);
  } finally {
    host.disposeAll();
  }
});
// @AI-End C2c2L 20261126 Claude Code

// @AI-Begin C3d3M 20261126 Claude Code
test('握手中途被销毁的会话不会被挂上工具', async () => {
  const bundle = createAgent(projectA);
  const host = createHost({
    agents: { list: () => [bundle.agent] },
    subprocess: createSubprocess({ handshakeDelayMs: 80 }),
  });
  try {
    apply(host.ctx, { enabled: true });
    await waitFor(
      () => host.subprocess.spawned.some((entry) => entry.mcp === true),
      'MCP 子进程已拉起',
    );

    // 握手还没完成就销毁会话：acquire 返回后必须发现「已销毁」，还回池引用而不挂载。
    const disposed = host.handlers.get('agent/disposed') ?? [];
    await disposed[0]({ agent: bundle.agent });

    // 等延迟的握手回包落地。
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(bundle.registered.size, 0, '已销毁的会话不应挂上工具');
    assert.equal(bundle.attempts.length, 0, '已销毁的会话不应尝试注册工具');
    assert.equal(
      host.logs.some((entry) => entry.message.includes('已挂载')),
      false,
      '不应留下「已挂载」台账',
    );
  } finally {
    host.disposeAll();
  }
});
// @AI-End C3d3M 20261126 Claude Code

// @AI-Begin M7w2Z 20261126 Claude Code
test('可选注入：agents 延后到货后才补挂，registry.available 由 false 变 true', async () => {
  const bundle = createAgent(projectA);
  const host = createHost({ agents: undefined, withInject: true, withWebServer: true });
  try {
    apply(host.ctx, { enabled: true });

    // 只声明注入、不轮询：服务没到货之前不应该有任何补挂动作。
    assert.equal(host.injections.length, 1, '应声明一次 agents 可选注入');
    assert.deepEqual(host.injections[0].deps, ['agents']);
    const before = await callGet(host, '/api/dsh-codegraph/agents');
    assert.equal(before.status, 200);
    assert.deepEqual(before.body.registry, { available: false, count: 0, attached: 0, ids: [] });
    assert.equal(before.body.lastMountFailure, null);
    assert.equal(preStepCount(bundle), 0);
    assert.equal(bundle.registered.size, 0);
    assert.equal(host.subprocess.spawned.filter((entry) => entry.mcp === true).length, 0);

    // 模拟 AgentRegistry 在本插件之后才构造：回调到货，补挂此刻发生。
    host.provideAgents({ list: () => [bundle.agent] });
    await waitFor(() => bundle.registered.size === FAKE_TOOLS.length, '服务到货后补挂完成');
    assert.equal(preStepCount(bundle), 1);

    const after = await callGet(host, '/api/dsh-codegraph/agents');
    assert.deepEqual(after.body.registry, {
      available: true,
      count: 1,
      attached: 1,
      ids: [bundle.agent.session.header.id.slice(0, 8)],
    });
    assert.equal(after.body.liveAgents, 1, '既有字段含义不变');
    assert.equal(after.body.mounts.length, 1, '既有字段含义不变');
    assert.equal(after.body.lastMountFailure, null, '挂载成功后不应有失败记录');
  } finally {
    host.disposeAll();
  }
});
// @AI-End M7w2Z 20261126 Claude Code

// @AI-Begin M8x3A 20261126 Claude Code
test('可选注入：agents 始终不到货时 apply 不抛错，registry.available 恒为 false', async () => {
  const host = createHost({ agents: undefined, withInject: true, withWebServer: true });
  try {
    assert.doesNotThrow(() => apply(host.ctx, { enabled: true }));
    assert.equal(host.injections.length, 1, '注入已声明，只是在等服务');

    const response = await callGet(host, '/api/dsh-codegraph/agents');
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, true);
    assert.deepEqual(response.body.registry, { available: false, count: 0, attached: 0, ids: [] });
    assert.equal(response.body.mounts.length, 0);
    assert.equal(response.body.liveAgents, 0);
    assert.equal(response.body.lastMountFailure, null);
    assert.equal(
      host.subprocess.spawned.filter((entry) => entry.mcp === true).length,
      0,
      '没有会话就不应拉起任何 MCP 子进程',
    );
    // 服务缺失只留 debug：headless / minimal profile 是正常场景。
    assert.equal(
      host.logs.some((entry) => entry.level === 'warn' && entry.message.includes('ctx.agents')),
      false,
    );
  } finally {
    host.disposeAll();
  }
});
// @AI-End M8x3A 20261126 Claude Code

// @AI-Begin M9y4B 20261126 Claude Code
test('握手失败后 lastMountFailure 可经 /agents 读到，既有字段不受影响', async () => {
  const bundle = createAgent(projectA);
  const host = createHost({
    agents: { list: () => [bundle.agent] },
    subprocess: createFailingSubprocess('initialize timed out after 5000ms'),
    withWebServer: true,
  });
  try {
    apply(host.ctx, { enabled: true });
    // 走到 pool.acquire 的失败分支才会打这条 warn。
    await waitFor(
      () => host.logs.some((entry) => entry.message.includes('暂不可用')),
      '握手失败已上报',
    );

    const response = await callGet(host, '/api/dsh-codegraph/agents');
    assert.equal(response.body.registry.available, true);
    assert.equal(response.body.registry.count, 1);
    assert.equal(response.body.registry.attached, 1);
    assert.equal(response.body.liveAgents, 0, '握手失败不算已挂载');
    assert.deepEqual(response.body.mounts, []);

    const failure = response.body.lastMountFailure;
    assert.equal(typeof failure?.at, 'number', 'lastMountFailure.at 应是时间戳');
    assert.equal(failure.projectRoot, projectA, '应记录失败的项目根');
    assert.match(failure.reason, /cannot start codegraph for/, '应保留 pool 包装后的原因');
    assert.match(failure.reason, /initialize timed out after 5000ms/, '应保留底层失败原因');
  } finally {
    host.disposeAll();
  }
});
// @AI-End M9y4B 20261126 Claude Code

// @AI-Begin N1z5C 20261126 Claude Code
test('旧宿主没有 ctx.inject：仍在 apply 内直接读取 agents 并补挂', async () => {
  const bundle = createAgent(projectB);
  const host = createHost({ agents: { list: () => [bundle.agent] }, withWebServer: true });
  try {
    assert.equal(typeof host.ctx.inject, 'undefined', '这条路径不能依赖可选注入');
    apply(host.ctx, { enabled: true });
    await waitFor(() => bundle.registered.size === FAKE_TOOLS.length, '旧宿主补挂完成');
    assert.equal(preStepCount(bundle), 1);

    const response = await callGet(host, '/api/dsh-codegraph/agents');
    assert.deepEqual(response.body.registry, {
      available: true,
      count: 1,
      attached: 1,
      ids: [bundle.agent.session.header.id.slice(0, 8)],
    });
    assert.equal(response.body.liveAgents, 1);
  } finally {
    host.disposeAll();
  }
});
// @AI-End N1z5C 20261126 Claude Code
