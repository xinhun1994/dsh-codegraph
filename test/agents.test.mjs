// @AI-Begin jD5k8 20261216 Claude Code
/**
 * Agent 工具检测与挂载路由：lib/agent-tools.js 单元测试 + GET/POST /agents 路由测试。
 *
 * 全部使用临时 home、假宿主与假 subprocess，不启动真实子进程，也不依赖真实 ~/.dsh。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { apply } from '../index.js';
import {
  AGENT_TOOL_IDS,
  agentToolMountArgs,
  agentToolName,
  agentToolUnmountArgs,
  createAgentToolsManager,
  isKnownAgentTool,
} from '../lib/agent-tools.js';
// @AI-End jD5k8 20261216 Claude Code

// @AI-Begin kE8l2 20261216 Claude Code
/** 隔离 DSH_HOME 与 home 环境变量：设置落盘与工具探测只碰临时目录，测完删除并恢复。 */
const sandbox = mkdtempSync(join(tmpdir(), 'dsh-cg-agents-'));
const dshHome = join(sandbox, 'dsh-home');
const routeHome = join(sandbox, 'route-home');
mkdirSync(dshHome, { recursive: true });
mkdirSync(join(routeHome, '.claude'), { recursive: true });
writeFileSync(join(routeHome, '.claude.json'), JSON.stringify({
  mcpServers: { codegraph: { command: 'codegraph', args: ['serve', '--mcp'] } },
}));
mkdirSync(join(routeHome, '.cursor'), { recursive: true });
writeFileSync(join(routeHome, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: {} }));
mkdirSync(join(routeHome, '.codex'), { recursive: true });
writeFileSync(join(routeHome, '.codex', 'config.toml'), '[mcp_servers.other]\ncommand = "other"\n');

const ENV_KEYS = [
  'DSH_HOME',
  'USERPROFILE',
  'HOME',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'XDG_CONFIG_HOME',
  'APPDATA',
  'HERMES_HOME',
];
const previousEnv = {};
for (const key of ENV_KEYS) previousEnv[key] = process.env[key];
process.env.DSH_HOME = dshHome;
process.env.USERPROFILE = routeHome;
process.env.HOME = routeHome;
for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'APPDATA', 'HERMES_HOME']) {
  delete process.env[key];
}

/** 造一个带 `.codegraph/codegraph.db` 的临时项目根。 */
function createProject(name) {
  const root = join(sandbox, name);
  mkdirSync(join(root, '.codegraph'), { recursive: true });
  writeFileSync(join(root, '.codegraph', 'codegraph.db'), '');
  return root;
}

const projectA = createProject('project-a');

test.after(() => {
  for (const key of ENV_KEYS) {
    if (previousEnv[key] === undefined) delete process.env[key];
    else process.env[key] = previousEnv[key];
  }
  rmSync(sandbox, { recursive: true, force: true });
});
// @AI-End kE8l2 20261216 Claude Code

// @AI-Begin lF3m6 20261216 Claude Code
/** 一次性 CLI 的假 handle：按给定 stdout / stderr / exitCode 结束。 */
function createCliHandle({ stdout = '', stderr = '', exitCode = 0 } = {}) {
  let finish;
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  let settled = false;
  const settle = (value) => {
    if (settled === true) return;
    settled = true;
    finish(value);
  };
  queueMicrotask(() => settle({ exitCode, signal: null }));
  return {
    collected: {
      stdout: { readFrom: () => Buffer.from(stdout, 'utf8') },
      stderr: { readFrom: () => Buffer.from(stderr, 'utf8') },
    },
    stdout: { on() { return this; } },
    stderr: { on() { return this; } },
    done,
    exitCode,
    terminate() {
      settle({ exitCode: null, signal: 'SIGTERM' });
    },
  };
}
// @AI-End lF3m6 20261216 Claude Code

// @AI-Begin mG6n1 20261216 Claude Code
/**
 * 假 subprocess：记录每次 spawn 的 argv 与 cwd；`--version` 返回 1.5.0，
 * `failing` 里的子命令返回退出码 1，其余返回成功。
 */
