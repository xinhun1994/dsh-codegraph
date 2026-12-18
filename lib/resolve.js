// @AI-Begin R1a7K 20261126 Claude Code
/**
 * `command` → 可直接交给 ctx.subprocess.spawn 的 argv（契约 §3.2）。
 *
 * 为什么必须重写上游的 `resolveArgv()`：上游只认 npm 全局布局，而本机实测的
 * codegraph 是「独立安装包」布局：
 *   <root>\bin\codegraph.cmd
 *   <root>\node.exe
 *   <root>\lib\dist\bin\codegraph.js
 * 两种布局都要支持，都探测不到时才回退 `cmd.exe /d /s /c`（这是合法路径，不是
 * 静默降级，`/settings` 的 `cli.layout` 会如实上报）。
 *
 * 注意：本文件只做「怎么启动」的决策，不负责超时/取消/输出收集（见 lib/cli.js）。
 */
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
// @AI-End R1a7K 20261126 Claude Code

// @AI-Begin R2b8L 20261126 Claude Code
/** 是否为 Windows 批处理 shim（不能直接 spawn 的那种）。 */
function isShim(path) {
  return /\.(cmd|bat)$/i.test(String(path ?? ''));
}

/**
 * 按 cmd.exe 的规则转义一个参数。
 *
 * 只有含空白或 cmd 元字符时才加外层双引号；内部引号翻倍是 cmd 认可的形式。
 * 不加引号会导致带空格的安装路径被 cmd 拆成多个参数，加上引号后 `^` 等字符
 * 在引号内按字面量处理，不再需要额外转义。
 *
 * @param {unknown} value 原始参数。
 * @returns {string} 可拼进 `cmd.exe /d /s /c` 命令串的形式。
 */
