// @AI-Begin W1o5R 20261126 Claude Code
/**
 * lib/cli.js：argv 组装、超时、取消、cwd 校验。
 *
 * 全部用假 subprocess（只实现 `spawn` / `resolveExecutable`），不启动真实进程：
 * 这套断言要能在没有 codegraph 的机器上跑，否则 CI 只会验证「装没装 CLI」。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
// @AI-Begin F8o9P 20261126 Claude Code
import {
  buildWindowsBundleUpdateScript,
  compareVersions,
  createCliRunner,
  detectWindowsCodegraphBundle,
  fetchLatestCodegraphVersion,
  installCodegraphCli,
  isVersionSpec,
  normalizeVersion,
  probeCli,
  resetLatestVersionCache,
  runWindowsBundleUpdate,
} from '../lib/cli.js';
// @AI-End F8o9P 20261126 Claude Code
// @AI-Begin Fi1a2 20261126 Claude Code
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRoutes } from '../lib/routes.js';
// @AI-End Fi1a2 20261126 Claude Code
// @AI-End W1o5R 20261126 Claude Code

// @AI-Begin W2p6S 20261126 Claude Code
const sandbox = mkdtempSync(join(tmpdir(), 'dsh-cg-cli-'));
const workdir = mkdtempSync(join(sandbox, 'project-'));
const exe = join(sandbox, process.platform === 'win32' ? 'codegraph.exe' : 'codegraph');

test.after(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

/** 造一个可控的假 handle；`hang:true` 表示 done 只在 terminate 时结束。 */
function fakeHandle({ stdout = '', stderr = '', exitCode = 0, hang = false } = {}) {
  let finish;
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  if (hang !== true) queueMicrotask(() => finish({ exitCode, signal: null }));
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
      finish({ exitCode: null, signal: 'SIGTERM' });
    },
    finish,
  };
}

