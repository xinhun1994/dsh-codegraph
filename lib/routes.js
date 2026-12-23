// @AI-Begin H1v4H 20261126 Claude Code
/**
 * `/api/dsh-codegraph/*` 路由族（契约 §3.7）。
 *
 * 围栏、方法校验、JSON 读取与异常兜底全部照 dsh-kb-mcp 的 `guardRoute` 写法：
 * 本机回环 + 同源 + JSON + no-store。所有处理器只返回 `{ status, body }`，
 * 写响应统一在 guardRoute 里做，避免某个分支忘了设 Content-Type。
 *
 * 统一响应体：成功 `{ ok: true, ... }`；失败 `{ ok: false, error, hint? }`。
 * 需要 CLI 的路由在 CLI 不可用或执行失败时返回 **200 + ok:false**（不是 5xx）：
 * 面板按 ok:false 渲染错误条，5xx 会被误读成「插件坏了」。
 */
import { statSync } from 'node:fs';
// @AI-Begin tR4q2 20261216 Claude Code
import { homedir } from 'node:os';
// @AI-End tR4q2 20261216 Claude Code
import { resolve } from 'node:path';
import { indexPathOf, locateIndex } from './locate.js';
// @AI-Begin uS7w5 20261216 Claude Code
import { agentToolMountArgs, agentToolUnmountArgs, isKnownAgentTool } from './agent-tools.js';
// @AI-End uS7w5 20261216 Claude Code
// @AI-Begin Gq1bC 20261126 Claude Code
import { buildGraph, inspectIndex } from './graph.js';
// @AI-End Gq1bC 20261126 Claude Code
import {
  compareVersions,
  detectWindowsCodegraphBundle,
  fetchLatestCodegraphVersion,
  installCodegraphCli,
  isVersionSpec,
  normalizeVersion,
  runWindowsBundleUpdate,
} from './cli.js';
// @AI-End H1v4H 20261126 Claude Code

// @AI-Begin H2x6K 20261126 Claude Code
/** 路由前缀（B 半全部依赖它）。 */
export const ROUTES_PREFIX = '/api/dsh-codegraph';

/** 请求体上限 64KB。 */
const MAX_BODY_BYTES = 64 * 1024;
/** `limit` 上限；再大的结果面板也渲染不动。 */
const MAX_LIMIT = 10000;
/** `depth` 上限；与 codegraph CLI 自己的钳制一致。 */
const MAX_DEPTH = 10;

/**
 * 21 条路由的静态清单。
 *
 * 单独导出而不是从 `createRoutes` 里反推：contract 测试可以在不构造 Host 状态
 * 的情况下逐条核对路径与方法，B 半也能把它当唯一事实来源。
 */
export const ROUTE_SPECS = Object.freeze([
  { name: 'health', methods: ['GET'], path: ROUTES_PREFIX + '/health' },
  { name: 'status', methods: ['GET'], path: ROUTES_PREFIX + '/status' },
  { name: 'query', methods: ['GET'], path: ROUTES_PREFIX + '/query' },
  { name: 'callers', methods: ['GET'], path: ROUTES_PREFIX + '/callers' },
  { name: 'callees', methods: ['GET'], path: ROUTES_PREFIX + '/callees' },
  { name: 'impact', methods: ['GET'], path: ROUTES_PREFIX + '/impact' },
  { name: 'node', methods: ['GET'], path: ROUTES_PREFIX + '/node' },
  { name: 'sync', methods: ['POST'], path: ROUTES_PREFIX + '/sync' },
  { name: 'index', methods: ['POST'], path: ROUTES_PREFIX + '/index' },
  { name: 'init', methods: ['POST'], path: ROUTES_PREFIX + '/init' },
  { name: 'projects', methods: ['GET'], path: ROUTES_PREFIX + '/projects' },
  { name: 'agents', methods: ['GET'], path: ROUTES_PREFIX + '/agents' },
  // @AI-Begin 34PX8 20261215 Claude Code
  { name: 'agents-mount', methods: ['POST'], path: ROUTES_PREFIX + '/agents' },
  // @AI-End 34PX8 20261215 Claude Code
  { name: 'settings', methods: ['GET'], path: ROUTES_PREFIX + '/settings' },
  { name: 'settings-save', methods: ['POST'], path: ROUTES_PREFIX + '/settings' },
  { name: 'reprobe', methods: ['POST'], path: ROUTES_PREFIX + '/reprobe' },
  { name: 'cancel', methods: ['POST'], path: ROUTES_PREFIX + '/cancel' },
  { name: 'version', methods: ['GET'], path: ROUTES_PREFIX + '/version' },
  { name: 'version-action', methods: ['POST'], path: ROUTES_PREFIX + '/version' },
  { name: 'diagnose', methods: ['GET'], path: ROUTES_PREFIX + '/diagnose' },
  // @AI-Begin Gq3fG 20261126 Claude Code
  { name: 'graph', methods: ['GET'], path: ROUTES_PREFIX + '/graph' },
  // @AI-End Gq3fG 20261126 Claude Code
]);

/** 需要读 JSON 请求体的路由。POST /reprobe 没有 body，因此不在其中。 */
// @AI-Begin nn8ZH 20261215 Claude Code
const BODY_ROUTES = new Set(['sync', 'index', 'init', 'settings-save', 'cancel', 'agents-mount', 'version-action']);
// @AI-End nn8ZH 20261215 Claude Code
// @AI-End H2x6K 20261126 Claude Code

/** 同一插件实例同时只允许一个 CodeGraph 安装/更新任务在跑。 */
const CLI_UPGRADE_IN_FLIGHT = new WeakSet();

// @AI-Begin H3y7L 20261126 Claude Code
/** 判断普通对象（排除 null 与数组）。 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 统一取错误消息。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error ?? '');
}

/** 取字符串参数并 trim。 */
function textOf(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Windows 路径比较口径（大小写不敏感）。 */
function pathKey(path) {
  const absolute = resolve(path);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

/** 成功响应。 */
function ok(body) {
  return { status: 200, body: { ok: true, ...body } };
}

/** 失败响应。 */
function fail(status, error, hint) {
  return { status, body: { ok: false, error, ...(typeof hint === 'string' && hint !== '' ? { hint } : {}) } };
}

/** 取数字（非数字回落 null）。 */
function numberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
// @AI-End H3y7L 20261126 Claude Code

// @AI-Begin H4z8M 20261126 Claude Code
/**
 * 解析正整数参数（limit / offset）。
 *
 * 非法值一律 400 而不是「忽略后用默认值」：面板传错时静默用默认会让用户以为
 * 过滤生效了。offset 允许 0。
 *
 * @param {string | null | undefined} raw 原始值
 * @param {{ min?: number, max?: number, label: string }} options
 * @returns {{ value?: number, error?: object }} 解析结果
 */
function parseInteger(raw, { min = 1, max = MAX_LIMIT, label }) {
  const text = textOf(raw);
  if (text === '') return {};
  if (!/^\d+$/.test(text)) return { error: fail(400, label + ' 必须是正整数') };
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return { error: fail(400, label + ' 必须在 ' + min + '–' + max + ' 之间') };
  }
  return { value };
}

/**
 * 解析 `path`：显式值 → settings.defaultPath → 第一个已挂载项目根。
 *
 * 显式路径必须是已存在的目录；索引状态与项目根一律交给 `locateIndex()` 判定，
 * 不用「有没有 .codegraph 目录」这种近似判断。
 *
 * @param {object} state Host 状态
 * @param {unknown} rawPath 请求里给的 path
 * @returns {object} 成功 `{ ok:true, path, location, projectRoot?, indexPath? }`；失败 `{ status, body }`
 */
function resolveTarget(state, rawPath) {
  const explicit = textOf(rawPath);
  const settings = state.settings.get();
  const candidate = explicit !== ''
    ? explicit
    : (settings.defaultPath !== '' ? settings.defaultPath : (state.mounts.firstRoot() ?? ''));

  if (candidate === '') {
    return fail(400, '没有可用项目路径', '请在面板里选择或输入一个已索引的项目目录');
  }

  const absolute = resolve(candidate);
  let stat;
  try {
    stat = statSync(absolute);
  } catch {
    return fail(400, '路径不存在或不可读：' + absolute);
  }
  if (stat.isDirectory() !== true) return fail(400, '路径不是目录：' + absolute);

  const location = locateIndex(absolute);
  return {
    ok: true,
    path: absolute,
    location,
    projectRoot: location.state === 'indexed' ? location.projectRoot : undefined,
    indexPath: indexPathOf(location),
  };
}

/** 生效路径：默认项目（存在时）→ 第一个已挂载项目根。 */
function effectivePath(state) {
  const settings = state.settings.get();
  if (settings.defaultPath !== '') {
    try {
      if (statSync(settings.defaultPath).isDirectory()) return resolve(settings.defaultPath);
    } catch {
      // 默认路径被删了：继续回落，面板会看到 effectivePath 已切换。
    }
  }
  return state.mounts.firstRoot() ?? '';
}

/** CLI 探测快照（统一字段，缺失给空值）。 */
function cliSnapshot(state) {
  const cli = isPlainObject(state.cli) ? state.cli : {};
  return {
    available: cli.available ?? null,
    version: typeof cli.version === 'string' ? cli.version : '',
    error: typeof cli.error === 'string' ? cli.error : '',
    layout: typeof cli.layout === 'string' ? cli.layout : '',
    probedAt: numberOrNull(cli.probedAt) ?? 0,
  };
}
// @AI-End H4z8M 20261126 Claude Code

// @AI-Begin Gq4hH 20261126 Claude Code
/**
 * 解析逗号分隔的类型白名单（kinds / edgeKinds）。
 *
 * 空串表示「用默认规则」而不是「空集合」：面板不传过滤条件时应该看全图，
 * 传 `kinds=` 却得到空图会让人误以为项目里没有符号。
 *
 * @param {string | null | undefined} raw 原始值
 * @param {string} label 参数名（错误消息里指出来是哪一项）
 * @returns {{ value?: string[], error?: object }} 解析结果
 */
function parseNameList(raw, label) {
  const text = textOf(raw);
  if (text === '') return { value: [] };
  const names = [...new Set(text.split(',').map((part) => part.trim()).filter((part) => part !== ''))];
  const invalid = names.filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) !== true);
  if (invalid.length > 0) {
    return { error: fail(400, label + ' 含有非法类型：' + invalid.join(', ')) };
  }
  return { value: names };
}

