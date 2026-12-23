// @AI-Begin C1c5N 20261126 Claude Code
/**
 * 一次性 CLI 运行器（契约 §3.3）。
 *
 * 面板上的 status / query / callers / callees / impact / node / sync / index /
 * init 都是一次性命令，和 MCP 长连接无关，所以单独一个运行器：统一走
 * `ctx.subprocess.spawn`（本机实测直接 spawn cmd.exe 会被沙箱拒绝），统一处理
 * 超时、取消、输出收集与「最近一次失败」。
 */
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { win32 as pathWin32 } from 'node:path';
import { buildArgv, resolveCommand } from './resolve.js';
// @AI-End C1c5N 20261126 Claude Code

// @AI-Begin C2d6P 20261126 Claude Code
/** 输出上限，与契约 §3.3 一致；超出由 ctx.subprocess 截断。 */
const STDOUT_MAX_BYTES = 4 * 1024 * 1024;
const STDERR_MAX_BYTES = 256 * 1024;
/** 进程退出前的宽限期：到期仍未退出才升级为强杀。 */
const GRACE_MS = 3000;
/** 失败记录里保留的 stderr 尾部字节数。 */
const FAILURE_TAIL_BYTES = 2 * 1024;
/** 终止后等待 done 的上限，避免对端不守协议时把请求永远挂住。 */
const EXIT_WAIT_MS = 8000;

/** 容错解码：中文 Windows 上 stderr 可能是非 UTF-8 字节，fatal:false 只留替换符。 */
const utf8 = new TextDecoder('utf-8', { fatal: false });

/**
 * 把 readFrom / 事件回调给的值统一成字符串。
 * @param {unknown} value Buffer | Uint8Array | string | undefined
 * @returns {string} utf8 文本
 */