function createSubprocess({ failing = [] } = {}) {
  const spawned = [];
  return {
    spawned,
    async resolveExecutable(name) {
      return name;
    },
    spawn(options) {
      const argv = Array.isArray(options?.argv) ? [...options.argv] : [];
      spawned.push({ argv, cwd: options?.cwd });
      if (argv.includes('--version')) {
        return createCliHandle({ stdout: '1.5.0\n' });
      }
      if (failing.some((command) => argv.includes(command))) {
        return createCliHandle({ stderr: 'boom', exitCode: 1 });
      }
      return createCliHandle({ stdout: 'ok\n' });
    },
  };
}
// @AI-End mG6n1 20261216 Claude Code

// @AI-Begin nH9p4 20261216 Claude Code
/** 假宿主上下文：记录事件监听、effect disposer、日志与注册路由。 */
function createHost({ subprocess = createSubprocess(), withWebServer = true } = {}) {
  const disposers = [];
  const logs = [];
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
    get() {
      return undefined;
    },
    on() {
      return () => {};
    },
  };
  const routes = new Map();
  if (withWebServer === true) {
    ctx.webServer = {
      register(route) {
        routes.set(route.path, route.handler);
        return () => routes.delete(route.path);
      },
    };
  }
  return {
    ctx,
    subprocess,
    logs,
    routes,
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
// @AI-End nH9p4 20261216 Claude Code

// @AI-Begin oI2q7 20261216 Claude Code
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
// @AI-End oI2q7 20261216 Claude Code

// @AI-Begin pJ5r3 20261216 Claude Code
/** 造一个最小可读请求对象：异步补发 JSON body 的 data/end 事件。 */
function createJsonRequest(method, pathname, payload) {
  const listeners = new Map();
  const emit = (event, args) => {
    for (const handler of listeners.get(event) ?? []) handler(...args);
  };
  const req = {
    method,
    url: pathname,
    headers: { host: '127.0.0.1:7070', 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1' },
    on(event, handler) {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
      return req;
    },
    destroy() {
      emit('aborted', []);
    },
  };
  if (payload !== undefined) {
    queueMicrotask(() => {
      emit('data', [Buffer.from(JSON.stringify(payload), 'utf8')]);
      emit('end', []);
    });
  }
  return req;
}
// @AI-End pJ5r3 20261216 Claude Code

// @AI-Begin qK8s6 20261216 Claude Code
/** 以本机回环身份调一次插件注册的 GET 路由。 */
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
// @AI-End qK8s6 20261216 Claude Code

// @AI-Begin rL3t1 20261216 Claude Code
/** 以本机回环身份调一次插件注册的 POST 路由（JSON body）。 */
async function callPost(host, pathname, payload) {
  const handler = host.routes.get(pathname);
  assert.equal(typeof handler, 'function', '路由未注册：' + pathname);
  const capture = createResponse();
  const req = createJsonRequest('POST', pathname, payload);
  await handler(req, capture.res);
  return capture.result();
}
// @AI-End rL3t1 20261216 Claude Code

// @AI-Begin sM6u4 20261216 Claude Code
/** 轮询等待初始 CLI 探测落地为 available=true。 */
async function waitForCli(host) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const response = await callGet(host, '/api/dsh-codegraph/settings');
    if (response.status === 200 && response.body?.cli?.available === true) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('等待 CLI 探测超时');
}
// @AI-End sM6u4 20261216 Claude Code

// @AI-Begin tN9v2 20261216 Claude Code
/** 从 spawn 记录里取某子命令之后的完整参数序列。 */
function argvFrom(spawned, command) {
  const entry = spawned.find((item) => item.argv.includes(command));
  assert.ok(entry !== undefined, '未 spawn ' + command + '：' + JSON.stringify(spawned.map((item) => item.argv)));
  return entry.argv.slice(entry.argv.indexOf(command));
}
// @AI-End tN9v2 20261216 Claude Code

// @AI-Begin uO2w5 20261216 Claude Code
test('agent-tools：只列出可用工具，识别挂载状态与 DSH 内置条目', () => {
  const home = join(sandbox, 'core-home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude.json'), JSON.stringify({
    mcpServers: { codegraph: { command: 'codegraph' } },
  }));
  mkdirSync(join(home, '.cursor'), { recursive: true });
  writeFileSync(join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: {} }));
  mkdirSync(join(home, '.codex'), { recursive: true });
  writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.codegraph]\ncommand = "codegraph"\n');

  const env = { USERPROFILE: home, HOME: home };
  const manager = createAgentToolsManager({ env, home });
  const entries = manager.list();
  const ids = entries.map((entry) => entry.id);
  for (const id of ['claude', 'cursor', 'codex', 'dsh']) {
    assert.ok(ids.includes(id), '缺少可用工具：' + id + '，实际：' + JSON.stringify(ids));
  }
  for (const id of ['opencode', 'hermes', 'gemini', 'antigravity', 'kiro']) {
    assert.equal(ids.includes(id), false, '不应检测到不可用的工具：' + id);
  }

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  assert.deepEqual(byId.get('claude'), {
    id: 'claude',
    name: 'Claude Code',
    available: true,
    mounted: true,
    builtin: false,
    configPath: join(home, '.claude.json'),
  });
  assert.deepEqual(byId.get('cursor'), {
    id: 'cursor',
    name: 'Cursor',
    available: true,
    mounted: false,
    builtin: false,
    configPath: join(home, '.cursor', 'mcp.json'),
  });
  assert.equal(byId.get('codex').mounted, true);
  assert.deepEqual(byId.get('dsh'), {
    id: 'dsh',
    name: 'DSH',
    available: true,
    mounted: true,
    builtin: true,
    configPath: '',
  });

  // 仅存在 ~/.claude.json（没有 ~/.claude 目录）也应判定为可用。
  const fileOnlyHome = join(sandbox, 'claude-file-only');
  mkdirSync(fileOnlyHome, { recursive: true });
  writeFileSync(join(fileOnlyHome, '.claude.json'), '{"mcpServers":{"codegraph":{}}}');
  const fileOnly = createAgentToolsManager({
    env: { USERPROFILE: fileOnlyHome, HOME: fileOnlyHome },
    home: fileOnlyHome,
  });
  const fileOnlyClaude = fileOnly.list().find((entry) => entry.id === 'claude');
  assert.ok(fileOnlyClaude !== undefined);
  assert.equal(fileOnlyClaude.available, true);
  assert.equal(fileOnlyClaude.mounted, true);

  // enabled=false 只影响 DSH 内置条目的 mounted，不影响外部工具检测。
  const disabled = createAgentToolsManager({ env, home, enabled: false });
  assert.equal(disabled.list().find((entry) => entry.id === 'dsh').mounted, false);
  assert.equal(disabled.list().find((entry) => entry.id === 'claude').mounted, true);

  assert.equal(manager.has('claude'), true);
  assert.equal(manager.has('Claude'), false);
  assert.equal(manager.has('unknown'), false);
  assert.equal(isKnownAgentTool('claude'), true);
  assert.equal(isKnownAgentTool('Claude'), false);
  assert.equal(isKnownAgentTool('unknown'), false);
  assert.equal(agentToolName('cursor'), 'Cursor');
  assert.equal(agentToolName('unknown'), '');
  assert.deepEqual(agentToolMountArgs('claude'), ['install', '--target', 'claude', '--location', 'global', '--yes']);
  assert.deepEqual(agentToolUnmountArgs('codex'), ['uninstall', '--target', 'codex', '--location', 'global', '--yes', '--keep-cli']);
  assert.ok(AGENT_TOOL_IDS.includes('dsh'));
});
// @AI-End uO2w5 20261216 Claude Code