/**
 * 解析 1 / true 形式的布尔参数。
 * 只认这四种写法：面板与脚本都好传，其他值明确报错，避免 `includeContains=yes`
 * 被静默当成 false 后用户以为过滤没生效。
 *
 * @param {string | null | undefined} raw 原始值
 * @param {string} label 参数名
 * @returns {{ value?: boolean, error?: object }} 解析结果
 */
function parseBooleanFlag(raw, label) {
  const text = textOf(raw).toLowerCase();
  if (text === '' || text === '0' || text === 'false') return { value: false };
  if (text === '1' || text === 'true') return { value: true };
  return { error: fail(400, label + ' 只能是 1 / true（关闭可省略或传 0 / false）') };
}
// @AI-End Gq4hH 20261126 Claude Code

// @AI-Begin H5a9N 20261126 Claude Code
/**
 * CLI 不可用时的统一响应（200 + ok:false，见文件头说明）。
 * @param {object} state Host 状态
 * @returns {object | undefined} 不可用时返回响应，可用时 undefined
 */
function cliBlocked(state) {
  const cli = cliSnapshot(state);
  if (cli.available === true && typeof state.runner?.run === 'function') return undefined;
  const hint = cli.error !== ''
    ? cli.error
    : cli.available === null
      ? 'CLI 探测尚未完成，请稍后重试或点击「重新探测」'
      : '请安装 codegraph，或把插件行的 command 配成绝对路径';
  return { status: 200, body: { ok: false, error: 'codegraph CLI 不可用', hint } };
}

/** CLI 执行失败时的统一响应：detail 给 stderr 尾部，面板能直接展示。 */
function cliFailed(result, label) {
  const detail = String(result?.stderr ?? '').trim()
    || String(result?.error ?? '').trim()
    || String(result?.stdout ?? '').trim();
  const hint = detail === '' ? ('退出码 ' + String(result?.exitCode ?? 'unknown')) : detail.slice(0, 2000);
  return { status: 200, body: { ok: false, error: 'codegraph ' + label + ' 执行失败', hint } };
}

/**
 * 跑一次 CLI；CLI 不可用或执行失败时返回统一响应。
 * @returns {Promise<{ result?: object, failure?: object }>}
 */
async function runCli(state, { path, args, timeoutMs }) {
  const blocked = cliBlocked(state);
  if (blocked !== undefined) return { failure: blocked };
  if (state.runner === null || typeof state.runner?.run !== 'function') {
    return { failure: fail(200, 'codegraph CLI 不可用', '当前宿主没有 subprocess 服务') };
  }
  const result = await state.runner.run({ path, args, timeoutMs });
  if (result.ok !== true) return { result, failure: cliFailed(result, args[0] ?? 'cli') };
  return { result };
}

/** 解析 CLI 的 JSON 输出；坏 JSON 回落空值而不是抛错。 */
function parseJson(text) {
  try {
    // @AI-Begin Fs1k2 20261126 Claude Code
    // 字面量 null 是合法 JSON 但不含任何可投影字段：按「解析失败」处理，
    // 让调用方回填原文，与 /status 的 isPlainObject 判定保持一致。
    const parsed = JSON.parse(String(text ?? ''));
    return parsed === null ? undefined : parsed;
    // @AI-End Fs1k2 20261126 Claude Code
  } catch {
    return undefined;
  }
}
// @AI-End H5a9N 20261126 Claude Code

// @AI-Begin H6b0P 20261126 Claude Code
/**
 * 把 `status --json` 的字段拆成面板要的过期信号。
 *
 * `versionDrift` 的口径：索引是用哪个版本建的（`index.builtWithVersion`）与
 * `status.version` 不一致，或 CLI 明确建议重建，就提示重建。只看
 * `reindexRecommended` 会漏掉「小版本升级后提取器变了但 CLI 没标 recommended」
 * 的情况；两端版本有缺失时不做比较，避免未初始化项目误报。
 */
function staleOf(status, cli) {
  const index = isPlainObject(status?.index) ? status.index : {};
  const builtWithVersion = typeof index.builtWithVersion === 'string' ? index.builtWithVersion : null;
  // @AI-Begin Fg9y0 20261126 Claude Code
  // 漂移只和 CLI status 自己报的当前版本比；status 缺 version 时宁可不说漂移，
  // 也不要拿探测到的 cli.version 来凑（两者可能来自不同安装布局）。
  const statusVersion = typeof status?.version === 'string' && status.version !== '' ? status.version : null;
  // @AI-End Fg9y0 20261126 Claude Code
  // @AI-Begin F3e4F 20261126 Claude Code
  const reindexRecommended = index.reindexRecommended === true;
  return {
    reindexRecommended,
    builtWithVersion,
    worktreeMismatch: status?.worktreeMismatch ?? null,
    // 口径：CLI 明确建议重建，或索引构建版本与当前 status.version 不同。
    // builtWithVersion / statusVersion 缺失时（未初始化 / CLI 结果未落地）
    // 不据此报漂移，避免 /status 误报。
    versionDrift: reindexRecommended
      || (builtWithVersion !== null && statusVersion !== null && builtWithVersion !== statusVersion),
  };
  // @AI-End F3e4F 20261126 Claude Code
}
// @AI-End H6b0P 20261126 Claude Code

// @AI-Begin H7c1Q 20261126 Claude Code
/** 1. GET /health */
async function handleHealth(state) {
  return ok({
    version: state.version,
    enabled: state.config.enabled === true,
    mounts: state.mounts.roots().length,
    cliAvailable: cliSnapshot(state).available,
    uptimeMs: Date.now() - state.startedAt,
  });
}

