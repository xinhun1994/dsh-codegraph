// @AI-Begin cP9r3 20261216 Claude Code
/**
 * Agent 工具目录与挂载状态探测。
 *
 * 职责：
 * 1. 维护与 CodeGraph CLI `install/uninstall --target` 一致的外部 Agent 工具目录；
 * 2. 仅按全局（用户级）安装探测本机可用的工具，并只读检查其 MCP 配置里是否已有 codegraph 条目；
 * 3. 附带内置的 DSH 条目（DSH 由本插件随会话自动挂载，不支持手动操作）。
 *
 * 本模块只读文件系统，不启动任何子进程；CLI 调用统一由路由层通过 state.runner 完成。
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
// @AI-End cP9r3 20261216 Claude Code

// @AI-Begin dQ2s7 20261216 Claude Code
/** 与 CodeGraph CLI 目标 id 一致的外部 Agent 工具目录。 */
export const AGENT_TOOL_IDS = Object.freeze([
  'claude',
  'cursor',
  'codex',
  'opencode',
  'hermes',
  'gemini',
  'antigravity',
  'kiro',
  'dsh',
]);

/** 工具 id → 展示名（严格小写 id）。 */
const AGENT_TOOL_NAMES = Object.freeze({
  claude: 'Claude Code',
  cursor: 'Cursor',
  codex: 'Codex CLI',
  opencode: 'opencode',
  hermes: 'Hermes Agent',
  gemini: 'Gemini CLI',
  antigravity: 'Antigravity IDE',
  kiro: 'Kiro',
  dsh: 'DSH',
});
// @AI-End dQ2s7 20261216 Claude Code

// @AI-Begin eR5t1 20261216 Claude Code
/**
 * 判断 id 是否为受支持的 Agent 工具。
 * @param {unknown} id 工具 id（严格小写）
 * @returns {boolean} 是否受支持
 */
export function isKnownAgentTool(id) {
  return typeof id === 'string' && Object.hasOwn(AGENT_TOOL_NAMES, id);
}
// @AI-End eR5t1 20261216 Claude Code

// @AI-Begin fS8u4 20261216 Claude Code
/**
 * 取 Agent 工具的展示名。
 * @param {unknown} id 工具 id
 * @returns {string} 展示名；未知 id 返回空串
 */
export function agentToolName(id) {
  return isKnownAgentTool(id) ? AGENT_TOOL_NAMES[id] : '';
}
// @AI-End fS8u4 20261216 Claude Code

// @AI-Begin gT3v9 20261216 Claude Code
/**
 * 构造把 CodeGraph MCP 挂载到指定 Agent 工具的 CLI 参数（全局配置）。
 * @param {string} id 工具 id
 * @returns {string[]} `codegraph` 之后子命令参数
 */
export function agentToolMountArgs(id) {
  return ['install', '--target', String(id), '--location', 'global', '--yes'];
}
// @AI-End gT3v9 20261216 Claude Code

// @AI-Begin hU6w2 20261216 Claude Code
/**
 * 构造从指定 Agent 工具卸载 CodeGraph MCP 的 CLI 参数（保留 CLI 本体）。
 * @param {string} id 工具 id
 * @returns {string[]} `codegraph` 之后子命令参数
 */
export function agentToolUnmountArgs(id) {
  return ['uninstall', '--target', String(id), '--location', 'global', '--yes', '--keep-cli'];
}
// @AI-End hU6w2 20261216 Claude Code

// @AI-Begin iV1x6 20261216 Claude Code
/**
 * 解析 home 目录：显式注入优先，其次 USERPROFILE / HOME，最后 os.homedir()。
 * @param {object} env 环境变量对象
 * @param {unknown} home 显式注入的 home
 * @returns {string} home 路径
 */
function resolveHome(env, home) {
  if (typeof home === 'string' && home !== '') return home;
  const source = env !== null && typeof env === 'object' ? env : {};
  for (const candidate of [source.USERPROFILE, source.HOME]) {
    if (typeof candidate === 'string' && candidate !== '') return candidate;
  }
  try {
    return homedir();
  } catch {
    return '';
  }
}
// @AI-End iV1x6 20261216 Claude Code

// @AI-Begin jW4y8 20261216 Claude Code
/** 取非空环境变量字符串（trim 后）。 */
function envText(env, key) {
  const value = env !== null && typeof env === 'object' ? env[key] : undefined;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : '';
}

/** 取第一个存在的目录候选；都不存在时返回 undefined。 */
function firstExistingDir(candidates, safeExists) {
  for (const dir of candidates) {
    if (typeof dir === 'string' && dir !== '' && safeExists(dir)) return dir;
  }
  return undefined;
}
// @AI-End jW4y8 20261216 Claude Code