// @AI-Begin vP6x8 20261216 Claude Code
test('agent-tools：opencode / hermes / gemini / antigravity / kiro 的路径与挂载识别', () => {
  const home = join(sandbox, 'ext-home');
  const xdg = join(home, 'xdg');
  const hermesHome = join(home, 'hermes-home');
  mkdirSync(join(xdg, 'opencode'), { recursive: true });
  writeFileSync(join(xdg, 'opencode', 'opencode.jsonc'), '{\n  "mcp": { "codegraph": { "type": "local" } }\n}\n');
  mkdirSync(hermesHome, { recursive: true });
  writeFileSync(join(hermesHome, 'config.yaml'), 'mcp_servers:\n  codegraph:\n    command: codegraph\n');
  mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'settings.json'), '{"mcpServers":{"codegraph":{"command":"codegraph"}}}');
  writeFileSync(join(home, '.gemini', 'config', '.migrated'), '');
  writeFileSync(join(home, '.gemini', 'config', 'mcp_config.json'), '{"mcpServers":{"codegraph":{}}}');
  mkdirSync(join(home, '.kiro', 'settings'), { recursive: true });
  writeFileSync(join(home, '.kiro', 'settings', 'mcp.json'), '{"mcpServers":{"codegraph":{}}}');

  const env = {
    USERPROFILE: home,
    HOME: home,
    XDG_CONFIG_HOME: xdg,
    HERMES_HOME: hermesHome,
  };
  const manager = createAgentToolsManager({ env, home });
  const byId = new Map(manager.list().map((entry) => [entry.id, entry]));
  assert.equal(byId.get('opencode')?.mounted, true);
  assert.equal(byId.get('opencode')?.configPath, join(xdg, 'opencode', 'opencode.jsonc'));
  assert.equal(byId.get('hermes')?.mounted, true);
  assert.equal(byId.get('hermes')?.configPath, join(hermesHome, 'config.yaml'));
  assert.equal(byId.get('gemini')?.mounted, true);
  assert.equal(byId.get('gemini')?.configPath, join(home, '.gemini', 'settings.json'));
  assert.equal(byId.get('antigravity')?.mounted, true);
  assert.equal(byId.get('antigravity')?.configPath, join(home, '.gemini', 'config', 'mcp_config.json'));
  assert.equal(byId.get('kiro')?.mounted, true);
  assert.equal(byId.get('kiro')?.configPath, join(home, '.kiro', 'settings', 'mcp.json'));

  // antigravity 未迁移时回落旧目录配置。
  const legacyHome = join(sandbox, 'legacy-home');
  mkdirSync(join(legacyHome, '.gemini', 'antigravity'), { recursive: true });
  writeFileSync(join(legacyHome, '.gemini', 'antigravity', 'mcp_config.json'), '{"mcpServers":{}}');
  const legacy = createAgentToolsManager({
    env: { USERPROFILE: legacyHome, HOME: legacyHome },
    home: legacyHome,
  });
  const legacyAntigravity = legacy.list().find((entry) => entry.id === 'antigravity');
  assert.equal(legacyAntigravity?.available, true);
  assert.equal(legacyAntigravity?.mounted, false);
  assert.equal(legacyAntigravity?.configPath, join(legacyHome, '.gemini', 'antigravity', 'mcp_config.json'));

  // opencode 只有 .json 时使用 .json。
  const jsonHome = join(sandbox, 'opencode-json-home');
  mkdirSync(join(jsonHome, '.config', 'opencode'), { recursive: true });
  writeFileSync(join(jsonHome, '.config', 'opencode', 'opencode.json'), '{"mcp":{"codegraph":{}}}');
  const jsonOnly = createAgentToolsManager({
    env: { USERPROFILE: jsonHome, HOME: jsonHome },
    home: jsonHome,
  });
  const jsonOpencode = jsonOnly.list().find((entry) => entry.id === 'opencode');
  assert.equal(jsonOpencode?.mounted, true);
  assert.equal(jsonOpencode?.configPath, join(jsonHome, '.config', 'opencode', 'opencode.json'));
});
// @AI-End vP6x8 20261216 Claude Code