/** 2. GET /status */
async function handleStatus(state, { url }) {
  const target = resolveTarget(state, url.searchParams.get('path'));
  if (target.ok !== true) return target;

  const cli = cliSnapshot(state);
  const body = {
    path: target.path,
    ...(target.projectRoot === undefined ? {} : { projectRoot: target.projectRoot }),
    indexState: target.location.state,
    ...(target.indexPath === undefined ? {} : { indexPath: target.indexPath }),
    stale: staleOf(undefined, cli),
    cli,
    mount: state.mounts.describe(target.projectRoot ?? ''),
  };

  // indexState 由文件系统判定，CLI 不可用时这部分依然有效（契约 §3.7 补充）。
  if (cli.available === true && typeof state.runner?.run === 'function') {
    const runPath = target.projectRoot ?? target.path;
    const result = await state.runner.run({
      path: runPath,
      args: ['status', '--json'],
      timeoutMs: state.config.cliTimeoutMs,
    });
    if (result.ok === true) {
      const parsed = parseJson(result.stdout);
      if (isPlainObject(parsed)) {
        body.status = parsed;
        body.stale = staleOf(parsed, cli);
        // @AI-Begin F4g5H 20261126 Claude Code
        // 顶层透传面板与外部调用方都要的五个字段；完整 CLI JSON 仍在 body.status。
        // JSON 解析成功时不写 raw，避免把整段原文（此前是 "[object Object]"）
        // 重复塞进响应。
        for (const key of ['fileCount', 'nodeCount', 'edgeCount', 'lastIndexed', 'dbSizeBytes']) {
          const value = parsed[key];
          if (key === 'lastIndexed'
            ? typeof value === 'string'
            : numberOrNull(value) !== null) {
            body[key] = value;
          }
        }
        // @AI-End F4g5H 20261126 Claude Code
      } else {
        // CLI 原样输出不是 JSON：不是致命错误，把原文交给面板展示。
        body.raw = String(result.stdout ?? '').trimEnd();
      }
    } else {
      const raw = String(result.stderr ?? '').trim() || String(result.stdout ?? '').trim();
      if (raw !== '') body.raw = raw;
    }
  }

  return ok(body);
}

/** 3. GET /query */
async function handleQuery(state, { url }) {
  const query = textOf(url.searchParams.get('q'));
  if (query === '') return fail(400, '缺少 q 参数（搜索关键词不能为空）');
  const limit = parseInteger(url.searchParams.get('limit'), { label: 'limit' });
  if (limit.error !== undefined) return limit.error;
  const kind = textOf(url.searchParams.get('kind'));

  const target = resolveTarget(state, url.searchParams.get('path'));
  if (target.ok !== true) return target;

  const args = ['query', query, '-j'];
  if (limit.value !== undefined) args.push('-l', String(limit.value));
  if (kind !== '') args.push('-k', kind);
  const { result, failure } = await runCli(state, {
    path: target.projectRoot ?? target.path,
    args,
    timeoutMs: state.config.cliTimeoutMs,
  });
  if (failure !== undefined) return failure;

  const parsed = parseJson(result.stdout);
  const rows = Array.isArray(parsed) ? parsed : [];
  const matches = rows.map((row) => {
    const node = isPlainObject(row?.node) ? row.node : (isPlainObject(row) ? row : {});
    return {
      name: typeof node.name === 'string' ? node.name : '',
      kind: typeof node.kind === 'string' ? node.kind : '',
      filePath: typeof node.filePath === 'string' ? node.filePath : '',
      startLine: numberOrNull(node.startLine),
      endLine: numberOrNull(node.endLine),
      signature: typeof node.signature === 'string' ? node.signature : '',
      score: numberOrNull(row?.score),
    };
  });

  // @AI-Begin F5i6J 20261126 Claude Code
  // JSON 解析成功时不再回填 raw：过去把 readFrom 的返回值当字符串，raw 会变成
  // "[object Object]"；解析失败才需要原文供排查。
  const body = {
    path: target.path,
    query,
    kind,
    count: matches.length,
    matches,
  };
  if (parsed === undefined) body.raw = String(result.stdout ?? '').trimEnd();
  return ok(body);
  // @AI-End F5i6J 20261126 Claude Code
}

/** 4/5. GET /callers、/callees */
async function handleRelations(state, { url }, which) {
  const symbol = textOf(url.searchParams.get('symbol'));
  if (symbol === '') return fail(400, '缺少 symbol 参数');
  const limit = parseInteger(url.searchParams.get('limit'), { label: 'limit' });
  if (limit.error !== undefined) return limit.error;

  const target = resolveTarget(state, url.searchParams.get('path'));
  if (target.ok !== true) return target;

  const args = [which, symbol, '-j'];
  if (limit.value !== undefined) args.push('-l', String(limit.value));
  const { result, failure } = await runCli(state, {
    path: target.projectRoot ?? target.path,
    args,
    timeoutMs: state.config.cliTimeoutMs,
  });
  if (failure !== undefined) return failure;

  const parsed = parseJson(result.stdout);
  const list = Array.isArray(parsed?.[which]) ? parsed[which] : [];
  const rows = list.map((row) => ({
    name: typeof row?.name === 'string' ? row.name : '',
    kind: typeof row?.kind === 'string' ? row.kind : '',
    filePath: typeof row?.filePath === 'string' ? row.filePath : '',
    startLine: numberOrNull(row?.startLine),
  }));

  // @AI-Begin F6k7L 20261126 Claude Code
  // 同 /query：解析成功不回填 raw，失败才把原文交给面板。
  const body = {
    path: target.path,
    symbol,
    count: rows.length,
    [which]: rows,
  };
  if (parsed === undefined) body.raw = String(result.stdout ?? '').trimEnd();
  return ok(body);
  // @AI-End F6k7L 20261126 Claude Code
}

/** 6. GET /impact */
async function handleImpact(state, { url }) {
  const symbol = textOf(url.searchParams.get('symbol'));
  if (symbol === '') return fail(400, '缺少 symbol 参数');
  const depth = parseInteger(url.searchParams.get('depth'), { label: 'depth', max: MAX_DEPTH });
  if (depth.error !== undefined) return depth.error;

  const target = resolveTarget(state, url.searchParams.get('path'));
  if (target.ok !== true) return target;

  const args = ['impact', symbol, '-j'];
  if (depth.value !== undefined) args.push('-d', String(depth.value));
  const { result, failure } = await runCli(state, {
    path: target.projectRoot ?? target.path,
    args,
    timeoutMs: state.config.cliTimeoutMs,
  });
  if (failure !== undefined) return failure;

  const parsed = parseJson(result.stdout);
  const affected = Array.isArray(parsed?.affected) ? parsed.affected : [];
  // @AI-Begin F7m8N 20261126 Claude Code
  // 同 /query：解析成功不回填 raw，失败才把原文交给面板。
  const body = {
    path: target.path,
    symbol,
    depth: numberOrNull(parsed?.depth) ?? depth.value ?? null,
    nodeCount: numberOrNull(parsed?.nodeCount) ?? affected.length,
    edgeCount: numberOrNull(parsed?.edgeCount) ?? 0,
    count: affected.length,
    affected,
  };
  if (parsed === undefined) body.raw = String(result.stdout ?? '').trimEnd();
  return ok(body);
  // @AI-End F7m8N 20261126 Claude Code
}

/** 7. GET /node（`codegraph node` 没有 -j，正文就是 markdown） */
async function handleNode(state, { url }) {
  const name = textOf(url.searchParams.get('name'));
  const file = textOf(url.searchParams.get('file'));
  if (name === '' && file === '') return fail(400, '缺少 name 或 file 参数');
  const offset = parseInteger(url.searchParams.get('offset'), { label: 'offset', min: 0, max: 1000000 });
  if (offset.error !== undefined) return offset.error;
  const limit = parseInteger(url.searchParams.get('limit'), { label: 'limit' });
  if (limit.error !== undefined) return limit.error;

  const target = resolveTarget(state, url.searchParams.get('path'));
  if (target.ok !== true) return target;

  const args = ['node'];
  if (name !== '') args.push(name);
  if (file !== '') args.push('-f', file);
  if (offset.value !== undefined) args.push('--offset', String(offset.value));
  if (limit.value !== undefined) args.push('--limit', String(limit.value));
  const { result, failure } = await runCli(state, {
    path: target.projectRoot ?? target.path,
    args,
    timeoutMs: state.config.cliTimeoutMs,
  });
  if (failure !== undefined) return failure;

  return ok({
    path: target.path,
    ...(name === '' ? {} : { name }),
    ...(file === '' ? {} : { file }),
    markdown: String(result.stdout ?? ''),
    raw: String(result.stdout ?? ''),
  });
}
// @AI-End H7c1Q 20261126 Claude Code

// @AI-Begin H8d2R 20261126 Claude Code
/**
 * 8/9/10. POST /sync、/index、/init
 *
 * 写操作完成后 `logger.info` 记一行：面板可能已经关掉，日志是唯一留下的痕迹。
 */