function toText(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return utf8.decode(value);
  if (ArrayBuffer.isView(value)) return utf8.decode(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  return String(value);
}

/** 路径必须是已存在的目录；不存在时不要 spawn（CLI 对坏路径会 exit 0 + 空结果）。 */
function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
// @AI-End C2d6P 20261126 Claude Code

// @AI-Begin C3e7Q 20261126 Claude Code
/**
 * 创建 CLI 运行器。
 *
 * @param {object} options
 * @param {object} options.subprocess ctx.subprocess（`spawn` 与 `resolveExecutable`）
 * @param {object} options.config 行配置（`command` / `cliTimeoutMs`）
 * @param {object | null} [options.logger] 日志器
 * @returns {object} `{ run, cancel, list, lastFailure, layout }`
 */
export function createCliRunner({ subprocess, config, logger }) {
  /** 进行中的调用：id → { path, startedAt, args, controller, handle }。 */
  const active = new Map();
  let nextId = 1;
  /** resolveCommand 的结果缓存：命令与安装布局在一次 apply 内不会变。 */
  let resolved;
  let resolveError = '';
  /** 最近一次失败的诊断快照（供 /settings 上报）。 */
  let lastFailure = null;

  /**
   * 拼 argv 并解析命令；失败时把原因留在 `resolveError`。
   * @param {{ signal?: AbortSignal }} [options]
   * @returns {Promise<{ argv: string[], resolved: object }>}
   */
  async function prepare(options = {}) {
    if (resolved === undefined) {
      resolved = await resolveCommand(subprocess, { command: config.command, signal: options.signal });
      resolveError = '';
    }
    return { argv: buildArgv(resolved, options.args), resolved };
  }
  // @AI-End C3e7Q 20261126 Claude Code

  // @AI-Begin C4f8R 20261126 Claude Code
  /**
   * 等进程结束；超时则返回 undefined，让调用方按「已终止」收尾。
   * @param {object} handle ctx.subprocess 的 handle
   * @param {number} timeoutMs 等待上限
   */
  async function waitExit(handle, timeoutMs) {
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs);
    });
    try {
      return await Promise.race([handle.done.catch((error) => ({ error })), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
  // @AI-End C4f8R 20261126 Claude Code

  // @AI-Begin F1a2B 20261126 Claude Code
  /**
   * 读输出：优先用 handle.collected 的累计缓冲，拿不到再退回事件累计。
   *
   * `@deepseek-ai/dsh-subprocess` 的 `readFrom(0)` 返回的是
   * `{ text, nextOffset, lossy }` 对象，不是字符串；早期测试桩/兼容实现可能直接
   * 返回 string / Buffer。两种形态都要接住，否则 CLI 的 JSON 会被转成
   * "[object Object]"，status/query/callers 等路由全部退化成空结果。
   *
   * @param {object} handle 子进程 handle
   * @param {'stdout'|'stderr'} which 通道
   * @param {string[]} fallbackChunks 事件累计的 chunk
   * @returns {{ text: string, lossy: boolean }} 文本与是否因缓冲上限被截断
   */
  function readOutput(handle, which, fallbackChunks) {
    try {
      const reader = handle?.collected?.[which];
      if (typeof reader?.readFrom === 'function') {
        const value = reader.readFrom(0);
        if (typeof value === 'string') return { text: value, lossy: false };
        if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
          return { text: toText(value), lossy: false };
        }
        if (value instanceof ArrayBuffer) {
          return { text: utf8.decode(new Uint8Array(value)), lossy: false };
        }
        // 只有带字符串 text 的对象才算读到；缺 text 时继续走事件累计兜底，
        // 否则 provider 形态漂移会把已经收到的 chunk 也一起吞掉。
        if (typeof value === 'object' && value !== null && typeof value.text === 'string') {
          return { text: value.text, lossy: value.lossy === true };
        }
      }
    } catch {
      // 读取失败（handle 已释放）时退回事件累计，至少拿到部分输出。
    }
    return { text: fallbackChunks.join(''), lossy: false };
  }
  // @AI-End F1a2B 20261126 Claude Code

  // @AI-Begin C5g9S 20261126 Claude Code
  /**
   * 运行一次 codegraph 命令。
   *
   * @param {object} request
   * @param {string} request.path 工作目录（必须是已存在目录）
   * @param {string[]} [request.args] 子命令与参数
   * @param {number} [request.timeoutMs] 超时；0 = 不限时；缺省用 config.cliTimeoutMs
   * @param {AbortSignal} [request.signal] 外部取消信号（DSH 工具中断）
   * @returns {Promise<object>} 见契约 §3.3
   */
  async function run(request) {
    const startedAt = Date.now();
    const target = typeof request?.path === 'string' ? request.path : '';
    const args = Array.isArray(request?.args) ? request.args.map(String) : [];
    const base = {
      ok: false,
      exitCode: null,
      signal: null,
      stdout: '',
      stderr: '',
      durationMs: 0,
      timedOut: false,
      cancelled: false,
      argv: [],
      layout: resolved?.layout ?? '',
    };

    // cwd 不存在直接失败：spawn 的 ENOENT 会伪装成「命令没装」，非常难排查。
    if (target === '' || !isDirectory(target)) {
      return { ...base, durationMs: Date.now() - startedAt, error: 'path not found' };
    }

    let argv;
    try {
      const prepared = await prepare({ args, signal: request?.signal });
      argv = prepared.argv;
      base.argv = argv;
      base.layout = prepared.resolved.layout;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      resolveError = detail;
      return { ...base, durationMs: Date.now() - startedAt, error: detail };
    }

    const timeoutMs = Number.isFinite(request?.timeoutMs) ? Number(request.timeoutMs) : Number(config.cliTimeoutMs);
    const controller = new AbortController();
    const external = request?.signal;
    const onExternalAbort = () => controller.abort();
    if (external?.aborted === true) controller.abort();
    else if (typeof external?.addEventListener === 'function') {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }

    let handle;
    const stdoutChunks = [];
    const stderrChunks = [];
    const id = nextId++;
    try {
      handle = subprocess.spawn({
        argv,
        cwd: target,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: STDOUT_MAX_BYTES },
          stderr: { maxBytes: STDERR_MAX_BYTES },
        },
        graceMs: GRACE_MS,
        signal: controller.signal,
      });
    } catch (error) {
      if (typeof external?.removeEventListener === 'function') external.removeEventListener('abort', onExternalAbort);
      const detail = error instanceof Error ? error.message : String(error);
      lastFailure = { argv, exitCode: null, stderrTail: detail.slice(-FAILURE_TAIL_BYTES), at: Date.now() };
      return { ...base, durationMs: Date.now() - startedAt, error: detail };
    }

    const entry = { path: target, startedAt, args, controller, handle };
    active.set(id, entry);

    let timedOut = false;
    let cancelled = false;
    const terminate = (reason) => {
      if (reason === 'timeout') timedOut = true;
      else cancelled = true;
      try {
        handle.terminate();
      } catch {
        // handle 可能已退出；忽略，done 会给出真实结局。
      }
    };
    const timer = timeoutMs > 0
      ? setTimeout(() => terminate('timeout'), timeoutMs)
      : undefined;
    const onAbort = () => terminate('cancel');
    if (controller.signal.aborted === true) onAbort();
    else if (typeof controller.signal.addEventListener === 'function') {
      controller.signal.addEventListener('abort', onAbort, { once: true });
    }

    // 事件累计是 readFrom 不可用时的兜底；正常路径不会重复计数（只取其一）。
    handle.stdout?.on?.('data', (chunk) => stdoutChunks.push(toText(chunk)));
    handle.stderr?.on?.('data', (chunk) => stderrChunks.push(toText(chunk)));

    let exit;
    try {
      // timeoutMs === 0 表示不限时：此时不能套 EXIT_WAIT_MS，否则「不限时」会
      // 悄悄变成 8s 上限，长仓库的 index 会被误判为失败。
      exit = timeoutMs > 0
        ? await waitExit(handle, timeoutMs + EXIT_WAIT_MS)
        : await handle.done.then((value) => value ?? {}).catch((error) => ({ error }));
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      controller.signal.removeEventListener?.('abort', onAbort);
      if (typeof external?.removeEventListener === 'function') external.removeEventListener('abort', onExternalAbort);
      active.delete(id);
    }

    // @AI-Begin F2c3D 20261126 Claude Code
    // readFrom 返回对象时要取 .text；lossy 只追加诊断，不改 ok（整段输出仍可用，
    // 只是末尾可能因缓冲上限缺内容）。
    const stdoutRead = readOutput(handle, 'stdout', stdoutChunks);
    const stderrRead = readOutput(handle, 'stderr', stderrChunks);
    const stdout = stdoutRead.text;
    // stderrText 保持通道原文，截断诊断只进对外可见的 stderr；否则失败命令的
    // error / lastFailure 会被诊断行顶掉，真实退出原因反而丢失。
    const stderrText = stderrRead.text;
    let stderr = stderrText;
    const lossyChannels = [];
    if (stdoutRead.lossy === true) lossyChannels.push('stdout');
    if (stderrRead.lossy === true) lossyChannels.push('stderr');
    if (lossyChannels.length > 0) {
      const note = '[dsh-codegraph] ' + lossyChannels.join('/')
        + ' 输出超过缓冲上限，已截断（readFrom lossy=true）';
      stderr = stderr === '' ? note : stderr.replace(/\n?$/, '\n') + note;
    }
    // @AI-End F2c3D 20261126 Claude Code
    // 有了 done 的结果就以它为准：terminate 之后 handle.exitCode 可能还是旧值，
    // 回退过去会把「被信号杀掉」误报成 exit 0。
    const exitCode = exit !== undefined
      ? (typeof exit.exitCode === 'number' ? exit.exitCode : null)
      : (typeof handle.exitCode === 'number' ? handle.exitCode : null);
    const exitSignal = typeof exit?.signal === 'string' ? exit.signal : null;
    const ok = exit !== undefined && exit?.error === undefined && exitCode === 0 && !timedOut && !cancelled;

    let error = '';
    if (timedOut) error = `timeout after ${timeoutMs}ms`;
    else if (cancelled) error = 'cancelled';
    else if (ok !== true) {
      // @AI-Begin Fn6f7 20261126 Claude Code
      const tail = stderrText.trim();
      // @AI-End Fn6f7 20261126 Claude Code
      error = tail === '' ? `codegraph exited with code ${exitCode === null ? 'unknown' : exitCode}` : tail;
    }

    if (ok !== true) {
      lastFailure = {
        argv,
        exitCode,
        // @AI-Begin Fr0j1 20261126 Claude Code
        stderrTail: stderrText.slice(-FAILURE_TAIL_BYTES),
        // @AI-End Fr0j1 20261126 Claude Code
        at: Date.now(),
      };
    }

    return {
      ok,
      exitCode,
      signal: exitSignal,
      stdout,
      stderr,
      durationMs: Date.now() - startedAt,
      timedOut,
      cancelled,
      argv,
      layout: resolved?.layout ?? '',
      ...(error === '' ? {} : { error }),
    };
  }
  // @AI-End C5g9S 20261126 Claude Code

  // @AI-Begin C6h0T 20261126 Claude Code
  /**
   * 取消进行中的调用。
   * @param {string} [path] 只取消该目录；省略表示全部
   * @returns {number} 实际取消的数量
   */
  function cancel(path) {
    const filter = typeof path === 'string' && path !== '' ? path : undefined;
    let count = 0;
    for (const entry of active.values()) {
      if (filter !== undefined && entry.path !== filter) continue;
      try {
        entry.controller.abort();
        count += 1;
      } catch {
        // 已结束的调用 abort 是空操作。
      }
    }
    return count;
  }

  /** 进行中的调用清单（面板「运行中」提示与诊断用）。 */
  function list() {
    return [...active.values()].map((entry) => ({
      path: entry.path,
      startedAt: entry.startedAt,
      args: [...entry.args],
    }));
  }

  return {
    run,
    cancel,
    list,
    get lastFailure() {
      return lastFailure;
    },
    get layout() {
      return resolved?.layout ?? '';
    },
    get command() {
      return config.command;
    },
    get resolveError() {
      return resolveError;
    },
    /** 探测失败后允许下一次重新解析（用户可能刚改完 PATH）。 */
    reset() {
      resolved = undefined;
      resolveError = '';
    },
  };
}
// @AI-End C6h0T 20261126 Claude Code