// @AI-Begin wQ9y1 20261216 Claude Code
test('agent-tools：读取失败、探测异常与未知 id 均不抛错', () => {
  const home = join(sandbox, 'fail-home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude.json'), '{"mcpServers":{"codegraph":{}}}');
  const env = { USERPROFILE: home, HOME: home };

  const readFail = createAgentToolsManager({
    env,
    home,
    exists: () => true,
    readFile: () => {
      throw new Error('EACCES');
    },
  });
  assert.doesNotThrow(() => readFail.list());
  const readFailList = readFail.list();
  assert.equal(readFailList.length, AGENT_TOOL_IDS.length);
  assert.equal(readFailList.every((entry) => entry.mounted === (entry.id === 'dsh')), true);

  const existsFail = createAgentToolsManager({
    env,
    home,
    exists: () => {
      throw new Error('ENOTDIR');
    },
    readFile: () => '',
  });
  assert.doesNotThrow(() => existsFail.list());
  assert.deepEqual(existsFail.list().map((entry) => entry.id), ['dsh']);

  const empty = createAgentToolsManager({ env, home });
  assert.equal(empty.has('unknown'), false);
  assert.equal(agentToolName('unknown'), '');
  assert.doesNotThrow(() => createAgentToolsManager().list());
});
// @AI-End wQ9y1 20261216 Claude Code