async function handleWriteAction(state, { body }, action) {
  const target = resolveTarget(state, body.path);
  if (target.ok !== true) return target;

  if (action === 'init' && target.location.state === 'indexed') {
    return {
      status: 409,
      body: {
        ok: false,
        error: '该目录已有 CodeGraph 索引',
        ...(target.indexPath === undefined ? {} : { indexPath: target.indexPath }),
      },
    };
  }

  const blocked = cliBlocked(state);
  if (blocked !== undefined) return blocked;

  const args = action === 'index'
    ? ['index', ...(body.force === true ? ['-f'] : [])]
    : [action];
  // init 必须落在用户指定的那个目录（它还没有索引，不存在「祖先项目根」）；
  // sync/index 则对齐到索引根，monorepo 子目录也能正确重建整仓。
  const runPath = action === 'init' ? target.path : (target.projectRoot ?? target.path);
  const result = await state.runner.run({ path: runPath, args, timeoutMs: state.config.indexTimeoutMs });
  if (result.ok !== true) return cliFailed(result, action);

  state.logger?.info?.(
    'dsh-codegraph: ' + action + ' 完成（' + target.path + '，' + result.durationMs + 'ms）',
  );
  return ok({
    path: target.path,
    raw: (String(result.stdout ?? '') || String(result.stderr ?? '')).trimEnd(),
    durationMs: result.durationMs,
  });
}
// @AI-End H8d2R 20261126 Claude Code

// @AI-Begin H9e3S 20261126 Claude Code
/** 11. GET /projects */
async function handleProjects(state, { url }) {
  const candidates = [];
  const seen = new Set();
  const push = (path, source) => {
    const text = textOf(path);
    if (text === '') return;
    const absolute = resolve(text);
    let stat;
    try {
      stat = statSync(absolute);
    } catch {
      return;
    }
    if (stat.isDirectory() !== true) return;
    const key = pathKey(absolute);
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ path: absolute, source });
  };

  for (const root of state.mounts.roots()) push(root, 'mount');
  const settings = state.settings.get();
  if (settings.defaultPath !== '') push(settings.defaultPath, 'default');
  for (const path of settings.recentPaths) push(path, 'recent');
  // `?recent=a,b,c` 是面板额外上报的候选（例如刚在输入框里敲过的路径）。
  for (const path of textOf(url.searchParams.get('recent')).split(',')) push(path, 'recent');

  const projects = candidates.map(({ path, source }) => {
    const location = locateIndex(path);
    const projectRoot = location.state === 'indexed' ? location.projectRoot : undefined;
    const mount = state.mounts.describe(projectRoot ?? '');
    return {
      path,
      ...(projectRoot === undefined ? {} : { projectRoot }),
      indexState: location.state,
      indexed: location.state === 'indexed',
      mounted: mount.mounted,
      agents: mount.agents,
      source,
    };
  });
  const effective = effectivePath(state);

  return ok({
    projects,
    indexedCount: projects.filter((project) => project.indexed === true).length,
    ...(effective === '' ? {} : { effectivePath: effective }),
    defaultPath: settings.defaultPath,
  });
}

// @AI-Begin vT2e9 20261216 Claude Code
/**
 * 读取本机可用 Agent 工具列表；任何异常都兜成空数组，避免 /agents 500。
 * @param {object} state Host 状态
 * @returns {Array<object>} 可用 Agent 工具条目
 */
function agentToolsSnapshot(state) {
  if (state === null || state === undefined) return [];
  const manager = state.agentTools;
  if (manager === null || manager === undefined || typeof manager.list !== 'function') return [];
  try {
    const listed = manager.list();
    return Array.isArray(listed) ? listed : [];
  } catch (error) {
    state.logger?.debug?.('dsh-codegraph: 读取 Agent 工具列表失败：' + messageOf(error));
    return [];
  }
}
// @AI-End vT2e9 20261216 Claude Code

/** 12. GET /agents */
async function handleAgents(state, { url }) {
  const rawPath = textOf(url.searchParams.get('path'));
  let filterRoot;
  if (rawPath !== '') {
    const target = resolveTarget(state, rawPath);
    if (target.ok !== true) return target;
    // 路径存在但没索引时用不可能匹配的哨兵，返回空台账 + reason，
    // 而不是把别的项目的挂载混进来。
    filterRoot = target.projectRoot ?? '';
  }

  const all = state.mounts.snapshot();
  const mounts = all
    .filter((mount) => filterRoot === undefined || mount.projectRoot === filterRoot)
    .map((mount) => ({
      projectRoot: mount.projectRoot,
      tools: mount.tools,
      agents: mount.agents,
      state: mount.state,
      instructionsBytes: mount.instructionsBytes,
    }));
  const effective = effectivePath(state);
  const reason = mounts.length === 0
    ? (rawPath !== ''
      ? '该路径对应的项目当前没有已挂载的 CodeGraph 会话'
      : '当前没有已挂载的 CodeGraph 会话（打开一个已索引项目的会话后出现）')
    : undefined;

  // @AI-Begin L4t8W 20261126 Claude Code
  // 补挂自证：registry 说明「可选注入回调跑过没有、注册表里有多少会话、几个挂上了」，
  // lastMountFailure 说明「跑过但失败」的原因；既有字段含义一律不变。
  const registry = typeof state.registrySnapshot === 'function'
    ? state.registrySnapshot()
    : { available: false, count: 0, attached: 0, ids: [] };
  const lastMountFailure = typeof state.mounts.lastMountFailure === 'function'
    ? state.mounts.lastMountFailure()
    : null;
  // @AI-End L4t8W 20261126 Claude Code

  return ok({
    ...(effective === '' ? {} : { effectivePath: effective }),
    mode: 'per-agent',
    mounts,
    // 带 path 过滤时按过滤后的台账合计；否则与全局一致。
    liveAgents: mounts.reduce((sum, mount) => sum + mount.agents, 0),
    // @AI-Begin wU5r1 20261216 Claude Code
    // 本机可用的 Agent 工具及各工具的 CodeGraph MCP 挂载状态（只读探测）。
    agentTools: agentToolsSnapshot(state),
    // @AI-End wU5r1 20261216 Claude Code
    // @AI-Begin L5u9X 20261126 Claude Code
    registry,
    lastMountFailure,
    // @AI-End L5u9X 20261126 Claude Code
    ...(reason === undefined ? {} : { reason }),
  });
}
// @AI-End H9e3S 20261126 Claude Code

// @AI-Begin xV8y3 20261216 Claude Code
/** 19. POST /agents：管理本机 Agent 工具的 CodeGraph MCP 全局挂载/卸载。 */
async function handleAgentMount(state, { body }) {
  const payload = isPlainObject(body) ? body : {};
  const rawId = textOf(payload.id);
  const id = rawId.toLowerCase();
  if (id === '') return fail(400, '缺少 id 参数');
  const action = textOf(payload.action);
  if (action !== 'mount' && action !== 'unmount') {
    return fail(400, 'action 只能是 mount 或 unmount');
  }
  if (isKnownAgentTool(id) !== true) return fail(400, '不支持的 agent 工具：' + rawId);
  if (id === 'dsh') {
    return fail(400, 'DSH 由本插件随会话自动挂载，无法手动挂载/卸载');
  }

  const manager = state?.agentTools;
  if (manager === null || manager === undefined || typeof manager.list !== 'function') {
    return {
      status: 200,
      body: {
        ok: false,
        error: 'Agent 工具管理不可用',
        hint: '当前插件状态没有初始化 Agent 工具目录',
      },
    };
  }

  try {
    const rawPath = textOf(payload.path);
    let cwd;
    if (rawPath !== '') {
      const target = resolveTarget(state, rawPath);
      if (target.ok !== true) return target;
      cwd = target.projectRoot ?? target.path;
    } else {
      cwd = homedir();
    }
    const args = action === 'mount' ? agentToolMountArgs(id) : agentToolUnmountArgs(id);
    const { failure } = await runCli(state, {
      path: cwd,
      args,
      timeoutMs: state.config.cliTimeoutMs,
    });
    if (failure !== undefined) return failure;
    return ok({
      agentTools: agentToolsSnapshot(state),
      id,
      action,
    });
  } catch (error) {
    return {
      status: 200,
      body: {
        ok: false,
        error: action === 'mount' ? '挂载 Agent 工具失败' : '卸载 Agent 工具失败',
        hint: messageOf(error),
      },
    };
  }
}
// @AI-End xV8y3 20261216 Claude Code

