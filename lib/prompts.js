// @AI-Begin M1m5Y 20261126 Claude Code
/**
 * systemPrompt 三段（契约 §3.6）。
 *
 * 三段都注册在 **agent.ctx** 上，而不是插件 ctx：Cordis 的 `get()` 返回绑定到
 * 调用方 ctx 的服务，`section()` 据此决定注册到哪个 scoped 层。用插件 ctx 会
 * 注册成全局段，于是没有索引的会话也会看到这些文字；而本插件的语义是「工具跟
 * 着会话所在项目走」。
 *
 * 三段一律 `interpolate: false` + `text` 用函数形式：指引是外部输入（上游 CLI
 * 的原文），不能让 `{{...}}` 在 assemble() 里把整个请求搞挂；函数形式还能让
 * 面板开关即时生效，不必重建会话。
 */
// @AI-End M1m5Y 20261126 Claude Code

// @AI-Begin M2n6Z 20261126 Claude Code
/** 公告段名字与文案（≤70 个汉字）。 */
export const ANNOUNCE_SECTION = 'plugin:dsh-codegraph';
export const ANNOUNCE_TEXT = '本机装有 CodeGraph 插件：侧栏「Codegraph」面板可查索引状态、符号与调用链，也可 sync/index。';

/** 使用指引段名字与长度上限（字符数）。 */
export const USAGE_SECTION = 'plugin:dsh-codegraph:usage';
export const USAGE_MAX_CHARS = 600;

/** `getSectionOrder` 不可用时的回落排序位；前两段分别是 -2 / -1，第三段就是它。 */
const ORDER_FALLBACK = 152;

/** 工具名列表之间的分隔符。 */
const NAME_SEPARATOR = '、';
// @AI-End M2n6Z 20261126 Claude Code

// @AI-Begin M3o7A 20261126 Claude Code
/**
 * 读取 MCP 段落的排序位。
 *
 * `getSectionOrder` 在不同 DSH 版本上可能不存在或返回非数字；回落 152 是为了
 * 保持「公告 150 / 指引 151 / MCP 指引 152」这组与上游一致的相对顺序。
 *
 * @param {object} systemPrompt systemPrompt 服务
 * @returns {number} 排序位
 */
function readBaseOrder(systemPrompt) {
  try {
    const order = systemPrompt?.getSectionOrder?.('MCP_SERVERS');
    if (typeof order === 'number' && Number.isFinite(order)) return order;
  } catch {
    // 服务实现异常时按回落值处理，不能让提示词问题影响工具挂载。
  }
  return ORDER_FALLBACK;
}

/**
 * 生成 usage 段文案（≤600 字符）。
 *
 * 工具名列表可能很长（CodeGraph 目前给出 5 个左右，但不保证），所以按预算逐个
 * 追加，超出时以「等」收尾；最后再整体截断一次，保证 600 字符是硬上限。
 * 项目根放最前面：模型要能判断「这个索引是不是当前仓库」，路径比工具名更重要。
 *
 * @param {{ projectRoot: string, toolNames: string[] }} input
 * @returns {string} 提示词正文
 */
export function buildUsageText({ projectRoot, toolNames }) {
  const root = typeof projectRoot === 'string' && projectRoot !== '' ? projectRoot : '（当前项目）';
  const header = `CodeGraph 已为项目 ${root} 建立索引。可用工具：`;
  const tail = '。找符号、调用链、影响面时先用它，不要 grep + 逐个 read；查不到再退回 grep。';
  const names = Array.isArray(toolNames) ? toolNames.filter((name) => typeof name === 'string' && name !== '') : [];

  const picked = [];
  let used = header.length + tail.length;
  for (const name of names) {
    const cost = name.length + NAME_SEPARATOR.length;
    if (used + cost > USAGE_MAX_CHARS - 1) break;
    picked.push(name);
    used += cost;
  }
  const list = picked.length === 0
    ? '（工具列表为空）'
    : picked.join(NAME_SEPARATOR) + (picked.length < names.length ? ' 等' : '');
  const text = header + list + tail;
  return text.length <= USAGE_MAX_CHARS ? text : text.slice(0, USAGE_MAX_CHARS - 1) + '…';
}
// @AI-End M3o7A 20261126 Claude Code

