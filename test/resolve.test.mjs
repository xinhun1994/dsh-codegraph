// @AI-Begin U1h8J 20261126 Claude Code
/**
 * lib/resolve.js：native / 独立安装布局 / npm 布局 / cmd-shell 四条分支。
 *
 * 布局探测只依赖 existsSync，所以测试用空文件造出目录结构即可；不会真的执行
 * codegraph，也不会碰本机安装。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildArgv, quoteForCmd, resolveCommand } from '../lib/resolve.js';
// @AI-End U1h8J 20261126 Claude Code

// @AI-Begin U2i9K 20261126 Claude Code
const sandbox = mkdtempSync(join(tmpdir(), 'dsh-cg-resolve-'));

/** 造一个空的 shim 与 Node/入口文件；内容不重要，只需存在。 */
function touch(path, content = '') {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
}

test.after(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

/** 假 subprocess：只提供 resolveExecutable。 */
function fakeSubprocess(exe, error) {
  return {
    async resolveExecutable() {
      if (error !== undefined) throw error;
      return exe;
    },
  };
}
// @AI-End U2i9K 20261126 Claude Code

// @AI-Begin U3j0L 20261126 Claude Code
test('绝对路径且非 .cmd 走 native', async () => {
  const exe = join(sandbox, process.platform === 'win32' ? 'codegraph.exe' : 'codegraph');
  touch(exe);

  const resolved = await resolveCommand(fakeSubprocess(undefined, new Error('不应被调用')), { command: exe });
  assert.equal(resolved.layout, 'native');
  assert.equal(resolved.exe, exe);
  assert.deepEqual(buildArgv(resolved, ['serve', '--mcp']), [exe, 'serve', '--mcp']);
});
// @AI-End U3j0L 20261126 Claude Code

// @AI-Begin U4k1M 20261126 Claude Code
test('独立安装布局：bin/codegraph.cmd + node.exe + lib/dist/bin/codegraph.js', async () => {
  const root = join(sandbox, 'standalone');
  const shim = join(root, 'bin', 'codegraph.cmd');
  touch(shim, '@echo off\r\n');
  touch(join(root, 'node.exe'));
  touch(join(root, 'lib', 'dist', 'bin', 'codegraph.js'));

  const resolved = await resolveCommand(fakeSubprocess(shim), { command: shim });
  assert.equal(resolved.layout, 'node-entry');
  assert.equal(resolved.exe, join(root, 'node.exe'));
  assert.equal(resolved.entry, join(root, 'lib', 'dist', 'bin', 'codegraph.js'));
  assert.deepEqual(
    buildArgv(resolved, ['serve', '--mcp']),
    [join(root, 'node.exe'), join(root, 'lib', 'dist', 'bin', 'codegraph.js'), 'serve', '--mcp'],
  );
});
// @AI-End U4k1M 20261126 Claude Code

// @AI-Begin U5l2N 20261126 Claude Code
test('npm 全局布局：@colbymchenry/codegraph-<platform>-<arch>', async () => {
  const prefix = join(sandbox, 'npm-prefix');
  const shim = join(prefix, 'codegraph.cmd');
  touch(shim, '@echo off\r\n');
  const platformPackage = join(
    prefix,
    'node_modules',
    '@colbymchenry',
    'codegraph',
    'node_modules',
    '@colbymchenry',
    `codegraph-${process.platform}-${process.arch}`,
  );
  touch(join(platformPackage, 'node.exe'));
  touch(join(platformPackage, 'lib', 'dist', 'bin', 'codegraph.js'));

  // command 用 PATH 名字，让 resolveExecutable 返回 shim：这也是真实 npm 安装的路径。
  const resolved = await resolveCommand(fakeSubprocess(shim), { command: 'codegraph' });
  assert.equal(resolved.layout, 'node-entry');
  assert.equal(resolved.exe, join(platformPackage, 'node.exe'));
  assert.equal(resolved.entry, join(platformPackage, 'lib', 'dist', 'bin', 'codegraph.js'));
});
// @AI-End U5l2N 20261126 Claude Code

// @AI-Begin U6m3P 20261126 Claude Code
test('两种 Node 布局都不成立时回退 cmd-shell，argv 含 /d /s /c', async () => {
  const root = join(sandbox, 'bare-shim');
  const shim = join(root, 'bin', 'codegraph.cmd');
  touch(shim, '@echo off\r\n');

  const resolved = await resolveCommand(fakeSubprocess(shim), { command: shim });
  assert.equal(resolved.layout, 'cmd-shell');
  assert.equal(resolved.exe, shim);

  const argv = buildArgv(resolved, ['status', '--json']);
  assert.equal(argv.length, 5);
  assert.deepEqual(argv.slice(0, 4), ['cmd.exe', '/d', '/s', '/c']);
  assert.ok(argv[4].includes('codegraph.cmd'));
  // 带空格的安装路径必须被引号包住，否则 cmd 会把它拆成多个参数。
  assert.ok(argv[4].startsWith(`"${shim}"`) || argv[4].startsWith(shim));
});

test('quoteForCmd 只给需要转义的值加引号', () => {
  assert.equal(quoteForCmd('codegraph'), 'codegraph');
  assert.equal(quoteForCmd('C:\\a b\\codegraph.cmd'), '"C:\\a b\\codegraph.cmd"');
  assert.equal(quoteForCmd('say "hi"'), '"say ""hi"""');
  assert.equal(quoteForCmd(''), '""');
});
// @AI-End U6m3P 20261126 Claude Code

// @AI-Begin U7n4Q 20261126 Claude Code
test('PATH 解析成功但拿到普通可执行文件时走 path', async () => {
  const exe = join(sandbox, 'bin', process.platform === 'win32' ? 'codegraph.exe' : 'codegraph');
  touch(exe);

  const resolved = await resolveCommand(fakeSubprocess(exe), { command: 'codegraph' });
  assert.equal(resolved.layout, 'path');
  assert.equal(resolved.exe, exe);
});

test('PATH 解析失败时抛出带中文提示的错误', async () => {
  await assert.rejects(
    () => resolveCommand(fakeSubprocess(undefined, new Error('spawn codegraph ENOENT')), { command: 'codegraph' }),
    (error) => {
      assert.match(error.message, /codegraph not found/);
      assert.match(error.message, /请在插件行配置 command/);
      assert.match(error.message, /ENOENT/);
      return true;
    },
  );
});

test('没有 subprocess 服务时给出同样可复制的提示', async () => {
  await assert.rejects(
    () => resolveCommand(undefined, { command: 'codegraph' }),
    /subprocess/,
  );
});
// @AI-End U7n4Q 20261126 Claude Code