// @AI-Begin H0f4T 20261126 Claude Code
/** 13. GET /settings */
async function handleGetSettings(state) {
  const config = state.config;
  const effective = effectivePath(state);
  const location = effective === '' ? { state: 'no-cwd' } : locateIndex(effective);
  return ok({
    config: {
      enabled: config.enabled,
      serverName: config.serverName,
      command: config.command,
      mcpArgs: [...config.mcpArgs],
      cliTimeoutMs: config.cliTimeoutMs,
      indexTimeoutMs: config.indexTimeoutMs,
      toolCallTimeoutMs: config.toolCallTimeoutMs,
      connectTimeoutMs: config.connectTimeoutMs,
      watchIntervalMs: config.watchIntervalMs,
      injectInstructions: config.injectInstructions,
      maxInstructionBytes: config.maxInstructionBytes,
    },
    settings: state.settings.get(),
    cli: {
      ...cliSnapshot(state),
      lastFailure: state.runner?.lastFailure ?? null,
    },
    ...(effective === '' ? {} : { effectivePath: effective }),
    indexState: location.state,
  });
}

/** 14. POST /settings */
async function handleSaveSettings(state, { body }) {
  const known = ['announceToAgent', 'usageGuidance', 'defaultPath'];
  const keys = known.filter((key) => Object.hasOwn(body, key));
  if (keys.length === 0) {
    return fail(400, '没有可更新的设置项（announceToAgent / usageGuidance / defaultPath）');
  }

  const patch = {};
  for (const key of keys) {
    if (key !== 'defaultPath') {
      if (typeof body[key] !== 'boolean') return fail(400, key + ' 必须是布尔值');
      patch[key] = body[key];
      continue;
    }
    if (typeof body.defaultPath !== 'string') return fail(400, 'defaultPath 必须是字符串');
    const raw = body.defaultPath.trim();
    if (raw === '') {
      // 空串表示清除默认项目；跟着会回落到第一个已挂载项目根。
      patch.defaultPath = '';
      continue;
    }
    const target = resolveTarget(state, raw);
    if (target.ok !== true) return target;
    if (target.location.state !== 'indexed') {
      return fail(400, 'defaultPath 必须是已索引的项目目录', '请先对目录执行 init/index，或换一个已索引的项目');
    }
    // 存索引根而不是用户敲的子目录：面板切换后 status/sync 才对得上。
    patch.defaultPath = target.projectRoot ?? target.path;
  }

  const settings = await state.settings.update(patch);
  return ok({ settings });
}

/** 15. POST /reprobe */
async function handleReprobe(state) {
  if (typeof state.reprobe !== 'function') {
    return fail(200, 'codegraph CLI 不可用', '当前插件状态不支持重新探测');
  }
  const cli = await state.reprobe();
  return ok({ cli });
}

/**
 * 把安装/更新命令的输出收敛成可展示的 hint 文本。
 * @param {object} result - runner.run 或 installCodegraphCli 的结果。
 * @returns {string} 输出尾部（最多 2000 字符）。
 */
function commandOutputText(result) {
  const pieces = [
    String(result?.error ?? '').trim(),
    String(result?.stdout ?? '').trim(),
    String(result?.stderr ?? '').trim(),
  ].filter((piece) => piece !== '');
  const text = [...new Set(pieces)].join('\n').trim();
  return text.length > 2000 ? text.slice(-2000) : text;
}

/**
 * 20. GET /version：本机 CodeGraph CLI 版本与 npm 最新版本。
 *
 * 先（与 npm 查询并发）重新探测 CLI，确保「本机没有 CodeGraph」判断是当前状态；
 * registry 查询失败仍返回 ok:true 并带 error，面板可继续展示本机版本与安装入口。
 * @param {object} state - Host 状态。
 * @param {{ url: URL }} context - 路由上下文。
 * @returns {Promise<object>} 标准响应。
 */
async function handleCliVersion(state, { url }) {
  const rawForce = textOf(url.searchParams.get('force')).toLowerCase();
  const force = rawForce === '1' || rawForce === 'true';
  const latestPromise = fetchLatestCodegraphVersion({ force }).catch((error) => ({
    latest: '',
    checkedAt: Date.now(),
    error: messageOf(error),
  }));
  const probePromise = typeof state.reprobe === 'function'
    ? Promise.resolve(state.reprobe()).catch((error) => ({
      available: false,
      version: '',
      error: messageOf(error),
      layout: '',
      probedAt: Date.now(),
    }))
    : Promise.resolve(cliSnapshot(state));
  const [latest, probed] = await Promise.all([latestPromise, probePromise]);
  const cli = cliSnapshot(state);
  if (cli.probedAt === 0 && probed !== null && typeof probed === 'object') {
    cli.available = probed.available ?? null;
    cli.version = typeof probed.version === 'string' ? probed.version : '';
    cli.error = typeof probed.error === 'string' ? probed.error : '';
    cli.layout = typeof probed.layout === 'string' ? probed.layout : '';
    cli.probedAt = numberOrNull(probed.probedAt) ?? 0;
  }

  const installed = cli.available === true;
  const current = installed && typeof cli.version === 'string' ? cli.version : '';
  const latestVersion = typeof latest.latest === 'string' ? latest.latest : '';
  const hasUpdate = installed && latestVersion !== '' && compareVersions(latestVersion, current) > 0;
  return ok({
    installed,
    current,
    latest: latestVersion,
    hasUpdate,
    checkedAt: latest.checkedAt,
    source: 'npm',
    error: latest.error,
    cli,
  });
}

/**
 * 21. POST /version：手动安装或更新 CodeGraph CLI。
 *
 * body 可传 `{ action: 'install' | 'update', version? }`；省略 action 时按当前探测结果
 * 决定。已安装时普通布局走 `codegraph upgrade <version>`；Windows 独立安装包为避免
 * 运行中的 MCP 服务锁住原生内核文件导致覆盖失败，改为下载校验后整目录原子换名。
 * 缺失走 `npm install -g @colbymchenry/codegraph@<version|latest>`。完成后重新探测并校验
 * 实际生效版本，避免命令返回 0 但仍被 PATH 上另一份旧安装遮蔽时误报成功。
 * @param {object} state - Host 状态。
 * @param {{ body: object }} context - 路由上下文。
 * @returns {Promise<object>} 标准响应。
 */