// @AI-Begin C7i1U 20261126 Claude Code
/**
 * 跑一次 `<command> --version` 并把结果收敛成面板用的探测快照。
 *
 * 探测失败不代表插件坏了：/status 仍靠文件系统给 indexState，只有「需要 CLI」
 * 的路由会以 ok:false 说明原因。`layout` 无论成败都尽量上报，方便区分
 * 「没装」与「装了但只能走 cmd 壳」。
 *
 * @param {object} options
 * @param {ReturnType<typeof createCliRunner>} options.runner CLI 运行器
 * @param {object} options.config 行配置
 * @param {object | null} [options.logger] 日志器
 * @returns {Promise<{ available: boolean|null, version: string, error: string, layout: string, probedAt: number }>}
 */
export async function probeCli({ runner, config, logger }) {
  const probedAt = Date.now();
  // 探测本身不该占用完整的索引超时；最多等 30s。
  const timeoutMs = config.cliTimeoutMs > 0 ? Math.min(config.cliTimeoutMs, 30000) : 30000;
  runner.reset();
  let result;
  try {
    result = await runner.run({ path: homedir(), args: ['--version'], timeoutMs });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { available: false, version: '', error: detail, layout: runner.layout, probedAt };
  }
  const layout = result.layout || runner.layout;
  if (result.ok === true) {
    const text = `${result.stdout}\n${result.stderr}`.trim();
    const match = text.match(/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/);
    return { available: true, version: match === null ? '' : match[1], error: '', layout, probedAt };
  }
  const detail = String(result.error ?? '').trim() || 'codegraph --version 失败';
  logger?.warn?.('dsh-codegraph: CLI 探测失败：' + detail);
  return { available: false, version: '', error: detail, layout, probedAt };
}
// @AI-End C7i1U 20261126 Claude Code

