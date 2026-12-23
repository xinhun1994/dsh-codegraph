// @AI-Begin I1j8X 20261126 Claude Code
/**
 * dsh-codegraph —— Host 半。
 *
 * 两件事合成一个插件：
 * 1. 按会话工作目录自动定位 `.codegraph/` 索引，为每个项目起一个受 DSH 托管的
 *    `codegraph serve --mcp` 子进程，把它的 MCP 工具以 `mcp__<serverName>__<tool>`
 *    注册到该会话的 agent scope（机制改编自 dsh-codegraph-project，MIT）；
 * 2. 暴露 `/api/dsh-codegraph/*` 路由族给侧栏「Codegraph」面板：索引状态、符号
 *    搜索、调用链下钻、sync/index/init、项目切换、挂载台账、CLI 重新探测。
 *
 * 三条硬约束：
 * - 一律走 `ctx.subprocess`，不用 node:child_process（本机实测直接 spawn cmd.exe
 *   会被沙箱拒绝）；
 * - 不读写用户的 profile 配置（上游 hyzyn 靠改写 cordis.patch.yml 托管 MCP 行，
 *   本插件不走那条路）；
 * - `apply()` 绝不抛错：任何服务缺失都降级为 logger.warn + 跳过。
 */
import { Config, resolveConfig } from './lib/config.js';
import { createCliRunner, probeCli } from './lib/cli.js';
import { createMounter } from './lib/mounts.js';
// @AI-Begin aK7m2 20261216 Claude Code
import { createAgentToolsManager } from './lib/agent-tools.js';
// @AI-End aK7m2 20261216 Claude Code
import { Pool } from './lib/pool.js';
import { createRoutes } from './lib/routes.js';
import { createSettingsStore, resolveDshHome } from './lib/settings.js';

/** 插件包名（与 package.json 一致）。 */
export const name = 'dsh-codegraph';

/** 依赖的 Host 服务；缺失时各分支仍会再检查一次并降级。 */
export const inject = ['subprocess', 'tools', 'webServer'];

export { Config };
// @AI-End I1j8X 20261126 Claude Code

// @AI-Begin I2k9Y 20261126 Claude Code
/** 插件版本（与 package.json 保持一致）。 */
const PLUGIN_VERSION = '0.1.0';

/** 日志前缀。 */
const LOG_PREFIX = 'dsh-codegraph: ';

/** 取错误消息。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error ?? '');
}

/**
 * 注册一个 effect：有 `ctx.effect` 就用它包（行卸载时自动执行 dispose），否则直接执行。
 * @param {any} ctx Host 上下文
 * @param {() => any} fn effect 体（返回 dispose）
 * @param {string} label 日志用标签
 * @returns {any} effect 的返回值
 */
function runEffect(ctx, fn, label) {
  if (typeof ctx?.effect === 'function') return ctx.effect(fn, label);
  return fn();
}

/** 从 ctx 上按属性或 `get()` 读一个服务（不同 DSH 版本两种写法都出现过）。 */
function serviceOf(ctx, key) {
  const direct = ctx?.[key];
  if (direct !== undefined && direct !== null) return direct;
  try {
    return ctx?.get?.(key);
  } catch {
    return undefined;
  }
}
// @AI-End I2k9Y 20261126 Claude Code

// @AI-Begin I8q5E 20261126 Claude Code
/**
 * 取日志器。
 *
 * `ctx.logger` 在不同 DSH 版本上既可能是现成的 logger 对象（kb-mcp 的写法），
 * 也可能是 `logger(name)` 工厂（codegraph-project 的写法）。两种都接受，
 * 否则一旦宿主换成工厂形态，本插件所有降级告警都会静默消失。
 */
function resolveLogger(ctx, pluginName) {
  const candidate = ctx?.logger;
  if (typeof candidate === 'function') {
    try {
      return candidate(pluginName);
    } catch {
      return null;
    }
  }
  return candidate ?? null;
}
// @AI-End I8q5E 20261126 Claude Code

// @AI-Begin I3l0Z 20261126 Claude Code
/**
 * 没有 subprocess 时的挂载器替身。
 *
 * 路由（尤其 /status、/projects）不依赖子进程也能回答文件系统层面的问题，
 * 所以不能让「没有 subprocess」把整个面板拖成 503。这里给一个空台账，
 * 所有查询返回「没有挂载」，CLI 侧由 cli.available=false 说明原因。
 */
