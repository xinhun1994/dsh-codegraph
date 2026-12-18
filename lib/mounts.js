// @AI-Begin N1q9C 20261126 Claude Code
/**
 * per-agent 挂载台账 + reconcile（契约 §3.5，机制沿用 dsh-codegraph-project）。
 *
 * 为什么把「会话目录 → 索引根 → 工具挂载」对齐放在一个会话级监听器里：
 * 它同时覆盖三种变化——索引在会话中途出现、用户 cd 到另一个项目、索引被删除。
 * 这样没有 routing 表，也不会出现工具指向旧仓库的情况。
 *
 * 工具注册在 `agent.ctx` 上：模型工具列表按会话 scope 组装，所以无索引会话根本
 * 看不到工具，不需要运行时拒绝。
 */
import { createBridgedTool } from './bridge.js';
import { locateIndex } from './locate.js';
import { mountPromptSections } from './prompts.js';
// @AI-End N1q9C 20261126 Claude Code

// @AI-Begin N2r0D 20261126 Claude Code
/**
 * 会话当前工作目录。
 *
 * 用 `workingDirectory` 服务而不是 `session.header.cwd`：后者只是会话创建时的
 * 初始目录，用户中途 `cd` 到别的项目后它不会变，按它定位会继续查询旧仓库。
 * 该服务由 dsh-base 挂载，是所有 profile 的公共依赖，因此按可选依赖读取，
 * 缺失时退回 header。
 *
 * @param {object} ctx 插件上下文
 * @param {object} agent 会话 agent
 * @returns {string | undefined} 会话工作目录
 */
export function sessionDirectory(ctx, agent) {
  let workingDirectory;
  try {
    workingDirectory = ctx?.get?.('workingDirectory');
  } catch {
    workingDirectory = undefined;
  }
  if (workingDirectory !== undefined && workingDirectory !== null) {
    try {
      return workingDirectory.get(agent.session);
    } catch {
      // 服务存在但读不到状态（例如会话尚未投影）：退回 header。
    }
  }
  return agent?.session?.header?.cwd;
}
// @AI-End N2r0D 20261126 Claude Code

// @AI-Begin N3s1E 20261126 Claude Code
/**
 * 创建挂载管理器。
 *
 * @param {object} deps
 * @param {object} deps.ctx 插件上下文（读 workingDirectory）
 * @param {object} deps.config 行配置
 * @param {object | null} deps.logger 日志器
 * @param {object} deps.pool 项目连接池
 * @param {object} deps.settings 设置存储（记录 recentPaths）
 * @param {() => object} deps.cliStatus 当前 CLI 探测快照（usage 段门禁）
 * @param {() => void} [deps.onMountChange] 挂载变化回调（用于面板刷新节流）
 * @returns {object} 挂载管理器
 */