/** CodeGraph 的 npm 包名（自动安装与版本查询共用）。 */
export const CODEGRAPH_PACKAGE = '@colbymchenry/codegraph';

/** npm registry 上 CodeGraph 最新版的元数据地址。 */
export const CODEGRAPH_LATEST_URL = 'https://registry.npmjs.org/@colbymchenry/codegraph/latest';

/** npm 最新版本的内存缓存时长（毫秒）。 */
const LATEST_CACHE_MS = 5 * 60 * 1000;

/** 查询 npm registry 的单次超时（毫秒）。 */
const LATEST_TIMEOUT_MS = 8000;

/** 最近一次成功查询到的最新版本；失败不写缓存。 */
let latestVersionCache = null;

/** 语义化版本号（允许可选的 v 前缀与预发布后缀）。 */
const SEMVER_PATTERN = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * 去掉版本号前的 v 前缀。
 * @param {unknown} value - 原始版本号。
 * @returns {string} 规范化后的版本号；非法输入返回空串。
 */
export function normalizeVersion(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (text === '') return '';
  return text.startsWith('v') || text.startsWith('V') ? text.slice(1) : text;
}

/**
 * 判断字符串是否为可接受的版本号（用于校验客户端提交的目标版本）。
 * @param {unknown} value - 候选版本号。
 * @returns {boolean} 是否为合法语义化版本号。
 */
export function isVersionSpec(value) {
  return typeof value === 'string' && SEMVER_PATTERN.test(value.trim());
}

/**
 * 逐段比较两个语义化版本号。
 *
 * 按点分数字段比较，缺失段按 0 处理，预发布后缀不参与比较。
 * @param {unknown} left - 版本 A。
 * @param {unknown} right - 版本 B。
 * @returns {-1 | 0 | 1} A 小于 / 等于 / 大于 B。
 */
export function compareVersions(left, right) {
  const parse = (value) => {
    if (typeof value !== 'string') return [0];
    const core = normalizeVersion(value).split('-')[0];
    if (core === '') return [0];
    return core.split('.').map((piece) => {
      const matched = /^\d+/.exec(piece.trim());
      return matched === null ? 0 : Number(matched[0]);
    });
  };
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const av = a[index] ?? 0;
    const bv = b[index] ?? 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}

/** 清空 npm 最新版本缓存（手动强制刷新与测试用）。 */
export function resetLatestVersionCache() {
  latestVersionCache = null;
}

/**
 * 查询 npm registry 上 CodeGraph 的最新版本。
 *
 * 只使用内建 fetch，不起子进程；成功结果缓存 5 分钟，force=true 时跳过缓存。
 * 网络或解析失败不抛错，返回 latest 为空串与中文 error。
 * @param {{ force?: boolean, timeoutMs?: number, cacheMs?: number, fetchImpl?: Function }} [options]
 * @returns {Promise<{ latest: string, checkedAt: number, error: string }>}
 */
