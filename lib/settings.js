// @AI-Begin S1i1U 20261126 Claude Code
/**
 * 运行期设置（契约 §3.4）。
 *
 * 为什么单独存一份 settings.json 而不是写回 profile 的 cordis.patch.yml：
 * 后者属于用户，里面有别的插件的 insert 行、注释与 `!!js` 表达式，插件改写它
 * 是高风险动作（上游 hyzyn 那条路本版明确不走）。面板上的两个开关与最近项目
 * 只是插件自己的运行期偏好，放 `<DSH_HOME>/dsh-codegraph/` 下最安全。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
// @AI-End S1i1U 20261126 Claude Code

// @AI-Begin S2j2V 20261126 Claude Code
/** 最近项目列表上限：再多也不会在面板里一屏看完。 */
export const RECENT_LIMIT = 12;

/** 判断普通对象（排除 null 与数组）。 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Windows 上路径大小写不敏感；去重时统一口径。 */
function pathKey(path) {
  const absolute = resolve(path);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

/**
 * 解析 DSH_HOME：环境变量优先，缺省 `~/.dsh`。
 * @param {{ env?: object, home?: string }} [options]
 * @returns {string} DSH_HOME 绝对路径（不做存在性检查）
 */
export function resolveDshHome(options = {}) {
  const env = options.env ?? process.env;
  const fromEnv = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '';
  if (fromEnv !== '') return fromEnv;
  return join(options.home ?? homedir(), '.dsh');
}

/** settings.json 的绝对路径。 */
export function settingsFile(dshHome) {
  return join(dshHome, 'dsh-codegraph', 'settings.json');
}
// @AI-End S2j2V 20261126 Claude Code

// @AI-Begin S3k3W 20261126 Claude Code
/**
 * 把任意输入收敛成合法设置。
 *
 * 键缺失时用 `defaults`（来自行配置的 announceToAgent / usageGuidance）；损坏的
 * 单个键只丢自己，不污染其它键——设置文件被手工改坏时用户不该丢失所有偏好。
 *
 * @param {unknown} raw 文件内容或补丁
 * @param {{ announceToAgent?: boolean, usageGuidance?: boolean }} [defaults] 初始值
 * @returns {{ announceToAgent: boolean, usageGuidance: boolean, defaultPath: string, recentPaths: string[] }}
 */
export function normalizeSettings(raw, defaults = {}) {
  const input = isPlainObject(raw) ? raw : {};
  const announce = typeof defaults.announceToAgent === 'boolean' ? defaults.announceToAgent : true;
  const usage = typeof defaults.usageGuidance === 'boolean' ? defaults.usageGuidance : true;

  const recentPaths = [];
  const seen = new Set();
  for (const entry of Array.isArray(input.recentPaths) ? input.recentPaths : []) {
    if (typeof entry !== 'string' || entry.trim() === '') continue;
    const value = entry.trim();
    const key = pathKey(value);
    if (seen.has(key)) continue;
    seen.add(key);
    recentPaths.push(value);
    if (recentPaths.length >= RECENT_LIMIT) break;
  }

  return {
    announceToAgent: typeof input.announceToAgent === 'boolean' ? input.announceToAgent : announce,
    usageGuidance: typeof input.usageGuidance === 'boolean' ? input.usageGuidance : usage,
    defaultPath: typeof input.defaultPath === 'string' ? input.defaultPath.trim() : '',
    recentPaths,
  };
}
// @AI-End S3k3W 20261126 Claude Code

// @AI-Begin S4l4X 20261126 Claude Code
/**
 * 创建设置存储。
 *
 * 读取是惰性的：插件加载时不碰磁盘，第一次读 `/settings` 或 reconcile 时才读。
 * 写入走「临时文件 + rename」：进程在写一半时被杀也不会留下半截 JSON。
 *
 * @param {object} options
 * @param {string} options.dshHome DSH_HOME
 * @param {{ announceToAgent?: boolean, usageGuidance?: boolean }} [options.defaults] 初始值
 * @param {object | null} [options.logger] 日志器
 * @returns {object} `{ get, update, rememberPath, filePath, reload }`
 */
export function createSettingsStore({ dshHome, defaults, logger }) {
  const file = settingsFile(dshHome);
  let cache;
  let loadError = '';

  /** 读盘；损坏时把原文件留成 `.bak` 并回落默认值。 */
  function load() {
    if (cache !== undefined) return cache;
    if (existsSync(file) !== true) {
      cache = normalizeSettings({}, defaults);
      return cache;
    }
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      loadError = error instanceof Error ? error.message : String(error);
      logger?.warn?.('dsh-codegraph: 读取 settings.json 失败，使用默认值：' + loadError);
      cache = normalizeSettings({}, defaults);
      return cache;
    }
    try {
      cache = normalizeSettings(JSON.parse(text), defaults);
      return cache;
    } catch (error) {
      loadError = error instanceof Error ? error.message : String(error);
      // 保留现场（.bak）便于排查，同时不阻断插件：设置只是偏好，不是功能本体。
      try {
        renameSync(file, file + '.bak');
      } catch {
        // .bak 写不了（权限/占用）也不影响回落。
      }
      logger?.warn?.('dsh-codegraph: settings.json 不是合法 JSON，已备份为 .bak 并回落默认值：' + loadError);
      cache = normalizeSettings({}, defaults);
      return cache;
    }
  }

  /** 确保目录存在并原子落盘。 */
  function persist(next) {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    renameSync(tmp, file);
  }

  return {
    /** 当前设置快照（深拷贝，调用方可随意改）。 */
    get() {
      const current = load();
      return { ...current, recentPaths: [...current.recentPaths] };
    },

    /**
     * 合并并保存。只接受已知键，未知键忽略（面板/旧版本客户端不会污染文件）。
     * @param {object} patch 部分设置
     * @returns {Promise<object>} 保存后的快照
     */
    async update(patch) {
      const current = load();
      const merged = normalizeSettings({ ...current, ...(isPlainObject(patch) ? patch : {}) }, defaults);
      cache = merged;
      try {
        persist(merged);
      } catch (error) {
        // 落盘失败不回滚内存值：本次运行仍按用户刚点的开关生效，下一次加载会回旧值。
        logger?.warn?.('dsh-codegraph: 保存 settings.json 失败：'
          + (error instanceof Error ? error.message : String(error)));
      }
      return { ...merged, recentPaths: [...merged.recentPaths] };
    },

    /**
     * 记一次「查过的项目根」：去重、最近在前、上限 12。
     * @param {string} path 项目根
     * @returns {Promise<void>}
     */
    async rememberPath(path) {
      if (typeof path !== 'string' || path.trim() === '') return;
      const current = load();
      const key = pathKey(path);
      const rest = current.recentPaths.filter((entry) => pathKey(entry) !== key);
      const next = normalizeSettings({ ...current, recentPaths: [path, ...rest] }, defaults);
      cache = next;
      try {
        persist(next);
      } catch (error) {
        logger?.debug?.('dsh-codegraph: 记录最近项目失败：'
          + (error instanceof Error ? error.message : String(error)));
      }
    },

    /** 磁盘路径（诊断用）。 */
    filePath: file,

    /** 丢掉内存缓存，下次读取重新落盘（诊断/测试用）。 */
    reload() {
      cache = undefined;
    },
  };
}
// @AI-End S4l4X 20261126 Claude Code