// @AI-Begin kX7z2 20261216 Claude Code
/**
 * 解析某个外部 Agent 工具的全局配置位置与可用性。
 *
 * 目录口径对齐 CodeGraph CLI 的 target.detect（仅 global 作用域）：
 * - 只检查该工具的全局安装目录 / 配置目录是否存在；
 * - 配置文件路径按各工具规则定位（opencode 优先 jsonc，其次 json，默认 jsonc）。
 *
 * @param {string} id 工具 id
 * @param {object} options `{ home, env, safeExists }`
 * @returns {{ available: boolean, configPath: string, format: 'json' | 'toml' | 'yaml' }}
 */
function resolveAgentToolConfig(id, { home, env, safeExists }) {
  if (id === 'claude') {
    const override = envText(env, 'CLAUDE_CONFIG_DIR');
    const configDir = override !== '' ? resolve(override) : join(home, '.claude');
    const configPath = override !== '' ? join(resolve(override), '.claude.json') : join(home, '.claude.json');
    return {
      available: safeExists(configDir) || safeExists(configPath),
      configPath,
      format: 'json',
    };
  }
  if (id === 'cursor') {
    const configDir = join(home, '.cursor');
    const configPath = join(configDir, 'mcp.json');
    return {
      available: safeExists(configDir) || safeExists(configPath),
      configPath,
      format: 'json',
    };
  }
  if (id === 'codex') {
    const override = envText(env, 'CODEX_HOME');
    const configDir = override !== '' ? resolve(override) : join(home, '.codex');
    const configPath = join(configDir, 'config.toml');
    return {
      available: safeExists(configDir) || safeExists(configPath),
      configPath,
      format: 'toml',
    };
  }
  if (id === 'opencode') {
    const xdgRoot = envText(env, 'XDG_CONFIG_HOME');
    const globalDir = join(xdgRoot !== '' ? xdgRoot : join(home, '.config'), 'opencode');
    const defaultDir = join(home, '.config', 'opencode');
    const appData = envText(env, 'APPDATA');
    const legacyDir = appData !== '' ? join(appData, 'opencode') : '';
    const activeDir = firstExistingDir([globalDir, defaultDir, legacyDir], safeExists)
      ?? (globalDir !== '' ? globalDir : defaultDir);
    const jsonc = join(activeDir, 'opencode.jsonc');
    const json = join(activeDir, 'opencode.json');
    const configPath = safeExists(jsonc) ? jsonc : (safeExists(json) ? json : jsonc);
    return {
      available: safeExists(globalDir) || safeExists(defaultDir)
        || (legacyDir !== '' && safeExists(legacyDir)),
      configPath,
      format: 'json',
    };
  }
  if (id === 'hermes') {
    const override = envText(env, 'HERMES_HOME');
    const overrideDir = override !== '' ? resolve(override) : '';
    const defaultDir = join(home, '.hermes');
    const activeDir = firstExistingDir([overrideDir, defaultDir], safeExists)
      ?? (override !== '' ? overrideDir : defaultDir);
    const configPath = join(activeDir, 'config.yaml');
    return {
      available: safeExists(overrideDir) || safeExists(defaultDir),
      configPath,
      format: 'yaml',
    };
  }
  if (id === 'gemini') {
    const configDir = join(home, '.gemini');
    const configPath = join(configDir, 'settings.json');
    return {
      available: safeExists(configDir) || safeExists(configPath),
      configPath,
      format: 'json',
    };
  }
  if (id === 'antigravity') {
    const unifiedDir = join(home, '.gemini', 'config');
    const legacyDir = join(home, '.gemini', 'antigravity');
    const unifiedMcp = join(unifiedDir, 'mcp_config.json');
    const legacyMcp = join(legacyDir, 'mcp_config.json');
    const migrated = safeExists(join(unifiedDir, '.migrated')) || safeExists(unifiedMcp);
    const configPath = migrated ? unifiedMcp : legacyMcp;
    return {
      available: safeExists(unifiedDir) || safeExists(legacyDir) || safeExists(configPath),
      configPath,
      format: 'json',
    };
  }
  if (id === 'kiro') {
    const configDir = join(home, '.kiro');
    const configPath = join(configDir, 'settings', 'mcp.json');
    return {
      available: safeExists(configDir) || safeExists(configPath),
      configPath,
      format: 'json',
    };
  }
  return { available: false, configPath: '', format: 'json' };
}
// @AI-End kX7z2 20261216 Claude Code

// @AI-Begin lY1a5 20261216 Claude Code
/**
 * 判断 MCP 配置正文里是否含 codegraph 条目。
 * - JSON / JSONC：匹配 `"codegraph":` 或含 `"codegraph"`；
 * - TOML / YAML：包含 `codegraph`（例如 `[mcp_servers.codegraph]`）。
 * @param {string} content 配置正文
 * @param {'json' | 'toml' | 'yaml'} format 配置格式
 * @returns {boolean} 是否已挂载
 */