export async function fetchLatestCodegraphVersion(options = {}) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const force = settings.force === true;
  const timeoutMs = Number.isFinite(Number(settings.timeoutMs)) && Number(settings.timeoutMs) > 0
    ? Number(settings.timeoutMs)
    : LATEST_TIMEOUT_MS;
  const cacheMs = Number.isFinite(Number(settings.cacheMs)) && Number(settings.cacheMs) >= 0
    ? Number(settings.cacheMs)
    : LATEST_CACHE_MS;
  const now = Date.now();

  if (force !== true && latestVersionCache !== null
    && now - latestVersionCache.checkedAt >= 0
    && now - latestVersionCache.checkedAt < cacheMs) {
    return { latest: latestVersionCache.latest, checkedAt: latestVersionCache.checkedAt, error: '' };
  }

  const fetchImpl = typeof settings.fetchImpl === 'function' ? settings.fetchImpl : globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { latest: '', checkedAt: Date.now(), error: '当前运行环境不支持 fetch，无法查询 npm 最新版本' };
  }

  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
  const init = { headers: { accept: 'application/json', 'cache-control': 'no-cache' } };
  if (signal !== undefined) init.signal = signal;

  let response;
  try {
    response = await fetchImpl(CODEGRAPH_LATEST_URL, init);
  } catch (error) {
    const timedOut = error !== null && typeof error === 'object' && error.name === 'TimeoutError';
    const detail = error instanceof Error ? error.message : String(error ?? '');
    return {
      latest: '',
      checkedAt: Date.now(),
      error: timedOut
        ? '查询 npm 最新版本超时（' + String(timeoutMs) + 'ms）'
        : '查询 npm 最新版本失败：' + detail,
    };
  }

  if (response === null || typeof response !== 'object' || response.ok !== true) {
    const status = response !== null && typeof response === 'object' ? response.status : undefined;
    return {
      latest: '',
      checkedAt: Date.now(),
      error: 'npm registry 返回异常状态（HTTP ' + String(status ?? '未知') + '）',
    };
  }

  let body;
  try {
    body = await response.json();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error ?? '');
    return {
      latest: '',
      checkedAt: Date.now(),
      error: 'npm registry 返回内容不是合法 JSON：' + detail,
    };
  }
  const latest = body !== null && typeof body === 'object' && typeof body.version === 'string'
    ? normalizeVersion(body.version)
    : '';
  if (latest === '') {
    return { latest: '', checkedAt: Date.now(), error: 'npm registry 返回内容缺少版本号' };
  }
  const checkedAt = Date.now();
  latestVersionCache = { latest, checkedAt };
  return { latest, checkedAt, error: '' };
}

/**
 * 从 handle 读取一个输出通道的文本（优先 collected，缺失时退回事件累计）。
 * @param {object} handle - ctx.subprocess.spawn 返回的 handle。
 * @param {'stdout' | 'stderr'} which - 输出通道。
 * @param {string[]} chunks - data 事件累计的文本块。
 * @returns {string} 输出文本。
 */
function readChannelText(handle, which, chunks) {
  try {
    const reader = handle?.collected?.[which];
    if (typeof reader?.readFrom === 'function') {
      const value = reader.readFrom(0);
      if (typeof value === 'string') return value;
      if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return toText(value);
      if (value instanceof ArrayBuffer) return toText(new Uint8Array(value));
      if (value !== null && typeof value === 'object' && typeof value.text === 'string') return value.text;
    }
  } catch {
    // 读取失败（handle 已释放）时继续使用事件累计。
  }
  return chunks.join('');
}

/**
 * 运行一次安装/更新命令并等待结束；用于 npm 安装等不能走 codegraph CLI 运行器的场景。
 * @param {{ subprocess: object | null, argv: string[], cwd?: string, timeoutMs?: number, logger?: object | null }} options
 * @returns {Promise<{ ok: boolean, exitCode: number | null, stdout: string, stderr: string, error: string, timedOut: boolean, durationMs: number, argv: string[] }>}
 */