/** 假 subprocess：记录 spawn 参数，返回给定 handle。 */
function fakeSubprocess(handle) {
  const spawns = [];
  return {
    spawns,
    async resolveExecutable(name) {
      return name;
    },
    spawn(options) {
      spawns.push(options);
      return handle;
    },
  };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// @AI-End W2p6S 20261126 Claude Code

// @AI-Begin W3q7T 20261126 Claude Code
test('argv 组装与成功结果', async () => {
  const handle = fakeHandle({ stdout: '{"ok":true}' });
  const subprocess = fakeSubprocess(handle);
  const runner = createCliRunner({
    subprocess,
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const result = await runner.run({ path: workdir, args: ['status', '--json'], timeoutMs: 500 });
  assert.equal(subprocess.spawns.length, 1);
  assert.deepEqual(subprocess.spawns[0].argv, [exe, 'status', '--json']);
  assert.equal(subprocess.spawns[0].cwd, workdir);
  assert.deepEqual(subprocess.spawns[0].stdio.stdin, 'ignore');
  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, '{"ok":true}');
  assert.equal(result.timedOut, false);
  assert.equal(result.cancelled, false);
  assert.equal(result.layout, 'native');
  assert.equal(typeof result.durationMs, 'number');
  assert.equal(runner.lastFailure, null);
  assert.deepEqual(runner.list(), []);
});
// @AI-End W3q7T 20261126 Claude Code

// @AI-Begin W4r8U 20261126 Claude Code
test('超时：terminate 并把 timedOut 置 true', async () => {
  const handle = fakeHandle({ hang: true });
  const subprocess = fakeSubprocess(handle);
  const runner = createCliRunner({
    subprocess,
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const startedAt = Date.now();
  const result = await runner.run({ path: workdir, args: ['index'], timeoutMs: 25 });
  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  assert.equal(result.cancelled, false);
  assert.match(result.error, /timeout after 25ms/);
  assert.ok(Date.now() - startedAt >= 20, '超时不应提前返回');
  assert.equal(runner.lastFailure.exitCode, null);
});
// @AI-End W4r8U 20261126 Claude Code

// @AI-Begin W5s9V 20261126 Claude Code
test('cancel() 中止进行中的调用并计入 list()', async () => {
  const handle = fakeHandle({ hang: true });
  const subprocess = fakeSubprocess(handle);
  const runner = createCliRunner({
    subprocess,
    config: { command: exe, cliTimeoutMs: 5000 },
    logger: null,
  });

  const promise = runner.run({ path: workdir, args: ['index'], timeoutMs: 5000 });
  // 等 run 走到 spawn 并登记 active；这一步是异步的（先解析命令）。
  await wait(20);
  assert.equal(runner.list().length, 1);
  assert.equal(runner.list()[0].path, workdir);

  const cancelled = runner.cancel(workdir);
  const result = await promise;
  assert.equal(cancelled, 1);
  assert.equal(result.ok, false);
  assert.equal(result.cancelled, true);
  assert.equal(result.timedOut, false);
  assert.equal(result.error, 'cancelled');
  assert.deepEqual(runner.list(), []);
});

test('cancel() 带不匹配的 path 时不误伤', async () => {
  const handle = fakeHandle({ hang: true });
  const runner = createCliRunner({
    subprocess: fakeSubprocess(handle),
    config: { command: exe, cliTimeoutMs: 5000 },
    logger: null,
  });

  const promise = runner.run({ path: workdir, args: ['index'], timeoutMs: 5000 });
  await wait(20);
  assert.equal(runner.cancel(join(sandbox, 'another')), 0);
  assert.equal(runner.cancel(), 1);
  const result = await promise;
  assert.equal(result.cancelled, true);
});
// @AI-End W5s9V 20261126 Claude Code

// @AI-Begin W6t0W 20261126 Claude Code
test('cwd 不存在时不 spawn，直接返回 path not found', async () => {
  const subprocess = fakeSubprocess(fakeHandle());
  const runner = createCliRunner({
    subprocess,
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const result = await runner.run({ path: join(sandbox, 'not-exists'), args: ['status'], timeoutMs: 100 });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'path not found');
  assert.equal(subprocess.spawns.length, 0);
});

test('非零退出：ok=false、error 取 stderr、记录 lastFailure', async () => {
  const handle = fakeHandle({ stderr: 'fatal: index locked', exitCode: 2 });
  const runner = createCliRunner({
    subprocess: fakeSubprocess(handle),
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const result = await runner.run({ path: workdir, args: ['sync'], timeoutMs: 500 });
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 2);
  assert.equal(result.error, 'fatal: index locked');
  assert.deepEqual(runner.lastFailure.argv, [exe, 'sync']);
  assert.equal(runner.lastFailure.exitCode, 2);
  assert.equal(runner.lastFailure.stderrTail, 'fatal: index locked');
});
// @AI-End W6t0W 20261126 Claude Code

// @AI-Begin F9q0R 20261126 Claude Code
/**
 * 造一个 collected 返回指定形态的 handle。
 *
 * 真实 `@deepseek-ai/dsh-subprocess` 的 `readFrom(0)` 返回
 * `{ text, nextOffset, lossy }`；兼容实现 / 旧测试桩可能直接返回 string 或 Buffer。
 * 这些用例只关心返回值形态，不启动真实进程。
 *
 * @param {{ stdoutValue?: unknown, stderrValue?: unknown, exitCode?: number }} options
 * @returns {object} 假子进程 handle
 */
function valueHandle({ stdoutValue, stderrValue, exitCode = 0 }) {
  let finish;
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  queueMicrotask(() => finish({ exitCode, signal: null }));
  const reader = (value) => ({ readFrom: () => value });
  return {
    collected: { stdout: reader(stdoutValue), stderr: reader(stderrValue) },
    stdout: { on() { return this; } },
    stderr: { on() { return this; } },
    done,
    exitCode,
    terminate() {
      finish({ exitCode: null, signal: 'SIGTERM' });
    },
  };
}
// @AI-End F9q0R 20261126 Claude Code

// @AI-Begin Fa1s2 20261126 Claude Code
test('readFrom 返回 { text, nextOffset, lossy } 对象时取 .text', async () => {
  const handle = valueHandle({
    stdoutValue: { text: '1.5.0\n', nextOffset: 6, lossy: false },
    stderrValue: { text: '', nextOffset: 0, lossy: false },
  });
  const runner = createCliRunner({
    subprocess: fakeSubprocess(handle),
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const result = await runner.run({ path: workdir, args: ['--version'], timeoutMs: 500 });
  assert.equal(result.ok, true);
  assert.equal(result.stdout, '1.5.0\n');
  assert.equal(result.stderr, '');
});
// @AI-End Fa1s2 20261126 Claude Code

// @AI-Begin Fb3t4 20261126 Claude Code
test('readFrom 返回纯字符串时原样保留（向后兼容）', async () => {
  const handle = valueHandle({
    stdoutValue: '{"ok":true}',
    stderrValue: 'warn: something',
  });
  const runner = createCliRunner({
    subprocess: fakeSubprocess(handle),
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const result = await runner.run({ path: workdir, args: ['status', '--json'], timeoutMs: 500 });
  assert.equal(result.ok, true);
  assert.equal(result.stdout, '{"ok":true}');
  assert.equal(result.stderr, 'warn: something');
});
// @AI-End Fb3t4 20261126 Claude Code

// @AI-Begin Fc5u6 20261126 Claude Code
test('lossy=true 时只追加 stderr 诊断，不改变 ok 与 stdout', async () => {
  const handle = valueHandle({
    stdoutValue: { text: '{"partial":true}', nextOffset: 16, lossy: true },
    stderrValue: { text: '', nextOffset: 0, lossy: false },
  });
  const runner = createCliRunner({
    subprocess: fakeSubprocess(handle),
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const result = await runner.run({ path: workdir, args: ['status', '--json'], timeoutMs: 500 });
  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, '{"partial":true}');
  assert.match(result.stderr, /readFrom lossy=true/);
  assert.match(result.stderr, /stdout/);
  assert.equal(runner.lastFailure, null);
});
// @AI-End Fc5u6 20261126 Claude Code

// @AI-Begin Fd6v7 20261126 Claude Code
test('probeCli 从对象形态读到版本号', async () => {
  const handle = valueHandle({
    stdoutValue: { text: '1.5.0\n', nextOffset: 6, lossy: false },
    stderrValue: { text: '', nextOffset: 0, lossy: false },
  });
  const runner = createCliRunner({
    subprocess: fakeSubprocess(handle),
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const probe = await probeCli({ runner, config: { command: exe, cliTimeoutMs: 1000 }, logger: null });
  assert.equal(probe.available, true);
  assert.equal(probe.version, '1.5.0');
  assert.equal(probe.layout, 'native');
  assert.equal(probe.error, '');
  assert.equal(typeof probe.probedAt, 'number');
});
// @AI-End Fd6v7 20261126 Claude Code

// @AI-Begin Fk3c4 20261126 Claude Code
/**
 * 造一个 collected 不可用的 handle：readFrom 不存在时，runner 应退回事件累计。
 *
 * @param {{ stdoutText?: string, stderrText?: string }} options
 * @returns {object} 假子进程 handle
 */
function fallbackHandle({ stdoutText = 'event-stdout', stderrText = 'event-stderr' } = {}) {
  const listeners = { stdout: [], stderr: [] };
  let finish;
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  const stream = (key) => ({
    on(event, callback) {
      if (event === 'data') listeners[key].push(callback);
      return this;
    },
  });
  // 必须等 spawn 之后注册的 data 监听就绪：handle 在 run() 之前构造，
  // queueMicrotask 会早于监听注册触发，setImmediate 才对应真实的数据到达时机。
  setImmediate(() => {
    for (const callback of listeners.stdout) callback(Buffer.from(stdoutText, 'utf8'));
    for (const callback of listeners.stderr) callback(Buffer.from(stderrText, 'utf8'));
    finish({ exitCode: 0, signal: null });
  });
  return {
    collected: {},
    stdout: stream('stdout'),
    stderr: stream('stderr'),
    done,
    exitCode: 0,
    terminate() {
      finish({ exitCode: null, signal: 'SIGTERM' });
    },
  };
}
// @AI-End Fk3c4 20261126 Claude Code

// @AI-Begin Fl4d5 20261126 Claude Code
test('collected 不可用时退回 stdout/stderr 事件累计', async () => {
  const handle = fallbackHandle({ stdoutText: '{"ok":true}', stderrText: 'event-warn' });
  const runner = createCliRunner({
    subprocess: fakeSubprocess(handle),
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const result = await runner.run({ path: workdir, args: ['status', '--json'], timeoutMs: 500 });
  assert.equal(result.ok, true);
  assert.equal(result.stdout, '{"ok":true}');
  assert.equal(result.stderr, 'event-warn');
});
// @AI-End Fl4d5 20261126 Claude Code

// @AI-Begin Fj2b3 20261126 Claude Code
test('readFrom 返回对象但缺 text 时不产生 "[object Object]"', async () => {
  const handle = valueHandle({
    stdoutValue: { nextOffset: 0, lossy: false },
    stderrValue: { nextOffset: 0, lossy: false },
  });
  const runner = createCliRunner({
    subprocess: fakeSubprocess(handle),
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const result = await runner.run({ path: workdir, args: ['status', '--json'], timeoutMs: 500 });
  assert.equal(result.ok, true);
  assert.equal(result.stdout, '');
  assert.notEqual(result.stdout, '[object Object]');
  assert.notEqual(result.stderr, '[object Object]');
});
// @AI-End Fj2b3 20261126 Claude Code

// @AI-Begin Fm5e6 20261126 Claude Code
test('双通道 lossy 时在已有 stderr 后追加一行诊断', async () => {
  const handle = valueHandle({
    stdoutValue: { text: 'out', nextOffset: 3, lossy: true },
    stderrValue: { text: 'warn: x\n', nextOffset: 8, lossy: true },
  });
  const runner = createCliRunner({
    subprocess: fakeSubprocess(handle),
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const result = await runner.run({ path: workdir, args: ['status', '--json'], timeoutMs: 500 });
  assert.equal(result.ok, true);
  assert.equal(result.stdout, 'out');
  assert.ok(result.stderr.startsWith('warn: x\n'), '原有 stderr 必须保留');
  assert.match(result.stderr, /\[dsh-codegraph\] stdout\/stderr 输出超过缓冲上限/);
  assert.equal(
    result.stderr.split('\n').filter((line) => line.startsWith('[dsh-codegraph]')).length,
    1,
    '诊断行只应追加一次',
  );
});
// @AI-End Fm5e6 20261126 Claude Code

// @AI-Begin Fq9i0 20261126 Claude Code
test('lossy 诊断不吞掉失败命令的真实退出原因', async () => {
  const handle = valueHandle({
    stdoutValue: { text: '{"x":1}', nextOffset: 7, lossy: true },
    stderrValue: { text: '', nextOffset: 0, lossy: false },
    exitCode: 2,
  });
  const runner = createCliRunner({
    subprocess: fakeSubprocess(handle),
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const result = await runner.run({ path: workdir, args: ['sync'], timeoutMs: 500 });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'codegraph exited with code 2');
  assert.match(result.stderr, /readFrom lossy=true/);
  assert.equal(runner.lastFailure.exitCode, 2);
  assert.equal(runner.lastFailure.stderrTail, '');
});
// @AI-End Fq9i0 20261126 Claude Code

// @AI-Begin Fo7g8 20261126 Claude Code
test('probeCli 能从 stderr 里的版本号解析', async () => {
  const handle = valueHandle({
    stdoutValue: { text: '', nextOffset: 0, lossy: false },
    stderrValue: { text: 'codegraph 1.5.0\n', nextOffset: 18, lossy: false },
  });
  const runner = createCliRunner({
    subprocess: fakeSubprocess(handle),
    config: { command: exe, cliTimeoutMs: 1000 },
    logger: null,
  });

  const probe = await probeCli({ runner, config: { command: exe, cliTimeoutMs: 1000 }, logger: null });
  assert.equal(probe.available, true);
  assert.equal(probe.version, '1.5.0');
});
// @AI-End Fo7g8 20261126 Claude Code

// @AI-Begin Ft2l3 20261126 Claude Code
/**
 * 造一个能驱动单条面板路由的假 state / 请求 / 响应。
 *
 * @param {{ runner: object, cli?: object }} options
 * @returns {{ get: (pathWithQuery: string) => Promise<{ status: number, body: object }> }}
 */
function routeHarness({ runner, cli = { available: true, version: '1.6.4', error: '', layout: 'native', probedAt: 0 } }) {
  const state = {
    closed: false,
    version: '0.1.0',
    startedAt: Date.now(),
    config: { enabled: true, cliTimeoutMs: 1000 },
    cli,
    runner,
    settings: { get: () => ({ defaultPath: '', recentPaths: [] }) },
    mounts: {
      firstRoot: () => undefined,
      describe: () => ({ mounted: false, tools: [], agents: 0 }),
      snapshot: () => [],
      roots: () => [],
    },
    logger: null,
  };
  const byPath = new Map(createRoutes(state).map((route) => [route.path, route]));

  return {
    async get(pathWithQuery) {
      const url = new URL(pathWithQuery, 'http://127.0.0.1:61155');
      const route = byPath.get(url.pathname);
      if (route === undefined) throw new Error('route not found: ' + url.pathname);
      const req = {
        method: 'GET',
        url: pathWithQuery,
        headers: { host: '127.0.0.1:61155' },
        socket: { remoteAddress: '127.0.0.1' },
        on() {},
      };
      let captured;
      const res = {
        writableEnded: false,
        headersSent: false,
        writeHead(status, headers) {
          captured = { status, headers };
        },
        end(body) {
          captured.body = JSON.parse(body);
          this.writableEnded = true;
          this.headersSent = true;
        },
      };
      await route.handler(req, res);
      return captured;
    },
  };
}

/** 造一个已索引的临时项目目录（locateIndex 只认 .codegraph 下的 *.db）。 */
function indexedProject(prefix) {
  const project = mkdtempSync(join(sandbox, prefix));
  mkdirSync(join(project, '.codegraph'), { recursive: true });
  writeFileSync(join(project, '.codegraph', 'index.db'), '');
  return project;
}
// @AI-End Ft2l3 20261126 Claude Code

// @AI-Begin Fp8h9 20261126 Claude Code
test('/status 透传索引字段，stale 按 status.version 判漂移，解析成功不带 raw', async () => {
  const project = indexedProject('status-');
  let payload = {
    initialized: true,
    version: '1.6.4',
    fileCount: 2,
    nodeCount: 8,
    edgeCount: 10,
    lastIndexed: '2026-11-26T02:09:47.745Z',
    dbSizeBytes: 159744,
    index: { builtWithVersion: '1.5.0', reindexRecommended: false },
  };
  const runner = {
    lastFailure: null,
    cancel: () => 0,
    async run() {
      return {
        ok: true,
        exitCode: 0,
        signal: null,
        stdout: JSON.stringify(payload),
        stderr: '',
        durationMs: 1,
        timedOut: false,
        cancelled: false,
        argv: ['codegraph', 'status', '--json'],
        layout: 'native',
      };
    },
  };
  const harness = routeHarness({ runner });
  const path = '/api/dsh-codegraph/status?path=' + encodeURIComponent(project);

  const first = await harness.get(path);
  assert.equal(first.status, 200);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.fileCount, 2);
  assert.equal(first.body.nodeCount, 8);
  assert.equal(first.body.edgeCount, 10);
  assert.equal(first.body.lastIndexed, '2026-11-26T02:09:47.745Z');
  assert.equal(first.body.dbSizeBytes, 159744);
  assert.equal(first.body.status.fileCount, 2);
  assert.equal(first.body.raw, undefined, 'JSON 解析成功时不应回填 raw');
  assert.equal(first.body.stale.builtWithVersion, '1.5.0');
  assert.equal(first.body.stale.versionDrift, true);

  // 构建版本与 status.version 一致时不再报漂移。
  payload = { ...payload, index: { builtWithVersion: '1.6.4', reindexRecommended: false } };
  const second = await harness.get(path);
  assert.equal(second.body.stale.versionDrift, false);
});
// @AI-End Fp8h9 20261126 Claude Code

// @AI-Begin Fu3m4 20261126 Claude Code
test('/query 只在 JSON 解析失败时回填 raw', async () => {
  const project = indexedProject('query-');
  let stdout = '[]';
  const runner = {
    lastFailure: null,
    cancel: () => 0,
    async run() {
      return {
        ok: true,
        exitCode: 0,
        signal: null,
        stdout,
        stderr: '',
        durationMs: 1,
        timedOut: false,
        cancelled: false,
        argv: ['codegraph', 'query', 'alpha', '-j'],
        layout: 'native',
      };
    },
  };
  const harness = routeHarness({ runner });
  const path = '/api/dsh-codegraph/query?path=' + encodeURIComponent(project) + '&q=alpha';

  const empty = await harness.get(path);
  assert.equal(empty.body.ok, true);
  assert.equal(empty.body.count, 0);
  assert.equal(empty.body.raw, undefined);

  stdout = 'not json';
  const broken = await harness.get(path);
  assert.equal(broken.body.ok, true);
  assert.equal(broken.body.count, 0);
  assert.equal(broken.body.raw, 'not json');
});
// @AI-End Fu3m4 20261126 Claude Code

test('compareVersions / normalizeVersion / isVersionSpec 基础语义', () => {
  assert.equal(compareVersions('1.6.7', '1.6.4'), 1);
  assert.equal(compareVersions('1.5.0', '1.6.7'), -1);
  assert.equal(compareVersions('v1.6.7', '1.6.7'), 0);
  assert.equal(compareVersions('1.6.7-beta.1', '1.6.7'), 0);
  assert.equal(compareVersions('1.6', '1.6.0'), 0);
  assert.equal(normalizeVersion('v1.6.7'), '1.6.7');
  assert.equal(normalizeVersion(' 1.6.7 '), '1.6.7');
  assert.equal(isVersionSpec('1.6.7'), true);
  assert.equal(isVersionSpec('v1.6.7-beta.1'), true);
  assert.equal(isVersionSpec('latest'), false);
  assert.equal(isVersionSpec('1.6.7; rm -rf /'), false);
});

test('fetchLatestCodegraphVersion 命中缓存、force 绕过缓存且失败不缓存', async () => {
  resetLatestVersionCache();
  let calls = 0;
  let requestedUrl = '';
  let requestedInit;
  const fetchImpl = async (url, init) => {
    calls += 1;
    requestedUrl = String(url);
    requestedInit = init;
    return { ok: true, status: 200, json: async () => ({ version: '1.6.7' }) };
  };
  const first = await fetchLatestCodegraphVersion({ fetchImpl });
  assert.equal(first.latest, '1.6.7');
  assert.equal(first.error, '');
  assert.equal(calls, 1);
  assert.equal(requestedUrl, 'https://registry.npmjs.org/@colbymchenry/codegraph/latest');
  assert.equal(requestedInit.headers.accept, 'application/json');

  // 缓存命中：换一个会抛错的 fetch 也不应再发请求。
  const cached = await fetchLatestCodegraphVersion({
    fetchImpl: async () => {
      throw new Error('should not be called');
    },
  });
  assert.equal(cached.latest, '1.6.7');
  assert.equal(cached.error, '');

  const forced = await fetchLatestCodegraphVersion({
    force: true,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ version: '1.6.8' }) }),
  });
  assert.equal(forced.latest, '1.6.8');

  resetLatestVersionCache();
  const failed = await fetchLatestCodegraphVersion({
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  });
  assert.equal(failed.latest, '');
  assert.match(failed.error, /HTTP 503/);

  const networkFailed = await fetchLatestCodegraphVersion({
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  assert.equal(networkFailed.latest, '');
  assert.match(networkFailed.error, /查询 npm 最新版本失败：offline/);
  resetLatestVersionCache();
});

test('installCodegraphCli 构造 npm 全局安装命令（POSIX / Windows / 缺失 npm）', async () => {
  const spawned = [];
  const posix = {
    async resolveExecutable(name) {
      assert.equal(name, 'npm');
      return '/usr/bin/npm';
    },
    spawn(options) {
      spawned.push(options);
      return valueHandle({ stdoutValue: 'added 1 package', stderrValue: '' });
    },
  };
  const posixResult = await installCodegraphCli({
    subprocess: posix,
    version: 'v1.6.7',
    platform: 'linux',
    timeoutMs: 1000,
  });
  assert.equal(posixResult.ok, true);
  assert.equal(posixResult.stdout, 'added 1 package');
  assert.deepEqual(spawned[0].argv, ['/usr/bin/npm', 'install', '-g', '@colbymchenry/codegraph@1.6.7']);
  assert.equal(spawned[0].stdio.stdin, 'ignore');

  let winSpawn;
  const windows = {
    async resolveExecutable() {
      return 'C:\\Program Files\\nodejs\\npm.cmd';
    },
    spawn(options) {
      winSpawn = options;
      return valueHandle({ stdoutValue: 'ok', stderrValue: '' });
    },
  };
  const winResult = await installCodegraphCli({
    subprocess: windows,
    version: '1.6.7',
    platform: 'win32',
    timeoutMs: 1000,
  });
  assert.equal(winResult.ok, true);
  assert.deepEqual(winSpawn.argv, [
    'cmd.exe',
    '/d',
    '/s',
    '/c',
    '"C:\\Program Files\\nodejs\\npm.cmd" install -g @colbymchenry/codegraph@1.6.7',
  ]);

  const latestResult = await installCodegraphCli({
    subprocess: {
      async resolveExecutable() {
        return '/usr/bin/npm';
      },
      spawn() {
        return valueHandle({ stdoutValue: 'ok', stderrValue: '' });
      },
    },
    platform: 'linux',
    timeoutMs: 1000,
  });
  assert.equal(latestResult.ok, true);

  const missingNpm = await installCodegraphCli({
    subprocess: {
      async resolveExecutable() {
        throw new Error('ENOENT');
      },
      spawn() {
        throw new Error('should not spawn');
      },
    },
    platform: 'linux',
  });
  assert.equal(missingNpm.ok, false);
  assert.match(missingNpm.error, /未找到 npm/);
});

test('POST /version 已安装时执行 codegraph upgrade <version> 并复探到新版本', async () => {
  let probes = 0;
  const harness = versionRouteHarness({
    cli: { available: true, version: '1.5.0', error: '', layout: 'node-entry', probedAt: Date.now() },
  });
  harness.state.reprobe = async () => {
    probes += 1;
    harness.state.cli = {
      ...harness.state.cli,
      available: true,
      version: probes >= 2 ? '1.6.7' : '1.5.0',
      probedAt: Date.now(),
    };
    return harness.state.cli;
  };

  const response = await harness.call('POST', '/api/dsh-codegraph/version', {
    action: 'update',
    version: '1.6.7',
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true, JSON.stringify(response.body));
  assert.equal(response.body.action, 'update');
  assert.equal(response.body.previousVersion, '1.5.0');
  assert.equal(response.body.version, '1.6.7');
  assert.equal(probes, 2);
  assert.equal(harness.state.calls.length, 1);
  assert.deepEqual(harness.state.calls[0].args, ['upgrade', '1.6.7']);
  assert.equal(harness.state.calls[0].timeoutMs, 1000);
});

test('POST /version 未安装时调用 npm 全局安装并复探为已安装', async () => {
  const spawned = [];
  let probes = 0;
  const harness = versionRouteHarness();
  const npmPath = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\npm.cmd' : '/usr/bin/npm';
  harness.state.subprocess = {
    async resolveExecutable(name) {
      assert.equal(name, 'npm');
      return npmPath;
    },
    spawn(options) {
      spawned.push(options);
      return valueHandle({ stdoutValue: 'added 1 package', stderrValue: '' });
    },
  };
  harness.state.reprobe = async () => {
    probes += 1;
    harness.state.cli = probes >= 2
      ? { available: true, version: '1.6.7', error: '', layout: 'node-entry', probedAt: Date.now() }
      : { available: false, version: '', error: 'not found', layout: '', probedAt: Date.now() };
    return harness.state.cli;
  };

  const response = await harness.call('POST', '/api/dsh-codegraph/version', {
    action: 'install',
    version: '1.6.7',
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true, JSON.stringify(response.body));
  assert.equal(response.body.action, 'install');
  assert.equal(response.body.previousVersion, '');
  assert.equal(response.body.version, '1.6.7');
  assert.equal(probes, 2);
  assert.equal(spawned.length, 1);
  assert.match(spawned[0].argv.join(' '), /install -g @colbymchenry\/codegraph@1\.6\.7/);
  if (process.platform === 'win32') assert.equal(spawned[0].argv[0], 'cmd.exe');
});

test('GET /version 拉取 npm 最新版、识别缺失 CLI，并容忍 registry 失败', async () => {
  resetLatestVersionCache();
  const originalFetch = globalThis.fetch;
  let fetchUrl = '';
  globalThis.fetch = async (url) => {
    fetchUrl = String(url);
    return { ok: true, status: 200, json: async () => ({ version: '1.6.7' }) };
  };
  try {
    const harness = versionRouteHarness({
      cli: { available: true, version: '1.5.0', error: '', layout: 'node-entry', probedAt: Date.now() },
    });
    harness.state.reprobe = async () => harness.state.cli;
    const response = await harness.call('GET', '/api/dsh-codegraph/version');
    assert.equal(response.status, 200);
    assert.equal(response.body.ok, true);
    assert.equal(response.body.installed, true);
    assert.equal(response.body.current, '1.5.0');
    assert.equal(response.body.latest, '1.6.7');
    assert.equal(response.body.hasUpdate, true);
    assert.equal(response.body.error, '');
    assert.equal(fetchUrl, 'https://registry.npmjs.org/@colbymchenry/codegraph/latest');

    harness.state.cli = { available: false, version: '', error: 'not found', layout: '', probedAt: Date.now() };
    const missing = await harness.call('GET', '/api/dsh-codegraph/version?force=1');
    assert.equal(missing.status, 200);
    assert.equal(missing.body.ok, true);
    assert.equal(missing.body.installed, false);
    assert.equal(missing.body.current, '');
    assert.equal(missing.body.hasUpdate, false);
    assert.equal(missing.body.latest, '1.6.7');

    resetLatestVersionCache();
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    harness.state.cli = { available: true, version: '1.5.0', error: '', layout: 'node-entry', probedAt: Date.now() };
    const degraded = await harness.call('GET', '/api/dsh-codegraph/version?force=1');
    assert.equal(degraded.status, 200);
    assert.equal(degraded.body.ok, true);
    assert.equal(degraded.body.installed, true);
    assert.equal(degraded.body.current, '1.5.0');
    assert.equal(degraded.body.latest, '');
    assert.match(degraded.body.error, /HTTP 503/);
  } finally {
    globalThis.fetch = originalFetch;
    resetLatestVersionCache();
  }
});

test('POST /version 参数校验、状态冲突与版本未变化保护', async () => {
  const installed = versionRouteHarness({
    cli: { available: true, version: '1.5.0', error: '', layout: 'native', probedAt: Date.now() },
  });
  installed.state.reprobe = async () => installed.state.cli;

  const badAction = await installed.call('POST', '/api/dsh-codegraph/version', { action: 'uninstall' });
  assert.equal(badAction.status, 400);
  assert.equal(badAction.body.ok, false);
  assert.match(badAction.body.error, /action/);

  const badVersion = await installed.call('POST', '/api/dsh-codegraph/version', {
    action: 'update',
    version: 'latest; rm -rf /',
  });
  assert.equal(badVersion.status, 400);
  assert.equal(badVersion.body.ok, false);
  assert.match(badVersion.body.error, /version/);

  const installInstalled = await installed.call('POST', '/api/dsh-codegraph/version', { action: 'install' });
  assert.equal(installInstalled.status, 409);
  assert.equal(installInstalled.body.ok, false);

  const missing = versionRouteHarness();
  missing.state.reprobe = async () => missing.state.cli;
  const updateMissing = await missing.call('POST', '/api/dsh-codegraph/version', { action: 'update' });
  assert.equal(updateMissing.status, 409);
  assert.equal(updateMissing.body.ok, false);

  // 升级命令返回 0 但复探版本仍是旧的：不能误报成功。
  installed.state.reprobe = async () => {
    installed.state.cli = { ...installed.state.cli, available: true, version: '1.5.0', probedAt: Date.now() };
    return installed.state.cli;
  };
  const stale = await installed.call('POST', '/api/dsh-codegraph/version', {
    action: 'update',
    version: '1.6.7',
  });
  assert.equal(stale.status, 200);
  assert.equal(stale.body.ok, false);
  assert.match(stale.body.error, /仍是旧版本/);
});

/** 造一个只挂载插件路由与最小 Host 状态的路由测试夹具。 */
function versionRouteHarness(overrides = {}) {
  const calls = [];
  const defaultRunner = {
    lastFailure: null,
    list: () => [],
    cancel: () => 0,
    async run(request) {
      calls.push(request);
      return {
        ok: true,
        exitCode: 0,
        signal: null,
        stdout: 'Upgrade complete.',
        stderr: '',
        durationMs: 1,
        timedOut: false,
        cancelled: false,
        argv: ['codegraph', ...request.args],
        layout: 'native',
      };
    },
  };
  const state = {
    closed: false,
    version: '0.1.0',
    startedAt: Date.now(),
    config: { enabled: true, cliTimeoutMs: 1000, indexTimeoutMs: 1000 },
    cli: { available: false, version: '', error: '', layout: '', probedAt: 0 },
    runner: defaultRunner,
    calls,
    settings: { get: () => ({ defaultPath: '', recentPaths: [] }) },
    mounts: {
      firstRoot: () => undefined,
      describe: () => ({ mounted: false, tools: [], agents: 0 }),
      snapshot: () => [],
      roots: () => [],
    },
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    subprocess: null,
    reprobe: null,
    ...overrides,
  };
  const byPath = new Map(createRoutes(state).map((route) => [route.path, route.handler]));

  async function call(method, pathWithQuery, payload) {
    const url = new URL(pathWithQuery, 'http://127.0.0.1:61155');
    const route = byPath.get(url.pathname);
    assert.equal(typeof route, 'function', '路由未注册：' + url.pathname);
    let captured;
    const res = {
      writableEnded: false,
      headersSent: false,
      writeHead(status) {
        captured = { status };
      },
      end(body) {
        if (body !== undefined) captured.body = JSON.parse(body);
        this.writableEnded = true;
        this.headersSent = true;
      },
    };
    let req;
    if (method === 'GET') {
      req = {
        method: 'GET',
        url: pathWithQuery,
        headers: { host: '127.0.0.1:61155' },
        socket: { remoteAddress: '127.0.0.1' },
        on() {},
      };
    } else {
      const listeners = new Map();
      const emit = (event, args) => {
        for (const handler of listeners.get(event) ?? []) handler(...args);
      };
      req = {
        method: 'POST',
        url: pathWithQuery,
        headers: { host: '127.0.0.1:61155', 'content-type': 'application/json' },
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
      queueMicrotask(() => {
        if (payload !== undefined) emit('data', [Buffer.from(JSON.stringify(payload), 'utf8')]);
        emit('end', []);
      });
    }
    await route(req, res);
    return captured;
  }

  return { state, call };
}

test('detectWindowsCodegraphBundle 识别 current 独立布局并排除其它情况', async () => {
  const root = join(sandbox, 'win-bundle', 'current');
  const shim = join(root, 'bin', 'codegraph.cmd');
  mkdirSync(join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'lib', 'dist', 'bin'), { recursive: true });
  writeFileSync(shim, '@echo off\r\n');
  writeFileSync(join(root, 'node.exe'), '');
  writeFileSync(join(root, 'lib', 'dist', 'bin', 'codegraph.js'), '');

  const byAbsolute = await detectWindowsCodegraphBundle({
    platform: 'win32',
    command: shim,
  });
  assert.ok(byAbsolute !== null);
  assert.equal(byAbsolute.root.toLowerCase(), root.toLowerCase());
  assert.equal(byAbsolute.shim.toLowerCase(), shim.toLowerCase());

  const lookedUp = [];
  const byPath = await detectWindowsCodegraphBundle({
    platform: 'win32',
    command: 'codegraph',
    subprocess: {
      async resolveExecutable(name) {
        lookedUp.push(name);
        return shim;
      },
    },
  });
  assert.ok(byPath !== null);
  assert.deepEqual(lookedUp, ['codegraph']);

  assert.equal(await detectWindowsCodegraphBundle({ platform: 'linux', command: shim }), null);
  assert.equal(
    await detectWindowsCodegraphBundle({ platform: 'win32', command: join(sandbox, 'npm', 'codegraph.cmd') }),
    null,
  );
  rmSync(join(root, 'node.exe'));
  assert.equal(await detectWindowsCodegraphBundle({ platform: 'win32', command: shim }), null);
});

test('buildWindowsBundleUpdateScript 使用目录原子换名、版本校验与回滚', () => {
  const script = buildWindowsBundleUpdateScript({
    bundleRoot: 'C:\\Users\\demo\\AppData\\Local\\codegraph\\current',
    version: 'v1.6.7',
    arch: 'x64',
  });
  assert.match(script, /releases\/download\/v1\.6\.7\/codegraph-win32-x64\.zip/);
  assert.match(script, /Rename-Item -LiteralPath \$dest -NewName \$backupName/);
  assert.match(script, /Move-Item -LiteralPath \$src -Destination \$dest/);
  assert.match(script, /ROLLED_BACK/);
  assert.match(script, /UPGRADE_OK/);
  assert.match(script, /Expand-Archive/);
  assert.match(script, /Invoke-WebRequest -UseBasicParsing/);
  assert.equal(script.includes('Copy-Item'), false, '不得再用会覆盖被锁文件的 Copy-Item');
  assert.ok(script.includes("$dest = 'C:\\Users\\demo\\AppData\\Local\\codegraph\\current'"));
  assert.ok(script.includes("$version = '1.6.7'"));
});

test('runWindowsBundleUpdate 通过 PowerShell EncodedCommand 执行并支持自定义下载地址', async () => {
  let spawned;
  const fake = {
    spawn(options) {
      spawned = options;
      return valueHandle({ stdoutValue: 'UPGRADE_OK 1.6.7\r\nBACKUP C:\\x\\current.old-1\r\n', stderrValue: '' });
    },
  };
  const result = await runWindowsBundleUpdate({
    subprocess: fake,
    bundleRoot: 'C:\\Users\\demo\\AppData\\Local\\codegraph\\current',
    version: '1.6.7',
    arch: 'arm64',
    url: 'https://example.invalid/codegraph.zip',
    timeoutMs: 1000,
  });
  assert.equal(result.ok, true);
  assert.equal(spawned.argv[0], 'powershell.exe');
  assert.ok(spawned.argv.includes('-NoProfile'));
  assert.ok(spawned.argv.includes('-EncodedCommand'));
  const encoded = spawned.argv[spawned.argv.indexOf('-EncodedCommand') + 1];
  const decoded = Buffer.from(encoded, 'base64').toString('utf16le');
  assert.ok(decoded.includes("$dest = 'C:\\Users\\demo\\AppData\\Local\\codegraph\\current'"));
  assert.ok(decoded.includes("$target = 'codegraph-win32-arm64'"));
  assert.ok(decoded.includes("$url = 'https://example.invalid/codegraph.zip'"));
  assert.equal(result.stdout.includes('UPGRADE_OK'), true);

  const invalid = await runWindowsBundleUpdate({
    subprocess: fake,
    bundleRoot: 'C:\\x\\current',
    version: 'latest; rm -rf /',
  });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /版本号不合法/);
});

test('POST /version Windows 独立包走原子目录换名而不是 codegraph upgrade', { skip: process.platform !== 'win32' }, async () => {
  const root = join(sandbox, 'route-bundle', 'current');
  mkdirSync(join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'lib', 'dist', 'bin'), { recursive: true });
  const shim = join(root, 'bin', 'codegraph.cmd');
  writeFileSync(shim, '@echo off\r\n');
  writeFileSync(join(root, 'node.exe'), '');
  writeFileSync(join(root, 'lib', 'dist', 'bin', 'codegraph.js'), '');

  const spawned = [];
  let probes = 0;
  const subprocess = {
    async resolveExecutable(name) {
      if (name === 'codegraph') return shim;
      throw new Error('unexpected resolve: ' + name);
    },
    spawn(options) {
      spawned.push(options);
      return valueHandle({ stdoutValue: 'UPGRADE_OK 1.6.7\r\nBACKUP C:\\temp\\current.old-1\r\n', stderrValue: '' });
    },
  };
  const harness = versionRouteHarness({
    cli: { available: true, version: '1.5.0', error: '', layout: 'node-entry', probedAt: Date.now() },
    config: { enabled: true, cliTimeoutMs: 1000, indexTimeoutMs: 1000, command: 'codegraph' },
    subprocess,
  });
  harness.state.reprobe = async () => {
    probes += 1;
    harness.state.cli = {
      ...harness.state.cli,
      available: true,
      version: probes >= 2 ? '1.6.7' : '1.5.0',
      probedAt: Date.now(),
    };
    return harness.state.cli;
  };

  const response = await harness.call('POST', '/api/dsh-codegraph/version', {
    action: 'update',
    version: '1.6.7',
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true, JSON.stringify(response.body));
  assert.equal(response.body.version, '1.6.7');
  assert.equal(harness.state.calls.length, 0, 'Windows 独立包不应调用 codegraph upgrade');
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].argv[0], 'powershell.exe');
  const encoded = spawned[0].argv[spawned[0].argv.indexOf('-EncodedCommand') + 1];
  const decoded = Buffer.from(encoded, 'base64').toString('utf16le');
  assert.ok(decoded.includes(root.replace(/'/g, "''")));
});