// @AI-Begin M4p8B 20261126 Claude Code
/**
 * 挂载三段 systemPrompt。
 *
 * 所有失败（服务缺失、同名冲突、指令超限）都只 warn/debug 后跳过——提示词是
 * 顾问性的，工具才是功能本体，不该让一段文案把挂载搞失败。
 *
 * @param {object} agent 会话 agent（要读它的 ctx）
 * @param {object} deps
 * @param {object} deps.config 行配置
 * @param {object | null} deps.logger 日志器
 * @param {{ get: () => object }} deps.settings 设置存储
 * @param {() => object} deps.cliStatus 返回当前 CLI 探测快照
 * @param {object} deps.hub 该项目连接（读 initialize.instructions）
 * @param {string} deps.projectRoot 项目根
 * @param {string[]} deps.tools 已注册的公开工具名
 * @returns {Array<() => void>} 撤销函数列表（逆序 dispose 由调用方负责）
 */
export function mountPromptSections(agent, deps) {
  const { config, logger, settings, cliStatus, hub, projectRoot, tools } = deps;
  const disposers = [];

  let systemPrompt;
  try {
    systemPrompt = agent?.ctx?.get?.('systemPrompt');
  } catch {
    systemPrompt = undefined;
  }
  if (systemPrompt === undefined || systemPrompt === null || typeof systemPrompt.section !== 'function') {
    logger?.debug?.('dsh-codegraph: 没有 systemPrompt 服务，跳过提示词注入（工具不受影响）');
    return disposers;
  }

  const base = readBaseOrder(systemPrompt);
  const register = (label, section) => {
    try {
      disposers.push(systemPrompt.section(section));
    } catch (error) {
      // 最常见原因是同名 section 已注册（用户另外配了同名 mcp-client 行）。
      logger?.warn?.('dsh-codegraph: 注入提示词段 ' + label + ' 失败：'
        + (error instanceof Error ? error.message : String(error)));
    }
  };

  // 公告段只看开关：它讲的是「面板存在」，而面板路由是无条件注册的，所以
  // CLI 探测没落地或失败时它照常出现。
  register(ANNOUNCE_SECTION, {
    name: ANNOUNCE_SECTION,
    order: base - 2,
    interpolate: false,
    text: () => (settings.get().announceToAgent === true ? ANNOUNCE_TEXT : ''),
  });

  // usage 段三道门禁：开关 + 本会话已挂载工具 + CLI 探测可用。少一道都会
  // 让模型去调一个必然失败的工具。
  register(USAGE_SECTION, {
    name: USAGE_SECTION,
    order: base - 1,
    interpolate: false,
    text: () => {
      if (settings.get().usageGuidance !== true) return '';
      if (Array.isArray(tools) === false || tools.length === 0) return '';
      const cli = typeof cliStatus === 'function' ? cliStatus() : undefined;
      if (cli?.available !== true) return '';
      return buildUsageText({ projectRoot, toolNames: tools });
    },
  });

  // 第三段：逐字沿用 codegraph-project 的做法（与 dsh-mcp-client 的
  // registerServerContext 对齐），这样装没装官方 MCP 客户端，模型看到的
  // 结构都一致。
  const instructions = typeof hub?.instructions === 'function' ? hub.instructions() : '';
  const trimmed = instructions.trimEnd();
  if (config.injectInstructions === true && trimmed !== '') {
    const bytes = Buffer.byteLength(trimmed, 'utf8');
    if (bytes > config.maxInstructionBytes) {
      logger?.warn?.(
        'dsh-codegraph: ' + projectRoot + ' 的 MCP 指引有 ' + bytes + ' 字节，超过 maxInstructionBytes（'
        + config.maxInstructionBytes + '），跳过注入；工具不受影响。',
      );
    } else {
      register('mcp:' + config.serverName, {
        name: `mcp:${config.serverName}`,
        order: base,
        interpolate: false,
        // 函数形式：换项目或重连后自动取当前 hub 的值，不留快照。
        text: () => {
          const current = typeof hub?.instructions === 'function' ? hub.instructions() : '';
          const body = current.trimEnd();
          return body === '' ? '' : `### MCP server: ${config.serverName}\n\n${body}`;
        },
      });
    }
  }

  return disposers;
}
// @AI-End M4p8B 20261126 Claude Code
