// @AI-Begin C1c5N 20261126 Claude Code
/**
 * 一次性 CLI 运行器（契约 §3.3）。
 *
 * 面板上的 status / query / callers / callees / impact / node / sync / index /
 * init 都是一次性命令，和 MCP 长连接无关，所以单独一个运行器：统一走
 * `ctx.subprocess.spawn`（本机实测直接 spawn cmd.exe 会被沙箱拒绝），统一处理
 * 超时、取消、输出收集与「最近一次失败」。
 */
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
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