export async function runArgv({ subprocess, argv, cwd, timeoutMs = 0, logger }) {
  const startedAt = Date.now();
  const args = Array.isArray(argv) ? argv.map(String) : [];
  const base = {
    ok: false,
    exitCode: null,
    stdout: '',
    stderr: '',
    error: '',
    timedOut: false,
    durationMs: 0,
    argv: args,
  };
  if (typeof subprocess?.spawn !== 'function') {
    return { ...base, error: '当前宿主没有 subprocess 服务，无法执行安装或更新' };
  }
  let handle;
  try {
    handle = subprocess.spawn({
      argv: args,
      cwd: typeof cwd === 'string' && cwd !== '' ? cwd : homedir(),
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: STDOUT_MAX_BYTES },
        stderr: { maxBytes: STDERR_MAX_BYTES },
      },
      graceMs: GRACE_MS,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error ?? '');
    logger?.warn?.('dsh-codegraph: 启动安装命令失败：' + detail);
    return { ...base, durationMs: Date.now() - startedAt, error: detail };
  }

  const stdoutChunks = [];
  const stderrChunks = [];
  handle.stdout?.on?.('data', (chunk) => stdoutChunks.push(toText(chunk)));
  handle.stderr?.on?.('data', (chunk) => stderrChunks.push(toText(chunk)));

  const donePromise = Promise.resolve(handle.done).then((value) => value ?? {}).catch((error) => ({ error }));
  let exit;
  let timedOut = false;
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    let timer;
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs);
    });
    exit = await Promise.race([donePromise, timeoutPromise]);
    clearTimeout(timer);
    if (exit === undefined) {
      timedOut = true;
      try {
        handle.terminate?.();
      } catch {
        // 进程可能已经退出；忽略，继续等 done 或超时。
      }
      let graceTimer;
      const gracePromise = new Promise((resolve) => {
        graceTimer = setTimeout(() => resolve(undefined), EXIT_WAIT_MS);
      });
      exit = await Promise.race([donePromise, gracePromise]);
      clearTimeout(graceTimer);
    }
  } else {
    exit = await donePromise;
  }

  const stdout = readChannelText(handle, 'stdout', stdoutChunks);
  const stderr = readChannelText(handle, 'stderr', stderrChunks);
  const exitCode = exit !== undefined
    ? (typeof exit.exitCode === 'number' ? exit.exitCode : null)
    : (typeof handle.exitCode === 'number' ? handle.exitCode : null);
  const ok = exit !== undefined && exit.error === undefined && exitCode === 0 && !timedOut;
  let error = '';
  if (timedOut) error = 'timeout after ' + String(timeoutMs) + 'ms';
  else if (exit?.error !== undefined) {
    error = exit.error instanceof Error ? exit.error.message : String(exit.error ?? '');
  } else if (!ok) {
    const tail = stderr.trim();
    error = tail === '' ? '命令退出码 ' + String(exitCode === null ? 'unknown' : exitCode) : tail;
  }
  return {
    ok,
    exitCode,
    stdout,
    stderr,
    error,
    timedOut,
    durationMs: Date.now() - startedAt,
    argv: args,
  };
}

/**
 * 构造 npm 安装 CodeGraph 的 argv。
 *
 * Windows 上 npm 实际是 .cmd 脚本，必须经 cmd.exe /d /s /c 启动；POSIX 直接执行。
 * @param {{ subprocess: object | null, version?: string, platform?: string }} options
 * @returns {Promise<string[]>} 可直接交给 subprocess.spawn 的 argv。
 */
export async function buildNpmInstallArgv({ subprocess, version, platform = process.platform }) {
  if (typeof subprocess?.resolveExecutable !== 'function') {
    throw new Error('当前宿主没有 subprocess 服务，无法自动安装 CodeGraph');
  }
  let npmPath;
  try {
    npmPath = await subprocess.resolveExecutable('npm');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error ?? '');
    throw new Error(
      '未找到 npm，无法自动安装 CodeGraph：' + detail
      + '。请先安装 Node.js / npm，或手动执行 npm i -g ' + CODEGRAPH_PACKAGE + '@latest',
    );
  }
  if (typeof npmPath !== 'string' || npmPath.trim() === '') {
    throw new Error('未找到 npm，无法自动安装 CodeGraph。请先安装 Node.js / npm，或手动执行 npm i -g ' + CODEGRAPH_PACKAGE + '@latest');
  }
  const specVersion = typeof version === 'string' && isVersionSpec(version) ? normalizeVersion(version) : 'latest';
  const args = ['install', '-g', CODEGRAPH_PACKAGE + '@' + specVersion];
  const resolved = npmPath.trim();
  if (platform === 'win32') {
    if (/\.(exe|com)$/i.test(resolved)) return [resolved, ...args];
    // 解析结果可能是不带扩展名的 POSIX 风格 npm 脚本；cmd.exe 需按命令名
    // 通过 PATHEXT 解析到 npm.cmd，不能直接引用那个无扩展名文件。
    const base = resolved.split(/[\\/]/).pop() ?? '';
    const exe = /\.(cmd|bat)$/i.test(resolved) && /[\\/]/.test(resolved)
      ? resolved
      : (base.toLowerCase() === 'npm' ? 'npm' : resolved);
    return buildArgv({ exe, layout: 'cmd-shell' }, args);
  }
  return [resolved, ...args];
}

/**
 * 通过 npm 全局安装 CodeGraph CLI。
 * @param {{ subprocess: object | null, version?: string, timeoutMs?: number, platform?: string, logger?: object | null, cwd?: string }} options
 * @returns {Promise<object>} 与 runArgv 相同形状的结果。
 */
