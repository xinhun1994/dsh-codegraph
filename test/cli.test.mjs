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
import { createCliRunner, probeCli } from '../lib/cli.js';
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