function hasCodegraphEntry(content, format) {
  if (typeof content !== 'string' || content === '') return false;
  if (format === 'toml' || format === 'yaml') return content.includes('codegraph');
  return /["']codegraph["']\s*:/.test(content) || content.includes('"codegraph"');
}
// @AI-End lY1a5 20261216 Claude Code

// @AI-Begin mZ6b9 20261216 Claude Code
/**
 * 创建 Agent 工具管理器（依赖可注入，便于测试临时 home 与故障场景）。
 *
 * @param {object} [options]
 * @param {object} [options.env] 环境变量对象（默认 process.env）
 * @param {string} [options.home] 显式 home 目录
 * @param {boolean} [options.enabled] 插件总开关（决定 DSH 内置条目是否已挂载）
 * @param {(path: string) => boolean} [options.exists] 文件/目录存在探测
 * @param {(path: string) => string} [options.readFile] 文件读取
 * @param {object | null} [options.logger] 日志器
 * @returns {{ list: () => object[], has: (id: string) => boolean, catalog: () => object[] }}
 */
export function createAgentToolsManager({
  env = process.env,
  home,
  enabled = true,
  exists = existsSync,
  readFile = (file) => readFileSync(file, 'utf8'),
  logger,
} = {}) {
  const environment = env !== null && typeof env === 'object' ? env : {};
  const resolvedHome = resolveHome(environment, home);

  // @AI-Begin nA3c4 20261216 Claude Code
  /** 安全探测存在性：探测函数抛错时按不存在处理。 */
  const safeExists = (candidate) => {
    if (typeof candidate !== 'string' || candidate === '') return false;
    try {
      return Boolean(exists(candidate));
    } catch {
      return false;
    }
  };
  // @AI-End nA3c4 20261216 Claude Code

  // @AI-Begin oB8d1 20261216 Claude Code
  /** 安全读取配置正文：不存在或读取失败返回 null（视为未挂载，不抛错）。 */
  const safeRead = (file) => {
    if (typeof file !== 'string' || file === '') return null;
    try {
      const value = readFile(file);
      if (typeof value === 'string') return value;
      if (Buffer.isBuffer(value)) return value.toString('utf8');
      return String(value ?? '');
    } catch (error) {
      logger?.debug?.('dsh-codegraph: 读取 Agent 配置失败（视为未挂载）：'
        + (error instanceof Error ? error.message : String(error)));
      return null;
    }
  };
  // @AI-End oB8d1 20261216 Claude Code

  // @AI-Begin pC5e7 20261216 Claude Code
  /** 构造单个外部工具的条目；任何探测异常都退化为不可用而不是抛出。 */
  const buildExternalEntry = (id) => {
    let config;
    try {
      config = resolveAgentToolConfig(id, { home: resolvedHome, env: environment, safeExists });
    } catch {
      config = { available: false, configPath: '', format: 'json' };
    }
    const content = config.available === true ? safeRead(config.configPath) : null;
    return {
      id,
      name: agentToolName(id),
      available: config.available === true,
      mounted: content !== null && hasCodegraphEntry(content, config.format),
      builtin: false,
      configPath: config.configPath,
    };
  };
  // @AI-End pC5e7 20261216 Claude Code

  // @AI-Begin qD2f6 20261216 Claude Code
  /** 完整目录（含不可用工具），供内部与自证使用；不抛错。 */
  const catalog = () => {
    const entries = [];
    for (const id of AGENT_TOOL_IDS) {
      if (id === 'dsh') continue;
      entries.push(buildExternalEntry(id));
    }
    entries.push({
      id: 'dsh',
      name: agentToolName('dsh'),
      available: true,
      mounted: enabled === true,
      builtin: true,
      configPath: '',
    });
    return entries;
  };
  // @AI-End qD2f6 20261216 Claude Code

  // @AI-Begin rE9g3 20261216 Claude Code
  /** 只返回本机可用的 Agent 工具（DSH 内置条目始终存在）。 */
  const list = () => catalog()
    .filter((entry) => entry.available === true)
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      available: true,
      mounted: entry.mounted === true,
      builtin: entry.builtin === true,
      configPath: entry.configPath,
    }));
  // @AI-End rE9g3 20261216 Claude Code

  // @AI-Begin sF4h1 20261216 Claude Code
  /** 判断 id 是否在受支持目录中（严格小写匹配）。 */
  const has = (id) => isKnownAgentTool(id);
  // @AI-End sF4h1 20261216 Claude Code

  return { list, has, catalog };
}
// @AI-End mZ6b9 20261216 Claude Code