async function handleCliVersionAction(state, { body }) {
  const requestedAction = textOf(body?.action);
  if (requestedAction !== '' && requestedAction !== 'install' && requestedAction !== 'update') {
    return fail(400, 'action 只能是 install 或 update');
  }
  const rawVersion = textOf(body?.version);
  if (rawVersion !== '' && isVersionSpec(rawVersion) !== true) {
    return fail(400, 'version 必须是合法的语义化版本号');
  }
  const requestedVersion = rawVersion === '' ? '' : normalizeVersion(rawVersion);

  if (CLI_UPGRADE_IN_FLIGHT.has(state)) {
    return fail(409, '已有 CodeGraph 安装或更新任务正在进行，请等待完成');
  }
  CLI_UPGRADE_IN_FLIGHT.add(state);
  try {
    if (typeof state.reprobe === 'function') {
      try {
        await state.reprobe();
      } catch (error) {
        state.cli = {
          available: false,
          version: '',
          error: messageOf(error),
          layout: '',
          probedAt: Date.now(),
        };
      }
    }
    const before = cliSnapshot(state);
    if (before.available === null) {
      return fail(503, 'CodeGraph CLI 状态尚未探测完成，请稍后再试');
    }
    const installed = before.available === true;
    const action = requestedAction === '' ? (installed ? 'update' : 'install') : requestedAction;
    if (action === 'install' && installed) {
      return fail(409, '本机已安装 CodeGraph，无需重复安装', '如需升级请点击「更新」');
    }
    if (action === 'update' && !installed) {
      return fail(409, '本机尚未安装 CodeGraph', '请点击「安装」');
    }
    if (action === 'update') {
      if (typeof state.runner?.run !== 'function') {
        return fail(200, 'codegraph CLI 不可用', '当前宿主没有可用的 CLI 运行器');
      }
      if (typeof state.runner.list === 'function' && state.runner.list().length > 0) {
        return fail(409, '有正在运行的 CodeGraph 命令', '请等待当前命令结束或取消后再更新');
      }
    }

    let targetVersion = requestedVersion;
    if (action === 'update' && targetVersion === '') {
      const latest = await fetchLatestCodegraphVersion({ force: true });
      if (latest.latest === '') {
        return fail(200, '无法获取 CodeGraph 最新版本', latest.error || '请稍后重试');
      }
      targetVersion = latest.latest;
    }

    const timeoutMs = Number.isFinite(Number(state.config?.indexTimeoutMs)) && Number(state.config.indexTimeoutMs) >= 0
      ? Number(state.config.indexTimeoutMs)
      : 600000;
    let result;
    if (action === 'update') {
      let bundle = null;
      if (process.platform === 'win32' && state.subprocess !== null && state.subprocess !== undefined) {
        try {
          bundle = await detectWindowsCodegraphBundle({
            subprocess: state.subprocess,
            command: state.config?.command,
          });
        } catch (error) {
          state.logger?.warn?.('dsh-codegraph: 检测 Windows CodeGraph 安装布局失败：' + messageOf(error));
        }
      }
      if (bundle !== null) {
        // Windows 独立安装包若直接跑上游 codegraph upgrade，运行中的 MCP 服务会锁住
        // codegraph-kernel.node，Copy-Item 覆盖失败还会留下半更新目录；改走整目录原子换名。
        result = await runWindowsBundleUpdate({
          subprocess: state.subprocess,
          bundleRoot: bundle.root,
          version: targetVersion,
          timeoutMs,
          logger: state.logger ?? null,
        });
      } else {
        const args = targetVersion === '' ? ['upgrade'] : ['upgrade', targetVersion];
        result = await state.runner.run({ path: homedir(), args, timeoutMs });
      }
    } else {
      result = await installCodegraphCli({
        subprocess: state.subprocess ?? null,
        version: targetVersion,
        timeoutMs,
        logger: state.logger ?? null,
      });
    }
    const detail = commandOutputText(result);
    if (result?.ok !== true) {
      return {
        status: 200,
        body: {
          ok: false,
          error: action === 'install' ? '安装 CodeGraph 失败' : '更新 CodeGraph 失败',
          hint: detail !== '' ? detail : ('退出码 ' + String(result?.exitCode ?? 'unknown')),
          action,
        },
      };
    }

    if (typeof state.reprobe === 'function') {
      try {
        await state.reprobe();
      } catch (error) {
        state.cli = {
          available: false,
          version: '',
          error: messageOf(error),
          layout: '',
          probedAt: Date.now(),
        };
      }
    }
    const after = cliSnapshot(state);
    if (after.available !== true) {
      return {
        status: 200,
        body: {
          ok: false,
          error: action === 'install' ? '安装命令已完成，但未探测到 CodeGraph' : '更新命令已完成，但未探测到 CodeGraph',
          hint: detail !== '' ? detail : (after.error || '请确认 npm 全局 bin 目录已加入 PATH，然后点击「重新检查」'),
          action,
          cli: after,
        },
      };
    }
    if (targetVersion !== '' && compareVersions(after.version, targetVersion) < 0) {
      return {
        status: 200,
        body: {
          ok: false,
          error: 'CodeGraph 仍是旧版本：' + (after.version === '' ? '未知' : after.version),
          hint: detail !== '' ? detail : '当前 PATH 解析到的可能仍是另一份旧安装，请检查 PATH 或手动升级。',
          action,
          cli: after,
        },
      };
    }
    state.logger?.info?.(
      'dsh-codegraph: CodeGraph CLI ' + (action === 'install' ? '安装' : '更新')
      + '完成（' + (installed && typeof before.version === 'string' && before.version !== '' ? before.version : '未安装')
      + ' → ' + (typeof after.version === 'string' && after.version !== '' ? after.version : '未知') + '）',
    );
    return ok({
      action,
      previousVersion: installed && typeof before.version === 'string' ? before.version : '',
      version: typeof after.version === 'string' ? after.version : '',
      cli: after,
      output: detail,
    });
  } finally {
    CLI_UPGRADE_IN_FLIGHT.delete(state);
  }
}

/** 16. POST /cancel */
async function handleCancel(state, { body }) {
  const path = textOf(body.path);
  if (typeof state.runner?.cancel !== 'function') return ok({ cancelled: 0 });
  if (path === '') return ok({ cancelled: state.runner.cancel() });

  // 查询类命令的 cwd 是「索引根」，用户却可能传 monorepo 子目录；
  // 两个都试一遍，才能真的取消到对应的那次调用。
  const filters = new Set([resolve(path)]);
  const target = resolveTarget(state, path);
  if (target.ok === true) {
    filters.add(target.path);
    if (target.projectRoot !== undefined) filters.add(target.projectRoot);
  }
  let cancelled = 0;
  for (const filter of filters) cancelled += state.runner.cancel(filter);
  return ok({ cancelled });
}
// @AI-End H0f4T 20261126 Claude Code

// @AI-Begin G1g5U 20261126 Claude Code
/** 17. GET /diagnose：纯文本，不含任何凭据（本插件不处理凭据）。 */
async function handleDiagnose(state, { url }) {
  const rawPath = textOf(url.searchParams.get('path'));
  let target;
  if (rawPath !== '') {
    target = resolveTarget(state, rawPath);
    if (target.ok !== true) return target;
  } else {
    const effective = effectivePath(state);
    if (effective !== '') target = resolveTarget(state, effective);
  }

  const cli = cliSnapshot(state);
  const lines = [
    'dsh-codegraph 诊断报告',
    '插件版本: ' + state.version,
    'Node: ' + process.version + ' / ' + process.platform + '-' + process.arch,
    '生成时间: ' + new Date().toISOString(),
    '',
    '## CLI 探测',
    'available: ' + String(cli.available),
    'version: ' + (cli.version === '' ? '(空)' : cli.version),
    'layout: ' + (cli.layout === '' ? '(未解析)' : cli.layout),
    'probedAt: ' + (cli.probedAt === 0 ? '(未探测)' : new Date(cli.probedAt).toISOString()),
    'error: ' + (cli.error === '' ? '(无)' : cli.error),
    '',
    '## 索引状态',
  ];

  if (target !== undefined && target.ok === true) {
    lines.push('path: ' + target.path);
    lines.push('projectRoot: ' + (target.projectRoot ?? '(未索引)'));
    lines.push('indexState: ' + target.location.state
      + (target.location.stopReason === undefined ? '' : ' / ' + target.location.stopReason));
    lines.push('indexPath: ' + (target.indexPath ?? '(无)'));
  } else {
    lines.push('(没有可用项目路径)');
  }

  // @AI-Begin Gq5iJ 20261126 Claude Code
  // 图谱段只报连通性与三张表的行数，不触发整图聚合：诊断请求必须足够轻，
  // 否则一个 10 万节点的仓库会让「查看诊断」卡住十几秒。
  const graphInfo = await inspectIndex({
    projectRoot: target !== undefined && target.ok === true ? target.projectRoot : undefined,
  });
  lines.push('', '## 图谱');
  lines.push('sqliteAvailable: ' + String(graphInfo.sqliteAvailable));
  lines.push('dbPath: ' + (graphInfo.dbPath === '' ? '(无)' : graphInfo.dbPath));
  lines.push('nodes/edges/files: '
    + (graphInfo.nodes ?? '-') + ' / ' + (graphInfo.edges ?? '-') + ' / ' + (graphInfo.files ?? '-'));
  if (graphInfo.error !== '') lines.push('error: ' + graphInfo.error);
  // @AI-End Gq5iJ 20261126 Claude Code

  lines.push('', '## 挂载台账');
  const mounts = state.mounts.snapshot();
  if (mounts.length === 0) {
    lines.push('(无已挂载项目)');
  } else {
    for (const mount of mounts) {
      lines.push('- ' + mount.projectRoot + ' | state=' + mount.state
        + ' | agents=' + mount.agents + ' | tools=' + mount.tools.length
        + ' | instructionsBytes=' + mount.instructionsBytes);
    }
  }

  lines.push('', '## 最近一次 CLI 失败');
  const failure = state.runner?.lastFailure ?? null;
  if (failure === null) {
    lines.push('(无)');
  } else {
    lines.push('at: ' + new Date(failure.at).toISOString());
    lines.push('argv: ' + JSON.stringify(failure.argv));
    lines.push('exitCode: ' + String(failure.exitCode));
    lines.push('stderrTail: ' + (failure.stderrTail === '' ? '(空)' : failure.stderrTail));
  }

  lines.push('', '## 设置快照');
  lines.push(JSON.stringify(state.settings.get(), null, 2));

  return ok({
    ...(target !== undefined && target.ok === true ? { path: target.path } : {}),
    report: lines.join('\n'),
  });
}
// @AI-End G1g5U 20261126 Claude Code