export async function installCodegraphCli({ subprocess, version, timeoutMs = 0, platform = process.platform, logger, cwd }) {
  let argv;
  try {
    argv = await buildNpmInstallArgv({ subprocess, version, platform });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error ?? '');
    return {
      ok: false,
      exitCode: null,
      stdout: '',
      stderr: '',
      error: detail,
      timedOut: false,
      durationMs: 0,
      argv: [],
    };
  }
  return runArgv({ subprocess, argv, cwd: cwd ?? homedir(), timeoutMs, logger });
}

/**
 * 识别 Windows 独立安装包布局（`<installDir>\current\bin\codegraph.cmd`）。
 *
 * Windows 上独立包更新不能沿用上游 `codegraph upgrade` 的原地 Copy-Item：
 * 运行中的 MCP 服务 / daemon 会锁住 `lib\kernel\codegraph-kernel.node`，Copy-Item
 * 覆盖失败时还会留下 `node.exe` 已被改名、旧内核仍在的半损坏目录。识别出该布局后
 * 改走「下载新包 → 整目录原子换名」的更新路径，旧进程继续持有已改名的旧目录即可。
 * @param {{ subprocess: object | null, command?: string, platform?: string, exists?: (path: string) => boolean }} options
 * @returns {Promise<{ root: string, shim: string } | null>} 命中的独立安装根目录或 null。
 */
export async function detectWindowsCodegraphBundle({
  subprocess,
  command,
  platform = process.platform,
  exists = existsSync,
}) {
  if (platform !== 'win32') return null;
  let shim = typeof command === 'string' && command.trim() !== '' ? command.trim() : 'codegraph';
  if (pathWin32.isAbsolute(shim) !== true) {
    if (typeof subprocess?.resolveExecutable !== 'function') return null;
    try {
      shim = await subprocess.resolveExecutable(shim);
    } catch {
      return null;
    }
  }
  if (typeof shim !== 'string' || /\.(cmd|bat)$/i.test(shim.trim()) !== true) return null;
  const normalizedShim = pathWin32.normalize(shim.trim());
  const bundleRoot = pathWin32.dirname(pathWin32.dirname(normalizedShim));
  if (pathWin32.basename(bundleRoot).toLowerCase() !== 'current') return null;
  if (exists(pathWin32.join(bundleRoot, 'node.exe')) !== true) return null;
  if (exists(pathWin32.join(bundleRoot, 'lib', 'dist', 'bin', 'codegraph.js')) !== true) return null;
  return { root: bundleRoot, shim: normalizedShim };
}