// @AI-Begin xR3z4 20261216 Claude Code
test('GET /agents 返回 agentTools 并保留旧的 mounts / registry / liveAgents 字段', async () => {
  const host = createHost();
  try {
    apply(host.ctx, { enabled: true });
    const response = await callGet(host, '/api/dsh-codegraph/agents');
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, true);
    assert.ok(Array.isArray(response.body.agentTools));

    const byId = new Map(response.body.agentTools.map((entry) => [entry.id, entry]));
    assert.equal(byId.get('claude')?.mounted, true);
    assert.equal(byId.get('claude')?.builtin, false);
    assert.equal(byId.get('cursor')?.mounted, false);
    assert.deepEqual(byId.get('dsh'), {
      id: 'dsh',
      name: 'DSH',
      available: true,
      mounted: true,
      builtin: true,
      configPath: '',
    });

    assert.equal(response.body.agents, undefined);
    assert.equal(response.body.agentsAvailable, undefined);
    assert.equal(response.body.mode, 'per-agent');
    assert.deepEqual(response.body.mounts, []);
    assert.equal(response.body.liveAgents, 0);
    assert.deepEqual(response.body.registry, { available: false, count: 0, attached: 0, ids: [] });
    assert.equal(response.body.lastMountFailure, null);
    assert.equal(typeof response.body.reason, 'string');
  } finally {
    host.disposeAll();
  }
});
// @AI-End xR3z4 20261216 Claude Code