// @AI-Begin Gq6kL 20261126 Claude Code
/**
 * 18. GET /graph：代码图谱数据。
 *
 * 与其它查询路由不同，这里**不经过 CLI**：codegraph 没有图谱导出子命令，
 * 直读只读索引库才是唯一可行路径（见 lib/graph.js 模块头）。
 *
 * 参数非法一律 400 并点名具体参数；focus 找不到符号返回 404；索引缺失、
 * schema 不匹配、node:sqlite 不可用则返回 200 + ok:false，交给面板渲染错误条。
 */
async function handleGraph(state, { url }) {
  const level = textOf(url.searchParams.get('level')) || 'files';
  if (level !== 'files' && level !== 'symbols' && level !== 'focus') {
    return fail(400, 'level 必须是 files / symbols / focus');
  }

  const focus = textOf(url.searchParams.get('focus'));
  if (level === 'focus' && focus === '') {
    return fail(400, 'level=focus 时必须提供 focus 参数（符号名或文件路径）');
  }

  const depth = parseInteger(url.searchParams.get('depth'), { label: 'depth', min: 1, max: 3 });
  if (depth.error !== undefined) return depth.error;
  const limit = parseInteger(url.searchParams.get('limit'), { label: 'limit', min: 100, max: 4000 });
  if (limit.error !== undefined) return limit.error;
  const kinds = parseNameList(url.searchParams.get('kinds'), 'kinds');
  if (kinds.error !== undefined) return kinds.error;
  const edgeKinds = parseNameList(url.searchParams.get('edgeKinds'), 'edgeKinds');
  if (edgeKinds.error !== undefined) return edgeKinds.error;
  const includeContains = parseBooleanFlag(url.searchParams.get('includeContains'), 'includeContains');
  if (includeContains.error !== undefined) return includeContains.error;

  const target = resolveTarget(state, url.searchParams.get('path'));
  if (target.ok !== true) return target;

  return buildGraph({
    path: target.path,
    projectRoot: target.projectRoot,
    level,
    focus,
    depth: depth.value ?? 1,
    limit: limit.value ?? (level === 'files' ? 2000 : 1200),
    kinds: kinds.value,
    edgeKinds: edgeKinds.value,
    includeContains: includeContains.value,
  });
}
// @AI-End Gq6kL 20261126 Claude Code

// @AI-Begin G2h6V 20261126 Claude Code
/** 路由名 → 处理器。 */
const HANDLERS = {
  health: handleHealth,
  status: handleStatus,
  query: handleQuery,
  callers: (state, context) => handleRelations(state, context, 'callers'),
  callees: (state, context) => handleRelations(state, context, 'callees'),
  impact: handleImpact,
  node: handleNode,
  sync: (state, context) => handleWriteAction(state, context, 'sync'),
  index: (state, context) => handleWriteAction(state, context, 'index'),
  init: (state, context) => handleWriteAction(state, context, 'init'),
  projects: handleProjects,
  agents: handleAgents,
  // @AI-Begin aaZ89 20261215 Claude Code
  'agents-mount': handleAgentMount,
  // @AI-End aaZ89 20261215 Claude Code
  settings: handleGetSettings,
  'settings-save': handleSaveSettings,
  reprobe: handleReprobe,
  version: handleCliVersion,
  'version-action': handleCliVersionAction,
  cancel: handleCancel,
  diagnose: handleDiagnose,
  // @AI-Begin Gq7mN 20261126 Claude Code
  graph: handleGraph,
  // @AI-End Gq7mN 20261126 Claude Code
};
// @AI-End G2h6V 20261126 Claude Code

// @AI-Begin G3i7W 20261126 Claude Code
/** 所有路由共用的 JSON 响应头（/health 不带 no-store）。 */
const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'referrer-policy': 'no-referrer',
});

/**
 * 写一个 JSON 响应。
 * @param {any} res Node 响应
 * @param {number} status 状态码
 * @param {object} body 响应体
 * @param {boolean} [noStore] 是否加 Cache-Control: no-store（默认加）
 */
function writeJson(res, status, body, noStore = true) {
  const headers = noStore === true
    ? { ...JSON_HEADERS, 'cache-control': 'no-store' }
    : { ...JSON_HEADERS };
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

// @AI-Begin Ta1r2 20261217 Claude Code
/** IPv4-mapped IPv6 前缀（点分形式与十六进制压缩形式都要认）。 */
const IPV4_MAPPED_DOTTED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const IPV4_MAPPED_HEX = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

/** IPv4 点分四段转 32 位无符号整数；非法返回 null。 */
function ipv4ToInt(address) {
  if (typeof address !== 'string') return null;
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (/^\d{1,3}$/.test(part) !== true) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value * 256) + octet;
  }
  return value >>> 0;
}

/**
 * 归一化来源地址：去空白、去 `%zone` 后缀、小写，并把 IPv4-mapped IPv6 还原成
 * 点分四段，让同一来源无论走 IPv4 还是 IPv6 socket 都得到相同字符串。
 * @param {unknown} raw `req.socket.remoteAddress` 一类的原始值
 * @returns {string} 归一化后的地址；非法输入返回空串
 */
function normalizeAddress(raw) {
  if (typeof raw !== 'string') return '';
  let address = raw.trim();
  if (address === '') return '';
  const zone = address.indexOf('%');
  if (zone !== -1) address = address.slice(0, zone);
  address = address.toLowerCase();
  const dotted = IPV4_MAPPED_DOTTED.exec(address);
  if (dotted !== null) return dotted[1];
  const hex = IPV4_MAPPED_HEX.exec(address);
  if (hex !== null) {
    const high = parseInt(hex[1], 16);
    const low = parseInt(hex[2], 16);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
  }
  return address;
}

/** 判断已归一化的地址是否回环（127.0.0.0/8 或 ::1）。 */
function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false;
  const value = normalizeAddress(address);
  if (value === '') return false;
  if (value === '::1') return true;
  const parts = value.split('.');
  return parts.length === 4
    && parts[0] === '127'
    && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

/**
 * 判断已归一化的来源地址是否命中一条白名单规则。
 * 支持精确 IPv4/IPv6 与 IPv4 CIDR；非法规则忽略。
 */
function matchesTrustedRule(address, rule) {
  const value = typeof rule === 'string' ? rule.trim() : '';
  if (value === '' || address === '') return false;
  const slash = value.indexOf('/');
  if (slash === -1) return normalizeAddress(value) === address;
  const network = ipv4ToInt(normalizeAddress(value.slice(0, slash)));
  const source = ipv4ToInt(address);
  const bits = Number(value.slice(slash + 1));
  if (network === null || source === null) return false;
  if (Number.isInteger(bits) !== true || bits < 0 || bits > 32) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return ((network & mask) >>> 0) === ((source & mask) >>> 0);
}

/** 来源地址是否命中 trustedAddresses 中的任一规则。 */
function matchesTrustedAddress(address, trustedAddresses) {
  const normalized = normalizeAddress(address);
  if (normalized === '') return false;
  const rules = Array.isArray(trustedAddresses) ? trustedAddresses : [];
  return rules.some((rule) => matchesTrustedRule(normalized, rule));
}

/** 判断来源地址是否可信：回环或命中 trustedAddresses。 */
function isTrustedAddress(address, trustedAddresses = []) {
  const normalized = normalizeAddress(address);
  if (normalized === '') return false;
  if (isLoopbackAddress(normalized)) return true;
  return matchesTrustedAddress(normalized, trustedAddresses);
}
// @AI-End Ta1r2 20261217 Claude Code

/** 判断 Host 头里的主机名是否回环。 */
function isLoopbackHostname(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]') return true;
  return isLoopbackAddress(hostname);
}

