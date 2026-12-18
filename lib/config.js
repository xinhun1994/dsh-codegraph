// @AI-Begin K1p4D 20261126 Claude Code
/**
 * 插件行配置 schema（契约 §3.8）。
 *
 * 为什么用「动态 import + 降级 schema」而不是照上游写静态 import：
 * `@deepseek-ai/schemastery` 只声明在 peerDependencies 里，本仓库按要求不安装依赖，
 * 而验收命令 `node -e "import('./lib/config.js')..."` 与 contract 测试都是在没有
 * node_modules 的目录里跑的。静态 import 会让整个包在自检阶段直接
 * ERR_MODULE_NOT_FOUND，连默认值都验不了。DSH 运行时一定能解析到宿主自带的
 * schemastery，所以降级分支只服务离线自检，不改变宿主侧的真实校验行为。
 */
let z;
try {
  const mod = await import('@deepseek-ai/schemastery');
  z = mod.default ?? mod;
} catch {
  z = createFallbackSchema();
}
// @AI-End K1p4D 20261126 Claude Code

// @AI-Begin K2q5E 20261126 Claude Code
/** 判断普通对象（排除 null 与数组）。 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 离线自检用的最小 schema 替身。
 *
 * 只实现本文件实际用到的链式方法（default/pattern/min/step）与「按字段取默认值」，
 * 不做范围校验：它的职责是让 `Config({})` 仍能返回一份完整默认配置，而不是模拟
 * schemastery 的校验语义。宿主侧永远走真实 schemastery。
 */
function createFallbackSchema() {
  const coerce = (kind, value, fallback) => {
    if (value === undefined || value === null) return fallback;
    if (kind === 'boolean') return typeof value === 'boolean' ? value : fallback;
    if (kind === 'string') return typeof value === 'string' ? value : fallback;
    if (kind === 'number') {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : fallback;
    }
    if (kind === 'array') return Array.isArray(value) ? value.map(String) : fallback;
    return value;
  };
  const field = (kind, fallback) => {
    const node = (value) => coerce(kind, value, fallback);
    const chain = () => node;
    node.default = (next) => field(kind, next);
    node.pattern = chain;
    node.min = chain;
    node.max = chain;
    node.step = chain;
    return node;
  };
  return {
    boolean: () => field('boolean', false),
    string: () => field('string', ''),
    number: () => field('number', 0),
    array: () => field('array', []),
    object: (shape) => (raw) => {
      const input = isPlainObject(raw) ? raw : {};
      const out = {};
      for (const [key, schema] of Object.entries(shape)) out[key] = schema(input[key]);
      return out;
    },
  };
}
// @AI-End K2q5E 20261126 Claude Code

// @AI-Begin K3r6F 20261126 Claude Code
/**
 * 行配置 schema。
 *
 * 配置是 profile 级的，一份配置服务所有项目；真正区分项目的信息来自会话工作目录。
 * `announceToAgent` / `usageGuidance` 只是 settings.json 里缺键时的初始值。
 */
export const Config = z.object({
  /** 总开关；关闭后不挂载工具、也不启动子进程。 */
  enabled: z.boolean().default(true),
  /** 工具命名空间，公开名为 `mcp__<serverName>__<tool>`。 */
  serverName: z.string().pattern(/^[A-Za-z0-9_-]{1,32}$/).default('codegraph'),
  /** codegraph 命令（可执行文件名或绝对路径）；详见 lib/resolve.js。 */
  command: z.string().default('codegraph'),
  /** 拉起 `codegraph <mcpArgs>` 作为每个项目的 MCP 子进程。 */
  mcpArgs: z.array(String).default(['serve', '--mcp']),
  /** 单次 MCP 工具调用超时；必须为正数，否则 tools.register 会拒绝该工具。 */
  toolCallTimeoutMs: z.number().min(1).default(60000),
  /** MCP 握手超时。 */
  connectTimeoutMs: z.number().min(1).default(5000),
  /** 查询类 CLI（status/query/callers/callees/impact/node）超时；0 = 不限时。 */
  cliTimeoutMs: z.number().min(0).default(60000),
  /** 索引类 CLI（sync/index/init）超时；0 = 不限时。 */
  indexTimeoutMs: z.number().min(0).default(600000),
  /** 无索引会话的重新探测间隔；0 = 每条消息都探测。 */
  watchIntervalMs: z.number().min(0).default(2000),
  /** 是否把 CodeGraph `initialize.instructions` 注入系统提示词。 */
  injectInstructions: z.boolean().default(true),
  /** 注入的指引字节上限；超限只跳过注入，不影响工具可用性。 */
  maxInstructionBytes: z.number().min(1).default(32768),
  /** 面板「插件公告」段初始开关（settings.json 中的同名键优先）。 */
  announceToAgent: z.boolean().default(true),
  /** 面板「使用指引」段初始开关（settings.json 中的同名键优先）。 */
  usageGuidance: z.boolean().default(true),
  // @AI-Begin Ta1r1 20261217 Claude Code
  /** 面板路由额外放行的来源地址 / IPv4 CIDR 数组；空数组时只认本机回环。 */
  trustedAddresses: z.array(String).default([]),
  // @AI-End Ta1r1 20261217 Claude Code
});
// @AI-End K3r6F 20261126 Claude Code

// @AI-Begin K4s7G 20261126 Claude Code
/**
 * 把行配置收敛成一份完整对象。
 *
 * 跳过 schema 校验失败（例如宿主旧版本把某个键传成字符串）而退化为「默认值 + 原值」，
 * 是为了守住「apply 绝不抛错」：配置再怪也不该让整行插件加载失败。
 *
 * @param {unknown} raw 行配置（可能为空）。
 * @returns {object} 完整配置。
 */
export function resolveConfig(raw) {
  const input = isPlainObject(raw) ? raw : {};
  try {
    return Config(input);
  } catch {
    return { ...Config({}), ...input };
  }
}
// @AI-End K4s7G 20261126 Claude Code