// @AI-Begin yS7a2 20261216 Claude Code
test('POST /agents 挂载 claude 成功并真正 spawn install --location global --yes', async () => {
  const host = createHost();
  try {
    apply(host.ctx, { enabled: true });
    await waitForCli(host);
    const response = await callPost(host, '/api/dsh-codegraph/agents', {
      id: 'claude',
      action: 'mount',
      path: projectA,
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, true, JSON.stringify(response.body));
    assert.equal(response.body.id, 'claude');
    assert.equal(response.body.action, 'mount');
    assert.ok(Array.isArray(response.body.agentTools));

    const entry = host.subprocess.spawned.find((item) => item.argv.includes('install'));
    assert.ok(entry !== undefined, JSON.stringify(host.subprocess.spawned.map((item) => item.argv)));
    assert.equal(entry.cwd, projectA);
    assert.deepEqual(argvFrom(host.subprocess.spawned, 'install'), [
      'install',
      '--target',
      'claude',
      '--location',
      'global',
      '--yes',
    ]);
  } finally {
    host.disposeAll();
  }
});
// @AI-End yS7a2 20261216 Claude Code

// @AI-Begin zT1b6 20261216 Claude Code
test('POST /agents 卸载 claude 成功并真正 spawn uninstall --location global --yes --keep-cli', async () => {
  const host = createHost();
  try {
    apply(host.ctx, { enabled: true });
    await waitForCli(host);
    const response = await callPost(host, '/api/dsh-codegraph/agents', {
      id: 'claude',
      action: 'unmount',
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, true, JSON.stringify(response.body));
    assert.equal(response.body.id, 'claude');
    assert.equal(response.body.action, 'unmount');
    assert.ok(Array.isArray(response.body.agentTools));
    assert.deepEqual(argvFrom(host.subprocess.spawned, 'uninstall'), [
      'uninstall',
      '--target',
      'claude',
      '--location',
      'global',
      '--yes',
      '--keep-cli',
    ]);
  } finally {
    host.disposeAll();
  }
});
// @AI-End zT1b6 20261216 Claude Code

// @AI-Begin Ab4c9 20261216 Claude Code
test('POST /agents 参数校验：缺 id / 非法 action / 未知 id / dsh 均返回 400', async () => {
  const host = createHost();
  try {
    apply(host.ctx, { enabled: true });

    const noId = await callPost(host, '/api/dsh-codegraph/agents', { action: 'mount' });
    assert.equal(noId.status, 400);
    assert.equal(noId.body.ok, false);
    assert.match(noId.body.error, /id/);

    const noAction = await callPost(host, '/api/dsh-codegraph/agents', { id: 'claude' });
    assert.equal(noAction.status, 400);
    assert.equal(noAction.body.ok, false);
    assert.match(noAction.body.error, /action/);

    const badAction = await callPost(host, '/api/dsh-codegraph/agents', { id: 'claude', action: 'install' });
    assert.equal(badAction.status, 400);
    assert.equal(badAction.body.ok, false);
    assert.match(badAction.body.error, /action/);

    const unknown = await callPost(host, '/api/dsh-codegraph/agents', { id: 'not-a-tool', action: 'mount' });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.ok, false);
    assert.match(unknown.body.error, /不支持的 agent 工具/);

    const dsh = await callPost(host, '/api/dsh-codegraph/agents', { id: 'dsh', action: 'mount' });
    assert.equal(dsh.status, 400);
    assert.equal(dsh.body.ok, false);
    assert.match(dsh.body.error, /DSH/);

    const badPath = await callPost(host, '/api/dsh-codegraph/agents', {
      id: 'claude',
      action: 'mount',
      path: join(sandbox, 'missing-project'),
    });
    assert.equal(badPath.status, 400);
    assert.equal(badPath.body.ok, false);
    assert.match(badPath.body.error, /路径不存在/);
  } finally {
    host.disposeAll();
  }
});
// @AI-End Ab4c9 20261216 Claude Code

// @AI-Begin Bc7d2 20261216 Claude Code
test('POST /agents 在 CLI 不可用时返回 200 ok:false 而不是 500', async () => {
  const host = createHost({ subprocess: null });
  try {
    apply(host.ctx, { enabled: true });
    const listed = await callGet(host, '/api/dsh-codegraph/agents');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.ok, true);
    assert.ok(Array.isArray(listed.body.agentTools));

    const response = await callPost(host, '/api/dsh-codegraph/agents', {
      id: 'claude',
      action: 'mount',
      path: projectA,
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, false);
    assert.match(response.body.error, /codegraph CLI 不可用/);
    assert.equal(typeof response.body.hint, 'string');
    assert.ok(response.body.hint.length > 0);
  } finally {
    host.disposeAll();
  }
});
// @AI-End Bc7d2 20261216 Claude Code

// @AI-Begin Cd1e5 20261216 Claude Code
test('POST /agents 在 CLI 执行失败时返回 200 ok:false 并带 stderr 提示', async () => {
  const host = createHost({ subprocess: createSubprocess({ failing: ['install'] }) });
  try {
    apply(host.ctx, { enabled: true });
    await waitForCli(host);
    const response = await callPost(host, '/api/dsh-codegraph/agents', {
      id: 'claude',
      action: 'mount',
      path: projectA,
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, false);
    assert.match(response.body.error, /codegraph install 执行失败/);
    assert.match(response.body.hint, /boom/);
  } finally {
    host.disposeAll();
  }
});
// @AI-End Cd1e5 20261216 Claude Code

// @AI-Begin De4f8 20261216 Claude Code
test('禁用或无 subprocess 场景下 apply 与 GET/POST 均不抛错', async () => {
  const host = createHost({ subprocess: null });
  try {
    assert.doesNotThrow(() => apply(host.ctx, { enabled: false }));
    const listed = await callGet(host, '/api/dsh-codegraph/agents');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.ok, true);
    const dsh = listed.body.agentTools.find((entry) => entry.id === 'dsh');
    assert.equal(dsh?.builtin, true);
    assert.equal(dsh?.mounted, false);

    const rejected = await callPost(host, '/api/dsh-codegraph/agents', { id: 'dsh', action: 'unmount' });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.body.ok, false);

    const unavailable = await callPost(host, '/api/dsh-codegraph/agents', {
      id: 'claude',
      action: 'mount',
      path: projectA,
    });
    assert.equal(unavailable.status, 200);
    assert.equal(unavailable.body.ok, false);
    assert.doesNotThrow(() => apply({}, { enabled: false }));
  } finally {
    host.disposeAll();
  }
});
// @AI-End De4f8 20261216 Claude Code