/**
 * 请求级信任校验：来源地址可信（回环或命中 trustedAddresses）+ Host/Origin 同源 +
 * 拒绝跨站来源。
 * Host 通常是回环主机名；只有来源地址命中 trustedAddresses 时才允许非回环 Host，
 * 以支持 Tailscale / 局域网部署。trustedAddresses 为空时行为与旧版一致。
 * @param {object} req 请求对象
 * @param {string[]} [trustedAddresses] 额外放行的来源地址 / IPv4 CIDR 规则
 * @returns {boolean} 可信返回 true
 */
export function isTrustedRequest(req, trustedAddresses = []) {
  // @AI-Begin Ta1r3 20261217 Claude Code
  const remoteRaw = req?.socket?.remoteAddress ?? req?.connection?.remoteAddress;
  const remote = normalizeAddress(remoteRaw);
  if (isTrustedAddress(remote, trustedAddresses) !== true) return false;
  // @AI-End Ta1r3 20261217 Claude Code
  const host = req?.headers?.host;
  if (typeof host !== 'string') return false;
  let hostUrl;
  try {
    hostUrl = new URL('http://' + host);
  } catch {
    return false;
  }
  // @AI-Begin Ta1r4 20261217 Claude Code
  if (isLoopbackHostname(hostUrl.hostname) !== true
    && matchesTrustedAddress(remote, trustedAddresses) !== true) return false;
  // @AI-End Ta1r4 20261217 Claude Code
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === hostUrl.host;
  } catch {
    return false;
  }
}
// @AI-End G3i7W 20261126 Claude Code

// @AI-Begin G4j8X 20261126 Claude Code
/**
 * 读 JSON 请求体（上限 64KB）。
 *
 * 畸形 JSON / 非对象 body 一律 400：契约明确不允许把「读不出 body」当成
 * 「没指定 path」，否则一次手滑的请求就会在默认项目上执行写操作。
 */
function readJsonBody(req) {
  return new Promise((resolvePromise) => {
    if (typeof req?.on !== 'function') {
      resolvePromise({ ok: false, status: 400, body: { ok: false, error: '请求体无法读取' } });
      return;
    }
    let size = 0;
    let settled = false;
    const chunks = [];
    const finish = (value) => {
      if (settled === true) return;
      settled = true;
      resolvePromise(value);
    };
    req.on('data', (chunk) => {
      if (settled === true) return;
      const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      size += piece.length;
      if (size > MAX_BODY_BYTES) {
        finish({ ok: false, status: 413, body: { ok: false, error: '请求体过大（上限 ' + Math.round(MAX_BODY_BYTES / 1024) + ' KB）' } });
        if (typeof req.destroy === 'function') req.destroy();
        return;
      }
      chunks.push(piece);
    });
    req.on('end', () => {
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        finish({ ok: false, status: 400, body: { ok: false, error: '请求体不是合法 JSON' } });
        return;
      }
      if (isPlainObject(parsed) !== true) {
        finish({ ok: false, status: 400, body: { ok: false, error: '请求体必须是 JSON 对象' } });
        return;
      }
      finish({ ok: true, body: parsed });
    });
    req.on('error', () => finish({ ok: false, status: 400, body: { ok: false, error: '请求体读取失败' } }));
    req.on('aborted', () => finish({ ok: false, status: 400, body: { ok: false, error: '请求体读取中断' } }));
  });
}

/** 读 POST body：先卡 Content-Type，再读 JSON。 */
async function readBody(req) {
  const contentType = typeof req?.headers?.['content-type'] === 'string' ? req.headers['content-type'] : '';
  if (/^application\/json\b/i.test(contentType) !== true) {
    return { ok: false, status: 415, body: { ok: false, error: 'Content-Type 必须是 application/json' } };
  }
  return readJsonBody(req);
}
// @AI-End G4j8X 20261126 Claude Code

// @AI-Begin G5k9Y 20261126 Claude Code
/**
 * 给路由套上「回环 + 方法 + 统一错误」三件套。
 * @param {object} state Host 状态
 * @param {{ name?: string, nameFor?: (req: any) => string, methods: string[] }} spec 路由说明
 *   `nameFor` 用于合并了同 path 多条路由的场景（/settings 的 GET 与 POST），
 *   否则「POST 要不要读 body」只能按 path 判断，会把 /settings 的 GET 也拖下水。
 * @param {(req: any, res: any, url: URL, body?: object) => Promise<object>} handler 业务处理器
 */
function guardRoute(state, spec, handler) {
  return async (req, res) => {
    if (state.closed === true) {
      writeJson(res, 503, { ok: false, error: '插件已卸载' });
      return;
    }
    // @AI-Begin Ta1r5 20261217 Claude Code
    const trustedAddresses = Array.isArray(state.config?.trustedAddresses)
      ? state.config.trustedAddresses
      : [];
    if (isTrustedRequest(req, trustedAddresses) !== true) {
      const source = normalizeAddress(req?.socket?.remoteAddress ?? req?.connection?.remoteAddress) || '未知';
      writeJson(res, 403, {
        ok: false,
        error: '仅允许本机回环访问（127.0.0.1 / localhost）；本次请求来源：' + source
          + '（请把它加进插件配置 trustedAddresses，或改用其网段 CIDR）',
      });
      return;
    }
    // @AI-End Ta1r5 20261217 Claude Code
    if (spec.methods.includes(req.method) !== true) {
      writeJson(res, 405, {
        ok: false,
        error: '方法不允许：' + String(req.method) + '，请改用 ' + spec.methods.join(' / '),
      });
      return;
    }
    let url;
    try {
      url = new URL(typeof req.url === 'string' ? req.url : '/', 'http://127.0.0.1');
    } catch {
      url = new URL('/', 'http://127.0.0.1');
    }
    const routeName = typeof spec.nameFor === 'function' ? spec.nameFor(req) : spec.name;

    try {
      let body;
      if (BODY_ROUTES.has(routeName) === true) {
        const parsed = await readBody(req);
        if (parsed.ok !== true) {
          writeJson(res, parsed.status ?? 400, parsed.body);
          return;
        }
        body = parsed.body;
      }
      const result = await handler(state, { req, res, url, body });
      if (res.writableEnded !== true) {
        writeJson(res, result.status, result.body, spec.name !== 'health');
      }
    } catch (error) {
      state.logger?.warn?.(
        'dsh-codegraph: ' + String(req.method) + ' ' + String(req.url) + ' 失败：' + messageOf(error),
      );
      try {
        if (res.writableEnded !== true && res.headersSent !== true) {
          writeJson(res, 500, {
            ok: false,
            error: messageOf(error),
            ...(process.env.NODE_ENV === 'production' ? {} : { stack: error instanceof Error ? error.stack : undefined }),
          });
        }
      } catch {
        // 连接可能已断开。
      }
    }
  };
}

/**
 * 构造路由表（相同 path 的 GET/POST 合并成一条 webServer 注册）。
 * @param {object} state Host 状态
 * @returns {Array<{ name: string, path: string, handler: (req: any, res: any) => Promise<void> }>}
 */
export function createRoutes(state) {
  const grouped = new Map();
  for (const spec of ROUTE_SPECS) {
    const handler = HANDLERS[spec.name];
    if (typeof handler !== 'function') {
      state.logger?.warn?.('dsh-codegraph: 路由 ' + spec.name + ' 没有处理器，已跳过');
      continue;
    }
    let group = grouped.get(spec.path);
    if (group === undefined) {
      group = { path: spec.path, names: [], methods: [], handlers: new Map() };
      grouped.set(spec.path, group);
    }
    group.names.push(spec.name);
    group.methods.push(...spec.methods);
    for (const method of spec.methods) group.handlers.set(method, { name: spec.name, handler });
  }

  return [...grouped.values()].map((group) => ({
    name: group.names.join('+'),
    path: group.path,
    handler: guardRoute(
      state,
      {
        methods: group.methods,
        nameFor: (req) => group.handlers.get(req.method)?.name ?? '',
      },
      // guardRoute 以 `(state, context)` 调用业务处理器，所以这里不能按
      // `(req, res, url, body)` 解构——否则第一个参数是 Host 状态，req.method
      // 永远是 undefined。
      async (hostState, context) => {
        const entry = group.handlers.get(context.req.method);
        if (entry === undefined) {
          return { status: 405, body: { ok: false, error: '方法不允许：' + String(context.req.method) } };
        }
        return entry.handler(hostState, context);
      },
    ),
  }));
}
// @AI-End G5k9Y 20261126 Claude Code
