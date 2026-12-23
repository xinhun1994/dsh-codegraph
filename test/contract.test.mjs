// @AI-Begin X1u1Y 20261126 Claude Code
/**
 * 契约一致性：清单字段、patch、locale、21 条路由、插件导出、AI 标记配对。
 *
 * 这些断言不碰 ~/.dsh，也不启动子进程——它们只回答「交付物是否自洽」，
 * 属于任何环境都应该全绿的那一类。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ROUTE_SPECS, ROUTES_PREFIX } from '../lib/routes.js';
// @AI-End X1u1Y 20261126 Claude Code

// @AI-Begin X2v2Z 20261126 Claude Code
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (relative) => JSON.parse(readFileSync(join(root, relative), 'utf8'));
const readText = (relative) => readFileSync(join(root, relative), 'utf8');

const pkg = readJson('package.json');
// @AI-End X2v2Z 20261126 Claude Code

// @AI-Begin X3w3A 20261126 Claude Code
test('package.json：exports / files / dsh / peerDependencies 齐全', () => {
  assert.equal(pkg.name, 'dsh-codegraph');
  assert.equal(pkg.version, '0.1.0');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.main, 'index.js');

  assert.equal(pkg.exports['.'], './index.js');
  assert.equal(pkg.exports['./client'], './client.js');
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json');
  assert.equal(pkg.exports['./icon'], './icon.svg');
  assert.equal(pkg.exports['./package.json'], './package.json');

  // client.js 由并行开发的 B 半提供，本测试只断言映射存在，不断言文件存在。
  for (const file of ['index.js', 'cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'icon.svg', 'README.md', 'NOTICE']) {
    assert.ok(existsSync(join(root, file)), '缺少文件：' + file);
  }
  assert.ok(existsSync(join(root, 'lib')), '缺少 lib 目录');

  for (const entry of ['index.js', 'client.js', 'lib', 'cordis.patch.yml', 'locale/*.json', 'icon.svg', 'README.md', 'NOTICE']) {
    assert.ok(pkg.files.includes(entry), 'files 缺少：' + entry);
  }

  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pkg.dsh.client.immediately, true);
  assert.equal(pkg.peerDependencies['@deepseek-ai/schemastery'], '~3.18.5');
  // 唯一依赖写进 peerDependencies，不能出现普通 dependencies。
  assert.equal(pkg.dependencies, undefined);
});
// @AI-End X3w3A 20261126 Claude Code

// @AI-Begin X4x4B 20261126 Claude Code
test('cordis.patch.yml：行 id 与包名一致', () => {
  const patch = readText('cordis.patch.yml');
  assert.match(patch, /id:\s*codegraph\b/);
  assert.match(patch, new RegExp(`name:\\s*'${pkg.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`));
  assert.match(patch, /enabled:\s*true/);
  assert.match(patch, /serverName:\s*codegraph/);
  assert.match(patch, /command:\s*codegraph/);
});

test('locale：meta.title 与 meta.description 非空，且不写 detail', () => {
  for (const locale of ['en', 'zh']) {
    const data = readJson(`locale/${locale}.json`);
    assert.equal(typeof data.meta?.title, 'string', locale + ' 缺少 meta.title');
    assert.ok(data.meta.title.trim() !== '', locale + ' 的 meta.title 为空');
    assert.equal(typeof data.meta?.description, 'string', locale + ' 缺少 meta.description');
    assert.ok(data.meta.description.trim() !== '', locale + ' 的 meta.description 为空');
    assert.equal(data.meta.detail, undefined, locale + ' 不应声明 meta.detail（本版没有详情文档）');
  }
});
// @AI-End X4x4B 20261126 Claude Code

// @AI-Begin X5y5C 20261126 Claude Code
// @AI-Begin Ga1bC 20261126 Claude Code
// @AI-Begin mVVDR 20261215 Claude Code
test('21 条路由与契约 §3.7 完全一致', () => {
// @AI-End mVVDR 20261215 Claude Code
// @AI-End Ga1bC 20261126 Claude Code
  assert.equal(ROUTES_PREFIX, '/api/dsh-codegraph');
  // @AI-Begin Ga2dE 20261126 Claude Code
  // @AI-Begin ZEZd5 20261215 Claude Code
  assert.equal(ROUTE_SPECS.length, 21);
  // @AI-End ZEZd5 20261215 Claude Code
  // @AI-End Ga2dE 20261126 Claude Code

  const expected = [
    'GET /health',
    'GET /status',
    'GET /query',
    'GET /callers',
    'GET /callees',
    'GET /impact',
    'GET /node',
    'POST /sync',
    'POST /index',
    'POST /init',
    'GET /projects',
    'GET /agents',
    // @AI-Begin ZbzLj 20261215 Claude Code
    'POST /agents',
    // @AI-End ZbzLj 20261215 Claude Code
    'GET /settings',
    'POST /settings',
    'POST /reprobe',
    'POST /cancel',
    'GET /version',
    'POST /version',
    'GET /diagnose',
    // @AI-Begin Ga3fG 20261126 Claude Code
    'GET /graph',
    // @AI-End Ga3fG 20261126 Claude Code
  ];
  const actual = ROUTE_SPECS.map((spec) => `${spec.methods.join('|')} ${spec.path.replace(ROUTES_PREFIX, '')}`);
  assert.deepEqual(actual, expected);

  for (const spec of ROUTE_SPECS) {
    assert.ok(spec.path.startsWith(ROUTES_PREFIX), '路由前缀不对：' + spec.path);
    assert.ok(Array.isArray(spec.methods) && spec.methods.length > 0, '缺少 methods：' + spec.name);
  }
});
// @AI-End X5y5C 20261126 Claude Code

// @AI-Begin X6z6D 20261126 Claude Code
test('index.js 导出 apply / inject / Config', async () => {
  const plugin = await import('../index.js');
  assert.equal(typeof plugin.apply, 'function');
  assert.ok(Array.isArray(plugin.inject));
  assert.ok(plugin.inject.includes('tools'));
  assert.ok(plugin.inject.includes('webServer'));
  assert.ok(plugin.inject.includes('subprocess'));
  // @AI-Begin P2a6D 20261126 Claude Code
  // agents 必须走 ctx.inject 可选注入：写进 inject 会让没有该服务的 profile
  // （headless / minimal）根本加载不了插件，连索引状态都查不到。
  assert.equal(plugin.inject.includes('agents'), false, 'agents 不能进 inject 硬依赖');
  // @AI-End P2a6D 20261126 Claude Code
  assert.ok(plugin.Config !== undefined && plugin.Config !== null);
});

test('Host 代码不 import node:child_process（必须统一走 ctx.subprocess）', () => {
  const files = ['index.js', ...readdirSync(join(root, 'lib')).filter((name) => name.endsWith('.js')).map((name) => `lib/${name}`)];
  // 只匹配真正的引入语句：注释里解释「为什么不用它」是正常的，不该被判违规。
  const forbidden = /(?:from\s*['"]node:child_process['"])|(?:require\(\s*['"](?:node:)?child_process['"]\s*\))/;
  for (const file of files) {
    assert.equal(forbidden.test(readText(file)), false, file + ' 引用了 child_process');
  }
});
// @AI-End X6z6D 20261126 Claude Code

// @AI-Begin X7a7E 20261126 Claude Code
const MARKER_RE = /@AI-(Begin|End)\s+([A-Za-z0-9]{5})\s+(\d{8})\s+Claude Code/g;

test('所有新增代码块都有成对 AI 标记', () => {
  const files = [
    'index.js',
    ...readdirSync(join(root, 'lib')).filter((name) => name.endsWith('.js')).map((name) => `lib/${name}`),
    ...readdirSync(join(root, 'test')).filter((name) => name.endsWith('.test.mjs')).map((name) => `test/${name}`),
    'cordis.patch.yml',
    'icon.svg',
  ];

  const seen = new Map();
  for (const file of files) {
    const text = readText(file);
    const stack = [];
    const ids = [];
    let match;
    MARKER_RE.lastIndex = 0;
    while ((match = MARKER_RE.exec(text)) !== null) {
      const [, kind, id, date] = match;
      // @AI-Begin jEqwq 20261215 Claude Code
      assert.match(date, /^\d{8}$/, file + ' 的标记日期不是 8 位数字：' + id);
      // @AI-End jEqwq 20261215 Claude Code
      assert.ok(stack.length > 0 || kind === 'Begin', file + ' 出现没有 Begin 的 End：' + id);
      if (kind === 'Begin') {
        stack.push(id);
        ids.push(id);
      } else {
        const open = stack.pop();
        assert.equal(open, id, file + ' 的 Begin/End ID 不一致：' + String(open) + ' vs ' + id);
      }
      const count = seen.get(id) ?? 0;
      seen.set(id, count + 1);
    }
    assert.equal(stack.length, 0, file + ' 有未闭合的标记：' + stack.join(','));
    assert.ok(ids.length > 0, file + ' 没有任何 AI 标记');
  }

  for (const [id, count] of seen) {
    assert.equal(count, 2, '标记 ID ' + id + ' 出现了 ' + count + ' 次（应为 1 对）');
  }
});
// @AI-End X7a7E 20261126 Claude Code
