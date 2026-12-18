// @AI-Begin Z1a1B 20261126 Claude Code
/**
 * lib/locate.js 的四种状态与 monorepo 归并。
 *
 * 全部在 `os.tmpdir()` 下造临时目录，并用 `boundary` 把向上遍历截在沙箱里：
 * 否则测试结果会依赖真实磁盘上层有没有 `.codegraph` / `.git`，在别人机器上必挂。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { indexPathOf, locateIndex } from '../lib/locate.js';
// @AI-End Z1a1B 20261126 Claude Code

// @AI-Begin Z2b2C 20261126 Claude Code
const sandbox = mkdtempSync(join(tmpdir(), 'dsh-cg-locate-'));
const fakeHome = join(sandbox, 'fake-home');
/** 所有探测都截断在沙箱根，并显式指定家目录，避免误判真实 HOME。 */
const options = { home: fakeHome, boundary: sandbox };

/** 在目录里造一个「真索引」：`.codegraph/` 下必须有 `*.db`。 */
function makeIndex(root) {
  mkdirSync(join(root, '.codegraph'), { recursive: true });
  writeFileSync(join(root, '.codegraph', 'codegraph.db'), '');
}

test.after(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

test('没有会话目录时返回 no-cwd', () => {
  assert.equal(locateIndex(undefined, options).state, 'no-cwd');
  assert.equal(locateIndex('', options).state, 'no-cwd');
  assert.equal(locateIndex(null, options).state, 'no-cwd');
});
// @AI-End Z2b2C 20261126 Claude Code

// @AI-Begin Z3c3D 20261126 Claude Code
test('目录自身有索引时返回 indexed 与项目根', () => {
  const project = join(sandbox, 'project-a');
  mkdirSync(project, { recursive: true });
  makeIndex(project);

  const location = locateIndex(project, options);
  assert.equal(location.state, 'indexed');
  assert.equal(location.projectRoot, project);
  assert.equal(location.stopReason, 'index');
  assert.equal(indexPathOf(location), join(project, '.codegraph'));
});

test('monorepo 子目录归并到索引所在的仓库根', () => {
  const repo = join(sandbox, 'monorepo');
  const deep = join(repo, 'packages', 'app', 'src');
  mkdirSync(deep, { recursive: true });
  makeIndex(repo);

  const location = locateIndex(deep, options);
  assert.equal(location.state, 'indexed');
  assert.equal(location.projectRoot, repo);
});
// @AI-End Z3c3D 20261126 Claude Code

// @AI-Begin Z4d4E 20261126 Claude Code
test('碰到 git 根仍没有索引时返回 missing / git-root', () => {
  const repo = join(sandbox, 'plain-repo');
  const nested = join(repo, 'src', 'deep');
  mkdirSync(nested, { recursive: true });
  mkdirSync(join(repo, '.git'));

  const location = locateIndex(nested, options);
  assert.equal(location.state, 'missing');
  assert.equal(location.stopReason, 'git-root');
  assert.equal(indexPathOf(location), undefined);
});

test('只有 daemon.pid 的 .codegraph 不算项目索引', () => {
  const dir = join(sandbox, 'empty-index');
  mkdirSync(join(dir, '.codegraph'), { recursive: true });
  writeFileSync(join(dir, '.codegraph', 'daemon.pid'), '1234');

  const location = locateIndex(dir, options);
  assert.equal(location.state, 'not-a-project');
  assert.equal(location.stopReason, 'empty-index');
  assert.equal(location.indexRoot, join(dir, '.codegraph'));
  assert.equal(indexPathOf(location), join(dir, '.codegraph'));
});
// @AI-End Z4d4E 20261126 Claude Code

// @AI-Begin Z5e5F 20261126 Claude Code
test('家目录里的索引不算项目（避免认领整个 HOME）', () => {
  mkdirSync(fakeHome, { recursive: true });
  makeIndex(fakeHome);

  const location = locateIndex(fakeHome, options);
  assert.equal(location.state, 'not-a-project');
  assert.equal(location.stopReason, 'home-directory');
});
// @AI-End Z5e5F 20261126 Claude Code

// @AI-Begin Z6f6G 20261126 Claude Code
test('.codegraph 同名普通文件按 index-unreadable 处理，不继续向上', () => {
  const dir = join(sandbox, 'file-index');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.codegraph'), 'not a directory');

  const location = locateIndex(dir, options);
  assert.equal(location.state, 'not-a-project');
  assert.equal(location.stopReason, 'index-unreadable');
});
// @AI-End Z6f6G 20261126 Claude Code

// @AI-Begin Z7g7H 20261126 Claude Code
test('走到文件系统根仍无索引时返回 missing / filesystem-root', () => {
  const dir = join(sandbox, 'no-repo');
  mkdirSync(dir, { recursive: true });

  const location = locateIndex(dir, options);
  assert.equal(location.state, 'missing');
  assert.equal(location.stopReason, 'filesystem-root');
});
// @AI-End Z7g7H 20261126 Claude Code