export function createMounter({ ctx, config, logger, pool, settings, cliStatus, onMountChange }) {
  /** agent → 已挂载状态：projectRoot + disposers + 公开工具名。 */
  const mounts = new WeakMap();
  /** agent → 上次探测时间，用于按 watchIntervalMs 节流。 */
  const lastChecks = new WeakMap();
  /** agent → 已上报过的启动失败原因（只在原因变化时告警，避免每条消息刷屏）。 */
  const failedChecks = new WeakMap();
  /** agent → 稳定 id（面板台账用）。 */
  const agentIds = new WeakMap();
  /** agent → 进行中的对齐任务（合并并发触发，避免重复注册工具）。 */
  const pendingReconciles = new WeakMap();
  // @AI-Begin N8x6K 20261126 Claude Code
  /**
   * agent → 已销毁标记。
   *
   * 对齐要等 `pool.acquire()`（MCP 握手，可能几百毫秒到几秒），期间 `agent/disposed`
   * 很可能先到。只靠 `signal` 挡不住启动补挂这条路径（它没有请求信号），所以
   * acquire 之后必须再查一次这里，否则会把工具挂到已销毁的会话上，并永久占着一份
   * 池引用（disposeAgent 已经跑完，不会再有第二次回收）。
   */
  const disposedAgents = new WeakSet();
  // @AI-End N8x6K 20261126 Claude Code
  /** agentId → { projectRoot, tools, instructionsBytes }（不持有 agent 引用，避免泄漏）。 */
  const records = new Map();
  /** projectRoot → Set<agentId>（契约要求的挂载台账）。 */
  const mountedByRoot = new Map();
  let nextAgentId = 1;
  // @AI-Begin K1q5T 20261126 Claude Code
  /**
   * 最近一次挂载失败（内存态，不落盘）。
   *
   * `/agents` 的 `lastMountFailure` 用它自证「补挂跑过但握手失败」——否则失败只出现
   * 在 warn 日志里，面板看到 0 挂载时分不清是没跑、还是跑挂了。
   *
   * @type {{ at: number, projectRoot: string, reason: string } | null}
   */
  let lastMountFailure = null;
  // @AI-End K1q5T 20261126 Claude Code

  /**
   * 给 agent 一个稳定 id。
   *
   * 优先用会话 id：面板刷新、重连后仍是同一条记录。取不到（旧宿主/测试假 agent）
   * 时退回进程内自增，只在本次运行内稳定。
   */
  function agentIdOf(agent) {
    const cached = agentIds.get(agent);
    if (cached !== undefined) return cached;
    const raw = agent?.session?.header?.id ?? agent?.session?.id;
    const id = raw === undefined || raw === null || String(raw) === ''
      ? `agent-${nextAgentId++}`
      : String(raw);
    agentIds.set(agent, id);
    return id;
  }

  /** 撤销一次挂载；逆序 dispose，与注册顺序对称。 */
  function unmount(agent, mount) {
    for (const dispose of [...mount.disposers].reverse()) {
      try {
        dispose();
      } catch (error) {
        logger?.warn?.('dsh-codegraph: 撤销挂载失败：'
          + (error instanceof Error ? error.message : String(error)));
      }
    }
    mount.disposers.length = 0;
    mount.tools.length = 0;

    const id = agentIdOf(agent);
    records.delete(id);
    const set = mountedByRoot.get(mount.projectRoot);
    if (set !== undefined) {
      set.delete(id);
      if (set.size === 0) mountedByRoot.delete(mount.projectRoot);
    }
    onMountChange?.();
  }
  // @AI-End N3s1E 20261126 Claude Code

  // @AI-Begin N4t2F 20261126 Claude Code
  /**
   * 把 hub 的工具与提示词挂到该会话 scope。
   *
   * 注册在 `agent.ctx` 上，agent 销毁时 DSH 会自动撤销；这里仍保留 disposer，
   * 用于换项目时立即撤销，避免新旧工具在同一个会话里并存。
   */
  function mount(agent, hub, projectRoot) {
    const disposers = [];
    const names = [];

    if (typeof agent?.ctx?.tools?.register !== 'function') {
      logger?.warn?.('dsh-codegraph: agent 上拿不到 tools 服务，跳过工具挂载（' + projectRoot + '）');
    } else {
      for (const tool of hub.tools()) {
        const publicName = `mcp__${config.serverName}__${tool.name}`;
        try {
          disposers.push(
            agent.ctx.tools.register(
              createBridgedTool({
                publicName,
                rawName: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema,
                hub,
                timeoutMs: config.toolCallTimeoutMs,
              }),
            ),
          );
          names.push(publicName);
        } catch (error) {
          // 冲突必须可见：静默消失会让人以为工具坏了。
          logger?.error?.(
            'dsh-codegraph: 注册 ' + publicName + ' 失败：'
            + (error instanceof Error ? error.message : String(error))
            + '。通常说明另一个 MCP 服务占用了 "' + config.serverName + '" 命名空间，'
            + '请在插件行换一个 serverName。',
          );
        }
      }
    }

    // 提示词失败不影响工具可用性，所以单独兜底。
    try {
      disposers.push(...mountPromptSections(agent, {
        config,
        logger,
        settings,
        cliStatus,
        hub,
        projectRoot,
        tools: names,
      }));
    } catch (error) {
      logger?.warn?.('dsh-codegraph: 注入提示词失败（工具不受影响）：'
        + (error instanceof Error ? error.message : String(error)));
    }

    const instructions = typeof hub.instructions === 'function' ? hub.instructions() : '';
    const record = {
      projectRoot,
      tools: [...names],
      instructionsBytes: Buffer.byteLength(instructions, 'utf8'),
    };
    const id = agentIdOf(agent);
    records.set(id, record);
    if (mountedByRoot.has(projectRoot) !== true) mountedByRoot.set(projectRoot, new Set());
    mountedByRoot.get(projectRoot).add(id);
    mounts.set(agent, { projectRoot, disposers, tools: names });

    // @AI-Begin N7w5J 20261126 Claude Code
    // 只有真注册上工具才算「挂载成功」：拿不到 tools 服务（旧宿主/测试桩）或全部
    // 注册失败的会话，不该把 projectRoot 写进 recentPaths——否则面板「最近项目」
    // 里会出现从未挂载过的路径，用户点进去只会得到空工具列表。
    if (names.length > 0) {
      // 记录「最近项目」：面板切项目列表靠它，不读 DSH 内部会话存储。
      void Promise.resolve(settings.rememberPath(projectRoot)).catch(() => {});
      logger?.info?.('dsh-codegraph: ' + projectRoot + ' 已挂载 ' + names.length + ' 个工具');
    }
    // @AI-End N7w5J 20261126 Claude Code
    onMountChange?.();
  }
  // @AI-End N4t2F 20261126 Claude Code

  // @AI-Begin N5u3G 20261126 Claude Code
  /**
   * 把会话的挂载状态对齐到当前目录。
   *
   * 同一 agent 的并发对齐合并成一次：`agent/created` 与随后的 `agent/pre-step`
   * 可能同时触发，若各跑一遍就会把同一批工具注册两次（第二次命中原名冲突）。
   * 这里用「进行中 Promise」做去重，后来的调用直接复用前一次的结果。
   *
   * @param {object} agent 会话 agent
   * @param {{ force?: boolean, signal?: AbortSignal }} [options]
   * @returns {Promise<void>}
   */
  function reconcile(agent, options = {}) {
    const pending = pendingReconciles.get(agent);
    if (pending !== undefined) return pending;
    const task = doReconcile(agent, options).finally(() => {
      if (pendingReconciles.get(agent) === task) pendingReconciles.delete(agent);
    });
    pendingReconciles.set(agent, task);
    return task;
  }

  /**
   * 真正的对齐逻辑。
   *
   * - 目录未变：什么都不做（绝大多数消息走这条）；
   * - 目录变了且新目录有索引：换项目；
   * - 目录变了且新目录无索引：卸载，之后继续懒检测。
   *
   * 失败不抛出：pre-step 的调用方只需要拿到决策后继续本轮，不能因为 codegraph
   * 起不来而中断用户的消息。
   */
  async function doReconcile(agent, options = {}) {
    const force = options.force === true;
    const signal = options.signal;
    try {
      if (disposedAgents.has(agent)) return;
      const now = Date.now();
      // 会话创建的首次对齐必须做，之后按配置节流。
      if (force !== true) {
        const previous = lastChecks.get(agent) ?? 0;
        if (now - previous < config.watchIntervalMs) return;
      }
      lastChecks.set(agent, now);

      const cwd = sessionDirectory(ctx, agent);
      const location = locateIndex(cwd);
      const targetRoot = location.state === 'indexed' ? location.projectRoot : undefined;
      const current = mounts.get(agent);

      if (current !== undefined && current.projectRoot === targetRoot) {
        // 已经挂对了：清掉失败记录，下次真的失败时会重新告警。
        failedChecks.delete(agent);
        return;
      }

      // 先卸载：同步撤销工具注册，避免新旧工具同时可见。
      if (current !== undefined) {
        unmount(agent, current);
        mounts.delete(agent);
        await pool.release(current.projectRoot).catch((error) => {
          logger?.warn?.('dsh-codegraph: 释放 ' + current.projectRoot + ' 失败：'
            + (error instanceof Error ? error.message : String(error)));
        });
      }

      if (targetRoot === undefined) {
        failedChecks.delete(agent);
        return;
      }

      // 一律走 acquire，而不是「池里已有就直接用」：
      // 1) acquire 会为本会话 retain 一份引用，销毁时 release 才不会减到别人的计数；
      // 2) 同项目已有连接时 acquire 复用同一个 hub，不会重复起进程；
      // 3) 若别的会话正在连接，acquire 会等它握手完成，避免挂上 0 个工具。
      let hub;
      try {
        hub = await pool.acquire(targetRoot);
      } catch (error) {
        reportFailure(agent, targetRoot, error);
        return;
      }
      // acquire 期间会话可能已销毁：signal 中止或收到 agent/disposed 都要立刻
      // 还回引用，别把工具挂到死会话上、也别留下无人归属的池引用。
      if (signal?.aborted === true || disposedAgents.has(agent)) {
        await pool.release(targetRoot).catch(() => {});
        return;
      }
      failedChecks.delete(agent);
      mount(agent, hub, targetRoot);
    } catch (error) {
      // @AI-Begin K3s7V 20261126 Claude Code
      // 意外错误也要进 lastMountFailure：否则面板只看到 0 挂载，没有任何线索。
      lastMountFailure = {
        at: Date.now(),
        projectRoot: mounts.get(agent)?.projectRoot ?? '',
        reason: error instanceof Error ? error.message : String(error),
      };
      // @AI-End K3s7V 20261126 Claude Code
      // reconcile 的任何意外都不能冒泡到 pre-step。
      logger?.warn?.('dsh-codegraph: 对齐挂载失败：'
        + (error instanceof Error ? error.message : String(error)));
    }
  }

  /**
   * 记录并上报一次启动失败。
   *
   * 「codegraph 起不来」几乎总是环境问题，而 pre-step 每条消息都会重试；因此同一
   * 项目上相同的失败原因只报一次。挂载成功后会清空记录，所以问题复发时仍会再报。
   */
  function reportFailure(agent, projectRoot, error) {
    const reason = error instanceof Error ? error.message : String(error);
    // @AI-Begin K2r6U 20261126 Claude Code
    // 面板需要看到「最近一次为什么没挂上」：pre-step 每条消息都会重试，
    // 所以这里每次都刷新时间，但不改变 warn 的「同一原因只报一次」语义。
    lastMountFailure = { at: Date.now(), projectRoot, reason };
    // @AI-End K2r6U 20261126 Claude Code
    if (failedChecks.get(agent) === reason) return;
    failedChecks.set(agent, reason);
    logger?.warn?.(
      'dsh-codegraph: ' + projectRoot + ' 暂不可用：' + reason
      + '。会在后续消息里继续重试；请检查 codegraph 是否安装、索引是否可读。',
    );
  }
  // @AI-End N5u3G 20261126 Claude Code

  // @AI-Begin N6v4H 20261126 Claude Code
  /** 会话销毁：卸载工具并释放引用。 */
  async function disposeAgent(agent) {
    disposedAgents.add(agent);
    const mount = mounts.get(agent);
    mounts.delete(agent);
    lastChecks.delete(agent);
    failedChecks.delete(agent);
    pendingReconciles.delete(agent);
    if (mount === undefined) {
      agentIds.delete(agent);
      return;
    }
    unmount(agent, mount);
    agentIds.delete(agent);
    const released = await pool.release(mount.projectRoot).catch((error) => {
      logger?.warn?.('dsh-codegraph: 释放 ' + mount.projectRoot + ' 失败：'
        + (error instanceof Error ? error.message : String(error)));
      return undefined;
    });
    if (released === undefined) return;
    // 释放路径只走 debug：正常会话结束会频繁触发，info 级会淹没真正的问题。
    logger?.debug?.(
      released.closed
        ? 'dsh-codegraph: 已释放 ' + mount.projectRoot + '（最后一个会话，进程已关闭）'
        : 'dsh-codegraph: 已释放 ' + mount.projectRoot + '（还剩 ' + released.remaining + ' 个会话）',
    );
  }

  return {
    reconcile,
    disposeAgent,

    /** 已挂载的项目根列表。 */
    roots() {
      return [...mountedByRoot.keys()];
    },

    /** 某个项目根的挂载信息（/status 的 mount 字段）。 */
    describe(projectRoot) {
      if (typeof projectRoot !== 'string' || projectRoot === '') {
        return { mounted: false, tools: [], agents: 0 };
      }
      const set = mountedByRoot.get(projectRoot);
      if (set === undefined) return { mounted: false, tools: [], agents: 0 };
      const record = [...records.values()].find((entry) => entry.projectRoot === projectRoot);
      return { mounted: true, tools: record === undefined ? [] : [...record.tools], agents: set.size };
    },

    /** 全部挂载台账（/agents）。 */
    snapshot() {
      const out = [];
      for (const [projectRoot, set] of mountedByRoot) {
        const record = [...records.values()].find((entry) => entry.projectRoot === projectRoot);
        const hub = pool.get(projectRoot);
        out.push({
          projectRoot,
          tools: record === undefined ? [] : [...record.tools],
          agents: set.size,
          state: hub === undefined ? 'closed' : hub.state,
          instructionsBytes: record === undefined ? 0 : record.instructionsBytes,
        });
      }
      return out;
    },

    /** 当前挂载的 agent 数（同一 agent 只算一次）。 */
    liveAgents() {
      let total = 0;
      for (const set of mountedByRoot.values()) total += set.size;
      return total;
    },

    // @AI-Begin K4u8W 20261126 Claude Code
    /**
     * 最近一次挂载失败（工具挂载/握手阶段）；没有失败过时返回 null。
     * @returns {{ at: number, projectRoot: string, reason: string } | null}
     */
    lastMountFailure() {
      return lastMountFailure === null ? null : { ...lastMountFailure };
    },
    // @AI-End K4u8W 20261126 Claude Code

    /** 插件的第一个已挂载项目根（path 省略时的兜底）。 */
    firstRoot() {
      for (const root of mountedByRoot.keys()) return root;
      return undefined;
    },
  };
}
// @AI-End N6v4H 20261126 Claude Code