/** 把字符串转成 PowerShell 单引号字面量（内部单引号翻倍）。 */
function quotePowerShell(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

/**
 * 生成 Windows 独立包更新的 PowerShell 脚本。
 *
 * 脚本顺序：下载指定版本 zip → 解压并校验包版本与入口文件 → 将现 `current` 整目录
 * 改名备份 → 将新解压目录移入 `current` → 用新目录 `codegraph.cmd --version` 冒烟。
 * 冒烟失败会把新目录改名移开并把备份目录改回 `current`；成功时保留备份目录供仍持有
 * 旧文件的运行中进程继续使用（也便于人工回滚）。
 * @param {{ bundleRoot: string, version: string, arch?: string, url?: string }} options
 * @returns {string} PowerShell 脚本文本。
 */
export function buildWindowsBundleUpdateScript({ bundleRoot, version, arch = process.arch, url }) {
  const normalizedVersion = normalizeVersion(version);
  const archName = arch === 'arm64' ? 'arm64' : 'x64';
  const target = 'codegraph-win32-' + archName;
  const downloadUrl = typeof url === 'string' && url !== ''
    ? url
    : 'https://github.com/colbymchenry/codegraph/releases/download/v' + normalizedVersion + '/' + target + '.zip';
  const dest = pathWin32.normalize(String(bundleRoot)).replace(/[\\/]+$/, '');
  const curName = pathWin32.basename(dest);
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "$WarningPreference = 'SilentlyContinue'",
    "$InformationPreference = 'SilentlyContinue'",
    '$dest = ' + quotePowerShell(dest),
    '$curName = ' + quotePowerShell(curName),
    '$version = ' + quotePowerShell(normalizedVersion),
    '$target = ' + quotePowerShell(target),
    '$url = ' + quotePowerShell(downloadUrl),
    "$tmp = Join-Path $env:TEMP ('dsh-cg-up-' + [guid]::NewGuid().ToString('N'))",
    "$zip = Join-Path $tmp 'codegraph.zip'",
    "$stage = Join-Path $tmp 'stage'",
    "$src = Join-Path $stage $target",
    '$backup = $null',
    '$swapped = $false',
    'try {',
    '  New-Item -ItemType Directory -Force -Path $tmp | Out-Null',
    '  Write-Output ("Downloading " + $url)',
    '  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip',
    '  Write-Output ("Extracting " + $version)',
    '  Expand-Archive -LiteralPath $zip -DestinationPath $stage -Force',
    '  if (-not (Test-Path -LiteralPath $src)) { $src = $stage }',
    "  if (-not (Test-Path -LiteralPath (Join-Path $src 'node.exe'))) { throw 'downloaded bundle is missing node.exe' }",
    "  if (-not (Test-Path -LiteralPath (Join-Path $src 'lib\\dist\\bin\\codegraph.js'))) { throw 'downloaded bundle is missing lib\\dist\\bin\\codegraph.js' }",
    "  $pkgPath = Join-Path $src 'lib\\package.json'",
    '  if (Test-Path -LiteralPath $pkgPath) {',
    '    $pkg = Get-Content -LiteralPath $pkgPath -Raw | ConvertFrom-Json',
    "    if ($pkg.version -and ([string]$pkg.version -ne $version)) { throw ('downloaded bundle version ' + [string]$pkg.version + ' != ' + $version) }",
    '  }',
    '  if (-not (Test-Path -LiteralPath $dest)) { throw ("CodeGraph install directory not found: " + $dest) }',
    '  $parent = Split-Path -Path $dest -Parent',
    "  $backupName = $curName + '.old-' + [guid]::NewGuid().ToString('N')",
    '  $backup = Join-Path $parent $backupName',
    '  Write-Output ("Swapping " + $dest)',
    '  Rename-Item -LiteralPath $dest -NewName $backupName',
    '  $swapped = $true',
    '  try {',
    '    Move-Item -LiteralPath $src -Destination $dest',
    '  } catch {',
    '    Rename-Item -LiteralPath $backup -NewName $curName',
    '    $swapped = $false',
    '    $backup = $null',
    '    throw',
    '  }',
    "  $probe = & (Join-Path $dest 'bin\\codegraph.cmd') --version 2>&1",
    '  $probeCode = $LASTEXITCODE',
    '  $probeText = (($probe | Out-String).Trim())',
    '  if ($probeCode -ne 0 -or ($probeText -notmatch [regex]::Escape($version))) {',
    "    throw ('new bundle smoke check failed (exit ' + $probeCode + '): ' + $probeText)",
    '  }',
    "  Write-Output ('UPGRADE_OK ' + $probeText)",
    "  Write-Output ('BACKUP ' + $backup)",
    '  $backup = $null',
    '} catch {',
    '  $message = $_.Exception.Message',
    '  if ($swapped -and $backup -and (Test-Path -LiteralPath $backup)) {',
    '    try {',
    "      $failedName = $curName + '.failed-' + [guid]::NewGuid().ToString('N')",
    '      if (Test-Path -LiteralPath $dest) { Rename-Item -LiteralPath $dest -NewName $failedName }',
    '      Rename-Item -LiteralPath $backup -NewName $curName',
    "      Write-Output ('ROLLED_BACK ' + $backup)",
    '      try {',
    '        $failedPath = Join-Path $parent $failedName',
    '        if (Test-Path -LiteralPath $failedPath) { Remove-Item -LiteralPath $failedPath -Recurse -Force -ErrorAction SilentlyContinue }',
    '      } catch { }',
    '    } catch {',
    "      Write-Output ('ROLLBACK_FAILED ' + $_.Exception.Message + ' backup=' + $backup)",
    '    }',
    '  }',
    "  [Console]::Error.WriteLine('UPGRADE_ERROR: ' + $message)",
    '  exit 1',
    '} finally {',
    '  if (Test-Path -LiteralPath $tmp) {',
    '    try { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue } catch { }',
    '  }',
    '}',
  ].join('\r\n');
}

/**
 * 在 Windows 上原子更新独立安装包布局的 CodeGraph。
 *
 * @param {{ subprocess: object | null, bundleRoot: string, version: string, timeoutMs?: number, logger?: object | null, arch?: string, url?: string, cwd?: string }} options
 * @returns {Promise<object>} 与 runArgv 相同形状的结果。
 */
export async function runWindowsBundleUpdate({
  subprocess,
  bundleRoot,
  version,
  timeoutMs = 0,
  logger,
  arch = process.arch,
  url,
  cwd,
}) {
  const failure = (message) => ({
    ok: false,
    exitCode: null,
    stdout: '',
    stderr: '',
    error: message,
    timedOut: false,
    durationMs: 0,
    argv: [],
  });
  if (typeof bundleRoot !== 'string' || bundleRoot.trim() === '') {
    return failure('未找到 CodeGraph 独立安装目录，无法执行 Windows 原子更新');
  }
  if (isVersionSpec(version) !== true) {
    return failure('更新目标版本号不合法：' + String(version ?? ''));
  }
  const script = buildWindowsBundleUpdateScript({
    bundleRoot: bundleRoot.trim(),
    version: normalizeVersion(version),
    arch,
    url,
  });
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const argv = [
    'powershell.exe',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    encoded,
  ];
  return runArgv({ subprocess, argv, cwd: cwd ?? homedir(), timeoutMs, logger });
}