function createEmptyMounter() {
  return {
    reconcile: async () => {},
    disposeAgent: async () => {},
    roots: () => [],
    describe: () => ({ mounted: false, tools: [], agents: 0 }),
    snapshot: () => [],
    liveAgents: () => 0,
    // @AI-Begin K4t8W 20261126 Claude Code
    // 没有连接池就不会有挂载失败记录，但 /agents 的字段必须始终存在。
    lastMountFailure: () => null,
    // @AI-End K4t8W 20261126 Claude Code
    firstRoot: () => undefined,
  };
}
// @AI-End I3l0Z 20261126 Claude Code

// @AI-Begin I4m1A 20261126 Claude Code
/**
 * 插件入口。
 *
 * 同步返回，不等待任何子进程：CLI 探测与 MCP 挂载都在后台进行，失败只体现在
 * 状态字段（/health、/settings）与日志里，不影响 Host 加载。
 *
 * @param {any} ctx Host 上下文
 * @param {unknown} rawConfig profile 行配置
 * @returns {void}
 */
export function apply(ctx, rawConfig) {
  const logger = resolveLogger(ctx, name);
  try {
    const config = resolveConfig(rawConfig);

    // 设置存储：只在第一次读 /settings 或挂载成功时落盘。
    const settings = createSettingsStore({
      dshHome: resolveDshHome(),
      defaults: {
        announceToAgent: config.announceToAgent === true,
        usageGuidance: config.usageGuidance === true,
      },
      logger,
    });

    const subprocess = serviceOf(ctx, 'subprocess');
    const hasSubprocess = subprocess !== undefined
      && typeof subprocess.spawn === 'function'
      && typeof subprocess.resolveExecutable === 'function';
    if (hasSubprocess !== true) {
      logger?.warn?.(LOG_PREFIX + '没有可用的 subprocess 服务，MCP 挂载与 CLI 命令将跳过（面板仍可查看文件系统层面的索引状态）');
    }

    const state = {
      plugin: name,
      version: PLUGIN_VERSION,
      startedAt: Date.now(),
      config,
      settings,
      subprocess: hasSubprocess === true ? subprocess : null,
      pool: null,
      runner: null,
      cli: { available: null, version: '', error: '', layout: '', probedAt: 0 },
      mounts: null,
      logger,
      closed: false,
      reprobe: async () => state.cli,
    };

    // @AI-Begin bN4q8 20261216 Claude Code
    // Agent 工具目录与挂载状态只读探测：不依赖 subprocess，禁用时也保留 DSH 内置条目。
    state.agentTools = createAgentToolsManager({ env: process.env, enabled: config.enabled === true, logger });
    // @AI-End bN4q8 20261216 Claude Code

    if (hasSubprocess === true) {
      state.pool = new Pool({
        subprocess,
        config,
        warn: (message) => logger?.warn?.(LOG_PREFIX + message),
      });
      state.runner = createCliRunner({ subprocess, config, logger });
    }

    state.mounts = state.pool === null || config.enabled !== true
      ? createEmptyMounter()
      : createMounter({
        ctx,
        config,
        logger,
        pool: state.pool,
        settings,
        // usage 段的门禁读实时状态：/reprobe 之后不必重建会话。
        cliStatus: () => state.cli,
      });
    // @AI-End I4m1A 20261126 Claude Code

    // @AI-Begin I5n2B 20261126 Claude Code
    /**
     * 重新探测 CLI。
     *
     * 结果缓存在 `state.cli`（进程内存态）：探测本身会起子进程，不能每次 /status
     * 都跑一遍。`available: null` 表示探测尚未落地。
     */
    state.reprobe = async () => {
      if (state.runner === null) {
        state.cli = {
          available: false,
          version: '',
          error: '当前宿主没有 subprocess 服务，无法探测 codegraph CLI',
          layout: '',
          probedAt: Date.now(),
        };
        return state.cli;
      }
      try {
        state.cli = await probeCli({ runner: state.runner, config, logger });
      } catch (error) {
        state.cli = {
          available: false,
          version: '',
          error: messageOf(error),
          layout: '',
          probedAt: Date.now(),
        };
      }
      return state.cli;
    };
    // @AI-End I5n2B 20261126 Claude Code

    // @AI-Begin I6o3C 20261126 Claude Code
    // 会话生命周期：创建即对齐（模型第一条消息就能拿到工具），销毁即回收。
    // @AI-Begin A1b2C 20261126 Claude Code
    /** 已挂过 pre-step 的 agent：`agent/created` 与启动补挂两条路径共用，保证只挂一次。 */
    const attachedAgents = new WeakSet();
    /**
     * agent → `agent/pre-step` 的撤销函数；插件卸载时统一摘除。
     *
     * 用 Map 而不是 Set：Set 里每个闭包都强引用 agent，会话销毁后这些 agent 就再也
     * 回收不了（会话数量可以很多）。`agent/disposed` 时按 agent 删除对应条目。
     */
    const agentListenerDisposers = new Map();

    /**
     * 给一个会话挂 `agent/pre-step` 监听（幂等）。
     *
     * 为什么幂等必须在这里做：插件是热装进运行中的宿主的，`apply()` 补挂现存会话
     * 之后，同一条会话仍可能收到迟到的 `agent/created`；两条路径都调本函数，
     * 若不去重就会对每条消息对齐两次（第二次撞工具名冲突）。
     *
     * 撤销函数单独留着，是因为 `agent.ctx` 的生命周期比插件长：热重载后不摘掉，
     * 旧实例的监听会继续跑，而旧实例的连接池在卸载时已关闭——它会重新拉起子进程
     * 并与新实例争抢同一批工具名。
     *
     * @param {object} agent 会话 agent
     * @returns {boolean} 本次是否真的新挂了监听
     */
    function attachAgent(agent) {
      if (agent === undefined || agent === null) return false;
      if (attachedAgents.has(agent)) return false;
      if (typeof agent?.ctx?.on !== 'function') {
        logger?.debug?.(LOG_PREFIX + 'agent.ctx.on 不可用，跳过 pre-step 重新对齐监听');
        return false;
      }
      let dispose;
      try {
        // pre-step 里重新对齐：覆盖「索引中途出现 / cd 到别的项目 / 索引被删」。
        // 注意：pre-step 里挂载的工具本次请求看不到，要下一条消息才生效。
        dispose = agent.ctx.on('agent/pre-step', async (payload, next) => {
          await state.mounts.reconcile(agent).catch((error) => {
            logger?.warn?.(LOG_PREFIX + '重新检查挂载失败：' + messageOf(error));
          });
          return next();
        });
      } catch (error) {
        // 不能先把 agent 记进 WeakSet：注册失败后它就再也补不上监听了。
        logger?.warn?.(LOG_PREFIX + '注册 pre-step 监听失败：' + messageOf(error));
        return false;
      }
      attachedAgents.add(agent);
      if (typeof dispose === 'function') agentListenerDisposers.set(agent, dispose);
      return true;
    }

    /** 摘掉一个会话的 pre-step 监听（会话销毁或插件卸载时调用）。 */
    function detachAgent(agent) {
      if (agent === undefined || agent === null) return;
      attachedAgents.delete(agent);
      const dispose = agentListenerDisposers.get(agent);
      if (dispose === undefined) return;
      agentListenerDisposers.delete(agent);
      try {
        dispose();
      } catch {
        // 会话已销毁时撤销可能失败，不影响后续流程。
      }
    }
    // @AI-End A1b2C 20261126 Claude Code

    const onAgentCreated = (payload) => {
      const agent = payload?.agent;
      if (agent === undefined || agent === null) return undefined;
      // @AI-Begin A2c3D 20261126 Claude Code
      attachAgent(agent);
      // @AI-End A2c3D 20261126 Claude Code
      return Promise.resolve(state.mounts.reconcile(agent, { force: true, signal: payload?.signal }))
        .catch((error) => logger?.warn?.(LOG_PREFIX + '会话创建时挂载失败：' + messageOf(error)));
    };
    const onAgentDisposed = (payload) => {
      const agent = payload?.agent;
      if (agent === undefined || agent === null) return undefined;
      // @AI-Begin A5f6G 20261126 Claude Code
      // 会话已销毁：先摘监听，避免撤销函数（以及它捕获的 agent）一直留在 Map 里。
      detachAgent(agent);
      // @AI-End A5f6G 20261126 Claude Code
      return Promise.resolve(state.mounts.disposeAgent(agent))
        .catch((error) => logger?.warn?.(LOG_PREFIX + '会话销毁时回收失败：' + messageOf(error)));
    };

    if (typeof ctx?.on === 'function') {
      ctx.on('agent/created', onAgentCreated);
      ctx.on('agent/disposed', onAgentDisposed);
    } else {
      logger?.warn?.(LOG_PREFIX + 'ctx.on 不可用，无法跟踪会话生命周期（工具不会自动挂载）');
    }

    // 路由族：webServer 缺失时只告警，不影响 MCP 工具。
    if (typeof ctx?.webServer?.register === 'function') {
      for (const route of createRoutes(state)) {
        runEffect(
          ctx,
          () => ctx.webServer.register({ kind: 'exact', path: route.path, handler: route.handler }),
          LOG_PREFIX + route.name + ' 路由',
        );
      }
    } else {
      logger?.warn?.(LOG_PREFIX + 'ctx.webServer.register 不可用，跳过面板路由注册');
    }

    // 插件卸载：先停 CLI（可能正在跑长 index），再关所有 MCP 子进程。
    runEffect(ctx, () => () => {
      state.closed = true;
      // @AI-Begin A3d4E 20261126 Claude Code
      // agent.ctx 比插件活得久：卸载时必须把监听和已注册的工具/提示词一起撤销，
      // 否则热重载后新旧实例对同一条消息各对齐一次（旧实例的池已关闭，还会重新
      // 拉起子进程），新实例也会撞同名工具并永久停在「已挂载但 0 个工具」。
      for (const [agent, dispose] of [...agentListenerDisposers]) {
        try {
          dispose();
        } catch {
          // 会话已销毁时撤销可能失败，不影响插件卸载。
        }
        // disposeAgent 在第一个 await 之前就同步撤销了工具注册，所以随后的
        // closeAll 不会漏掉引用计数；归还引用的结果只影响 debug 日志。
        void Promise.resolve(state.mounts.disposeAgent(agent)).catch((error) => {
          logger?.debug?.(LOG_PREFIX + '卸载时回收会话失败：' + messageOf(error));
        });
      }
      agentListenerDisposers.clear();
      // @AI-End A3d4E 20261126 Claude Code
      try {
        state.runner?.cancel();
      } catch {
        // 取消失败不影响后续关闭。
      }
      void state.pool?.closeAll().catch(() => {});
    }, LOG_PREFIX + '生命周期');

    // 加载时异步探测一次；探测期间 available === null。
    if (config.enabled === true && state.runner !== null) {
      void state.reprobe().catch((error) => {
        logger?.warn?.(LOG_PREFIX + '初始 CLI 探测失败：' + messageOf(error));
      });
    } else if (config.enabled !== true) {
      logger?.info?.(LOG_PREFIX + 'enabled=false，跳过 CLI 探测与 MCP 挂载');
    }

    // @AI-Begin J7m2Q 20261126 Claude Code
    /**
     * agents 服务的到货状态与 /agents 自证所需的快照。
     *
     * 为什么不能只在 apply 里读一次：插件行没有（也不该有）`agents` 硬依赖，
     * `@deepseek-ai/dsh-agent` 的 AgentRegistry 自身在等 `sessionProjections`，
     * 往往比本插件更晚才构造并提供服务。这里改用可选注入，服务到货时再补挂
     * 现存会话；只有旧宿主没有 `ctx.inject` 时才退回一次性读取。
     */
    const registryState = { available: false, service: undefined };

    /** 会话 id 前 8 位（面板只用来区分会话，不暴露完整 id）。 */
    function sessionIdOf(agent) {
      const raw = agent?.session?.header?.id ?? agent?.session?.id;
      if (raw === undefined || raw === null) return '';
      return String(raw).slice(0, 8);
    }

    /**
     * agents 服务可用性快照（/agents 的 registry 字段）。
     *
     * count/attached/ids 在请求时实时读 `agents.list()`：补挂是后台异步的，
     * 若只在回调里算一次，面板会一直看到注入瞬间的旧数字。
     *
     * @returns {{ available: boolean, count: number, attached: number, ids: string[] }}
     */
    function registrySnapshot() {
      const service = registryState.service;
      if (registryState.available !== true || service === undefined || service === null) {
        return { available: false, count: 0, attached: 0, ids: [] };
      }
      let listed = [];
      try {
        listed = typeof service.list === 'function' ? service.list() : [];
      } catch (error) {
        logger?.debug?.(LOG_PREFIX + '读取会话列表失败（/agents 只能报告空台账）：' + messageOf(error));
      }
      const agents = Array.isArray(listed)
        ? listed.filter((agent) => agent !== undefined && agent !== null)
        : [];
      return {
        available: true,
        count: agents.length,
        attached: agents.filter((agent) => attachedAgents.has(agent)).length,
        ids: agents.map(sessionIdOf).filter((id) => id !== ''),
      };
    }

    /**
     * 为现存会话补挂：`agent/created` 之外的唯一入口（可选注入回调 / 旧宿主直读）。
     *
     * 插件是 HMR 装进运行中的宿主的：本会话的 agent 在 apply 之前就创建完了，
     * `agent/created` 不会再触发，`agent/pre-step` 也就没机会注册。这里对
     * `agents.list()` 里的现存会话补一次对齐，否则这些会话永久没有工具。
     * 不 await：握手要起子进程，apply 必须立刻返回；失败只告警，留待 pre-step 重试。
     *
     * @param {any} source 带 agents 服务的作用域（可选注入的 scopedCtx 或 ctx）
     * @returns {boolean} 是否拿到了 agents 服务
     */
    function attachExistingAgents(source) {
      const registry = serviceOf(source, 'agents');
      if (registry === undefined || registry === null) {
        // 旧宿主 / headless profile 没有 agents 服务：不是错误，只影响存量会话。
        logger?.debug?.(LOG_PREFIX + 'ctx.agents 不可用，跳过现存会话补挂（只对新会话生效）');
        return false;
      }
      // 先记下服务本身：即使 list() 抛错，/agents 也能自证「注入回调跑过、服务到了」。
      registryState.service = registry;
      registryState.available = true;
      if (typeof registry.list !== 'function') {
        logger?.debug?.(LOG_PREFIX + 'ctx.agents 没有 list()，跳过现存会话补挂（只对新会话生效）');
        return true;
      }
      let existing = [];
      try {
        existing = registry.list();
      } catch (error) {
        logger?.warn?.(LOG_PREFIX + '读取现存会话列表失败，跳过补挂：' + messageOf(error));
        return true;
      }
      const agents = Array.isArray(existing) ? existing.filter((agent) => agent !== undefined && agent !== null) : [];
      if (agents.length === 0) return true;
      const tasks = agents.map((agent) => {
        attachAgent(agent);
        return Promise.resolve(state.mounts.reconcile(agent, { force: true }))
          .catch((error) => logger?.warn?.(LOG_PREFIX + '补挂现存会话失败：' + messageOf(error)));
      });
      void Promise.allSettled(tasks);
      if (config.enabled === true && state.pool !== null) {
        logger?.info?.(LOG_PREFIX + '开始为 ' + agents.length + ' 个现存会话补挂 CodeGraph 工具（后台进行）');
      } else {
        logger?.debug?.(LOG_PREFIX + '已为 ' + agents.length + ' 个现存会话补挂监听（MCP 挂载未启用）');
      }
      return true;
    }

    // /agents 在任何时刻都能回答「注入回调跑过没有、注册表里有多少会话、挂上了几个」。
    state.registrySnapshot = registrySnapshot;
    // @AI-End J7m2Q 20261126 Claude Code

    // @AI-Begin J8n3R 20261126 Claude Code
    if (typeof ctx.inject === 'function') {
      // 可选注入：不把 agents 写进插件行 inject（headless/minimal profile 没有该服务，
      // 写进去会连插件都加载不了）。服务已可用时回调立即执行，否则等到货。
      try {
        const injected = ctx.inject(['agents'], (scopedCtx) => {
          try {
            attachExistingAgents(scopedCtx);
          } catch (error) {
            // 注入回调在宿主的事件总线里执行，异常不能冒泡。
            logger?.warn?.(LOG_PREFIX + 'agents 注入回调失败：' + messageOf(error));
          }
        });
        // Cordis 的 ctx.inject 返回 Fiber，并把它挂到当前插件 fiber 下，卸载时自动
        // dispose；绝不能塞进 ctx.effect（Fiber 是 thenable，effect 会把它的解析值
        // 当撤销函数而抛 Invalid effect）。只有返回普通撤销函数的宿主才需要登记。
        if (typeof injected === 'function') {
          runEffect(ctx, () => injected, LOG_PREFIX + 'agents 可选注入');
        }
      } catch (error) {
        // 宿主声明了 ctx.inject 但实现不可用：退回 fix-2 的一次性读取。
        logger?.warn?.(LOG_PREFIX + 'agents 可选注入注册失败，退回直接读取：' + messageOf(error));
        attachExistingAgents(ctx);
      }
    } else {
      // 旧宿主：保持 fix-2 的行为——apply 里直接读一次。
      attachExistingAgents(ctx);
    }
    // @AI-End J8n3R 20261126 Claude Code
    // @AI-End I6o3C 20261126 Claude Code
  // @AI-Begin I7p4D 20261126 Claude Code
  } catch (error) {
    // apply 绝不抛错：配置再怪也只是这一行不工作，不能拦住 Host 启动。
    logger?.warn?.(LOG_PREFIX + '初始化失败（插件未生效）：' + messageOf(error));
  }
  // @AI-End I7p4D 20261126 Claude Code
}