export function quoteForCmd(value) {
  const text = String(value ?? '');
  if (text === '') return '""';
  if (!/[\s"&|<>^()]/.test(text)) return text;
  return '"' + text.replace(/"/g, '""') + '"';
}
// @AI-End R2b8L 20261126 Claude Code

// @AI-Begin R3c9M 20261126 Claude Code
/**
 * 探测 shim 旁边的 Node 运行时与入口脚本。
 *
 * 返回 `node-entry` 表示绕开 shim 直接起 node：这既避开「.cmd 不能 spawn」的
 * 限制，也让 DSH 的 terminate 能直接命中真实进程（shim 只是 cmd.exe 的壳）。
 *
 * @param {string} shim `.cmd` / `.bat` 绝对路径。
 * @returns {{ exe: string, entry: string, layout: 'node-entry' } | undefined} 命中的布局。
 */
function probeNodeEntry(shim) {
  const shimDir = dirname(shim);

  // 布局一：独立安装包。shim 在 <root>\bin，node.exe 与 lib\dist\bin\codegraph.js 在 <root>。
  const standaloneRoot = resolve(shimDir, '..');
  const standaloneNode = join(standaloneRoot, 'node.exe');
  const standaloneEntry = join(standaloneRoot, 'lib', 'dist', 'bin', 'codegraph.js');
  if (existsSync(standaloneNode) && existsSync(standaloneEntry)) {
    return { exe: standaloneNode, entry: standaloneEntry, layout: 'node-entry' };
  }

  // 布局二：npm 全局安装。shim 在 <prefix>，平台包在
  // <prefix>\node_modules\@colbymchenry\codegraph\node_modules\@colbymchenry\codegraph-<platform>-<arch>。
  const platformPackage = join(
    shimDir,
    'node_modules',
    '@colbymchenry',
    'codegraph',
    'node_modules',
    '@colbymchenry',
    `codegraph-${process.platform}-${process.arch}`,
  );
  const npmNode = join(platformPackage, 'node.exe');
  const npmEntry = join(platformPackage, 'lib', 'dist', 'bin', 'codegraph.js');
  if (existsSync(npmNode) && existsSync(npmEntry)) {
    return { exe: npmNode, entry: npmEntry, layout: 'node-entry' };
  }

  return undefined;
}
// @AI-End R3c9M 20261126 Claude Code

// @AI-Begin R4d0N 20261126 Claude Code
/**
 * 把配置里的 `command` 解析成「怎么启动 codegraph」。
 *
 * 规则与顺序见契约 §3.2：
 *  1. 空 → 默认 `codegraph`；
 *  2. 绝对路径且不是 .cmd/.bat → native；
 *  3. 命中 .cmd/.bat → 独立安装布局 → npm 布局 → cmd-shell；
 *  4. POSIX 普通可执行文件 → 直接执行（layout 'path'）；
 *  5. `resolveExecutable` 失败 → 抛带中文可复制提示的错误。
 *
 * @param {object} subprocess ctx.subprocess（只用 `resolveExecutable`）。
 * @param {{ command?: string, signal?: AbortSignal }} [options] 配置与取消信号。
 * @returns {Promise<{ exe: string, layout: 'native'|'node-entry'|'cmd-shell'|'path', entry?: string }>} 解析结果。
 */
export async function resolveCommand(subprocess, options = {}) {
  const raw = typeof options.command === 'string' ? options.command.trim() : '';
  const command = raw === '' ? 'codegraph' : raw;

  // 规则 2：显式绝对路径且不是批处理 shim，直接执行。不要再去 resolveExecutable，
  // 否则一个其实不存在的路径会被改写成 PATH 上的同名命令，排查时非常误导。
  if (isAbsolute(command) && !isShim(command)) {
    return { exe: command, layout: 'native' };
  }

  let resolvedPath = command;
  if (!isAbsolute(command)) {
    if (typeof subprocess?.resolveExecutable !== 'function') {
      throw new Error(
        'codegraph not found：当前宿主没有 subprocess 服务，无法从 PATH 解析可执行文件。'
        + '请在插件行把 command 配成绝对路径，例如 '
        + 'C:\\Users\\<你>\\AppData\\Local\\codegraph\\current\\bin\\codegraph.cmd',
      );
    }
    try {
      resolvedPath = await subprocess.resolveExecutable(command, undefined, options.signal);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `codegraph not found on PATH（是否安装？npm i -g @colbymchenry/codegraph）。`
        + `请在插件行配置 command 为绝对路径，例如 `
        + `C:\\Users\\<你>\\AppData\\Local\\codegraph\\current\\bin\\codegraph.cmd。`
        + `原始错误：${detail}`,
      );
    }
  }

  // 规则 4：POSIX 上 resolveExecutable 一般给的就是可执行文件本身。
  if (!isShim(resolvedPath)) {
    return { exe: String(resolvedPath), layout: 'path' };
  }

  // 规则 3：批处理 shim 不能直接 spawn，先尝试绕开它。
  const nodeEntry = probeNodeEntry(String(resolvedPath));
  if (nodeEntry !== undefined) return nodeEntry;

  // 3c：两种 Node 布局都不成立时回退 cmd.exe。这是**合法**路径：宁可让 CLI 以
  // cmd 壳跑起来，也不要因为猜不中安装布局而让整个插件「不可用」。
  return { exe: String(resolvedPath), layout: 'cmd-shell' };
}
// @AI-End R4d0N 20261126 Claude Code

// @AI-Begin R5e1P 20261126 Claude Code
/**
 * 由解析结果拼出最终 argv。
 *
 * `cmd-shell` 走 `cmd.exe /d /s /c "<整条命令>"`：`/d` 跳过 AutoRun，`/s` 让 cmd
 * 只剥最外层引号，`/c` 执行后退出——这是绕开 .cmd 无法 spawn 的标准形式。
 *
 * @param {{ exe: string, layout: string, entry?: string }} resolved `resolveCommand` 的返回值。
 * @param {string[]} [args] 业务参数（如 `['serve', '--mcp']`）。
 * @returns {string[]} 完整 argv。
 */
export function buildArgv(resolved, args) {
  const rest = Array.isArray(args) ? args.map((value) => String(value)) : [];
  if (resolved?.layout === 'node-entry') {
    return [resolved.exe, resolved.entry, ...rest];
  }
  if (resolved?.layout === 'cmd-shell') {
    const line = [resolved.exe, ...rest].map(quoteForCmd).join(' ');
    return ['cmd.exe', '/d', '/s', '/c', line];
  }
  return [resolved?.exe, ...rest];
}
// @AI-End R5e1P 20261126 Claude Code
