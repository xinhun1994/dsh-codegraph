// @AI-Begin Cg7k2 20261126 Claude Code
/**
 * `dsh-codegraph` 的 Client 半：侧栏入口 + 「CodeGraph」主面板。
 *
 * 面板只消费 Host 的仅回环路由 `/api/dsh-codegraph/*`，自身不做任何索引、进程或文件操作：
 * 1. 项目管理：切换 `/projects` 里的候选、手动输入绝对路径、把当前路径设为默认；
 * 2. 索引状态：把 `codegraph status --json` 的字段分区铺开，并把过期信号收成一条警告；
 * 3. 索引维护：sync / index / init，运行中按钮变成取消，并显示已经过的秒数；
 * 4. 符号搜索与下钻：query → 源码 / 调用者 / 被调用 / 影响面四个页签，按需加载；
 * 5. Agent 集成：per-agent 挂载台账、两段提示词开关、CLI 重新探测与诊断报告。
 *
 * 之所以所有数据都从 Host 路由来：浏览器侧拿不到 `ctx.subprocess`，也不应该拿到；
 * 面板只负责呈现与触发，取消与超时语义统一留在 Host 的 CLI 运行器里，避免两套实现漂移。
 */
window.__ModuleLoader__.load({
  id: 'dsh-codegraph',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
// @AI-End Cg7k2 20261126 Claude Code

    // @AI-Begin Nt4vK 20261126 Claude Code
    /** 语言命名空间：与包名一致，Host 的 locale 文件也挂在同名命名空间下。 */
    const NS = 'dsh-codegraph';
    /** 面板 id：`main` 面板 key 与侧栏行 id 必须逐字一致，shell 靠它配对。 */
    const PANEL_ID = 'codegraph';
    /** 侧栏排序：kb-mcp 用 36，这里用 37，避免两个面板抢同一位置。 */
    const PANEL_ORDER = 37;
    /** 路由前缀：Host 的 `ROUTES_PREFIX`，本文件只拼这一段，不硬编码其它前缀。 */
    const ROUTES = '/api/dsh-codegraph';
    /** 样式表 id：重复挂载时用于定位同一个 `<style>` 节点。 */
    const STYLE_ID = 'dsh-codegraph-style';
    /** `/health` 轮询间隔：只用于页脚的健康提示，索引状态不靠轮询。 */
    const POLL_MS = 5000;
    /** 详情页签的固定顺序：源码、调用者、被调用、影响面。 */
    const DETAIL_TABS = ['source', 'callers', 'callees', 'impact'];
    /** 维护动作 → 成功提示键：三个写操作文案不同，集中在这里避免分支散落。 */
    const NOTICE_BY_ACTION = {
      sync: 'notice.syncDone',
      index: 'notice.indexDone',
      init: 'notice.initDone',
    };
    /**
     * 契约 §3.7 的 17 条路由（`/settings` 同时承载 GET 与 POST，所以路径只有 16 个）。
     * 全部用模板字面量拼 `ROUTES`，`test/panel/check-keys.mjs` 会正则抽出并核对白名单，
     * 这样任何手滑写成别的路径都会在测试里立刻暴露。
     */
    const API = {
      health: `${ROUTES}/health`,
      status: `${ROUTES}/status`,
      query: `${ROUTES}/query`,
      callers: `${ROUTES}/callers`,
      callees: `${ROUTES}/callees`,
      impact: `${ROUTES}/impact`,
      node: `${ROUTES}/node`,
      sync: `${ROUTES}/sync`,
      index: `${ROUTES}/index`,
      init: `${ROUTES}/init`,
      projects: `${ROUTES}/projects`,
      agents: `${ROUTES}/agents`,
      settings: `${ROUTES}/settings`,
      reprobe: `${ROUTES}/reprobe`,
      cancel: `${ROUTES}/cancel`,
      version: `${ROUTES}/version`,
      diagnose: `${ROUTES}/diagnose`,
      // @AI-Begin Gh4mQ 20261126 Claude Code
      graph: `${ROUTES}/graph`,
      // @AI-End Gh4mQ 20261126 Claude Code
    };
    // @AI-End Nt4vK 20261126 Claude Code

    // @AI-Begin zHKqs 20261215 Claude Code
    // 会话头部入口与主面板之间的临时目标总线：入口先写，面板挂载或已挂载时消费。
    let pendingCodegraphTarget = null;
    const codegraphTargetListeners = new Set();
    // @AI-End zHKqs 20261215 Claude Code

    // @AI-Begin xzrMh 20261215 Claude Code
    /**
     * 记录面板目标并通知当前已订阅的监听器。
     * @param {{ path?: string, sessionId?: string }} target 目标工程路径与会话 id。
     * @returns void
     */
    function requestCodegraphTarget(target) {
      const source = target !== null && typeof target === 'object' ? target : {};
      const path = typeof source.path === 'string' ? source.path.trim() : '';
      const sessionId = source.sessionId === undefined || source.sessionId === null
        ? ''
        : String(source.sessionId);
      // @AI-Begin Q7wXn 20261216 Claude Code
      const nextTarget = { path, sessionId };
      // 面板已挂载时由监听器直接消费，不留 pending，避免已消费目标残留到后续订阅。
      if (codegraphTargetListeners.size === 0) {
        pendingCodegraphTarget = nextTarget;
        return;
      }
      pendingCodegraphTarget = null;
      for (const listener of [...codegraphTargetListeners]) {
        try {
          listener(nextTarget);
        } catch {
          // 单个监听器失败不影响其它订阅者。
        }
      }
      // @AI-End Q7wXn 20261216 Claude Code
    }
    // @AI-End xzrMh 20261215 Claude Code

    // @AI-Begin EkhcX 20261215 Claude Code
    /**
     * 取出并清空待处理的面板目标。
     * @returns {{ path: string, sessionId: string } | null} 目标或 null。
     */
    function takeCodegraphTarget() {
      const current = pendingCodegraphTarget;
      pendingCodegraphTarget = null;
      return current;
    }
    // @AI-End EkhcX 20261215 Claude Code

    // @AI-Begin mVjtj 20261215 Claude Code
    /**
     * 订阅面板目标；若已有 pending 目标，订阅时立即消费并回调。
     * @param {(target: { path: string, sessionId: string }) => void} listener 监听器。
     * @returns {() => void} 取消订阅函数。
     */
    function subscribeCodegraphTarget(listener) {
      if (typeof listener !== 'function') return () => {};
      codegraphTargetListeners.add(listener);
      if (pendingCodegraphTarget !== null) {
        const current = pendingCodegraphTarget;
        pendingCodegraphTarget = null;
        try {
          listener(current);
        } catch {
          // 监听器异常不影响订阅关系。
        }
      }
      return () => {
        codegraphTargetListeners.delete(listener);
      };
    }
    // @AI-End mVjtj 20261215 Claude Code

    // @AI-Begin Zh9wq 20261126 Claude Code
    /** 简体中文文案：键集基准，en 必须逐键镜像。 */
    const zh = {
      'panel.label': 'Codegraph',
      'page.title': 'CodeGraph',
      'page.subtitle': '查看当前项目的 CodeGraph 索引状态，搜索符号、下钻调用链与影响面，并执行增量同步、全量重建或初始化。',
      'action.refresh': '刷新',
      'action.refreshing': '刷新中…',
      'action.retry': '重试',
      'label.loading': '加载中…',
      'label.suggested': '建议',
      'section.project': '项目',
      'field.project': '项目',
      'label.selectProject': '选择项目',
      'field.path': '项目路径',
      'placeholder.projectPath': '输入项目目录绝对路径，回车切换',
      'action.open': '打开',
      'action.setDefault': '设为默认',
      'label.currentPath': '当前生效路径',
      'label.notIndexed': '未索引',
      'label.noProjects': '还没有可切换的项目：在上面输入一个已索引的目录，或在「索引维护」里初始化一个新目录。',
      'label.noProjectsOption': '（暂无项目）',
      'meta.indexed': '已索引 {count} 个',
      'meta.tools': '{count} 个工具',
      'meta.agents': '{count} 个 agent',
      'meta.liveAgents': '活跃 agent {count}',
      'notice.defaultSaved': '已把 {path} 设为默认项目。',
      'error.noPath': '请先选择或输入一个项目目录。',
      'section.status': '索引状态',
      'status.initialized': '初始化',
      'status.version': '版本',
      'status.files': '文件数',
      'status.nodes': '符号数',
      'status.edges': '边数',
      'status.lastIndexed': '最后索引',
      'status.pending': '待同步变更',
      'status.dbSize': '库大小',
      'status.yes': '已初始化',
      'status.no': '未初始化',
      'value.none': '—',
      'value.noPending': '无',
      'state.indexed': '已索引',
      'state.missing': '未找到索引',
      'state.not-a-project': '不是项目根',
      'state.no-cwd': '无工作目录',
      'state.unknown': '未知',
      'label.cli': 'CLI',
      'label.available': '可用',
      'label.cliUnavailable': '不可用',
      'label.cliProbing': '探测中…',
      'label.mount': '工具挂载',
      'label.mounted': '已挂载',
      'label.notMounted': '未挂载',
      'label.raw': 'CLI 原始输出',
      'label.noProjectPath': '先选择一个项目，这里会显示索引状态。',
      'warn.title': '索引可能已过期',
      'warn.reindexRecommended': 'CLI 建议重建索引。',
      'warn.versionDrift': '索引由 {built} 构建，当前版本为 {current}。',
      'warn.worktreeMismatch': '工作树与索引不一致：{detail}',
      'section.maintain': '索引维护',
      'action.sync': '增量同步',
      'action.index': '全量重建',
      'action.init': '初始化索引',
      'action.cancel': '取消',
      'confirm.index': '全量重建会重新扫描整个项目并覆盖现有索引，可能耗时较久。确定继续？',
      'confirm.init': '将在该目录创建 .codegraph 索引并执行首次全量索引。确定继续？',
      'notice.syncDone': '增量同步完成，用时 {duration}。',
      'notice.indexDone': '全量重建完成，用时 {duration}。',
      'notice.initDone': '初始化完成，用时 {duration}。',
      'notice.cancelled': '已请求取消进行中的任务。',
      'notice.noCancel': '没有可取消的任务。',
      'maint.hint': 'sync 只处理改动过的文件；index 全量重建现有索引；init 只用于还没有索引的目录。',
      'maint.noPath': '先选择项目后再执行维护操作。',
      'maint.running': '正在执行「{action}」，已运行 {seconds}s。',
      'maint.cancelling': '已请求取消，等待进程退出…',
      'section.search': '符号搜索',
      'field.search': '关键词',
      'field.kind': '类型（可选）',
      'placeholder.search': '符号名、限定名或文件片段',
      'placeholder.kind': '如 function / class',
      'action.search': '搜索',
      'label.matches': '{count} 条结果',
      'label.noMatches': '没有匹配的符号。',
      'label.noSearchYet': '输入关键词后回车或点「搜索」。点击结果可在下方查看源码与调用关系。',
      'label.searchHint': '搜索走 codegraph query；点击结果会加载源码，并可继续查看调用者、被调用与影响面。',
      'label.score': 'score {score}',
      'error.searchEmpty': '请先输入搜索关键词。',
      'section.detail': '详情',
      'tab.source': '源码',
      'tab.callers': '调用者',
      'tab.callees': '被调用',
      'tab.impact': '影响面',
      'label.emptyDetail': '先在「符号搜索」里选择一条结果，或点击调用者 / 被调用里的符号。',
      'label.currentSymbol': '当前符号',
      'label.callersEmpty': '没有调用者。',
      'label.calleesEmpty': '没有被调用。',
      'label.impactEmpty': '影响面为空。',
      'field.depth': '深度',
      'action.runImpact': '查询影响面',
      'label.impactSummary': '{nodes} 个节点 · {edges} 条边 · {count} 个受影响符号',
      'label.affected': '受影响符号',
      'label.noContent': '没有可显示的内容。',
      'section.agents': 'Agent 集成',
      // @AI-Begin ks5yC 20261215 Claude Code
      'entry.label': 'CodeGraph',
      'entry.hint': '打开当前工程的 CodeGraph 面板',
      // @AI-End ks5yC 20261215 Claude Code
      // @AI-Begin yW2z4 20261216 Claude Code
      'agents.toolsTitle': 'Agent 工具',
      'agents.toolsHint': '挂载会写入该 Agent 的用户级（全局）配置。',
      'agents.noTools': '没有检测到可用的 Agent 工具。',
      'agents.toolMounted': '已挂载',
      'agents.toolNotMounted': '未挂载',
      'agents.toolBuiltin': '内置',
      'agents.mount': '挂载',
      'agents.unmount': '卸载',
      'agents.toolBusy': '处理中…',
      'agents.toolUnavailable': '未检测到',
      'notice.agentToolMounted': '已把 CodeGraph 挂载到 {name}。',
      'notice.agentToolUnmounted': '已从 {name} 卸载 CodeGraph。',
      // @AI-End yW2z4 20261216 Claude Code
      'label.mounts': '挂载台账',
      'label.noMounts': '当前没有挂载任何项目的工具。',
      'label.mountReason': '原因：{reason}',
      'label.instructions': '提示词 {bytes} B',
      'agent.state.connected': '已连接',
      'agent.state.connecting': '连接中',
      'agent.state.closed': '已关闭',
      'toggle.announce': '在提示词里公告本插件',
      'toggle.announceHint': '让 agent 知道侧栏有 Codegraph 面板。',
      'toggle.usage': '注入 CodeGraph 用法指引',
      'toggle.usageHint': '仅在会话已挂载工具且 CLI 可用时生效。',
      'action.reprobe': '重新探测',
      'label.probedAt': '探测于 {time}',
      'label.layout': '解析方式',
      'notice.reprobed': 'CLI 探测已重新执行。',
      'notice.settingsSaved': '设置已保存。',
      'action.diagnose': '诊断报告',
      'action.hideDiagnose': '收起诊断',
      'label.diagnoseLoading': '正在生成诊断报告…',
      'error.http': '请求失败（HTTP {status}）',
      'error.network': '网络错误：{error}',
      'error.invalidResponse': '返回内容不是合法 JSON',
      'hint.prefix': '提示：{hint}',
      'hint.localOnly': '面板路由仅接受本机回环访问。',
      'footer.host': 'Host {version} · 挂载 {mounts} · CLI {cli}',
      'footer.hostDown': 'Host 不可达：{error}',
      'footer.disabled': '插件已停用',
      'version.title': '插件版本',
      'version.local': '本地版本',
      'version.latest': '最新版本',
      'version.upToDate': '已是最新',
      'version.hasUpdate': '有新版本',
      'version.noRelease': '暂无发布版本',
      'version.upgrade': '升级',
      'version.upgrading': '升级中…',
      'version.done': '升级完成',
      'version.failed': '升级失败',
      'version.checkFailed': '检查失败',
      'version.centerMissing': '版本中心未启用',
      'version.confirm': '确认升级 dsh-codegraph 到最新版本？',
      'section.cliVersion': 'CodeGraph CLI',
      'cliVersion.installed': '已安装',
      'cliVersion.notInstalled': '未安装',
      'cliVersion.local': '本机版本',
      'cliVersion.latest': '最新版本',
      'cliVersion.upToDate': '已是最新',
      'cliVersion.hasUpdate': '有新版本',
      'cliVersion.install': '安装',
      'cliVersion.installing': '安装中…',
      'cliVersion.update': '更新',
      'cliVersion.updating': '更新中…',
      'cliVersion.check': '检查更新',
      'cliVersion.checking': '检查中…',
      'cliVersion.installDone': '安装完成：{version}',
      'cliVersion.updateDone': '更新完成：{version}',
      'cliVersion.checkFailed': '检查最新版本失败',
      'cliVersion.hint': '更新会下载新版并安全替换安装目录（Windows 独立安装包整目录切换）；安装通过 npm 全局安装 @colbymchenry/codegraph。',
      // @AI-Begin Jk2wF 20261126 Claude Code
      'section.graph': '代码图谱',
      'graph.levelAria': '图谱级别',
      'graph.level.files': '文件',
      'graph.level.symbols': '符号',
      'graph.level.focus': '聚焦',
      'field.focus': '焦点',
      'placeholder.focus': '符号名或文件路径',
      'field.graphDepth': '跳数',
      'action.applyFocus': '聚焦',
      'action.fitGraph': '适应窗口',
      'action.relayout': '重新布局',
      'graph.nodeCount': '{count} 个节点',
      'graph.edgeCount': '{count} 条边',
      'graph.degraded': '已降级：{reason}',
      'graph.degradedFlag': '已降级',
      'graph.truncated': '已截断',
      'graph.layouting': '布局中…',
      'graph.empty': '这个项目还没有可渲染的图谱。',
      'graph.emptyReason': '原因：{reason}',
      'graph.noPath': '先选择一个项目，这里会显示可交互的代码图谱。',
      'graph.focusRequired': '请输入焦点符号或文件路径，再按回车或点「聚焦」。',
      'graph.hint': '拖拽平移，滚轮缩放；+ / - 缩放，0 适应窗口；点击节点查看详情，点击空白取消选中。',
      'graph.filterKinds': '节点类型',
      'graph.filterEdges': '边类型',
      'graph.legend': '图例',
      'graph.legendShape': '形状区分节点类型：方形 = 文件 / 命名空间，菱形 = 类 / 接口，圆形 = 函数 / 方法，三角 = 字段 / 常量',
      'graph.legendEdge': '线型区分边类型：实线 = calls，虚线 / 点线 = imports、references、extends 等',
      'graph.legendState': '蓝色 = 悬停或选中，其余降低不透明度',
      'graph.labelHint': '节点超过 800 个时，标签只在悬停或选中时显示。',
      'graph.nodeAria': '{label}，{kind}，{location}',
      // @AI-End Jk2wF 20261126 Claude Code
    };
    // @AI-End Zh9wq 20261126 Claude Code

    // @AI-Begin En3tY 20261126 Claude Code
    /** English copy: every key must exist in zh with the same name. */
    const en = {
      'panel.label': 'Codegraph',
      'page.title': 'CodeGraph',
      'page.subtitle': 'Inspect the CodeGraph index for the current project, search symbols, walk call chains and impact, and run incremental sync, a full rebuild or a first init.',
      'action.refresh': 'Refresh',
      'action.refreshing': 'Refreshing…',
      'action.retry': 'Retry',
      'label.loading': 'Loading…',
      'label.suggested': 'suggested',
      'section.project': 'Project',
      'field.project': 'Project',
      'label.selectProject': 'Select a project',
      'field.path': 'Project path',
      'placeholder.projectPath': 'Enter an absolute project directory and press Enter',
      'action.open': 'Open',
      'action.setDefault': 'Set as default',
      'label.currentPath': 'Active path',
      'label.notIndexed': 'not indexed',
      'label.noProjects': 'No project to switch to yet: enter an indexed directory above, or initialize a new one under Index maintenance.',
      'label.noProjectsOption': '(no projects)',
      'meta.indexed': '{count} indexed',
      'meta.tools': '{count} tools',
      'meta.agents': '{count} agents',
      'meta.liveAgents': '{count} live agents',
      'notice.defaultSaved': 'Default project set to {path}.',
      'error.noPath': 'Select or enter a project directory first.',
      'section.status': 'Index status',
      'status.initialized': 'Initialized',
      'status.version': 'Version',
      'status.files': 'Files',
      'status.nodes': 'Symbols',
      'status.edges': 'Edges',
      'status.lastIndexed': 'Last indexed',
      'status.pending': 'Pending changes',
      'status.dbSize': 'Database size',
      'status.yes': 'Yes',
      'status.no': 'No',
      'value.none': '—',
      'value.noPending': 'None',
      'state.indexed': 'Indexed',
      'state.missing': 'No index found',
      'state.not-a-project': 'Not a project root',
      'state.no-cwd': 'No working directory',
      'state.unknown': 'Unknown',
      'label.cli': 'CLI',
      'label.available': 'available',
      'label.cliUnavailable': 'unavailable',
      'label.cliProbing': 'Probing…',
      'label.mount': 'Tool mount',
      'label.mounted': 'Mounted',
      'label.notMounted': 'Not mounted',
      'label.raw': 'Raw CLI output',
      'label.noProjectPath': 'Select a project to see its index status.',
      'warn.title': 'The index may be stale',
      'warn.reindexRecommended': 'The CLI recommends a reindex.',
      'warn.versionDrift': 'Index built with {built}; current version is {current}.',
      'warn.worktreeMismatch': 'Worktree and index differ: {detail}',
      'section.maintain': 'Index maintenance',
      'action.sync': 'Incremental sync',
      'action.index': 'Full rebuild',
      'action.init': 'Initialize index',
      'action.cancel': 'Cancel',
      'confirm.index': 'A full rebuild rescans the whole project and overwrites the current index. It can take a while. Continue?',
      'confirm.init': 'This creates a .codegraph index in the directory and runs the first full index. Continue?',
      'notice.syncDone': 'Incremental sync finished in {duration}.',
      'notice.indexDone': 'Full rebuild finished in {duration}.',
      'notice.initDone': 'Initialization finished in {duration}.',
      'notice.cancelled': 'Cancellation requested for the running task.',
      'notice.noCancel': 'Nothing to cancel.',
      'maint.hint': 'sync only processes changed files; index rebuilds everything; init is only for directories without an index.',
      'maint.noPath': 'Select a project before running maintenance.',
      'maint.running': 'Running {action} for {seconds}s.',
      'maint.cancelling': 'Cancellation requested; waiting for the process to exit…',
      'section.search': 'Symbol search',
      'field.search': 'Keyword',
      'field.kind': 'Kind (optional)',
      'placeholder.search': 'Symbol name, qualified name or file fragment',
      'placeholder.kind': 'e.g. function / class',
      'action.search': 'Search',
      'label.matches': '{count} matches',
      'label.noMatches': 'No matching symbol.',
      'label.noSearchYet': 'Type a keyword and press Enter or click Search. Clicking a result shows its source and relations below.',
      'label.searchHint': 'Search runs codegraph query; clicking a result loads its source and lets you drill into callers, callees and impact.',
      'label.score': 'score {score}',
      'error.searchEmpty': 'Type a search keyword first.',
      'section.detail': 'Details',
      'tab.source': 'Source',
      'tab.callers': 'Callers',
      'tab.callees': 'Callees',
      'tab.impact': 'Impact',
      'label.emptyDetail': 'Pick a search result first, or click a symbol in Callers or Callees.',
      'label.currentSymbol': 'Current symbol',
      'label.callersEmpty': 'No callers.',
      'label.calleesEmpty': 'No callees.',
      'label.impactEmpty': 'No impact.',
      'field.depth': 'Depth',
      'action.runImpact': 'Run impact',
      'label.impactSummary': '{nodes} nodes · {edges} edges · {count} affected symbols',
      'label.affected': 'Affected symbols',
      'label.noContent': 'Nothing to show.',
      'section.agents': 'Agent integration',
      // @AI-Begin w7dQb 20261215 Claude Code
      'entry.label': 'CodeGraph',
      'entry.hint': 'Open CodeGraph for the current project',
      // @AI-End w7dQb 20261215 Claude Code
      // @AI-Begin zX7a1 20261216 Claude Code
      'agents.toolsTitle': 'Agent tools',
      'agents.toolsHint': 'Mounting writes that agent\'s user-level (global) configuration.',
      'agents.noTools': 'No available agent tools detected.',
      'agents.toolMounted': 'Mounted',
      'agents.toolNotMounted': 'Not mounted',
      'agents.toolBuiltin': 'Built-in',
      'agents.mount': 'Mount',
      'agents.unmount': 'Unmount',
      'agents.toolBusy': 'Working…',
      'agents.toolUnavailable': 'Not detected',
      'notice.agentToolMounted': 'Mounted CodeGraph into {name}.',
      'notice.agentToolUnmounted': 'Unmounted CodeGraph from {name}.',
      // @AI-End zX7a1 20261216 Claude Code
      'label.mounts': 'Mount ledger',
      'label.noMounts': 'No project tools are mounted right now.',
      'label.mountReason': 'Reason: {reason}',
      'label.instructions': 'Prompt {bytes} B',
      'agent.state.connected': 'Connected',
      'agent.state.connecting': 'Connecting',
      'agent.state.closed': 'Closed',
      'toggle.announce': 'Announce this plugin in the prompt',
      'toggle.announceHint': 'Tells the agent that a Codegraph panel exists in the sidebar.',
      'toggle.usage': 'Inject CodeGraph usage guidance',
      'toggle.usageHint': 'Only applies when this session has mounted tools and the CLI is available.',
      'action.reprobe': 'Probe again',
      'label.probedAt': 'Probed at {time}',
      'label.layout': 'Resolution',
      'notice.reprobed': 'CLI probe finished again.',
      'notice.settingsSaved': 'Settings saved.',
      'action.diagnose': 'Diagnostics',
      'action.hideDiagnose': 'Hide diagnostics',
      'label.diagnoseLoading': 'Generating the diagnostics report…',
      'error.http': 'Request failed (HTTP {status})',
      'error.network': 'Network error: {error}',
      'error.invalidResponse': 'Response is not valid JSON',
      'hint.prefix': 'Hint: {hint}',
      'hint.localOnly': 'Panel routes accept loopback access only.',
      'footer.host': 'Host {version} · mounts {mounts} · CLI {cli}',
      'footer.hostDown': 'Host unreachable: {error}',
      'footer.disabled': 'Plugin disabled',
      'version.title': 'Plugin version',
      'version.local': 'Local version',
      'version.latest': 'Latest version',
      'version.upToDate': 'Up to date',
      'version.hasUpdate': 'Update available',
      'version.noRelease': 'No release yet',
      'version.upgrade': 'Upgrade',
      'version.upgrading': 'Upgrading…',
      'version.done': 'Upgrade complete',
      'version.failed': 'Upgrade failed',
      'version.checkFailed': 'Check failed',
      'version.centerMissing': 'Version center is not enabled',
      'version.confirm': 'Upgrade dsh-codegraph to the latest version?',
      'section.cliVersion': 'CodeGraph CLI',
      'cliVersion.installed': 'Installed',
      'cliVersion.notInstalled': 'Not installed',
      'cliVersion.local': 'Local version',
      'cliVersion.latest': 'Latest version',
      'cliVersion.upToDate': 'Up to date',
      'cliVersion.hasUpdate': 'Update available',
      'cliVersion.install': 'Install',
      'cliVersion.installing': 'Installing…',
      'cliVersion.update': 'Update',
      'cliVersion.updating': 'Updating…',
      'cliVersion.check': 'Check for updates',
      'cliVersion.checking': 'Checking…',
      'cliVersion.installDone': 'Installed: {version}',
      'cliVersion.updateDone': 'Updated: {version}',
      'cliVersion.checkFailed': 'Failed to check the latest version',
      'cliVersion.hint': 'Updates download the new release and swap the install safely (atomic directory swap for the Windows bundle); installation runs a global npm install of @colbymchenry/codegraph.',
      // @AI-Begin Wm6tR 20261126 Claude Code
      'section.graph': 'Code graph',
      'graph.levelAria': 'Graph level',
      'graph.level.files': 'Files',
      'graph.level.symbols': 'Symbols',
      'graph.level.focus': 'Focus',
      'field.focus': 'Focus',
      'placeholder.focus': 'Symbol name or file path',
      'field.graphDepth': 'Hops',
      'action.applyFocus': 'Focus',
      'action.fitGraph': 'Fit',
      'action.relayout': 'Re-layout',
      'graph.nodeCount': '{count} nodes',
      'graph.edgeCount': '{count} edges',
      'graph.degraded': 'Aggregated: {reason}',
      'graph.degradedFlag': 'Aggregated',
      'graph.truncated': 'Truncated',
      'graph.layouting': 'Laying out…',
      'graph.empty': 'This project has no renderable graph yet.',
      'graph.emptyReason': 'Reason: {reason}',
      'graph.noPath': 'Select a project to see the interactive code graph.',
      'graph.focusRequired': 'Enter a focus symbol or file path, then press Enter or click Focus.',
      'graph.hint': 'Drag to pan, scroll to zoom; + / - to zoom, 0 to fit; click a node for details, click empty space to clear the selection.',
      'graph.filterKinds': 'Node kinds',
      'graph.filterEdges': 'Edge kinds',
      'graph.legend': 'Legend',
      'graph.legendShape': 'Shape marks the node kind: square = file / namespace, diamond = class / interface, circle = function / method, triangle = field / constant',
      'graph.legendEdge': 'Dash pattern marks the edge kind: solid = calls, dashed / dotted = imports, references, extends and more',
      'graph.legendState': 'Blue = hovered or selected; everything else is dimmed',
      'graph.labelHint': 'Labels appear on hover or selection when the graph has more than 800 nodes.',
      'graph.nodeAria': '{label}, {kind}, {location}',
      // @AI-End Wm6tR 20261126 Claude Code
    };
    // @AI-End En3tY 20261126 Claude Code

    // @AI-Begin Tr6bV 20261126 Claude Code
    /** 由 {@link apply} 绑定的翻译函数；未绑定时回退 zh，保证首帧也有中文可读。 */
    let boundTranslate = null;

    /**
     * 通过插件命名空间翻译；缺键回显键名，方便一眼看出漏翻。
     * @param key - 字典键。
     * @param params - `{name}` 插值参数。
     * @returns 本地化文案。
     */
    function t(key, params) {
      if (boundTranslate !== null) return params === undefined ? boundTranslate(key) : boundTranslate(key, params);
      const template = zh[key] ?? key;
      if (params === undefined) return template;
      return template.replace(/\{(\w+)\}/g, (match, name) => (params[name] === undefined ? match : String(params[name])));
    }

    /**
     * 把任意抛出物转成可读文本。
     * @param error - 抛出物。
     * @returns 文本。
     */
    function messageOf(error) {
      if (error instanceof Error && typeof error.message === 'string' && error.message !== '') return error.message;
      return String(error);
    }

    /**
     * 取错误的 `hint`（Host 的失败体里带它）。
     * @param error - 抛出物。
     * @returns 提示文本，没有则为空串。
     */
    function hintOf(error) {
      if (error !== null && typeof error === 'object' && typeof error.hint === 'string') return error.hint;
      return '';
    }

    /**
     * 构造带 hint 的 Error；`hint` 是自定义字段，Host 的 `{ok:false, error, hint}` 原样透传。
     * @param message - 错误文本。
     * @param hint - 可选提示。
     * @returns Error。
     */
    function failure(message, hint) {
      const error = new Error(message);
      if (typeof hint === 'string' && hint !== '') error.hint = hint;
      return error;
    }

    /**
     * 收敛成错误条的模型：`{message, hint}`。
     * @param error - 抛出物。
     * @returns 错误条数据。
     */
    function toError(error) {
      return { message: messageOf(error), hint: hintOf(error) };
    }
    // @AI-End Tr6bV 20261126 Claude Code

    // @AI-Begin Rq8sL 20261126 Claude Code
    /**
     * 请求一条 Host 同源 JSON 路由。
     *
     * 失败一律抛 Error：网络错误、非 2xx、以及 200 但 `ok:false`（例如 CLI 不可用）。
     * 200 + ok:false 也当失败，是为了让面板统一走错误条，避免"看起来成功但没数据"。
     *
     * @param urlPath - 同源路径。
     * @param options - `method` / `body` / `allowFailure`。
     * @returns 解码后的响应体。
     */
    async function requestJson(urlPath, options) {
      const settings = options ?? {};
      const headers = { accept: 'application/json' };
      const init = { method: settings.method ?? 'GET', headers, credentials: 'same-origin' };
      if (settings.body !== undefined) {
        headers['content-type'] = 'application/json';
        init.body = JSON.stringify(settings.body);
      }
      let response;
      try {
        response = await fetch(urlPath, init);
      } catch (caught) {
        throw failure(t('error.network', { error: messageOf(caught) }));
      }
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      if (response.ok !== true) {
        const detail = body !== null && typeof body === 'object' && typeof body.error === 'string' ? body.error : '';
        const hint = body !== null && typeof body === 'object' && typeof body.hint === 'string' ? body.hint : '';
        throw failure(detail !== '' ? detail : t('error.http', { status: response.status }), hint);
      }
      if (body === null || typeof body !== 'object') throw failure(t('error.invalidResponse'));
      if (settings.allowFailure !== true && body.ok !== true) {
        const detail = typeof body.error === 'string' && body.error !== '' ? body.error : t('error.invalidResponse');
        throw failure(detail, typeof body.hint === 'string' ? body.hint : '');
      }
      return body;
    }

    /**
     * 拼查询串；空串 / `undefined` / `null` 一律跳过，避免把"没填"发成 `?q=`。
     * @param base - 路由路径。
     * @param params - 查询参数。
     * @returns 完整路径。
     */
    function withQuery(base, params) {
      const parts = [];
      const keys = Object.keys(params);
      for (const key of keys) {
        const value = params[key];
        if (value === undefined || value === null) continue;
        const text = String(value).trim();
        if (text === '') continue;
        parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(text));
      }
      return parts.length === 0 ? base : base + '?' + parts.join('&');
    }

    /**
     * 把 Promise 的两种结局压成同一个形状，便于并发之后逐项判断。
     * @param promise - 待观察的 Promise。
     * @returns `{ok:true, body}` 或 `{ok:false, error}`。
     */
    function settle(promise) {
      return promise.then(
        (body) => ({ ok: true, body }),
        (error) => ({ ok: false, error }),
      );
    }

    /**
     * 详情页签 → 路由。切换页签才发请求，避免一次点开就并发四个 CLI。
     * @param name - 符号名。
     * @param tab - 页签。
     * @param path - 项目路径（可空，Host 会自行回退）。
     * @param depth - 影响面深度。
     * @returns 带查询串的路径。
     */
    function detailUrl(name, tab, path, depth, file) {
      if (tab === 'callers') return withQuery(API.callers, { symbol: name, path });
      if (tab === 'callees') return withQuery(API.callees, { symbol: name, path });
      if (tab === 'impact') return withQuery(API.impact, { symbol: name, path, depth });
      // @AI-Begin Ra5iS 20261126 Claude Code
      // 文件级图谱节点没有符号名，走 `codegraph node -f <file>` 的文件模式；
      // 其它情况保持原有的 name 查询，避免改变搜索结果既有行为。
      if (typeof file === 'string' && file !== '') return withQuery(API.node, { file, path });
      // @AI-End Ra5iS 20261126 Claude Code
      return withQuery(API.node, { name, path });
    }

    /**
     * 详情缓存键：影响面按"第几次查询"区分，这样改深度必须点按钮才会重新请求，
     * 而不是输入框每敲一个字符就打一次 CLI。
     * @param name - 符号名。
     * @param tab - 页签。
     * @param run - 影响面查询序号。
     * @returns 缓存键。
     */
    function detailKey(name, tab, run) {
      return tab === 'impact' ? name + '|impact|' + String(run) : name + '|' + tab;
    }
    // @AI-End Rq8sL 20261126 Claude Code

    // @AI-Begin Fm2xK 20261126 Claude Code
    /**
     * 宽松数字解析：字符串数字也算数字，非法一律 null，避免 `NaN` 渗进界面。
     * @param value - 任意值。
     * @returns 有限数字或 null。
     */
    function asNumber(value) {
      if (typeof value === 'number') return Number.isFinite(value) ? value : null;
      if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
      }
      return null;
    }

    /**
     * 千分位计数；缺失字段统一显示「—」（契约要求所有字段按可能不存在渲染）。
     * @param value - 计数。
     * @returns 展示文本。
     */
    function formatCount(value) {
      const number = asNumber(value);
      if (number === null) return t('value.none');
      return String(Math.round(number)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }

    /**
     * 字节数 → B / KB / MB / GB。
     * @param value - 字节数。
     * @returns 展示文本。
     */
    function formatBytes(value) {
      const number = asNumber(value);
      if (number === null || number < 0) return t('value.none');
      if (number < 1024) return Math.round(number) + ' B';
      if (number < 1048576) return (number / 1024).toFixed(1) + ' KB';
      if (number < 1073741824) return (number / 1048576).toFixed(1) + ' MB';
      return (number / 1073741824).toFixed(1) + ' GB';
    }

    /**
     * 时间戳（ISO 字符串或 epoch 毫秒）→ 本地时间；解析失败原样回显，别把有效信息吞掉。
     * @param value - 时间戳。
     * @returns 展示文本。
     */
    function formatStamp(value) {
      let date = null;
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) date = new Date(value);
      if (typeof value === 'string' && value !== '') date = new Date(value);
      if (date === null || Number.isNaN(date.getTime())) return typeof value === 'string' && value !== '' ? value : t('value.none');
      return date.toLocaleString();
    }

    /**
     * `pendingChanges` 三段计数 → 紧凑文本；全 0 时给出「无」，避免三组 0 占地方。
     * @param pending - `{added, modified, removed}`。
     * @returns 展示文本。
     */
    function formatPending(pending) {
      if (pending === null || typeof pending !== 'object') return t('value.none');
      const added = asNumber(pending.added) ?? 0;
      const modified = asNumber(pending.modified) ?? 0;
      const removed = asNumber(pending.removed) ?? 0;
      if (added + modified + removed === 0) return t('value.noPending');
      return '+' + String(added) + ' · ~' + String(modified) + ' · -' + String(removed);
    }

    /**
     * 毫秒 → `N ms` / `N.N s`。
     * @param value - 毫秒。
     * @returns 展示文本。
     */
    function formatDuration(value) {
      const number = asNumber(value);
      if (number === null) return t('value.none');
      if (number < 1000) return Math.round(number) + ' ms';
      return (number / 1000).toFixed(1) + ' s';
    }

    /**
     * 搜索得分保留一位小数。
     * @param value - 得分。
     * @returns 展示文本。
     */
    function formatScore(value) {
      const number = asNumber(value);
      return number === null ? t('value.none') : number.toFixed(1);
    }

    /**
     * `filePath:startLine`；两者都缺时显示「—」。
     * @param item - 含 `filePath` / `startLine` 的条目。
     * @returns 展示文本。
     */
    function formatLocation(item) {
      if (item === null || typeof item !== 'object') return t('value.none');
      const file = typeof item.filePath === 'string' && item.filePath !== '' ? item.filePath : '';
      if (file === '') return t('value.none');
      const line = asNumber(item.startLine);
      return line === null ? file : file + ':' + String(line);
    }

    /**
     * locateIndex 的四种状态 + 未知；未知状态原样回显，方便排查上游新增状态。
     * @param state - `indexState`。
     * @returns 展示文本。
     */
    function stateLabel(state) {
      if (typeof state !== 'string' || state === '') return t('state.unknown');
      if (state === 'indexed') return t('state.indexed');
      if (state === 'missing') return t('state.missing');
      if (state === 'not-a-project') return t('state.not-a-project');
      if (state === 'no-cwd') return t('state.no-cwd');
      return state;
    }

    /**
     * 挂载状态标签；未知状态原样回显。
     * @param state - `connected` / `connecting` / `closed`。
     * @returns 展示文本。
     */
    function agentStateLabel(state) {
      if (state === 'connected') return t('agent.state.connected');
      if (state === 'connecting') return t('agent.state.connecting');
      if (state === 'closed') return t('agent.state.closed');
      return typeof state === 'string' && state !== '' ? state : t('state.unknown');
    }

    /**
     * CLI 探测结果 → 一行文本；`available:null` 表示 Host 仍在探测。
     * @param cli - `/settings` 或 `/status` 的 `cli`。
     * @returns 展示文本。
     */
    function cliSummary(cli) {
      if (cli === null || typeof cli !== 'object') return t('label.cliProbing');
      if (cli.available === true) {
        const version = typeof cli.version === 'string' && cli.version !== '' ? cli.version : t('label.available');
        return 'CLI ' + version;
      }
      if (cli.available === false) {
        const error = typeof cli.error === 'string' && cli.error !== '' ? ' · ' + cli.error : '';
        return 'CLI ' + t('label.cliUnavailable') + error;
      }
      return t('label.cliProbing');
    }

    /**
     * `/status.mount` → 「已挂载 · N 个工具 · M 个 agent」。
     * @param mount - 挂载快照。
     * @returns 展示文本。
     */
    function mountSummary(mount) {
      if (mount === null || typeof mount !== 'object' || mount.mounted !== true) return t('label.notMounted');
      const tools = Array.isArray(mount.tools) ? mount.tools.length : 0;
      const agents = asNumber(mount.agents) ?? 0;
      return t('label.mounted') + ' · ' + t('meta.tools', { count: tools }) + ' · ' + t('meta.agents', { count: agents });
    }

    /**
     * 过期信号 → 文案列表。`versionDrift` 可能是布尔、字符串或对象，三种都接住。
     * @param stale - `/status.stale`。
     * @param rawStatus - CLI `status --json` 原文。
     * @returns 文案数组。
     */
    function buildWarnings(stale, rawStatus) {
      const list = [];
      if (stale === null || typeof stale !== 'object') return list;
      if (stale.reindexRecommended === true) list.push(t('warn.reindexRecommended'));
      const drift = stale.versionDrift;
      if (drift !== undefined && drift !== null && drift !== false && drift !== '') {
        if (typeof drift === 'string') list.push(drift);
        else if (typeof drift === 'object') list.push(t('warn.versionDrift', {
          built: typeof stale.builtWithVersion === 'string' ? stale.builtWithVersion : t('value.none'),
          current: rawStatus !== null && typeof rawStatus.version === 'string' ? rawStatus.version : t('value.none'),
        }));
        else list.push(t('warn.versionDrift', {
          built: typeof stale.builtWithVersion === 'string' ? stale.builtWithVersion : t('value.none'),
          current: rawStatus !== null && typeof rawStatus.version === 'string' ? rawStatus.version : t('value.none'),
        }));
      }
      const mismatch = stale.worktreeMismatch;
      if (mismatch !== undefined && mismatch !== null && mismatch !== false && mismatch !== '') {
        list.push(t('warn.worktreeMismatch', {
          detail: typeof mismatch === 'string' ? mismatch : JSON.stringify(mismatch),
        }));
      }
      return list;
    }

    /**
     * `/projects` 候选项文案；未索引的项在 UI 里还会 `disabled`。
     * @param item - 候选项目。
     * @returns 选项文本。
     */
    function projectOptionLabel(item) {
      const path = typeof item.path === 'string' ? item.path : String(item.path ?? '');
      const parts = [path];
      if (item.indexed !== true) parts.push(t('label.notIndexed'));
      const agents = asNumber(item.agents);
      if (agents !== null && agents > 0) parts.push(t('meta.agents', { count: agents }));
      return parts.join(' · ');
    }

    /**
     * 符号条目的展示名；`name` 缺失时退回 `qualifiedName`。
     * @param item - 符号条目。
     * @returns 符号名，取不到为空串。
     */
    function symbolName(item) {
      if (item === null || typeof item !== 'object') return '';
      if (typeof item.name === 'string' && item.name !== '') return item.name;
      if (typeof item.qualifiedName === 'string' && item.qualifiedName !== '') return item.qualifiedName;
      return '';
    }

    /**
     * 当前符号的副标题：kind · 位置 · 签名。
     * @param selected - 选中的符号。
     * @returns 展示文本。
     */
    function symbolMetaText(selected) {
      const parts = [];
      if (selected !== null && typeof selected === 'object') {
        if (typeof selected.kind === 'string' && selected.kind !== '') parts.push(selected.kind);
        const location = formatLocation(selected);
        if (location !== t('value.none')) parts.push(location);
        if (typeof selected.signature === 'string' && selected.signature !== '') parts.push(selected.signature);
      }
      return parts.length === 0 ? t('value.none') : parts.join(' · ');
    }
    // @AI-End Fm2xK 20261126 Claude Code

    // @AI-Begin Cx5nD 20261126 Claude Code
    /**
     * 面板样式：严格照 spec §4.5 / §5 的极简约束。
     *
     * 只用 #FFFFFF / #F7F7F5 / #111111 / #6B6B6B / #1A6EFF / #EAEAEA 六个色值；
     * 1px 分隔线、圆角 ≤8px、无渐变无阴影、字重只有 400/600、字号 28/16/15/13、
     * 间距走 8px 网格、强调色只给每屏唯一的主行动按钮、动效只做 opacity 与 ≤8px 位移。
     */
    const CSS_TEXT = [
      '.cg-page{box-sizing:border-box;min-height:100%;overflow:auto;padding:32px 32px 48px;background:#FFFFFF;color:#111111;font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;font-size:15px;line-height:1.6;-webkit-font-smoothing:antialiased}',
      '.cg-inner{max-width:1120px;margin:0 auto}',
      '.cg-head{display:flex;align-items:flex-start;justify-content:space-between;gap:24px}',
      '.cg-headText{min-width:0}',
      '.cg-title{margin:0;font-size:28px;line-height:1.6;font-weight:600;letter-spacing:-.01em}',
      '.cg-subtitle{margin:8px 0 0;max-width:760px;color:#6B6B6B}',
      '.cg-headSide{display:flex;align-items:center;gap:12px;flex:0 0 auto}',
      '.cg-section{margin-top:48px}',
      '.cg-sectionTitle{display:flex;align-items:baseline;justify-content:space-between;gap:16px;margin:0 0 16px;padding-bottom:8px;border-bottom:1px solid #EAEAEA;font-size:16px;font-weight:600;line-height:1.6}',
      '.cg-sectionMeta{color:#6B6B6B;font-size:13px;font-weight:400;text-align:right;word-break:break-all}',
      '.cg-subTitle{margin:24px 0 8px;font-size:15px;font-weight:600;line-height:1.6}',
      '.cg-surface>.cg-subTitle:first-child{margin-top:0}',
      '.cg-surface{background:#F7F7F5;border-radius:8px;padding:24px}',
      '.cg-badgeRow{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;margin:16px 0 0}',
      '.cg-badge{display:inline-flex;align-items:center;gap:8px;padding:4px 12px;border:1px solid #EAEAEA;border-radius:6px;background:#FFFFFF;font-size:13px;font-weight:600;line-height:1.6}',
      '.cg-dot{display:inline-block;width:6px;height:6px;border-radius:3px;background:#6B6B6B}',
      '.cg-dot--on{background:#111111}',
      '.cg-grid8{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px 24px;margin:0}',
      '@media (max-width:760px){.cg-grid8{grid-template-columns:repeat(2,minmax(0,1fr))}}',
      '.cg-kv{min-width:0;margin:0}',
      '.cg-kvKey{margin:0 0 4px;color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-kvValue{margin:0;color:#111111;line-height:1.6;word-break:break-word}',
      '.cg-mono{font-family:ui-monospace,SFMono-Regular,Consolas,"Courier New",monospace}',
      '.cg-warn{margin:16px 0 0;padding:12px 16px;border:1px solid #EAEAEA;border-radius:8px;background:#FFFFFF}',
      '.cg-warnTitle{margin:0;font-size:15px;font-weight:600;line-height:1.6}',
      '.cg-warnList{margin:8px 0 0;padding-left:16px;color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-error{margin:16px 0 0;padding:12px 16px;border:1px solid #EAEAEA;border-radius:8px;background:#F7F7F5}',
      '.cg-errorTitle{margin:0;font-size:15px;font-weight:600;line-height:1.6;word-break:break-word}',
      '.cg-errorHint{margin:4px 0 0;color:#6B6B6B;font-size:13px;line-height:1.6;word-break:break-word}',
      '.cg-notice{margin:16px 0 0;padding:12px 16px;border:1px solid #EAEAEA;border-radius:8px;background:#FFFFFF;font-size:15px;line-height:1.6}',
      '.cg-row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:12px}',
      '.cg-field{display:flex;flex-direction:column;gap:8px;min-width:0;flex:1 1 240px}',
      '.cg-field--path{flex:2 1 360px}',
      '.cg-field--narrow{flex:0 1 144px}',
      '.cg-label{color:#111111;font-size:15px;font-weight:600;line-height:1.6}',
      '.cg-input,.cg-select{box-sizing:border-box;width:100%;height:40px;padding:0 12px;border:1px solid #EAEAEA;border-radius:6px;background:#FFFFFF;color:#111111;font-family:inherit;font-size:15px;line-height:1.6}',
      '.cg-input:focus-visible,.cg-select:focus-visible{border-color:#6B6B6B;outline:1px solid #6B6B6B;outline-offset:1px}',
      '.cg-input:disabled{color:#6B6B6B;background:#F7F7F5}',
      '.cg-current{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px 16px;margin:16px 0 0;padding:8px 12px;border-radius:6px;background:#F7F7F5}',
      '.cg-currentLabel{color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-currentPath{color:#111111;font-family:ui-monospace,SFMono-Regular,Consolas,"Courier New",monospace;font-size:13px;line-height:1.6;word-break:break-all}',
      '.cg-actions{display:flex;flex-wrap:wrap;align-items:center;gap:12px}',
      '.cg-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:40px;padding:8px 16px;border:1px solid #EAEAEA;border-radius:6px;background:#FFFFFF;color:#111111;font-family:inherit;font-size:15px;font-weight:400;line-height:1.6;cursor:pointer;transition:opacity 180ms ease-out,transform 180ms ease-out}',
      '.cg-btn:hover:not(:disabled){opacity:.72}',
      '.cg-btn:active:not(:disabled){transform:translateY(1px)}',
      '.cg-btn:focus-visible{outline:1px solid #6B6B6B;outline-offset:2px}',
      '.cg-btn:disabled{opacity:.4;cursor:default}',
      '.cg-btn--primary{border-color:#1A6EFF;background:#1A6EFF;color:#FFFFFF;font-weight:600}',
      '.cg-btn--primary:hover:not(:disabled){opacity:.88}',
      '.cg-running{margin:0;color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-hint{margin:8px 0 0;color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-list{display:flex;flex-direction:column;margin:16px 0 0;padding:0;list-style:none}',
      '.cg-listItem{border-bottom:1px solid #EAEAEA}',
      '.cg-listBtn{display:flex;align-items:baseline;justify-content:space-between;gap:16px;width:100%;padding:12px 0;border:0;background:transparent;color:#111111;font-family:inherit;font-size:15px;line-height:1.6;text-align:left;cursor:pointer;transition:opacity 180ms ease-out}',
      '.cg-listBtn:hover{opacity:.72}',
      '.cg-listBtn:focus-visible{outline:1px solid #6B6B6B;outline-offset:2px}',
      '.cg-listBtn--selected .cg-listName{text-decoration:underline;text-underline-offset:4px}',
      '.cg-listMain{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.cg-listName{color:#111111;font-family:ui-monospace,SFMono-Regular,Consolas,"Courier New",monospace;font-size:15px;font-weight:600;line-height:1.6;word-break:break-all}',
      '.cg-listFile{color:#6B6B6B;font-size:13px;line-height:1.6;word-break:break-all}',
      '.cg-listMeta{flex:0 0 auto;color:#6B6B6B;font-size:13px;line-height:1.6;text-align:right}',
      '.cg-empty{margin:16px 0 0;color:#6B6B6B;font-size:15px;line-height:1.6}',
      '.cg-symbolMeta{margin:0 0 16px;color:#6B6B6B;font-size:13px;line-height:1.6;word-break:break-all}',
      '.cg-tabs{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}',
      '.cg-tab{box-sizing:border-box;min-height:40px;padding:8px 16px;border:1px solid #EAEAEA;border-radius:6px;background:#FFFFFF;color:#111111;font-family:inherit;font-size:15px;font-weight:400;line-height:1.6;cursor:pointer;transition:opacity 180ms ease-out}',
      '.cg-tab:hover{opacity:.72}',
      '.cg-tab:focus-visible{outline:1px solid #6B6B6B;outline-offset:2px}',
      '.cg-tab[aria-selected="true"]{border-color:#111111;font-weight:600}',
      '.cg-panel{min-width:0}',
      '.cg-code{margin:16px 0 0;padding:16px;border:1px solid #EAEAEA;border-radius:8px;background:#FFFFFF;color:#111111;font-family:ui-monospace,SFMono-Regular,Consolas,"Courier New",monospace;font-size:13px;line-height:1.6;white-space:pre;overflow:auto;max-height:520px}',
      '.cg-code--short{max-height:240px}',
      '.cg-raw{margin:16px 0 0}',
      '.cg-rawSummary{cursor:pointer;color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-toggleRow{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px;margin:16px 0 0}',
      '.cg-toggleItem{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.cg-toggle{display:inline-flex;align-items:center;gap:8px;font-size:15px;line-height:1.6;cursor:pointer}',
      '.cg-toggle input{width:16px;height:16px;margin:0;accent-color:#111111}',
      '.cg-toggleHint{margin:0;color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-mount{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px 16px;padding:12px 0;border-bottom:1px solid #EAEAEA}',
      '.cg-mountPath{font-family:ui-monospace,SFMono-Regular,Consolas,"Courier New",monospace;font-size:13px;line-height:1.6;word-break:break-all}',
      '.cg-mountMeta{display:flex;flex-wrap:wrap;gap:4px 16px;color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-probe{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;margin:24px 0 0;padding-top:16px;border-top:1px solid #EAEAEA}',
      '.cg-probeLabel{color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-probeValue{color:#111111;font-size:15px;line-height:1.6;word-break:break-all}',
      '.cg-probeMeta{color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-diagnose{margin:24px 0 0}',
      '.cg-footer{display:flex;flex-wrap:wrap;gap:8px 24px;margin-top:48px;padding-top:16px;border-top:1px solid #EAEAEA;color:#6B6B6B;font-size:13px;line-height:1.6;word-break:break-word}',
      // @AI-Begin Yx8nB 20261126 Claude Code
      // 强调色只定义一次：图谱的选中 / 悬停通过继承变量取用，避免同一色值在多处字面量漂移。
      '.cg-page,.cg-btn--primary{--cg-accent:#1A6EFF}',
      '.cg-graphBar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}',
      '.cg-graphFilters{display:flex;flex-direction:column;gap:8px;margin:16px 0 0}',
      '.cg-graphFilter{display:flex;flex-wrap:wrap;align-items:center;gap:8px}',
      '.cg-graphFilterLabel{color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-graphChip{box-sizing:border-box;min-height:32px;padding:4px 10px;border:1px solid #EAEAEA;border-radius:6px;background:#FFFFFF;color:#111111;font-family:inherit;font-size:13px;font-weight:400;line-height:1.6;cursor:pointer;transition:opacity 180ms ease-out}',
      '.cg-graphChip:hover{opacity:.72}',
      '.cg-graphChip:focus-visible{outline:1px solid #6B6B6B;outline-offset:2px}',
      '.cg-graphChip[aria-pressed="true"]{border-color:#111111;font-weight:600}',
      '.cg-graphStats{margin:12px 0 0;color:#6B6B6B;font-size:13px;line-height:1.6;word-break:break-word}',
      '.cg-graphCanvas{position:relative;margin:16px 0 0;border:1px solid #EAEAEA;border-radius:8px;background:#F7F7F5;overflow:hidden}',
      '.cg-graphSvg{display:block;width:100%;height:620px;background:transparent;cursor:grab;touch-action:none}',
      '.cg-graphSvg:focus-visible{outline:1px solid #6B6B6B;outline-offset:-1px}',
      '.cg-graphSvg--dragging{cursor:grabbing}',
      '.cg-graphEdge{stroke:#6B6B6B;stroke-width:1;fill:none;pointer-events:none;transition:opacity 180ms ease-out}',
      '.cg-graphEdge--active{stroke:var(--cg-accent);opacity:1}',
      '.cg-graphEdge--dim{opacity:.12}',
      '.cg-graphEdge--calls{stroke-dasharray:none}',
      '.cg-graphEdge--imports{stroke-dasharray:4 3}',
      '.cg-graphEdge--references{stroke-dasharray:1 3}',
      '.cg-graphEdge--extends{stroke-dasharray:8 3}',
      '.cg-graphEdge--implements{stroke-dasharray:2 2}',
      '.cg-graphEdge--instantiates{stroke-dasharray:6 2 1 2}',
      '.cg-graphEdge--decorates{stroke-dasharray:1 4}',
      '.cg-graphEdge--contains{stroke-dasharray:10 4}',
      '.cg-graphNode{transition:opacity 180ms ease-out;cursor:pointer}',
      '.cg-graphNode:focus-visible{outline:1px solid #6B6B6B;outline-offset:2px}',
      '.cg-graphNodeShape{fill:#FFFFFF;stroke:#EAEAEA;stroke-width:1}',
      '.cg-graphNode--active .cg-graphNodeShape{stroke:var(--cg-accent)}',
      '.cg-graphNode--dim{opacity:.25}',
      '.cg-graphLabel{fill:#111111;font-family:ui-monospace,SFMono-Regular,Consolas,"Courier New",monospace;font-size:13px;line-height:1.6}',
      '.cg-graphTip{position:absolute;z-index:1;max-width:320px;padding:6px 10px;border:1px solid #EAEAEA;border-radius:6px;background:#FFFFFF;color:#111111;font-size:13px;line-height:1.6;pointer-events:none;transform:translate(-50%,-120%)}',
      '.cg-graphTipMeta{margin:4px 0 0;color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-graphLegend{display:flex;flex-wrap:wrap;gap:8px 24px;margin:12px 0 0;color:#6B6B6B;font-size:13px;line-height:1.6}',
      '.cg-graphLegendItem{display:inline-flex;align-items:center;gap:8px}',
      '.cg-graphLegendShape{fill:#FFFFFF;stroke:#6B6B6B;stroke-width:1}',
      '.cg-graphLegendLine{stroke:#6B6B6B;stroke-width:1;fill:none}',
      // @AI-Begin RyYTy 20261215 Claude Code
      '.cg-entry{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:32px;padding:4px 12px;border:1px solid #EAEAEA;border-radius:6px;background:#FFFFFF;color:#111111;font-family:inherit;font-size:13px;font-weight:400;line-height:1.6;cursor:pointer;transition:opacity 180ms ease-out}',
      '.cg-entry:hover:not(:disabled){opacity:.72}',
      '.cg-entry:active:not(:disabled){transform:translateY(1px)}',
      '.cg-entry:focus-visible{outline:1px solid #6B6B6B;outline-offset:2px}',
      '.cg-entry:disabled{opacity:.4;cursor:default}',
      '.cg-btn--sm{min-height:32px;padding:4px 12px;font-size:13px}',
      '.cg-version{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;width:100%;min-width:0;font-size:13px;line-height:1.6;color:#6B6B6B}',
      '.cg-versionTitle{font-weight:600;color:#111111;white-space:nowrap}',
      '.cg-versionValue{color:#111111;font-variant-numeric:tabular-nums}',
      '.cg-versionState{min-width:0;color:#6B6B6B;overflow-wrap:anywhere}',
      '.cg-versionState[data-state="update"]{color:var(--cg-accent)}',
      '.cg-versionState[data-state="error"]{color:#111111;font-weight:600}',
      '.cg-versionMsg{min-width:0;overflow-wrap:anywhere}',
      '.cg-versionMsg[data-tone="ok"]{color:var(--cg-accent)}',
      '.cg-versionMsg[data-tone="error"]{color:#111111;font-weight:600}',
      '.cg-cliResult{margin:8px 0 0;font-size:13px;line-height:1.6}',
      '.cg-versionSpacer{flex:1 1 auto}',
      '@media (max-width:760px){.cg-version{gap:4px 8px}}',
      '@media (max-height:520px){.cg-version{gap:2px 8px}.cg-footer{margin-top:24px;padding-top:8px}}',
      '.cg-agent{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid #EAEAEA}',
      '.cg-agentMain{display:flex;flex-direction:column;gap:4px;min-width:0}',
      '.cg-agentId{color:#111111;font-family:ui-monospace,SFMono-Regular,Consolas,"Courier New",monospace;font-size:13px;font-weight:600;line-height:1.6;word-break:break-all}',
      '.cg-agentMeta{display:flex;flex-wrap:wrap;gap:4px 16px;color:#6B6B6B;font-size:13px;line-height:1.6;word-break:break-all}',
      '.cg-agentActions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}',
      // @AI-End RyYTy 20261215 Claude Code
      // @AI-End Yx8nB 20261126 Claude Code
    ].join('\n');
    // @AI-End Cx5nD 20261126 Claude Code

    // @AI-Begin Kv1zP 20261126 Claude Code
    /**
     * 一行「标签 + 值」，用于 8 格状态栅格。
     * @param props - `label` / `value`。
     * @returns 栅格单元。
     */
    function Kv({ label, value }) {
      return h('div', { className: 'cg-kv' },
        h('p', { className: 'cg-kvKey' }, label),
        h('p', { className: 'cg-kvValue' }, value));
    }
    // @AI-End Kv1zP 20261126 Claude Code

    // @AI-Begin Fb4nQ 20261126 Claude Code
    /**
     * 错误条：`role="status"` 是契约要求，error 与 hint 同时显示，避免只给一句"失败"。
     * @param props - `error`（`{message, hint}` 或 null）。
     * @returns 错误条元素或 null。
     */
    function ErrorBar({ error }) {
      if (error === null || error === undefined) return null;
      const hint = typeof error.hint === 'string' ? error.hint : '';
      return h('div', { className: 'cg-error', role: 'status' },
        h('p', { className: 'cg-errorTitle' }, error.message),
        hint === '' ? null : h('p', { className: 'cg-errorHint' }, t('hint.prefix', { hint })));
    }

    /**
     * 成功提示条；只用于写操作与设置保存，不承载错误。
     * @param props - `text`。
     * @returns 提示条元素或 null。
     */
    function NoticeBar({ text }) {
      if (typeof text !== 'string' || text === '') return null;
      return h('div', { className: 'cg-notice', role: 'status' }, text);
    }

    /**
     * 过期警告条：标题 + 多行原因，原因来自 `stale` 的若干信号。
     * @param props - `items`。
     * @returns 警告条元素或 null。
     */
    function WarningBar({ items }) {
      const list = Array.isArray(items) ? items : [];
      if (list.length === 0) return null;
      return h('div', { className: 'cg-warn', role: 'status' },
        h('p', { className: 'cg-warnTitle' }, t('warn.title')),
        h('ul', { className: 'cg-warnList' }, list.map((text, index) => h('li', { key: 'w' + String(index) }, text))));
    }
    // @AI-End Fb4nQ 20261126 Claude Code

    // @AI-Begin Fd6mZ 20261126 Claude Code
    /**
     * 带标签的输入项；Enter 由调用方决定是否提交（搜索与影响面深度用得上）。
     * @param props - `id` / `label` / `value` / `placeholder` / `type` / `min` / `max` /
     *   `step` / `disabled` / `variant` / `onChange` / `onEnter`。
     * @returns 表单项。
     */
    function Field(props) {
      const { id, label, value, placeholder, type, min, max, step, disabled, variant, onChange, onEnter } = props;
      const fieldClass = variant === 'path' ? 'cg-field cg-field--path' : variant === 'narrow' ? 'cg-field cg-field--narrow' : 'cg-field';
      return h('div', { className: fieldClass },
        h('label', { className: 'cg-label', htmlFor: id }, label),
        h('input', {
          id,
          className: 'cg-input',
          type: type ?? 'text',
          value,
          placeholder: placeholder ?? '',
          min,
          max,
          step,
          spellCheck: false,
          autoComplete: 'off',
          disabled: disabled === true,
          onChange: (event) => onChange(event.target.value),
          onKeyDown: (event) => {
            if (event.key !== 'Enter' || typeof onEnter !== 'function') return;
            event.preventDefault();
            onEnter();
          },
        }));
    }
    // @AI-End Fd6mZ 20261126 Claude Code

    // @AI-Begin Pr3jW 20261126 Claude Code
    /**
     * 项目选择：候选下拉（未索引禁用）+ 绝对路径输入（回车生效）+ 设为默认。
     * 当前生效路径单独高亮一行，因为下拉在手动输入后可能没有对应选项。
     * @param props - `projects` / `activePath` / `pathInput` / `onPathInput` /
     *   `onApplyPath` / `onSetDefault` / `busy`。
     * @returns 项目区元素。
     */
    function ProjectSection({ projects, activePath, pathInput, onPathInput, onApplyPath, onSetDefault, busy }) {
      const items = projects !== null && Array.isArray(projects.projects) ? projects.projects : [];
      const listed = items.some((item) => String(item.path ?? '') === activePath);
      const indexedCount = projects !== null && asNumber(projects.indexedCount) !== null ? asNumber(projects.indexedCount) : null;
      return h('section', { className: 'cg-section' },
        h('h2', { className: 'cg-sectionTitle' },
          h('span', null, t('section.project')),
          h('span', { className: 'cg-sectionMeta' }, indexedCount === null ? '' : t('meta.indexed', { count: indexedCount }))),
        h('div', { className: 'cg-row' },
          h('div', { className: 'cg-field' },
            h('label', { className: 'cg-label', htmlFor: 'cg-project-select' }, t('field.project')),
            h('select', {
              id: 'cg-project-select',
              className: 'cg-select',
              value: activePath,
              onChange: (event) => onApplyPath(event.target.value),
            },
              items.length === 0
                ? h('option', { value: '' }, t('label.noProjectsOption'))
                : (activePath === '' ? h('option', { value: '', disabled: true }, t('label.selectProject')) : null),
              activePath !== '' && !listed
                ? h('option', { value: activePath }, activePath + ' · ' + t('label.currentPath'))
                : null,
              items.map((item) => {
                const path = String(item.path ?? '');
                return h('option', {
                  key: path,
                  value: path,
                  disabled: item.indexed !== true,
                }, projectOptionLabel(item));
              }))),
          h(Field, {
            id: 'cg-path-input',
            label: t('field.path'),
            placeholder: t('placeholder.projectPath'),
            variant: 'path',
            value: pathInput,
            onChange: onPathInput,
            onEnter: () => onApplyPath(pathInput),
          }),
          h('button', { type: 'button', className: 'cg-btn', onClick: () => onApplyPath(pathInput) }, t('action.open')),
          h('button', {
            type: 'button',
            className: 'cg-btn',
            onClick: onSetDefault,
            disabled: busy === true || activePath === '',
          }, t('action.setDefault'))),
        h('div', { className: 'cg-current' },
          h('span', { className: 'cg-currentLabel' }, t('label.currentPath')),
          h('code', { className: 'cg-currentPath' }, activePath === '' ? t('value.none') : activePath)),
        items.length === 0 ? h('p', { className: 'cg-empty' }, t('label.noProjects')) : null);
    }
    // @AI-End Pr3jW 20261126 Claude Code

    // @AI-Begin St8hN 20261126 Claude Code
    /**
     * 索引状态：8 格栅格 + 状态徽标 + 过期警告 + 可选原始输出。
     * 所有字段都按"可能不存在"渲染，未初始化时 CLI 只回 5 个字段。
     * @param props - `status` / `loading` / `warnings`。
     * @returns 状态区元素。
     */
    function StatusSection({ status, loading, warnings }) {
      if (status === null) {
        return h('section', { className: 'cg-section' },
          h('h2', { className: 'cg-sectionTitle' }, h('span', null, t('section.status'))),
          h('p', { className: 'cg-empty' }, loading === true ? t('label.loading') : t('label.noProjectPath')));
      }
      const raw = status.status !== null && typeof status.status === 'object' ? status.status : {};
      const indexState = typeof status.indexState === 'string' ? status.indexState : '';
      const initialized = typeof raw.initialized === 'boolean' ? raw.initialized : null;
      const rawText = typeof status.raw === 'string' ? status.raw : '';
      const metaPath = typeof status.projectRoot === 'string' && status.projectRoot !== ''
        ? status.projectRoot
        : (typeof status.path === 'string' ? status.path : '');
      return h('section', { className: 'cg-section' },
        h('h2', { className: 'cg-sectionTitle' },
          h('span', null, t('section.status')),
          h('span', { className: 'cg-sectionMeta' }, metaPath)),
        h('div', { className: 'cg-surface' },
          h('div', { className: 'cg-grid8' },
            h(Kv, { label: t('status.initialized'), value: initialized === true ? t('status.yes') : initialized === false ? t('status.no') : t('value.none') }),
            h(Kv, { label: t('status.version'), value: typeof raw.version === 'string' && raw.version !== '' ? raw.version : t('value.none') }),
            h(Kv, { label: t('status.files'), value: formatCount(raw.fileCount) }),
            h(Kv, { label: t('status.nodes'), value: formatCount(raw.nodeCount) }),
            h(Kv, { label: t('status.edges'), value: formatCount(raw.edgeCount) }),
            h(Kv, { label: t('status.lastIndexed'), value: formatStamp(raw.lastIndexed) }),
            h(Kv, { label: t('status.pending'), value: formatPending(raw.pendingChanges) }),
            h(Kv, { label: t('status.dbSize'), value: formatBytes(status.dbSizeBytes !== undefined ? status.dbSizeBytes : raw.dbSizeBytes) })),
          h('div', { className: 'cg-badgeRow' },
            h('span', { className: 'cg-badge' },
              h('span', { className: 'cg-dot' + (indexState === 'indexed' ? ' cg-dot--on' : ''), 'aria-hidden': true }),
              stateLabel(indexState)),
            h('span', { className: 'cg-badge' }, cliSummary(status.cli)),
            h('span', { className: 'cg-badge' }, t('label.mount') + ' · ' + mountSummary(status.mount))),
          h(WarningBar, { items: warnings }),
          rawText === '' ? null : h('details', { className: 'cg-raw' },
            h('summary', { className: 'cg-rawSummary' }, t('label.raw')),
            h('pre', { className: 'cg-code' }, rawText))));
    }
    // @AI-End St8hN 20261126 Claude Code

    // @AI-Begin Mt4qF 20261126 Claude Code
    /**
     * 索引维护：常态下三个按钮里只有一个主行动（未索引时是 init，否则 sync）；
     * 运行中整组按钮换成「取消」，并显示已运行秒数，避免重复触发 CLI。
     * @param props - `hasPath` / `indexState` / `running` / `elapsed` / `cancelRequested` /
     *   `busy` / `suggested` / `onSync` / `onIndex` / `onInit` / `onCancel`。
     * @returns 维护区元素。
     */
    function MaintainSection(props) {
      const { hasPath, indexState, running, elapsed, cancelRequested, busy, suggested, onSync, onIndex, onInit, onCancel } = props;
      const canInit = hasPath && indexState !== '' && indexState !== 'indexed';
      const primary = running === null ? (canInit ? 'init' : 'sync') : 'cancel';
      const makeButton = (kind, label, handler) => h('button', {
        type: 'button',
        className: 'cg-btn' + (primary === kind ? ' cg-btn--primary' : ''),
        onClick: handler,
        disabled: !hasPath || busy !== '',
      }, label);
      return h('section', { className: 'cg-section' },
        h('h2', { className: 'cg-sectionTitle' },
          h('span', null, t('section.maintain')),
          h('span', { className: 'cg-sectionMeta' }, hasPath ? t('label.currentPath') + ' · ' + indexStateLabelForMeta(indexState) : '')),
        running === null
          ? h('div', { className: 'cg-actions' },
            makeButton('sync', t('action.sync'), onSync),
            makeButton('index', suggested === true ? t('action.index') + ' · ' + t('label.suggested') : t('action.index'), onIndex),
            canInit ? makeButton('init', t('action.init'), onInit) : null,
            hasPath ? null : h('span', { className: 'cg-running' }, t('maint.noPath')))
          : h('div', { className: 'cg-actions' },
            h('button', {
              type: 'button',
              className: 'cg-btn cg-btn--primary',
              onClick: onCancel,
              disabled: cancelRequested === true,
            }, t('action.cancel')),
            h('span', { className: 'cg-running' }, cancelRequested === true
              ? t('maint.cancelling')
              : t('maint.running', { action: t('action.' + running.action), seconds: elapsed }))),
        h('p', { className: 'cg-hint' }, t('maint.hint')));
    }

    /**
     * 维护区右上角的索引态摘要；只给"已索引/未索引"，细节留给状态区。
     * @param indexState - `indexState`。
     * @returns 文案。
     */
    function indexStateLabelForMeta(indexState) {
      if (indexState === 'indexed') return t('state.indexed');
      if (indexState === '') return t('value.none');
      return t('label.notIndexed');
    }
    // @AI-End Mt4qF 20261126 Claude Code

    // @AI-Begin Se7yB 20261126 Claude Code
    /**
     * 符号搜索：关键词 + kind 自由文本；点击结果交给上层打开详情。
     * @param props - `query` / `kind` / `matches` / `busy` / `selectedName` /
     *   `onQuery` / `onKind` / `onSearch` / `onPick`。
     * @returns 搜索区元素。
     */
    function SearchSection(props) {
      const { query, kind, matches, busy, selectedName, onQuery, onKind, onSearch, onPick } = props;
      const submit = () => {
        if (busy === true) return;
        onSearch();
      };
      const list = Array.isArray(matches) ? matches : [];
      const meta = matches === null ? '' : t('label.matches', { count: list.length });
      return h('section', { className: 'cg-section' },
        h('h2', { className: 'cg-sectionTitle' },
          h('span', null, t('section.search')),
          h('span', { className: 'cg-sectionMeta' }, meta)),
        h('div', { className: 'cg-row' },
          h(Field, {
            id: 'cg-search-query',
            label: t('field.search'),
            placeholder: t('placeholder.search'),
            value: query,
            disabled: busy === true,
            onChange: onQuery,
            onEnter: submit,
          }),
          h(Field, {
            id: 'cg-search-kind',
            label: t('field.kind'),
            placeholder: t('placeholder.kind'),
            variant: 'narrow',
            value: kind,
            disabled: busy === true,
            onChange: onKind,
            onEnter: submit,
          }),
          h('button', { type: 'button', className: 'cg-btn', onClick: submit, disabled: busy === true },
            busy === true ? t('label.loading') : t('action.search'))),
        h('p', { className: 'cg-hint' }, t('label.searchHint')),
        matches === null
          ? h('p', { className: 'cg-empty' }, t('label.noSearchYet'))
          : list.length === 0
            ? h('p', { className: 'cg-empty' }, t('label.noMatches'))
            : h('ul', { className: 'cg-list' }, list.map((item, index) => {
              const name = symbolName(item);
              const kindText = typeof item.kind === 'string' && item.kind !== '' ? item.kind : t('value.none');
              return h('li', { className: 'cg-listItem', key: (name === '' ? 'match' : name) + '#' + String(index) },
                h('button', {
                  type: 'button',
                  className: 'cg-listBtn' + (name === selectedName ? ' cg-listBtn--selected' : ''),
                  onClick: () => onPick(item),
                },
                  h('span', { className: 'cg-listMain' },
                    h('span', { className: 'cg-listName' }, name === '' ? t('value.none') : name),
                    h('span', { className: 'cg-listFile' }, formatLocation(item))),
                  h('span', { className: 'cg-listMeta' }, kindText + ' · ' + t('label.score', { score: formatScore(item.score) }))));
            })));
    }
    // @AI-End Se7yB 20261126 Claude Code

    // @AI-Begin Pb3vN 20261126 Claude Code
    /** 图谱级别：与 Host `/graph` 的 level 参数逐字一致。 */
    const GRAPH_LEVELS = ['files', 'symbols', 'focus'];
    /** 节点类型目录：与索引库 `nodes.kind` 的取值保持一致，用来稳定渲染过滤芯片。 */
    const GRAPH_NODE_KINDS = [
      'class', 'constant', 'enum', 'enum_member', 'field', 'function', 'import',
      'interface', 'method', 'namespace', 'property', 'route', 'type_alias', 'variable',
    ];
    /** 符号级默认排除 import：它会把图变成"每个文件连到每个依赖"的噪声。 */
    const GRAPH_DEFAULT_SYMBOL_KINDS = GRAPH_NODE_KINDS.filter((kind) => kind !== 'import');
    /** 文件级只有 file 一种节点。 */
    const GRAPH_FILE_KINDS = ['file'];
    /** 边类型目录；contains 默认关闭，文件级聚合时它基本只会贡献自环。 */
    const GRAPH_EDGE_KINDS = ['calls', 'imports', 'references', 'extends', 'implements', 'instantiates', 'decorates', 'contains'];
    const GRAPH_DEFAULT_EDGE_KINDS = GRAPH_EDGE_KINDS.filter((kind) => kind !== 'contains');
    /** 超过这个节点数后标签只在悬停 / 选中时出现，否则满屏文字。 */
    const GRAPH_LABEL_LIMIT = 800;
    /** 过滤器改动去抖：连续点芯片只发最后一次请求。 */
    const GRAPH_DEBOUNCE_MS = 300;
    /** 每帧最多推进的迭代次数：200 次迭代拆成 10 帧，避免长任务卡住页面。 */
    const GRAPH_CHUNK_ITERATIONS = 20;
    /** 力导向迭代上限（任务书硬约束）。 */
    const GRAPH_MAX_ITERATIONS = 200;
    // @AI-End Pb3vN 20261126 Claude Code

    // @AI-Begin Qc7xM 20261126 Claude Code
    /**
     * 32 位 FNV-1a → [0,1)。
     * 用 id 哈希代替随机数：同一份 nodes/edges 每次布局的初始角度完全一致，
     * 测试才能逐点比对，用户刷新也不会看到"图突然换个形状"。
     * @param text - 节点 id。
     * @returns 0 ≤ n < 1 的确定性数值。
     */
    function hashUnit(text) {
      const source = typeof text === 'string' ? text : String(text);
      let hash = 2166136261;
      for (let index = 0; index < source.length; index += 1) {
        hash ^= source.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
      }
      return (hash >>> 0) / 4294967296;
    }

    /**
     * kind → 形状。只用形状区分节点类型，不引入彩虹配色。
     * @param kind - `nodes.kind`。
     * @returns `square` / `diamond` / `circle` / `triangle`。
     */
    function graphShapeOf(kind) {
      if (kind === 'file' || kind === 'namespace' || kind === 'module') return 'square';
      if (kind === 'class' || kind === 'interface' || kind === 'type_alias' || kind === 'enum') return 'diamond';
      if (kind === 'function' || kind === 'method' || kind === 'route') return 'circle';
      return 'triangle';
    }

    /**
     * 按形状画出单个节点。几何属性内联，颜色全部留给 `CSS_TEXT`。
     * @param node - 图谱节点。
     * @param x - 场景坐标 x。
     * @param y - 场景坐标 y。
     * @param radius - 半径（4–10px）。
     * @returns SVG 元素。
     */
    function graphShapeElement(node, x, y, radius) {
      const shape = graphShapeOf(node !== null && typeof node === 'object' ? node.kind : '');
      if (shape === 'square') {
        return h('rect', { className: 'cg-graphNodeShape', x: x - radius, y: y - radius, width: radius * 2, height: radius * 2, rx: 2 });
      }
      if (shape === 'diamond') {
        const half = radius * 0.8;
        return h('rect', {
          className: 'cg-graphNodeShape',
          x: x - half,
          y: y - half,
          width: half * 2,
          height: half * 2,
          transform: 'rotate(45 ' + String(x) + ' ' + String(y) + ')',
        });
      }
      if (shape === 'circle') {
        return h('circle', { className: 'cg-graphNodeShape', cx: x, cy: y, r: radius });
      }
      return h('polygon', {
        className: 'cg-graphNodeShape',
        points: String(x) + ',' + String(y - radius) + ' '
          + String(x + radius * 0.9) + ',' + String(y + radius * 0.8) + ' '
          + String(x - radius * 0.9) + ',' + String(y + radius * 0.8),
      });
    }

    /**
     * 度数 → 半径 4–10px；开方压缩长尾，孤立节点也看得见。
     * @param degree - 节点度数。
     * @param maxDegree - 当前图的最高度数。
     * @returns 半径。
     */
    function graphRadiusOf(degree, maxDegree) {
      const value = asNumber(degree) ?? 0;
      const top = asNumber(maxDegree) ?? 0;
      const ratio = Math.sqrt(Math.max(0, Math.min(1, top > 0 ? value / top : 0)));
      return Math.round((4 + ratio * 6) * 10) / 10;
    }

    /**
     * 节点位置文本 `file:startLine`；缺字段回退「—」。
     * @param node - 图谱节点。
     * @returns 展示文本。
     */
    function graphNodeLocation(node) {
      if (node === null || typeof node !== 'object') return t('value.none');
      const file = typeof node.file === 'string' && node.file !== '' ? node.file : '';
      if (file === '') return t('value.none');
      const line = asNumber(node.startLine);
      return line === null ? file : file + ':' + String(line);
    }

    /**
     * 节点 aria-label：屏幕阅读器需要 label、kind 与位置三件套。
     * @param node - 图谱节点。
     * @returns 可读文本。
     */
    function graphNodeAria(node) {
      const record = node !== null && typeof node === 'object' ? node : {};
      const label = typeof record.label === 'string' && record.label !== '' ? record.label : String(record.id ?? t('value.none'));
      const kind = typeof record.kind === 'string' && record.kind !== '' ? record.kind : t('value.none');
      return t('graph.nodeAria', { label, kind, location: graphNodeLocation(record) });
    }

    /**
     * 无向邻接表：悬停 / 选中时用来决定"保留邻居、虚化其余"。
     * @param edges - 图谱边。
     * @param validIds - 当前已渲染节点的 id 集合。
     * @returns `Map<id, Set<id>>`。
     */
    function buildGraphAdjacency(edges, validIds) {
      const map = new Map();
      if (!(validIds instanceof Set)) return map;
      const link = (from, to) => {
        const bucket = map.get(from);
        if (bucket === undefined) map.set(from, new Set([to]));
        else bucket.add(to);
      };
      const list = Array.isArray(edges) ? edges : [];
      for (const edge of list) {
        if (edge === null || typeof edge !== 'object') continue;
        if (!validIds.has(edge.s) || !validIds.has(edge.t) || edge.s === edge.t) continue;
        link(edge.s, edge.t);
        link(edge.t, edge.s);
      }
      return map;
    }

    /**
     * 边权 → 透明度。线宽固定 1px，强弱只靠透明度，避免粗描边。
     * @param weight - 聚合后的边权。
     * @returns 0.22–0.52。
     */
    function graphEdgeOpacity(weight) {
      const value = asNumber(weight) ?? 1;
      const ratio = Math.max(0, Math.min(1, value / 8));
      return Math.round((0.22 + ratio * 0.3) * 100) / 100;
    }

    /**
     * 数值夹取；非有限值按下界处理，避免 NaN 渗进 viewBox。
     * @param value - 任意数值。
     * @param min - 下界。
     * @param max - 上界。
     * @returns 夹取后的数值。
     */
    function clampNumber(value, min, max) {
      const number = Number.isFinite(value) ? value : min;
      return Math.min(max, Math.max(min, number));
    }

    /**
     * 布局 → 视图基准（viewBox 的 `0 0 w h`）。
     * @param layout - 布局结果。
     * @returns `{x, y, w, h}`。
     */
    function graphViewBounds(layout) {
      const bounds = layout !== null && typeof layout === 'object' && layout.bounds !== null && typeof layout.bounds === 'object' ? layout.bounds : {};
      const width = Number.isFinite(bounds.width) && bounds.width > 0 ? bounds.width : 960;
      const height = Number.isFinite(bounds.height) && bounds.height > 0 ? bounds.height : 620;
      return { x: 0, y: 0, w: width, h: height };
    }

    /**
     * 以锚点为中心缩放 viewBox，并把缩放比夹在 0.2×–8×（相对适应窗口）。
     * @param view - 当前 viewBox，`null` 表示适应窗口。
     * @param layout - 布局结果。
     * @param factor - 缩放因子（>1 放大）。
     * @param anchorX - 场景坐标锚点 x（可空，默认中心）。
     * @param anchorY - 场景坐标锚点 y（可空，默认中心）。
     * @returns 新的 viewBox。
     */
    function zoomGraphView(view, layout, factor, anchorX, anchorY) {
      const limits = graphViewBounds(layout);
      const base = view !== null && typeof view === 'object' && Number.isFinite(view.w) && view.w > 0 ? view : limits;
      const ratio = Number.isFinite(factor) && factor > 0 ? factor : 1;
      const nextWidth = clampNumber(base.w / ratio, limits.w / 8, limits.w / 0.2);
      const scale = nextWidth / base.w;
      const ax = Number.isFinite(anchorX) ? anchorX : base.x + base.w / 2;
      const ay = Number.isFinite(anchorY) ? anchorY : base.y + base.h / 2;
      return {
        x: ax - (ax - base.x) * scale,
        y: ay - (ay - base.y) * scale,
        w: nextWidth,
        h: base.h * scale,
      };
    }
    // @AI-End Qc7xM 20261126 Claude Code

    // @AI-Begin Sf2zK 20261126 Claude Code
    /**
     * 创建可增量推进的力导向布局（Fruchterman-Reingold 变体）。
     *
     * 确定性：初始角度来自 id 哈希，节点排序按 degree + id，网格遍历顺序固定，
     * 全程没有 `Math.random` / `Date.now`，同一输入两次调用的坐标逐位相等。
     * 复杂度：每轮 O(n + m + 网格邻居对)；空间网格（cell ≈ 理想边长）把全对斥力压到近邻，
     * 迭代上限 200，组件每帧只推进 20 次，避免一次长任务卡住页面。
     *
     * @param nodes - Graph 响应里的节点数组。
     * @param edges - Graph 响应里的边数组。
     * @param options - `iterations`（0–200，默认 200）。
     * @returns 布局模型 `{step, runAll, snapshot, total, done}`。
     */
    function createGraphLayout(nodes, edges, options) {
      const settings = options !== null && typeof options === 'object' ? options : {};
      const requested = asNumber(settings.iterations);
      const total = Math.max(0, Math.min(GRAPH_MAX_ITERATIONS, requested === null ? GRAPH_MAX_ITERATIONS : Math.round(requested)));
      const list = Array.isArray(nodes)
        ? nodes.filter((node) => node !== null && typeof node === 'object' && typeof node.id === 'string' && node.id !== '')
        : [];
      const count = list.length;
      const indexById = new Map();
      for (let index = 0; index < count; index += 1) indexById.set(list[index].id, index);
      const links = [];
      const edgeList = Array.isArray(edges) ? edges : [];
      for (const edge of edgeList) {
        if (edge === null || typeof edge !== 'object') continue;
        const from = indexById.get(edge.s);
        const to = indexById.get(edge.t);
        if (from === undefined || to === undefined || from === to) continue;
        const weight = asNumber(edge.weight);
        links.push({ from, to, weight: weight === null || weight <= 0 ? 1 : Math.min(weight, 8) });
      }
      const degrees = new Array(count).fill(0);
      for (const linkEdge of links) {
        degrees[linkEdge.from] += 1;
        degrees[linkEdge.to] += 1;
      }
      for (let index = 0; index < count; index += 1) {
        const declared = asNumber(list[index].degree);
        if (declared !== null && declared > degrees[index]) degrees[index] = declared;
      }
      // 高 degree 的节点排在内圈，低 degree 的散在外圈；同分时按 id 排序，保证确定性。
      const order = list.map((node, index) => index).sort((left, right) => (
        (degrees[right] - degrees[left])
        || (list[left].id < list[right].id ? -1 : list[left].id > list[right].id ? 1 : 0)
      ));
      const rankByIndex = new Map(order.map((value, position) => [value, position]));
      const ideal = count <= 40 ? 84 : count <= 200 ? 64 : count <= 800 ? 48 : 40;
      const rings = Math.max(1, Math.ceil(Math.sqrt(count)));
      const perRing = Math.max(1, Math.ceil(count / rings));
      const ringGap = ideal * 1.35;
      const goldenAngle = Math.PI * (3 - Math.sqrt(5));
      const seeds = list.map((node, index) => {
        const position = rankByIndex.get(index) ?? index;
        const ring = Math.min(rings - 1, Math.floor(position / perRing));
        const angle = hashUnit(node.id) * Math.PI * 2 + position * goldenAngle;
        const radius = ringGap * (ring + 0.6);
        return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
      });
      const points = seeds.map((seed) => ({ x: seed.x, y: seed.y }));
      const displacement = points.map(() => ({ x: 0, y: 0 }));
      const cell = Math.max(1, ideal);
      const temperatureBase = ideal * 1.6;
      let iteration = 0;

      /** 推进一步：网格近似斥力 + 沿边引力 + 线性冷却。 */
      function relax() {
        for (let index = 0; index < count; index += 1) {
          displacement[index].x = 0;
          displacement[index].y = 0;
        }
        // 超过 ~2 个理想边长的斥力已经很小，直接跳过可以显著减少大图的无效邻域计算。
        const repulsionCutoff = (ideal * 1.9) * (ideal * 1.9);
        const buckets = new Map();
        for (let index = 0; index < count; index += 1) {
          const key = Math.floor(points[index].x / cell) + ':' + Math.floor(points[index].y / cell);
          const bucket = buckets.get(key);
          if (bucket === undefined) buckets.set(key, [index]);
          else bucket.push(index);
        }
        const idealSquared = ideal * ideal;
        for (let index = 0; index < count; index += 1) {
          const gx = Math.floor(points[index].x / cell);
          const gy = Math.floor(points[index].y / cell);
          for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
            for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
              const bucket = buckets.get((gx + offsetX) + ':' + (gy + offsetY));
              if (bucket === undefined) continue;
              for (const other of bucket) {
                if (other <= index) continue;
                let dx = points[index].x - points[other].x;
                let dy = points[index].y - points[other].y;
                let squared = dx * dx + dy * dy;
                if (squared < 0.0001) {
                  // 完全重合时用 id 哈希给出确定性微扰：既避开除零，也不引入随机数。
                  dx = (hashUnit(list[index].id + '|' + list[other].id) - 0.5) * 0.01;
                  dy = (hashUnit(list[other].id + '|' + list[index].id) - 0.5) * 0.01;
                  squared = dx * dx + dy * dy;
                  // 哈希恰好落在中点时两个分量都可能为 0，再兜底一次，保证斥力不是 Infinity。
                  if (squared < 0.000000001) {
                    dx = 0.01;
                    dy = 0.01;
                    squared = dx * dx + dy * dy;
                  }
                }
                if (squared > repulsionCutoff) continue;
                const distance = Math.sqrt(squared);
                const force = idealSquared / distance;
                const unitX = dx / distance;
                const unitY = dy / distance;
                displacement[index].x += unitX * force;
                displacement[index].y += unitY * force;
                displacement[other].x -= unitX * force;
                displacement[other].y -= unitY * force;
              }
            }
          }
        }
        for (const linkEdge of links) {
          const dx = points[linkEdge.from].x - points[linkEdge.to].x;
          const dy = points[linkEdge.from].y - points[linkEdge.to].y;
          const distance = Math.max(0.0001, Math.sqrt(dx * dx + dy * dy));
          const pull = (distance * distance / ideal) * (0.75 + Math.min(linkEdge.weight, 4) * 0.25);
          const unitX = dx / distance;
          const unitY = dy / distance;
          displacement[linkEdge.from].x -= unitX * pull;
          displacement[linkEdge.from].y -= unitY * pull;
          displacement[linkEdge.to].x += unitX * pull;
          displacement[linkEdge.to].y += unitY * pull;
        }
        const temperature = temperatureBase * Math.max(0, 1 - iteration / Math.max(1, total));
        for (let index = 0; index < count; index += 1) {
          // 很弱的向心引力：离群点不会因斥力一路外扩，bbox 也更容易收敛。
          const dx = displacement[index].x - points[index].x * 0.012;
          const dy = displacement[index].y - points[index].y * 0.012;
          const length = Math.sqrt(dx * dx + dy * dy);
          if (length < 0.000001) continue;
          const stride = Math.min(length, temperature);
          points[index].x += (dx / length) * stride;
          points[index].y += (dy / length) * stride;
          if (!Number.isFinite(points[index].x) || !Number.isFinite(points[index].y)) {
            points[index].x = seeds[index].x;
            points[index].y = seeds[index].y;
          }
        }
        iteration += 1;
      }

      /**
       * 当前坐标的快照：统一平移到正坐标（含 padding）并给出 bbox。
       * 每一步都从 points 现算，组件可以安全地丢弃旧快照。
       * @returns `{positions, bounds, iterations}`。
       */
      function snapshot() {
        if (count === 0) return { positions: [], bounds: { x: 0, y: 0, width: 1, height: 1 }, iterations: iteration };
        let minX = points[0].x;
        let maxX = points[0].x;
        let minY = points[0].y;
        let maxY = points[0].y;
        for (let index = 1; index < count; index += 1) {
          if (points[index].x < minX) minX = points[index].x;
          if (points[index].x > maxX) maxX = points[index].x;
          if (points[index].y < minY) minY = points[index].y;
          if (points[index].y > maxY) maxY = points[index].y;
        }
        const padding = ideal * 0.7 + 24;
        const positions = list.map((node, index) => ({
          id: node.id,
          x: Math.round((points[index].x - minX + padding) * 1000) / 1000,
          y: Math.round((points[index].y - minY + padding) * 1000) / 1000,
        }));
        return {
          positions,
          bounds: {
            x: 0,
            y: 0,
            width: Math.round((Math.max(1, maxX - minX) + padding * 2) * 1000) / 1000,
            height: Math.round((Math.max(1, maxY - minY) + padding * 2) * 1000) / 1000,
          },
          iterations: iteration,
        };
      }

      /**
       * 推进若干轮迭代。组件按 20 轮/帧调用，测试可直接 runAll。
       * @param batchSize - 本次推进的迭代数。
       * @returns `{done, iterations, total, snapshot}`。
       */
      function step(batchSize) {
        const requestedBatch = asNumber(batchSize);
        const amount = Math.max(1, Math.round(requestedBatch === null ? GRAPH_CHUNK_ITERATIONS : requestedBatch));
        for (let run = 0; run < amount && iteration < total; run += 1) relax();
        return { done: iteration >= total, iterations: iteration, total, snapshot: snapshot() };
      }

      /**
       * 同步跑完全部迭代——只给测试与一次性计算用。
       * @returns 最终快照。
       */
      function runAll() {
        while (iteration < total) relax();
        return snapshot();
      }

      return { step, runAll, snapshot, total, done: () => iteration >= total };
    }

    /**
     * 同步布局的便捷入口；测试用它验证确定性与坐标范围。
     * @param nodes - 节点数组。
     * @param edges - 边数组。
     * @param options - 见 {@link createGraphLayout}。
     * @returns 布局快照。
     */
    function layoutGraph(nodes, edges, options) {
      return createGraphLayout(nodes, edges, options).runAll();
    }
    // @AI-End Sf2zK 20261126 Claude Code

    // @AI-Begin Qm7hS 20261126 Claude Code
    /**
     * 每帧推进的迭代数：硬上限 20，大图再调小，保证单帧不会因为一轮 O(n + m) 变成长任务。
     * @param nodeCount - 当前图的节点数。
     * @returns 1–20。
     */
    function graphChunkSize(nodeCount) {
      const count = asNumber(nodeCount) ?? 0;
      if (count > 1600) return 6;
      if (count > 800) return 10;
      return GRAPH_CHUNK_ITERATIONS;
    }
    // @AI-End Qm7hS 20261126 Claude Code

    // @AI-Begin Uh7bM 20261126 Claude Code
    /**
     * 过滤芯片：`aria-pressed` 表达"该类型当前参与渲染"，计数来自响应 stats。
     * @param props - `label` / `active` / `count` / `onClick` / `disabled`。
     * @returns 芯片按钮。
     */
    function GraphChip({ label, active, count, onClick, disabled }) {
      const suffix = typeof count === 'number' && Number.isFinite(count) && count > 0 ? ' ' + formatCount(count) : '';
      return h('button', {
        type: 'button',
        className: 'cg-graphChip',
        'aria-pressed': active === true,
        disabled: disabled === true,
        onClick,
      }, label + suffix);
    }

    /**
     * 图例：形状 = 节点类型；线型 = 边类型；蓝色 = 悬停 / 选中。
     * @returns 图例元素。
     */
    function GraphLegend() {
      return h('div', { className: 'cg-graphLegend' },
        h('span', { className: 'cg-graphLegendItem' }, t('graph.legend')),
        h('span', { className: 'cg-graphLegendItem' },
          h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true },
            h('rect', { className: 'cg-graphLegendShape', x: 3, y: 3, width: 10, height: 10, rx: 2 })),
          t('graph.legendShape')),
        h('span', { className: 'cg-graphLegendItem' },
          h('svg', { width: 28, height: 8, viewBox: '0 0 28 8', 'aria-hidden': true },
            h('line', { className: 'cg-graphLegendLine', x1: 0, y1: 4, x2: 28, y2: 4 })),
          t('graph.legendEdge')),
        h('span', { className: 'cg-graphLegendItem' }, t('graph.legendState')));
    }
    // @AI-End Uh7bM 20261126 Claude Code

    // @AI-Begin Wj5cN 20261126 Claude Code
    /**
     * SVG 画布：只负责把布局画出来并转发指针 / 键盘事件，状态都留在 {@link GraphSection}。
     * 边宽固定 1px，`weight` 只影响透明度；节点形状区分类型，颜色全部来自 CSS 类。
     * @param props - 布局、视图、悬停 / 选中集合与事件回调。
     * @returns 画布元素；没有可渲染坐标时返回 null。
     */
    function GraphCanvas(props) {
      const {
        nodes, edges, layout, view, adjacency, maxDegree, hoverId, selectedId,
        showLabels, dragging, svgRef, onPointerDown, onPointerMove, onPointerUp,
        onCanvasKeyDown, onCanvasClick, onNodePick, onNodeEnter, onNodeLeave,
      } = props;
      const positions = layout !== null && Array.isArray(layout.positions) ? layout.positions : [];
      if (positions.length === 0) return null;
      const nodeById = new Map();
      const nodeList = Array.isArray(nodes) ? nodes : [];
      for (const node of nodeList) {
        if (node !== null && typeof node === 'object' && typeof node.id === 'string') nodeById.set(node.id, node);
      }
      const positionById = new Map();
      for (const position of positions) positionById.set(position.id, position);
      const focusId = hoverId !== null ? hoverId : selectedId;
      const neighbors = focusId !== null && adjacency instanceof Map ? adjacency.get(focusId) : undefined;
      const base = view !== null ? view : graphViewBounds(layout);
      const viewBox = String(base.x) + ' ' + String(base.y) + ' ' + String(base.w) + ' ' + String(base.h);
      const edgeElements = [];
      const edgeList = Array.isArray(edges) ? edges : [];
      edgeList.forEach((edge, index) => {
        if (edge === null || typeof edge !== 'object') return;
        const from = positionById.get(edge.s);
        const to = positionById.get(edge.t);
        if (from === undefined || to === undefined) return;
        const kind = typeof edge.kind === 'string' && edge.kind !== '' ? edge.kind : '';
        const active = focusId !== null && (edge.s === focusId || edge.t === focusId);
        const dim = focusId !== null && !active;
        const weight = asNumber(edge.weight) ?? 1;
        edgeElements.push(h('line', {
          key: 'e' + String(index),
          className: 'cg-graphEdge'
            + (kind === '' ? '' : ' cg-graphEdge--' + kind)
            + (active ? ' cg-graphEdge--active' : '')
            + (dim ? ' cg-graphEdge--dim' : ''),
          x1: from.x,
          y1: from.y,
          x2: to.x,
          y2: to.y,
          strokeOpacity: active ? 1 : graphEdgeOpacity(weight),
        }));
      });
      const nodeElements = [];
      positions.forEach((position) => {
        const node = nodeById.get(position.id);
        if (node === undefined) return;
        const radius = graphRadiusOf(node.degree, maxDegree);
        const active = focusId !== null && focusId === position.id;
        const neighbor = neighbors !== undefined && neighbors !== null && typeof neighbors.has === 'function' && neighbors.has(position.id);
        const dim = focusId !== null && !active && !neighbor;
        const label = typeof node.label === 'string' && node.label !== ''
          ? node.label
          : (typeof node.id === 'string' ? node.id : '');
        nodeElements.push(h('g', {
          key: 'n' + position.id,
          className: 'cg-graphNode' + (active ? ' cg-graphNode--active' : '') + (dim ? ' cg-graphNode--dim' : ''),
          tabIndex: 0,
          role: 'button',
          'aria-label': graphNodeAria(node),
          onClick: (event) => {
            if (event !== null && event !== undefined && typeof event.stopPropagation === 'function') event.stopPropagation();
            onNodePick(node);
          },
          onKeyDown: (event) => {
            if (event === null || event === undefined) return;
            if (event.key !== 'Enter' && event.key !== ' ') return;
            if (typeof event.preventDefault === 'function') event.preventDefault();
            if (typeof event.stopPropagation === 'function') event.stopPropagation();
            onNodePick(node);
          },
          onMouseEnter: () => onNodeEnter(position.id),
          onMouseLeave: () => onNodeLeave(position.id),
          onFocus: () => onNodeEnter(position.id),
          onBlur: () => onNodeLeave(position.id),
        },
          graphShapeElement(node, position.x, position.y, radius),
          showLabels === true || active
            ? h('text', {
              className: 'cg-graphLabel',
              x: position.x,
              y: position.y - radius - 6,
              textAnchor: 'middle',
            }, label)
            : null));
      });
      const hoverPosition = hoverId !== null ? positionById.get(hoverId) : undefined;
      const hoverNode = hoverId !== null ? nodeById.get(hoverId) : undefined;
      const tip = hoverPosition !== undefined && hoverNode !== undefined
        ? h('div', {
          className: 'cg-graphTip',
          style: {
            left: clampNumber(((hoverPosition.x - base.x) / base.w) * 100, 6, 94) + '%',
            top: clampNumber(((hoverPosition.y - base.y) / base.h) * 100, 6, 94) + '%',
          },
        },
          h('span', null, typeof hoverNode.label === 'string' && hoverNode.label !== '' ? hoverNode.label : String(hoverId)),
          h('p', { className: 'cg-graphTipMeta' },
            (typeof hoverNode.kind === 'string' && hoverNode.kind !== '' ? hoverNode.kind : t('value.none'))
            + ' · ' + graphNodeLocation(hoverNode)))
        : null;
      return h('div', { className: 'cg-graphCanvas' },
        h('svg', {
          ref: svgRef,
          className: 'cg-graphSvg' + (dragging === true ? ' cg-graphSvg--dragging' : ''),
          viewBox,
          preserveAspectRatio: 'xMidYMid meet',
          role: 'application',
          'aria-label': t('section.graph'),
          tabIndex: 0,
          onPointerDown,
          onPointerMove,
          onPointerUp,
          onPointerLeave: onPointerUp,
          onKeyDown: onCanvasKeyDown,
          onClick: onCanvasClick,
        },
          h('g', { className: 'cg-graphScene' }, edgeElements, nodeElements)),
        tip);
    }
    // @AI-End Wj5cN 20261126 Claude Code

    // @AI-Begin Xk8dP 20261126 Claude Code
    /**
     * 第 7 块「代码图谱」：自管请求 / 布局 / 交互状态。
     *
     * 点击节点只调用上层已有的「选中符号 → 详情」链路（`onPick`），不复制选中状态；
     * 布局在 effect 里按 20 次/帧推进，换图或卸载时取消剩余帧。
     * @param props - `path` / `selectedName` / `onPick` / `onClear`。
     * @returns 图谱区元素。
     */
    function GraphSection(props) {
      const { path, selectedName, onPick, onClear } = props;
      const [level, setLevel] = React.useState('files');
      const [focusText, setFocusText] = React.useState('');
      const [focusApplied, setFocusApplied] = React.useState('');
      const [depthText, setDepthText] = React.useState('1');
      const [depthApplied, setDepthApplied] = React.useState('1');
      const [kindSel, setKindSel] = React.useState(GRAPH_FILE_KINDS);
      const [edgeSel, setEdgeSel] = React.useState(GRAPH_DEFAULT_EDGE_KINDS);
      const [graphData, setGraphData] = React.useState(null);
      const [graphError, setGraphError] = React.useState(null);
      const [graphLoading, setGraphLoading] = React.useState(false);
      const [layout, setLayout] = React.useState(null);
      const [layoutBusy, setLayoutBusy] = React.useState(false);
      const [view, setView] = React.useState(null);
      const [hoverId, setHoverId] = React.useState(null);
      const [pickId, setPickId] = React.useState(null);
      const [dragging, setDragging] = React.useState(false);
      const [reloadTick, setReloadTick] = React.useState(0);
      const seqRef = React.useRef(0);
      const svgRef = React.useRef(null);
      const dragRef = React.useRef(null);
      /** 拖拽结束会紧跟一个 click；用它把"平移后误清选中"挡掉。 */
      const suppressClickRef = React.useRef(false);
      const kindKey = kindSel.join(',');
      const edgeKey = edgeSel.join(',');

      /** 切项目时清空所有与本项目绑定状态，并让仍在飞的旧响应作废。 */
      React.useEffect(() => {
        seqRef.current += 1;
        setGraphData(null);
        setGraphError(null);
        setGraphLoading(false);
        setLayout(null);
        setLayoutBusy(false);
        setView(null);
        setPickId(null);
        setHoverId(null);
      }, [path]);

      /** 拉 /graph。首次进入或换项目立即请求；同项目改过滤器去抖 300ms。 */
      React.useEffect(() => {
        // 依赖一变就先作废旧请求：即使本次进入空焦点态不发起请求，
        // 上一轮的响应也不能再落到新级别上（否则会出现"聚焦未填却画出符号图"）。
        seqRef.current += 1;
        if (path === '') return undefined;
        if (level === 'focus' && focusApplied === '') return undefined;
        const seq = seqRef.current;
        let timer = 0;
        const run = () => {
          setGraphLoading(true);
          setGraphError(null);
          requestJson(withQuery(API.graph, {
            path,
            level,
            focus: level === 'focus' ? focusApplied : undefined,
            depth: level === 'focus' ? depthApplied : undefined,
            kinds: kindKey,
            edgeKinds: edgeKey,
            includeContains: edgeSel.indexOf('contains') >= 0 ? '1' : undefined,
          }))
            .then((body) => {
              if (seq !== seqRef.current) return;
              setGraphData(body);
              setGraphLoading(false);
            })
            .catch((caught) => {
              if (seq !== seqRef.current) return;
              setGraphError(toError(caught));
              setGraphLoading(false);
            });
        };
        const sameProject = graphData !== null && typeof graphData === 'object' && graphData.path === path;
        if (sameProject) timer = setTimeout(run, GRAPH_DEBOUNCE_MS);
        else run();
        return () => {
          if (timer !== 0) clearTimeout(timer);
          // 组件卸载时没有"下一个 effect"来作废旧请求，这里补一次，避免卸载后 setState。
          seqRef.current += 1;
        };
      }, [path, level, focusApplied, depthApplied, kindKey, edgeKey, reloadTick]);

      /** 数据变化或手动「重新布局」时重建模型；每帧推进 20 次迭代。 */
      React.useEffect(() => {
        if (graphData === null || !Array.isArray(graphData.nodes) || graphData.nodes.length === 0) {
          setLayout(null);
          setLayoutBusy(false);
          return undefined;
        }
        const model = createGraphLayout(graphData.nodes, graphData.edges);
        const chunk = graphChunkSize(graphData.nodes.length);
        setLayout(model.snapshot());
        setLayoutBusy(true);
        setView(null);
        let cancelled = false;
        let timer = 0;
        let frame = 0;
        const tick = () => {
          if (cancelled) return;
          const result = model.step(chunk);
          frame += 1;
          // 大图每帧重绘 2000+ 个 SVG 元素比力导向本身还贵；中间帧抽样提交，只保留最终一帧。
          if (result.done || frame % 4 === 0) setLayout(result.snapshot);
          if (result.done) {
            setLayoutBusy(false);
            setView(null);
            return;
          }
          timer = setTimeout(tick, 0);
        };
        timer = setTimeout(tick, 0);
        return () => {
          cancelled = true;
          if (timer !== 0) clearTimeout(timer);
        };
      }, [graphData]);

      const nodes = graphData !== null && typeof graphData === 'object' && Array.isArray(graphData.nodes) ? graphData.nodes : [];
      const edges = graphData !== null && typeof graphData === 'object' && Array.isArray(graphData.edges) ? graphData.edges : [];
      const stats = graphData !== null && typeof graphData === 'object' && graphData.stats !== null && typeof graphData.stats === 'object' ? graphData.stats : {};
      const budget = graphData !== null && typeof graphData === 'object' && graphData.budget !== null && typeof graphData.budget === 'object' ? graphData.budget : {};
      const positions = layout !== null && Array.isArray(layout.positions) ? layout.positions : [];
      const positionIds = new Set();
      for (const position of positions) positionIds.add(position.id);
      const validIds = new Set();
      for (const node of nodes) {
        if (node !== null && typeof node === 'object' && typeof node.id === 'string') validIds.add(node.id);
      }
      const adjacency = buildGraphAdjacency(edges, validIds);
      let maxDegree = 0;
      for (const node of nodes) {
        const degree = asNumber(node !== null && typeof node === 'object' ? node.degree : null) ?? 0;
        if (degree > maxDegree) maxDegree = degree;
      }
      const selectedKey = typeof selectedName === 'string' ? selectedName : '';
      let externalId = null;
      if (selectedKey !== '') {
        for (const node of nodes) {
          if (node === null || typeof node !== 'object') continue;
          // 文件级节点的 label 是 basename（Host 的展示名），选中态还要认全路径。
          if ((typeof node.label === 'string' && node.label === selectedKey)
            || node.id === selectedKey
            || (typeof node.file === 'string' && node.file === selectedKey)) {
            externalId = node.id;
            break;
          }
        }
      }
      const selectedId = pickId !== null && positionIds.has(pickId)
        ? pickId
        : (externalId !== null && positionIds.has(externalId) ? externalId : null);
      const hoverGraphId = hoverId !== null && positionIds.has(hoverId) ? hoverId : null;
      const showLabels = positions.length <= GRAPH_LABEL_LIMIT;

      /** 画布尺寸：拿不到 DOM 时返回 null，拖拽与滚轮就退化为不处理。 */
      const measureSvg = () => {
        const svg = svgRef.current;
        if (svg === null || svg === undefined || typeof svg.getBoundingClientRect !== 'function') return null;
        const rect = svg.getBoundingClientRect();
        if (rect === null || rect === undefined) return null;
        if (!(Number(rect.width) > 0) || !(Number(rect.height) > 0)) return null;
        return rect;
      };

      const onCanvasWheel = (event) => {
        if (event === null || typeof event !== 'object') return;
        if (typeof event.preventDefault === 'function') event.preventDefault();
        const rect = measureSvg();
        const px = asNumber(event.clientX);
        const py = asNumber(event.clientY);
        const delta = asNumber(event.deltaY) ?? 0;
        // 用函数式更新：同一帧内的多个滚轮事件会依次累积，而不是都从旧 view 重算。
        setView((current) => {
          const base = current !== null ? current : graphViewBounds(layout);
          let anchorX;
          let anchorY;
          if (rect !== null && px !== null && py !== null) {
            anchorX = base.x + ((px - rect.left) / rect.width) * base.w;
            anchorY = base.y + ((py - rect.top) / rect.height) * base.h;
          }
          return zoomGraphView(current, layout, delta < 0 ? 1.2 : 1 / 1.2, anchorX, anchorY);
        });
      };

      // React 的 onWheel 走被动监听，preventDefault 无效；这里改用原生非被动监听，
      // 滚轮缩放时页面才不会跟着滚动。仅在真实 DOM 上绑定，测试沙箱里 svgRef 为空。
      React.useEffect(() => {
        const svg = svgRef.current;
        if (svg === null || svg === undefined || typeof svg.addEventListener !== 'function') return undefined;
        svg.addEventListener('wheel', onCanvasWheel, { passive: false });
        return () => {
          svg.removeEventListener('wheel', onCanvasWheel);
        };
      }, [layout]);

      const onCanvasPointerDown = (event) => {
        if (event === null || typeof event !== 'object') return;
        if (event.button !== undefined && event.button !== 0) return;
        const target = event.target;
        if (target !== null && target !== undefined && typeof target.closest === 'function' && target.closest('.cg-graphNode') !== null) return;
        const x = asNumber(event.clientX);
        const y = asNumber(event.clientY);
        if (x === null || y === null) return;
        dragRef.current = { x, y, moved: false, view: view !== null ? view : graphViewBounds(layout) };
        setDragging(true);
        const current = event.currentTarget;
        if (current !== null && current !== undefined && typeof current.setPointerCapture === 'function' && event.pointerId !== undefined) {
          try {
            current.setPointerCapture(event.pointerId);
          } catch (ignored) {
            // 指针捕获失败不影响拖拽，浏览器仍会继续派发 pointermove。
          }
        }
      };

      const onCanvasPointerMove = (event) => {
        const drag = dragRef.current;
        if (drag === null || event === null || typeof event !== 'object') return;
        const rect = measureSvg();
        if (rect === null) return;
        const x = asNumber(event.clientX);
        const y = asNumber(event.clientY);
        if (x === null || y === null) return;
        if (Math.abs(x - drag.x) > 3 || Math.abs(y - drag.y) > 3) drag.moved = true;
        setView({
          x: drag.view.x - (x - drag.x) * (drag.view.w / rect.width),
          y: drag.view.y - (y - drag.y) * (drag.view.h / rect.height),
          w: drag.view.w,
          h: drag.view.h,
        });
      };

      const onCanvasPointerUp = () => {
        const drag = dragRef.current;
        if (drag !== null) suppressClickRef.current = drag.moved === true;
        dragRef.current = null;
        if (dragging === true) setDragging(false);
      };

      const onCanvasKeyDown = (event) => {
        if (event === null || typeof event !== 'object') return;
        if (event.key === '+' || event.key === '=') {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          setView(zoomGraphView(view, layout, 1.2));
          return;
        }
        if (event.key === '-' || event.key === '_') {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          setView(zoomGraphView(view, layout, 1 / 1.2));
          return;
        }
        if (event.key === '0') {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          setView(null);
        }
      };

      const onCanvasClick = (event) => {
        if (suppressClickRef.current === true) {
          suppressClickRef.current = false;
          return;
        }
        if (event !== null && typeof event === 'object' && event.target !== event.currentTarget) return;
        setPickId(null);
        if (typeof onClear === 'function') onClear();
      };

      const enterNode = (id) => setHoverId(id);
      const leaveNode = (id) => setHoverId((current) => (current === id ? null : current));

      /** 点击节点：本地记下高亮 id，再把符号交给上层的 openSymbol（详情页签）。 */
      const pickNode = (node) => {
        if (node === null || typeof node !== 'object') return;
        setPickId(typeof node.id === 'string' ? node.id : null);
        if (typeof onPick !== 'function') return;
        const label = typeof node.label === 'string' && node.label !== ''
          ? node.label
          : (typeof node.id === 'string' ? node.id : '');
        if (label === '') return;
        // 文件节点的 label 只是 basename，交给详情链路时用完整路径，避免同名文件歧义。
        const name = node.kind === 'file' && typeof node.file === 'string' && node.file !== ''
          ? node.file
          : label;
        onPick({
          name,
          kind: node.kind,
          filePath: node.file,
          startLine: node.startLine,
          signature: node.signature,
        });
      };

      const chooseLevel = (next) => {
        if (next === level) return;
        setLevel(next);
        setKindSel(next === 'files' ? GRAPH_FILE_KINDS : GRAPH_DEFAULT_SYMBOL_KINDS);
        setGraphData(null);
        setGraphError(null);
        setLayout(null);
        setView(null);
        setPickId(null);
        setHoverId(null);
      };

      const submitFocus = () => {
        const next = focusText.trim();
        if (next === '') {
          setFocusApplied('');
          return;
        }
        const parsed = Math.round(asNumber(depthText) ?? 1);
        const nextDepth = String(clampNumber(parsed, 1, 3));
        setDepthText(nextDepth);
        if (nextDepth === depthApplied) setReloadTick((current) => current + 1);
        setDepthApplied(nextDepth);
        if (next === focusApplied) setReloadTick((current) => current + 1);
        setFocusApplied(next);
      };

      const fitGraph = () => setView(null);
      /**
       * 「重新布局」重新请求一次图再重算坐标：索引可能刚更新；
       * 同一份数据布局是确定性的，所以坐标不会"跳一下又跳回来"。
       */
      const relayout = () => {
        setView(null);
        setReloadTick((current) => current + 1);
      };

      /** 芯片切换：至少保留一种类型，避免把过滤条件发成"空串"又被 Host 当成默认值。 */
      const toggleKind = (kind) => {
        setKindSel((current) => {
          if (current.indexOf(kind) >= 0) {
            if (current.length <= 1) return current;
            return current.filter((item) => item !== kind);
          }
          return GRAPH_NODE_KINDS.filter((item) => item === kind || current.indexOf(item) >= 0);
        });
      };

      const toggleEdge = (kind) => {
        setEdgeSel((current) => {
          if (current.indexOf(kind) >= 0) {
            if (current.length <= 1) return current;
            return current.filter((item) => item !== kind);
          }
          return GRAPH_EDGE_KINDS.filter((item) => item === kind || current.indexOf(item) >= 0);
        });
      };

      const nodeKindCounts = stats.nodeKinds !== null && typeof stats.nodeKinds === 'object' ? stats.nodeKinds : {};
      const edgeKindCounts = stats.edgeKinds !== null && typeof stats.edgeKinds === 'object' ? stats.edgeKinds : {};
      const degraded = budget.degraded !== undefined && budget.degraded !== null && budget.degraded !== false && budget.degraded !== '';
      const reason = typeof budget.reason === 'string' ? budget.reason : '';
      const statParts = [];
      if (graphData !== null) {
        statParts.push(t('graph.nodeCount', { count: formatCount(nodes.length) }));
        statParts.push(t('graph.edgeCount', { count: formatCount(edges.length) }));
        if (stats.durationMs !== undefined) statParts.push(formatDuration(stats.durationMs));
        if (reason !== '') statParts.push(degraded ? t('graph.degraded', { reason }) : reason);
        else if (degraded) statParts.push(t('graph.degradedFlag'));
        else if (budget.truncated === true) statParts.push(t('graph.truncated'));
      }
      if (layoutBusy) statParts.push(t('graph.layouting'));
      const statsText = statParts.join(' · ');

      let canvasArea = null;
      if (path === '') {
        canvasArea = h('p', { className: 'cg-empty' }, t('graph.noPath'));
      } else if (level === 'focus' && focusApplied === '') {
        canvasArea = h('p', { className: 'cg-empty' }, t('graph.focusRequired'));
      } else if (graphData === null) {
        canvasArea = graphLoading ? h('p', { className: 'cg-hint' }, t('label.loading')) : null;
      } else if (nodes.length === 0) {
        canvasArea = h('div', null,
          h('p', { className: 'cg-empty' }, t('graph.empty')),
          reason === '' ? null : h('p', { className: 'cg-empty' }, t('graph.emptyReason', { reason })));
      } else if (positions.length > 0) {
        canvasArea = h(GraphCanvas, {
          nodes,
          edges,
          layout,
          view,
          adjacency,
          maxDegree,
          hoverId: hoverGraphId,
          selectedId,
          showLabels,
          dragging,
          svgRef,
          onPointerDown: onCanvasPointerDown,
          onPointerMove: onCanvasPointerMove,
          onPointerUp: onCanvasPointerUp,
          onCanvasKeyDown,
          onCanvasClick,
          onNodePick: pickNode,
          onNodeEnter: enterNode,
          onNodeLeave: leaveNode,
        });
      } else {
        canvasArea = h('p', { className: 'cg-hint' }, t('graph.layouting'));
      }

      return h('section', { className: 'cg-section' },
        h('h2', { className: 'cg-sectionTitle' },
          h('span', null, t('section.graph')),
          h('span', { className: 'cg-sectionMeta' }, path === '' ? '' : path)),
        h('div', { className: 'cg-graphBar' },
          h('div', { className: 'cg-tabs', role: 'tablist', 'aria-label': t('graph.levelAria') },
            GRAPH_LEVELS.map((key) => h('button', {
              key,
              type: 'button',
              role: 'tab',
              className: 'cg-tab',
              'aria-selected': level === key,
              onClick: () => chooseLevel(key),
            }, t('graph.level.' + key)))),
          h('div', { className: 'cg-actions' },
            h('button', {
              type: 'button',
              className: 'cg-btn',
              onClick: fitGraph,
              disabled: layout === null,
            }, t('action.fitGraph')),
            h('button', {
              type: 'button',
              className: 'cg-btn',
              onClick: relayout,
              disabled: layout === null,
            }, t('action.relayout')))),
        level === 'focus'
          ? h('div', { className: 'cg-row' },
            h(Field, {
              id: 'cg-graph-focus',
              label: t('field.focus'),
              placeholder: t('placeholder.focus'),
              value: focusText,
              onChange: setFocusText,
              onEnter: submitFocus,
            }),
            h(Field, {
              id: 'cg-graph-depth',
              label: t('field.graphDepth'),
              type: 'number',
              min: 1,
              max: 3,
              step: 1,
              variant: 'narrow',
              value: depthText,
              onChange: setDepthText,
              onEnter: submitFocus,
            }),
            h('button', { type: 'button', className: 'cg-btn', onClick: submitFocus }, t('action.applyFocus')))
          : null,
        level === 'files'
          ? null
          : h('div', { className: 'cg-graphFilters' },
            h('div', { className: 'cg-graphFilter' },
              h('span', { className: 'cg-graphFilterLabel' }, t('graph.filterKinds')),
              GRAPH_NODE_KINDS.map((kind) => h(GraphChip, {
                key: 'kind-' + kind,
                label: kind,
                active: kindSel.indexOf(kind) >= 0,
                count: asNumber(nodeKindCounts[kind]),
                onClick: () => toggleKind(kind),
              })))),
        h('div', { className: 'cg-graphFilters' },
          h('div', { className: 'cg-graphFilter' },
            h('span', { className: 'cg-graphFilterLabel' }, t('graph.filterEdges')),
            GRAPH_EDGE_KINDS.map((kind) => h(GraphChip, {
              key: 'edge-' + kind,
              label: kind,
              active: edgeSel.indexOf(kind) >= 0,
              count: asNumber(edgeKindCounts[kind]),
              onClick: () => toggleEdge(kind),
            })))),
        statsText === '' ? null : h('p', { className: 'cg-graphStats' }, statsText),
        h('p', { className: 'cg-hint' }, t('graph.hint')),
        h(ErrorBar, { error: graphError }),
        canvasArea,
        positions.length > GRAPH_LABEL_LIMIT ? h('p', { className: 'cg-hint' }, t('graph.labelHint')) : null,
        h(GraphLegend));
    }
    // @AI-End Xk8dP 20261126 Claude Code

    // @AI-Begin Dt2cK 20261126 Claude Code
    /**
     * 关系列表：调用者 / 被调用 / 影响面共用；点击条目继续下钻到该符号的源码。
     * @param props - `items` / `empty` / `onPick`。
     * @returns 关系列表。
     */
    function RelationList({ items, empty, onPick }) {
      const list = Array.isArray(items) ? items : [];
      if (list.length === 0) return h('p', { className: 'cg-empty' }, empty);
      return h('ul', { className: 'cg-list' }, list.map((item, index) => {
        const name = symbolName(item);
        const kindText = typeof item.kind === 'string' && item.kind !== '' ? item.kind : t('value.none');
        return h('li', { className: 'cg-listItem', key: (name === '' ? 'rel' : name) + '#' + String(index) },
          h('button', { type: 'button', className: 'cg-listBtn', onClick: () => onPick(item) },
            h('span', { className: 'cg-listMain' },
              h('span', { className: 'cg-listName' }, name === '' ? t('value.none') : name),
              h('span', { className: 'cg-listFile' }, formatLocation(item))),
            h('span', { className: 'cg-listMeta' }, kindText)));
      }));
    }

    /**
     * 详情：四个页签互斥加载，切到哪个才请求哪个；影响面改 depth 后必须点按钮才重查。
     * @param props - `selected` / `tab` / `entry` / `depthText` /
     *   `onTab` / `onDepth` / `onRunImpact` / `onPick` / `onRetry`。
     * @returns 详情区元素。
     */
    function DetailSection({ selected, tab, entry, depthText, onTab, onDepth, onRunImpact, onPick, onRetry }) {
      const name = selected === null || typeof selected !== 'object' ? '' : selected.name;
      return h('section', { className: 'cg-section' },
        h('h2', { className: 'cg-sectionTitle' },
          h('span', null, t('section.detail')),
          h('span', { className: 'cg-sectionMeta' }, name === '' ? '' : t('label.currentSymbol') + ' · ' + name)),
        name === ''
          ? h('p', { className: 'cg-empty' }, t('label.emptyDetail'))
          : h('div', null,
            h('p', { className: 'cg-symbolMeta cg-mono' }, symbolMetaText(selected)),
            h('div', { className: 'cg-tabs', role: 'tablist', 'aria-label': t('section.detail') },
              DETAIL_TABS.map((key) => h('button', {
                key,
                type: 'button',
                role: 'tab',
                id: 'cg-tab-' + key,
                className: 'cg-tab',
                'aria-selected': tab === key,
                'aria-controls': 'cg-panel-' + key,
                onClick: () => onTab(key),
                onKeyDown: (event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  onTab(key);
                },
              }, t('tab.' + key)))),
            h('div', {
              className: 'cg-panel',
              role: 'tabpanel',
              id: 'cg-panel-' + tab,
              'aria-labelledby': 'cg-tab-' + tab,
            }, detailBody({ tab, entry, depthText, onDepth, onRunImpact, onPick, onRetry }))));
    }

    /**
     * 页签内容。等宽源码直接展示 `/node` 的 markdown 原文，不做二次渲染。
     * @param props - `tab` / `entry` / `depthText` / `onDepth` / `onRunImpact` / `onPick` / `onRetry`。
     * @returns 内容元素。
     */
    function detailBody({ tab, entry, depthText, onDepth, onRunImpact, onPick, onRetry }) {
      const state = entry === null || entry === undefined ? 'loading' : entry.status;
      const loading = h('p', { className: 'cg-hint' }, t('label.loading'));
      const errorView = state === 'error'
        ? h('div', { className: 'cg-actions' },
          h('button', { type: 'button', className: 'cg-btn', onClick: onRetry }, t('action.retry')))
        : null;
      const errorBar = state === 'error'
        ? h('div', null, h(ErrorBar, { error: entry.error }), errorView)
        : null;
      if (tab === 'impact') {
        const controls = h('div', { className: 'cg-row' },
          h(Field, {
            id: 'cg-impact-depth',
            label: t('field.depth'),
            type: 'number',
            min: 1,
            max: 10,
            step: 1,
            variant: 'narrow',
            value: depthText,
            onChange: onDepth,
            onEnter: onRunImpact,
          }),
          h('button', { type: 'button', className: 'cg-btn', onClick: onRunImpact }, t('action.runImpact')));
        if (state === 'loading') return h('div', null, controls, loading);
        if (state === 'error') return h('div', null, controls, errorBar);
        const data = entry.data !== null && typeof entry.data === 'object' ? entry.data : {};
        const affected = Array.isArray(data.affected) ? data.affected : [];
        return h('div', null,
          controls,
          h('p', { className: 'cg-hint' }, t('label.impactSummary', {
            nodes: formatCount(data.nodeCount),
            edges: formatCount(data.edgeCount),
            count: affected.length,
          })),
          h('p', { className: 'cg-subTitle' }, t('label.affected')),
          h(RelationList, { items: affected, empty: t('label.impactEmpty'), onPick }));
      }
      if (state === 'loading') return loading;
      if (state === 'error') return errorBar;
      const data = entry.data !== null && typeof entry.data === 'object' ? entry.data : {};
      if (tab === 'callers') return h(RelationList, { items: data.callers, empty: t('label.callersEmpty'), onPick });
      if (tab === 'callees') return h(RelationList, { items: data.callees, empty: t('label.calleesEmpty'), onPick });
      const markdown = typeof data.markdown === 'string' && data.markdown !== ''
        ? data.markdown
        : (typeof data.raw === 'string' ? data.raw : '');
      return markdown === ''
        ? h('p', { className: 'cg-empty' }, t('label.noContent'))
        : h('pre', { className: 'cg-code' }, markdown);
    }
    // @AI-End Dt2cK 20261126 Claude Code

    // @AI-Begin Ag5rX 20261126 Claude Code
    /**
     * Agent 集成：Agent 工具挂载管理、挂载台账、两段提示词开关、CLI 探测与诊断报告。
     * 开关值来自 `/settings` 的 settings 段；改动即刻 POST，不做本地草稿，避免面板与 Host 状态不一致。
     * @param props - `agents` / `settings` / `cli` / `settingsBusy` / `reprobeBusy` /
     *   `diagnose` / `agentToolBusy` / `onToggleAgentTool` / `onToggle` / `onReprobe` /
     *   `onDiagnose` / `onHideDiagnose`。
     * @returns 集成区元素。
     */
    function AgentsSection(props) {
      // @AI-Begin aY6b3 20261216 Claude Code
      const {
        agents, settings, cli, settingsBusy, reprobeBusy, diagnose, agentToolBusy,
        onToggleAgentTool, onToggle, onReprobe, onDiagnose, onHideDiagnose,
      } = props;
      // @AI-End aY6b3 20261216 Claude Code
      const mounts = agents !== null && typeof agents === 'object' && Array.isArray(agents.mounts) ? agents.mounts : [];
      const live = agents !== null && typeof agents === 'object' ? (asNumber(agents.liveAgents) ?? 0) : 0;
      // @AI-Begin bZ9c5 20261216 Claude Code
      const agentTools = agents !== null && typeof agents === 'object' && Array.isArray(agents.agentTools)
        ? agents.agentTools
        : [];
      const busyToolId = typeof agentToolBusy === 'string' ? agentToolBusy : '';
      // @AI-End bZ9c5 20261216 Claude Code
      const reason = agents !== null && typeof agents === 'object' && typeof agents.reason === 'string' ? agents.reason : '';
      const values = settings !== null && typeof settings === 'object' ? settings : {};
      const announce = values.announceToAgent === true;
      const usage = values.usageGuidance === true;
      const probedAt = cli !== null && typeof cli === 'object' ? formatStamp(cli.probedAt) : t('value.none');
      const layout = cli !== null && typeof cli === 'object' && typeof cli.layout === 'string' ? cli.layout : '';
      const diagnoseOpen = diagnose !== null && diagnose !== undefined;
      const diagnoseLoading = diagnoseOpen && diagnose.status === 'loading';
      return h('section', { className: 'cg-section' },
        h('h2', { className: 'cg-sectionTitle' },
          h('span', null, t('section.agents')),
          h('span', { className: 'cg-sectionMeta' }, t('meta.liveAgents', { count: live }))),
        h('div', { className: 'cg-surface' },
          // @AI-Begin cA4d7 20261216 Claude Code
          h('p', { className: 'cg-subTitle' }, t('agents.toolsTitle')),
          h('p', { className: 'cg-hint' }, t('agents.toolsHint')),
          agentTools.length === 0
            ? h('p', { className: 'cg-empty' }, t('agents.noTools'))
            : h('div', null, agentTools.map((tool, index) => {
              const row = tool !== null && typeof tool === 'object' ? tool : {};
              const id = typeof row.id === 'string' ? row.id : '';
              const name = typeof row.name === 'string' && row.name !== ''
                ? row.name
                : (id === '' ? t('value.none') : id);
              const builtin = row.builtin === true;
              const available = row.available === true;
              const mounted = row.mounted === true;
              const configPath = typeof row.configPath === 'string' ? row.configPath : '';
              const isBusy = busyToolId !== '' && busyToolId === id;
              const statusText = available !== true
                ? t('agents.toolUnavailable')
                : (mounted ? t('agents.toolMounted') : t('agents.toolNotMounted'));
              const buttonText = isBusy
                ? t('agents.toolBusy')
                : (mounted ? t('agents.unmount') : t('agents.mount'));
              return h('div', { className: 'cg-agent', key: id === '' ? 'agent-tool-' + String(index) : id },
                h('div', { className: 'cg-agentMain' },
                  h('span', { className: 'cg-agentId', title: configPath !== '' ? configPath : id }, name),
                  h('span', { className: 'cg-agentMeta' },
                    builtin ? h('span', null, t('agents.toolBuiltin')) : null,
                    h('span', null, statusText))),
                h('div', { className: 'cg-agentActions' },
                  builtin || available !== true
                    ? null
                    : h('button', {
                      type: 'button',
                      className: 'cg-btn cg-btn--sm',
                      disabled: isBusy,
                      onClick: () => {
                        if (typeof onToggleAgentTool === 'function') onToggleAgentTool(row);
                      },
                    }, buttonText)));
            })),
          // @AI-End cA4d7 20261216 Claude Code
          h('p', { className: 'cg-subTitle' }, t('label.mounts')),
          mounts.length === 0
            ? h('p', { className: 'cg-empty' }, t('label.noMounts'))
            : h('div', null, mounts.map((mount, index) => h('div', {
              className: 'cg-mount',
              key: String(mount.projectRoot ?? index),
            },
              h('span', { className: 'cg-mountPath' }, String(mount.projectRoot ?? t('value.none'))),
              h('span', { className: 'cg-mountMeta' },
                h('span', null, agentStateLabel(mount.state)),
                h('span', null, t('meta.tools', { count: Array.isArray(mount.tools) ? mount.tools.length : 0 })),
                h('span', null, t('meta.agents', { count: asNumber(mount.agents) ?? 0 })),
                h('span', null, t('label.instructions', { bytes: asNumber(mount.instructionsBytes) ?? 0 })))))),
          reason === '' ? null : h('p', { className: 'cg-hint' }, t('label.mountReason', { reason })),
          h('div', { className: 'cg-toggleRow' },
            h('div', { className: 'cg-toggleItem' },
              h('label', { className: 'cg-toggle' },
                h('input', {
                  type: 'checkbox',
                  checked: announce,
                  disabled: settingsBusy === true,
                  onChange: (event) => onToggle('announceToAgent', event.target.checked),
                }),
                h('span', null, t('toggle.announce'))),
              h('p', { className: 'cg-toggleHint' }, t('toggle.announceHint'))),
            h('div', { className: 'cg-toggleItem' },
              h('label', { className: 'cg-toggle' },
                h('input', {
                  type: 'checkbox',
                  checked: usage,
                  disabled: settingsBusy === true,
                  onChange: (event) => onToggle('usageGuidance', event.target.checked),
                }),
                h('span', null, t('toggle.usage'))),
              h('p', { className: 'cg-toggleHint' }, t('toggle.usageHint')))),
          h('div', { className: 'cg-probe' },
            h('span', { className: 'cg-probeLabel' }, t('label.cli')),
            h('span', { className: 'cg-probeValue cg-mono' }, cliSummary(cli)),
            layout === '' ? null : h('span', { className: 'cg-probeMeta' }, t('label.layout') + ' · ' + layout),
            h('span', { className: 'cg-probeMeta' }, t('label.probedAt', { time: probedAt })),
            h('button', { type: 'button', className: 'cg-btn', onClick: onReprobe, disabled: reprobeBusy === true },
              reprobeBusy === true ? t('label.loading') : t('action.reprobe'))),
          h('div', { className: 'cg-diagnose' },
            h('div', { className: 'cg-actions' },
              h('button', {
                type: 'button',
                className: 'cg-btn',
                onClick: diagnoseOpen ? onHideDiagnose : onDiagnose,
                disabled: diagnoseLoading,
              }, diagnoseOpen ? t('action.hideDiagnose') : t('action.diagnose'))),
            diagnoseOpen
              ? (diagnoseLoading
                ? h('p', { className: 'cg-hint' }, t('label.diagnoseLoading'))
                : diagnose.status === 'error'
                  ? h(ErrorBar, { error: diagnose.error })
                  : h('pre', { className: 'cg-code cg-code--short' }, typeof diagnose.report === 'string' && diagnose.report !== '' ? diagnose.report : t('label.noContent')))
              : null)));
    }
    // @AI-End Ag5rX 20261126 Claude Code

    /** 本插件在版本中心里的名称。 */
    const VERSION_PLUGIN_NAME = 'dsh-codegraph';
    /** 版本中心（dsh-plugin-groups）提供的同源路由前缀。 */
    const VERSION_API_BASE = '/api/dsh-plugin-groups/versions';

    /**
     * 判断值是否为普通 JSON 对象。
     * @param value - 任意值。
     * @returns 是否为非数组对象。
     */
    function isJsonRecord(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    /**
     * 取可用的 fetch 实现：浏览器优先 window.fetch，其余环境回退到全局 fetch。
     * @returns fetch 函数或 null。
     */
    function versionFetcher() {
      if (typeof window !== 'undefined' && window !== null && typeof window.fetch === 'function') {
        return window.fetch.bind(window);
      }
      if (typeof fetch === 'function') return fetch.bind(globalThis);
      return null;
    }

    /**
     * 请求版本中心 JSON 路由。
     * @param suffix - `/list` 或 `/upgrade`。
     * @param options - `{ method, body }`。
     * @returns 解析后的响应体；HTTP 非 2xx 时抛出异常。
     */
    async function requestVersionJson(suffix, options) {
      const fetcher = versionFetcher();
      if (fetcher === null) throw new Error('fetch unavailable');
      const opts = isJsonRecord(options) ? options : {};
      const method = typeof opts.method === 'string' ? opts.method : 'GET';
      const init = { method, credentials: 'same-origin', headers: { accept: 'application/json' } };
      if (opts.body !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(opts.body);
      }
      const response = await fetcher(`${VERSION_API_BASE}${suffix}`, init);
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!isJsonRecord(response) || response.ok !== true) {
        const status = isJsonRecord(response) && typeof response.status === 'number' ? response.status : 0;
        const detail = isJsonRecord(payload) && typeof payload.message === 'string' && payload.message !== ''
          ? payload.message
          : `HTTP ${status}`;
        const failure = new Error(detail);
        failure.status = status;
        throw failure;
      }
      return payload;
    }

    /** 版本升级运行态：放在组件外，关闭面板重开或重新挂载时升级中状态与结果不丢失。 */
    const versionUpgradeState = { phase: 'idle', message: '', version: '' };
    /** 订阅升级运行态变化的回调集合（同一时刻最多挂载一个版本卡片）。 */
    const versionUpgradeListeners = new Set();

    /**
     * 更新升级运行态并通知已挂载的版本卡片。
     * @param phase - idle / upgrading / done / failed。
     * @param message - 版本中心返回的附加信息。
     * @param version - 升级后的版本号。
     * @returns void
     */
    function publishVersionUpgrade(phase, message, version) {
      versionUpgradeState.phase = phase;
      versionUpgradeState.message = message;
      versionUpgradeState.version = version;
      versionUpgradeListeners.forEach((listener) => {
        try {
          listener(phase, message, version);
        } catch {
          // 单个监听器异常不应打断升级流程。
        }
      });
    }

    /**
     * 延后一拍执行首次版本探测：面板先完成首屏渲染，无定时器的宿主环境则跳过探测。
     * @param callback - 探测回调。
     * @returns 取消函数。
     */
    function scheduleVersionProbe(callback) {
      const timer = typeof window !== 'undefined' && window !== null && typeof window.setTimeout === 'function'
        ? window.setTimeout.bind(window)
        : (typeof setTimeout === 'function' ? setTimeout : null);
      if (timer === null) return () => {};
      const id = timer(callback, 0);
      return () => {
        const cancel = typeof window !== 'undefined' && window !== null && typeof window.clearTimeout === 'function'
          ? window.clearTimeout.bind(window)
          : (typeof clearTimeout === 'function' ? clearTimeout : () => {});
        cancel(id);
      };
    }

    /**
     * 面板页脚里的插件版本卡片：展示本地版本与最新版本，有新版本时可一键升级。
     * 检测与升级由 dsh-plugin-groups 的版本中心路由完成，路由不可用时降级提示。
     * @returns 版本卡片元素。
     */
    function VersionCard() {
      const [state, setState] = React.useState({ phase: 'loading', item: null });
      const [reload, setReload] = React.useState(0);
      const [upgrade, setUpgrade] = React.useState(() => ({
        phase: versionUpgradeState.phase,
        message: versionUpgradeState.message,
      }));

      React.useEffect(() => {
        const listener = (phase, message, version) => {
          setUpgrade({ phase, message });
          if (phase !== 'done') return;
          // 成功升级后先把旧条目改为已是最新，刷新期间按钮既不可见也不会被重复点击。
          setState((previous) => {
            if (!isJsonRecord(previous.item)) return previous;
            const nextItem = Object.assign({}, previous.item, { hasUpdate: false });
            if (version !== '') nextItem.local = version;
            return { phase: 'refreshing', item: nextItem };
          });
          setReload((value) => value + 1);
        };
        versionUpgradeListeners.add(listener);
        return () => {
          versionUpgradeListeners.delete(listener);
        };
      }, []);

      React.useEffect(() => {
        let alive = true;
        setState((previous) => ({
          phase: previous.item === null ? 'loading' : 'refreshing',
          item: previous.item,
        }));
        // 刷新失败保留上一份可用结果；只有首次探测失败才降级为未启用。
        const fallback = (previous) => (isJsonRecord(previous.item)
          ? { phase: 'ready', item: previous.item }
          : { phase: 'missing', item: null });
        const cancel = scheduleVersionProbe(() => {
          if (!alive) return;
          requestVersionJson('/list', { method: 'GET' })
            .then((data) => {
              if (!alive) return;
              if (!isJsonRecord(data) || data.ok !== true) {
                setState(fallback);
                return;
              }
              const plugins = isJsonRecord(data) && Array.isArray(data.plugins) ? data.plugins : [];
              const found = plugins.find((plugin) => isJsonRecord(plugin) && plugin.name === VERSION_PLUGIN_NAME);
              setState({ phase: 'ready', item: found === undefined ? null : found });
            })
            .catch(() => {
              // 路由不存在（404）或请求异常时首次降级为「版本中心未启用」。
              if (!alive) return;
              setState(fallback);
            });
        });
        return () => {
          alive = false;
          cancel();
        };
      }, [reload]);

      /** 二次确认后调用版本中心升级本插件；完成后由监听器刷新版本列表。 */
      const doUpgrade = () => {
        if (versionUpgradeState.phase === 'upgrading' || state.phase === 'refreshing') return;
        if (typeof window !== 'undefined' && window !== null && typeof window.confirm === 'function'
          && window.confirm(t('version.confirm')) !== true) {
          return;
        }
        publishVersionUpgrade('upgrading', '', '');
        requestVersionJson('/upgrade', { method: 'POST', body: { name: VERSION_PLUGIN_NAME } })
          .then((data) => {
            const ok = isJsonRecord(data) && data.ok === true;
            const message = isJsonRecord(data) && typeof data.message === 'string' ? data.message : '';
            const version = isJsonRecord(data) && typeof data.version === 'string' ? data.version : '';
            publishVersionUpgrade(ok ? 'done' : 'failed', message, ok ? version : '');
          })
          .catch((error) => {
            publishVersionUpgrade('failed', messageOf(error), '');
          });
      };

      const upgrading = upgrade.phase === 'upgrading';
      const refreshing = state.phase === 'refreshing';
      const resultTone = upgrade.phase === 'failed' ? 'error' : 'ok';
      const resultText = upgrade.phase === 'done'
        ? t('version.done') + (upgrade.message !== '' ? ` · ${upgrade.message}` : '')
        : (upgrade.phase === 'failed'
          ? t('version.failed') + (upgrade.message !== '' ? ` · ${upgrade.message}` : '')
          : '');

      if (state.phase === 'missing') {
        return h('div', { className: 'cg-version' },
          h('span', { className: 'cg-versionTitle' }, t('version.title')),
          h('span', { className: 'cg-versionState' }, t('version.centerMissing')),
          resultText !== ''
            ? h('span', { className: 'cg-versionMsg', 'data-tone': resultTone, role: resultTone === 'error' ? 'alert' : 'status' }, resultText)
            : null);
      }
      if (state.phase === 'loading') {
        return h('div', { className: 'cg-version' },
          h('span', { className: 'cg-versionTitle' }, t('version.title')),
          h('span', { className: 'cg-versionState' }, t('label.loading')));
      }

      const item = isJsonRecord(state.item) ? state.item : null;
      const local = item !== null && typeof item.local === 'string' && item.local !== '' ? item.local : '—';
      const latest = item !== null && typeof item.latest === 'string' && item.latest !== '' ? item.latest : '—';
      const hasUpdate = item !== null && item.hasUpdate === true;
      const itemMessage = item !== null && typeof item.message === 'string' ? item.message : '';
      const failedCheck = item !== null && item.state === 'error';
      const checkDetail = failedCheck && itemMessage !== '' ? itemMessage : '';
      const noRelease = item === null || item.state === 'no-release' || latest === '—';
      const statusKind = failedCheck ? 'error' : (hasUpdate ? 'update' : (noRelease ? 'none' : 'ok'));
      const statusText = failedCheck
        ? t('version.checkFailed')
        : (hasUpdate ? t('version.hasUpdate') : (noRelease ? t('version.noRelease') : t('version.upToDate')));

      return h('div', { className: 'cg-version' },
        h('span', { className: 'cg-versionTitle' }, t('version.title')),
        h('span', { className: 'cg-kv' },
          t('version.local'), ' ', h('span', { className: 'cg-versionValue' }, local)),
        h('span', { className: 'cg-kv' },
          t('version.latest'), ' ', h('span', { className: 'cg-versionValue' }, latest)),
        h('span', { className: 'cg-versionState', 'data-state': statusKind }, statusText),
        checkDetail !== ''
          ? h('span', { className: 'cg-versionMsg', 'data-tone': 'error', role: 'alert' }, checkDetail)
          : null,
        resultText !== ''
          ? h('span', { className: 'cg-versionMsg', 'data-tone': resultTone, role: resultTone === 'error' ? 'alert' : 'status' }, resultText)
          : null,
        h('span', { className: 'cg-versionSpacer' }),
        hasUpdate
          ? h('button', {
            type: 'button',
            className: 'cg-btn cg-btn--sm cg-btn--primary',
            disabled: upgrading || refreshing,
            'aria-busy': upgrading ? 'true' : undefined,
            onClick: doUpgrade,
          }, upgrading ? t('version.upgrading') : t('version.upgrade'))
          : null);
    }

    /**
     * CodeGraph CLI 版本区：展示本机版本与 npm 最新版本，缺失时可一键安装，有新版时可手动更新。
     * 版本查询与安装/更新均走 Host 的 `/version` 路由；成功后通知页面刷新 CLI 探测状态。
     * @param props - `onCliChanged` 成功后的回调。
     * @returns CLI 版本区元素。
     */
    function CliVersionSection({ onCliChanged }) {
      const [info, setInfo] = React.useState(null);
      const [phase, setPhase] = React.useState('loading');
      const [checkError, setCheckError] = React.useState(null);
      const [query, setQuery] = React.useState({ tick: 0, force: false });
      const [action, setAction] = React.useState({ phase: 'idle', error: null, version: '', kind: '' });

      React.useEffect(() => {
        let alive = true;
        setPhase((current) => (current === 'loading' ? 'loading' : 'refreshing'));
        setCheckError(null);
        requestJson(withQuery(API.version, query.force === true ? { force: 1 } : {}))
          .then((body) => {
            if (!alive) return;
            setInfo(body);
            setPhase('ready');
            setCheckError(null);
          })
          .catch((caught) => {
            if (!alive) return;
            setPhase('ready');
            setCheckError(toError(caught));
          });
        return () => {
          alive = false;
        };
      }, [query]);

      const recheck = () => {
        if (action.phase === 'running') return;
        setQuery((current) => ({ tick: current.tick + 1, force: true }));
      };

      const runAction = async () => {
        if (action.phase === 'running' || info === null) return;
        const installed = info.installed === true;
        const kind = installed ? 'update' : 'install';
        const latest = typeof info.latest === 'string' ? info.latest.trim() : '';
        setAction({ phase: 'running', error: null, version: '', kind });
        try {
          const body = await requestJson(API.version, {
            method: 'POST',
            body: { action: kind, ...(latest !== '' ? { version: latest } : {}) },
          });
          const version = typeof body.version === 'string' && body.version !== '' ? body.version : latest;
          setAction({ phase: 'done', error: null, version, kind });
          if (typeof onCliChanged === 'function') onCliChanged();
          setQuery((current) => ({ tick: current.tick + 1, force: true }));
        } catch (caught) {
          setAction({ phase: 'failed', error: toError(caught), version: '', kind });
          setQuery((current) => ({ tick: current.tick + 1, force: true }));
        }
      };

      const checking = phase === 'loading' || phase === 'refreshing';
      const running = action.phase === 'running';
      const busy = checking || running;
      const installed = info !== null && info.installed === true;
      const current = info !== null && typeof info.current === 'string' ? info.current : '';
      const latest = info !== null && typeof info.latest === 'string' ? info.latest : '';
      const hasUpdate = installed && info.hasUpdate === true;
      const registryError = info !== null && typeof info.error === 'string' ? info.error : '';
      const localText = info === null
        ? t('value.none')
        : (installed ? (current !== '' ? current : t('value.none')) : t('cliVersion.notInstalled'));
      const latestText = latest !== '' ? latest : t('value.none');
      let statusText;
      if (info === null) statusText = checking ? t('label.loading') : t('cliVersion.checkFailed');
      else if (!installed) statusText = t('cliVersion.notInstalled');
      else if (hasUpdate) statusText = t('cliVersion.hasUpdate');
      else if (latest !== '') statusText = t('cliVersion.upToDate');
      else statusText = t('cliVersion.checkFailed');
      const statusKind = info === null
        ? (checking ? 'none' : 'error')
        : (!installed ? 'none' : (hasUpdate ? 'update' : (latest !== '' ? 'ok' : 'error')));
      const resultText = action.phase === 'done'
        ? t(action.kind === 'install' ? 'cliVersion.installDone' : 'cliVersion.updateDone', {
          version: action.version !== '' ? action.version : t('value.none'),
        })
        : '';
      const installLabel = running && action.kind === 'install' ? t('cliVersion.installing') : t('cliVersion.install');
      const updateLabel = running && action.kind === 'update' ? t('cliVersion.updating') : t('cliVersion.update');

      return h('section', { className: 'cg-section' },
        h('h2', { className: 'cg-sectionTitle' },
          h('span', null, t('section.cliVersion')),
          h('span', { className: 'cg-sectionMeta' },
            info === null ? '' : (installed ? t('cliVersion.installed') + ' · ' + localText : t('cliVersion.notInstalled')))),
        h('div', { className: 'cg-surface' },
          h('div', { className: 'cg-version' },
            h('span', { className: 'cg-versionTitle' }, t('section.cliVersion')),
            h('span', { className: 'cg-kv' },
              t('cliVersion.local') + ' ',
              h('span', { className: 'cg-versionValue cg-mono' }, localText)),
            h('span', { className: 'cg-kv' },
              t('cliVersion.latest') + ' ',
              h('span', { className: 'cg-versionValue cg-mono' }, latestText)),
            h('span', { className: 'cg-versionState', 'data-state': statusKind }, statusText),
            h('span', { className: 'cg-versionSpacer' }),
            info !== null && !installed
              ? h('button', {
                type: 'button',
                className: 'cg-btn cg-btn--sm cg-btn--primary',
                disabled: busy,
                'aria-busy': running && action.kind === 'install' ? 'true' : undefined,
                onClick: () => {
                  void runAction();
                },
              }, installLabel)
              : null,
            installed && hasUpdate
              ? h('button', {
                type: 'button',
                className: 'cg-btn cg-btn--sm cg-btn--primary',
                disabled: busy,
                'aria-busy': running && action.kind === 'update' ? 'true' : undefined,
                onClick: () => {
                  void runAction();
                },
              }, updateLabel)
              : null,
            h('button', {
              type: 'button',
              className: 'cg-btn cg-btn--sm',
              disabled: busy,
              onClick: recheck,
            }, checking ? t('cliVersion.checking') : t('cliVersion.check'))),
          registryError === ''
            ? null
            : h('p', { className: 'cg-errorHint', role: 'alert' }, t('cliVersion.checkFailed') + '：' + registryError),
          checkError === null ? null : h(ErrorBar, { error: checkError }),
          action.error === null ? null : h(ErrorBar, { error: action.error }),
          resultText === ''
            ? null
            : h('p', { className: 'cg-versionMsg cg-cliResult', 'data-tone': 'ok', role: 'status' }, resultText),
          h('p', { className: 'cg-hint' }, t('cliVersion.hint'))));
    }

    // @AI-Begin Pg9mH 20261126 Claude Code
    /**
     * 面板主体：首屏 `/settings` → 并发 `/projects` + `/status` + `/agents`；
     * `/health` 每 5s 轮询但页面隐藏时跳过，失败只落到页脚，避免每 5 秒覆盖操作错误条。
     * @returns 页面元素。
     */
    function CodegraphPage() {
      const [settingsBody, setSettingsBody] = React.useState(null);
      const [projectsBody, setProjectsBody] = React.useState(null);
      const [statusBody, setStatusBody] = React.useState(null);
      const [agentsBody, setAgentsBody] = React.useState(null);
      const [healthBody, setHealthBody] = React.useState(null);
      const [activePath, setActivePath] = React.useState('');
      const [pathInput, setPathInput] = React.useState('');
      const [loading, setLoading] = React.useState(true);
      const [error, setError] = React.useState(null);
      const [notice, setNotice] = React.useState('');
      const [busy, setBusy] = React.useState('');
      const [running, setRunning] = React.useState(null);
      const [cancelRequested, setCancelRequested] = React.useState(false);
      const [nowStamp, setNowStamp] = React.useState(0);
      const [queryText, setQueryText] = React.useState('');
      const [kindText, setKindText] = React.useState('');
      const [matches, setMatches] = React.useState(null);
      const [searchBusy, setSearchBusy] = React.useState(false);
      const [selected, setSelected] = React.useState(null);
      const [tab, setTab] = React.useState('source');
      const [detailCache, setDetailCache] = React.useState({});
      const [detailRetry, setDetailRetry] = React.useState(0);
      const [depthText, setDepthText] = React.useState('2');
      const [depthUsed, setDepthUsed] = React.useState('2');
      const [impactRun, setImpactRun] = React.useState(0);
      const [settingsBusy, setSettingsBusy] = React.useState(false);
      const [reprobeBusy, setReprobeBusy] = React.useState(false);
      const [diagnose, setDiagnose] = React.useState(null);
      // @AI-Begin dY2e6 20261216 Claude Code
      const [agentToolBusy, setAgentToolBusy] = React.useState('');
      // @AI-End dY2e6 20261216 Claude Code
      /** 项目代次：切项目时 +1，用来丢弃旧项目还在飞的搜索/详情/诊断响应。 */
      const epochRef = React.useRef(0);
      /** 整体加载序号：并发的刷新只让最后一次落地，避免慢请求覆盖新状态。 */
      const loadSeqRef = React.useRef(0);
      // @AI-Begin a4Zae 20261215 Claude Code
      /** 指向最新的 applyPath，供稳定订阅回调复用切项目语义。 */
      const applyPathRef = React.useRef(null);
      // @AI-End a4Zae 20261215 Claude Code

      /**
       * 统一加载：先取 `/settings` 拿 effectivePath，再并发取项目、状态与挂载。
       * 三个并发请求用 settle 隔离，单个失败不会让整页空掉。
       * @param overridePath - 面板里手动切换的路径；空串表示用 Host 的 effectivePath。
       * @param options - `preserveError`：维护动作刚失败时保留那条错误，不被加载错误覆盖。
       * @returns Promise。
       */
      const refreshAll = React.useCallback(async (overridePath, options) => {
        loadSeqRef.current += 1;
        const seq = loadSeqRef.current;
        const preserveError = options !== undefined && options !== null && options.preserveError === true;
        if (!preserveError) setError(null);
        setLoading(true);
        let settingsData;
        try {
          settingsData = await requestJson(API.settings);
        } catch (caught) {
          if (seq !== loadSeqRef.current) return;
          if (!preserveError) setError(toError(caught));
          setLoading(false);
          return;
        }
        if (seq !== loadSeqRef.current) return;
        const override = typeof overridePath === 'string' ? overridePath.trim() : '';
        const effective = override !== ''
          ? override
          : (typeof settingsData.effectivePath === 'string' ? settingsData.effectivePath : '');
        const results = await Promise.all([
          settle(requestJson(API.projects)),
          effective === '' ? Promise.resolve({ ok: true, body: null }) : settle(requestJson(withQuery(API.status, { path: effective }))),
          effective === '' ? Promise.resolve({ ok: true, body: null }) : settle(requestJson(withQuery(API.agents, { path: effective }))),
        ]);
        if (seq !== loadSeqRef.current) return;
        setSettingsBody(settingsData);
        setProjectsBody(results[0].ok === true ? results[0].body : null);
        setStatusBody(results[1].ok === true ? results[1].body : null);
        setAgentsBody(results[2].ok === true ? results[2].body : null);
        setActivePath(effective);
        setPathInput(effective);
        const failed = results.find((item) => item.ok !== true);
        if (failed !== undefined && !preserveError) setError(toError(failed.error));
        setLoading(false);
      }, []);

      React.useEffect(() => {
        // @AI-Begin qRSUn 20261215 Claude Code
        const pending = takeCodegraphTarget();
        const targetPath = pending !== null && typeof pending.path === 'string' ? pending.path : '';
        void refreshAll(targetPath);
        // @AI-End qRSUn 20261215 Claude Code
      }, [refreshAll]);

      /** `/health` 轮询：隐藏时停，回来立刻补一拍。 */
      React.useEffect(() => {
        let timer = 0;
        const beat = () => {
          if (typeof document !== 'undefined' && document.hidden) return;
          requestJson(API.health)
            .then((body) => setHealthBody(body))
            .catch((caught) => setHealthBody({ ok: false, error: messageOf(caught) }));
        };
        beat();
        timer = window.setInterval(beat, POLL_MS);
        const onVisibility = () => {
          if (typeof document !== 'undefined' && !document.hidden) beat();
        };
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
        return () => {
          window.clearInterval(timer);
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
        };
      }, []);

      /** 运行中每秒推进一次时钟，用于「已运行 Ns」。 */
      React.useEffect(() => {
        if (running === null) return undefined;
        setNowStamp(Date.now());
        const timer = window.setInterval(() => setNowStamp(Date.now()), 1000);
        return () => window.clearInterval(timer);
      }, [running]);

      /**
       * 详情按需加载：缓存里没有当前页签的数据才请求；切走再切回不重复打 CLI。
       *
       * 刻意不把 `detailCache` 放进依赖：setState 本身会改变依赖，清理函数会把 in-flight
       * 响应判死，页签再切回来时缓存里只剩一条 loading，永远等不到结果。响应按 `${符号}|${页签}`
       * 分键回填是幂等的，因此这里不加 alive 守卫，失败后的重试由 `detailRetry` 显式触发。
       */
      React.useEffect(() => {
        const name = selected === null || typeof selected !== 'object' ? '' : selected.name;
        if (name === '') return undefined;
        const key = detailKey(name, tab, impactRun);
        if (Object.prototype.hasOwnProperty.call(detailCache, key)) return undefined;
        const epoch = epochRef.current;
        setDetailCache((current) => ({ ...current, [key]: { status: 'loading' } }));
        // @AI-Begin Sb6jT 20261126 Claude Code
        // 只有「源码」页签对文件节点有意义；调用者 / 影响面仍按符号名查询。
        const detailFile = tab === 'source' && selected.kind === 'file' && typeof selected.filePath === 'string'
          ? selected.filePath
          : '';
        requestJson(detailUrl(name, tab, activePath, depthUsed, detailFile))
        // @AI-End Sb6jT 20261126 Claude Code
          .then((body) => {
            if (epoch !== epochRef.current) return;
            setDetailCache((current) => ({ ...current, [key]: { status: 'ready', data: body } }));
          })
          .catch((caught) => {
            if (epoch !== epochRef.current) return;
            setDetailCache((current) => ({ ...current, [key]: { status: 'error', error: toError(caught) } }));
          });
        return undefined;
      }, [selected, tab, impactRun, detailRetry, depthUsed, activePath]);

      /**
       * 切换项目：清掉所有与旧项目绑定的选择与缓存，再整体重载。
       * @param raw - 下拉值或手输路径。
       * @returns void
       */
      const applyPath = (raw) => {
        const next = typeof raw === 'string' ? raw.trim() : '';
        if (next === '') {
          setError({ message: t('error.noPath'), hint: '' });
          return;
        }
        epochRef.current += 1;
        setNotice('');
        setSelected(null);
        setMatches(null);
        setDetailCache({});
        setDiagnose(null);
        void refreshAll(next);
      };
      // @AI-Begin iu52C 20261215 Claude Code
      applyPathRef.current = applyPath;
      // @AI-End iu52C 20261215 Claude Code

      // @AI-Begin Z5sNs 20261215 Claude Code
      // 页面已挂载时，头部入口发来的新目标按切项目语义处理；空路径回落默认刷新。
      React.useEffect(() => subscribeCodegraphTarget((target) => {
        const path = target !== null && typeof target === 'object' && typeof target.path === 'string'
          ? target.path.trim()
          : '';
        if (path !== '') {
          if (typeof applyPathRef.current === 'function') applyPathRef.current(path);
          return;
        }
        epochRef.current += 1;
        setNotice('');
        setSelected(null);
        setMatches(null);
        setDetailCache({});
        setDiagnose(null);
        void refreshAll('');
      }), [refreshAll]);
      // @AI-End Z5sNs 20261215 Claude Code

      /** 把当前路径设为 Host 的默认项目（必须已索引，Host 会再校验一次）。 */
      const setDefaultProject = async () => {
        if (activePath === '') {
          setError({ message: t('error.noPath'), hint: '' });
          return;
        }
        setSettingsBusy(true);
        setError(null);
        setNotice('');
        try {
          const body = await requestJson(API.settings, { method: 'POST', body: { defaultPath: activePath } });
          setSettingsBody((current) => current === null ? current : { ...current, settings: body.settings ?? current.settings, effectivePath: activePath });
          setNotice(t('notice.defaultSaved', { path: activePath }));
        } catch (caught) {
          setError(toError(caught));
        } finally {
          setSettingsBusy(false);
        }
      };

      /**
       * 维护动作：sync / index / init。index 与 init 先二次确认；
       * 运行期间按钮组换成取消，结束后无论成败都刷新一次状态（失败也可能留下半成品索引）。
       * @param kind - `sync` / `index` / `init`。
       * @returns Promise。
       */
      const runMaintenance = async (kind) => {
        if (activePath === '') {
          setError({ message: t('error.noPath'), hint: '' });
          return;
        }
        if (kind === 'index' && typeof window !== 'undefined' && typeof window.confirm === 'function' && window.confirm(t('confirm.index')) !== true) return;
        if (kind === 'init' && typeof window !== 'undefined' && typeof window.confirm === 'function' && window.confirm(t('confirm.init')) !== true) return;
        const epoch = epochRef.current;
        const actionPath = activePath;
        setBusy(kind);
        setError(null);
        setNotice('');
        setCancelRequested(false);
        setRunning({ action: kind, startedAt: Date.now(), path: actionPath });
        setNowStamp(Date.now());
        let failed = null;
        try {
          const body = await requestJson(API[kind], { method: 'POST', body: { path: actionPath } });
          if (epoch === epochRef.current) setNotice(t(NOTICE_BY_ACTION[kind], { duration: formatDuration(body.durationMs) }));
        } catch (caught) {
          failed = toError(caught);
          if (epoch === epochRef.current) setError(failed);
        } finally {
          setBusy('');
          setRunning(null);
          setCancelRequested(false);
          // 用户中途切了项目就不再按旧路径回刷，否则会把面板拽回刚离开的项目。
          if (epoch === epochRef.current) await refreshAll(actionPath, { preserveError: failed !== null });
        }
      };

      /** 取消进行中的 CLI；Host 回 `{cancelled:n}`，n=0 说明已经结束。 */
      const cancelRunning = async () => {
        const targetPath = running !== null && typeof running.path === 'string' ? running.path : activePath;
        const epoch = epochRef.current;
        setBusy('cancel');
        try {
          const body = await requestJson(API.cancel, {
            method: 'POST',
            body: targetPath === '' ? {} : { path: targetPath },
          });
          const count = asNumber(body.cancelled) ?? 0;
          setCancelRequested(true);
          if (epoch === epochRef.current) setNotice(count > 0 ? t('notice.cancelled') : t('notice.noCancel'));
        } catch (caught) {
          if (epoch === epochRef.current) setError(toError(caught));
        } finally {
          setBusy('');
        }
      };

      /** 符号搜索：q 必填，kind 可选；失败保留上一次结果，只出错误条。 */
      const runSearch = async () => {
        const query = queryText.trim();
        if (query === '') {
          setError({ message: t('error.searchEmpty'), hint: '' });
          return;
        }
        setSearchBusy(true);
        setError(null);
        setNotice('');
        const epoch = epochRef.current;
        try {
          const body = await requestJson(withQuery(API.query, {
            q: query,
            path: activePath,
            kind: kindText.trim(),
          }));
          if (epoch !== epochRef.current) return;
          setMatches(Array.isArray(body.matches) ? body.matches : []);
        } catch (caught) {
          if (epoch !== epochRef.current) return;
          setError(toError(caught));
        } finally {
          setSearchBusy(false);
        }
      };

      /**
       * 打开一个符号：清掉该符号的旧详情缓存，再切回源码页签。
       * 点击搜索结果、调用者、被调用、影响面条目都走这里。
       * @param item - 符号条目或符号名。
       * @returns void
       */
      const openSymbol = (item) => {
        const record = item !== null && typeof item === 'object' ? item : {};
        const name = typeof item === 'string' ? item.trim() : symbolName(record);
        if (name === '') return;
        setSelected({
          name,
          kind: typeof record.kind === 'string' ? record.kind : '',
          filePath: typeof record.filePath === 'string' ? record.filePath : '',
          startLine: record.startLine,
          signature: typeof record.signature === 'string' ? record.signature : '',
        });
        setTab('source');
        setDetailCache((current) => {
          const next = {};
          const keys = Object.keys(current);
          for (const key of keys) {
            if (key.indexOf(name + '|') !== 0) next[key] = current[key];
          }
          return next;
        });
      };

      /** 详情失败后的显式重试：删掉当前页签缓存并把重试序号 +1，effect 会重新拉一次。 */
      const retryDetail = () => {
        const name = selected === null || typeof selected !== 'object' ? '' : selected.name;
        if (name === '') return;
        const key = detailKey(name, tab, impactRun);
        setDetailCache((current) => {
          const next = {};
          const keys = Object.keys(current);
          for (const currentKey of keys) {
            if (currentKey !== key) next[currentKey] = current[currentKey];
          }
          return next;
        });
        setDetailRetry((current) => current + 1);
      };

      /** 影响面重查：把输入框深度固化到本次查询序号上，输入过程本身不触发 CLI。 */
      const runImpact = () => {
        const value = depthText.trim() === '' ? '2' : depthText.trim();
        setDepthUsed(value);
        setImpactRun((current) => current + 1);
      };

      /** 设置开关：只提交被改动的那一个键，Host 回全量 settings 后就地替换。 */
      const toggleSetting = async (key, value) => {
        setSettingsBusy(true);
        setError(null);
        setNotice('');
        try {
          const payload = {};
          payload[key] = value;
          const body = await requestJson(API.settings, { method: 'POST', body: payload });
          setSettingsBody((current) => current === null ? current : { ...current, settings: body.settings ?? current.settings });
          setNotice(t('notice.settingsSaved'));
        } catch (caught) {
          setError(toError(caught));
        } finally {
          setSettingsBusy(false);
        }
      };

      /** 重新探测 CLI：只更新 settings.cli，不重载整个页面。 */
      const reprobe = async () => {
        setReprobeBusy(true);
        setError(null);
        setNotice('');
        try {
          const body = await requestJson(API.reprobe, { method: 'POST', body: {} });
          setSettingsBody((current) => current === null ? current : { ...current, cli: body.cli ?? null });
          setNotice(t('notice.reprobed'));
        } catch (caught) {
          setError(toError(caught));
        } finally {
          setReprobeBusy(false);
        }
      };

      // @AI-Begin eZ7f4 20261216 Claude Code
      /** 把 CodeGraph MCP 挂载/卸载到某个本机 Agent 工具（写入其用户级全局配置）。 */
      const toggleAgentTool = async (tool) => {
        const source = tool !== null && typeof tool === 'object' ? tool : {};
        const id = typeof source.id === 'string' ? source.id : '';
        if (id === '' || id === 'dsh') return;
        const name = typeof source.name === 'string' && source.name !== '' ? source.name : id;
        const mounted = source.mounted === true;
        const action = mounted ? 'unmount' : 'mount';
        setAgentToolBusy(id);
        setError(null);
        setNotice('');
        try {
          const body = await requestJson(API.agents, {
            method: 'POST',
            body: { id, action, ...(activePath !== '' ? { path: activePath } : {}) },
          });
          if (Array.isArray(body.agentTools)) {
            setAgentsBody((current) => (current !== null && typeof current === 'object'
              ? { ...current, agentTools: body.agentTools }
              : current));
          }
          setNotice(t(mounted ? 'notice.agentToolUnmounted' : 'notice.agentToolMounted', { name }));
          await refreshAll(activePath, { preserveError: true });
        } catch (caught) {
          setError(toError(caught));
        } finally {
          setAgentToolBusy('');
        }
      };
      // @AI-End eZ7f4 20261216 Claude Code

      /** 诊断报告：纯文本，点开才请求，收起即丢弃。 */
      const loadDiagnose = async () => {
        const epoch = epochRef.current;
        setDiagnose({ status: 'loading' });
        try {
          const body = await requestJson(withQuery(API.diagnose, { path: activePath }));
          if (epoch !== epochRef.current) return;
          setDiagnose({ status: 'ready', report: typeof body.report === 'string' ? body.report : '' });
        } catch (caught) {
          if (epoch !== epochRef.current) return;
          setDiagnose({ status: 'error', error: toError(caught) });
        }
      };

      const hasPath = activePath !== '';
      const indexState = statusBody !== null && typeof statusBody.indexState === 'string' ? statusBody.indexState : '';
      const rawStatus = statusBody !== null && statusBody.status !== null && typeof statusBody.status === 'object' ? statusBody.status : {};
      const warnings = statusBody === null ? [] : buildWarnings(statusBody.stale, rawStatus);
      const elapsed = running === null ? 0 : Math.max(0, Math.floor((nowStamp - running.startedAt) / 1000));
      const settingsValues = settingsBody !== null && settingsBody.settings !== null && typeof settingsBody.settings === 'object' ? settingsBody.settings : null;
      const cli = settingsBody !== null && typeof settingsBody === 'object' ? settingsBody.cli : null;
      const selectedName = selected === null || typeof selected !== 'object' ? '' : selected.name;
      const detailEntry = selectedName === '' ? undefined : detailCache[detailKey(selectedName, tab, impactRun)];
      const healthText = healthBody === null
        ? t('label.loading')
        : healthBody.ok === false
          ? t('footer.hostDown', { error: typeof healthBody.error === 'string' ? healthBody.error : t('value.none') })
          : healthBody.enabled === false
            ? t('footer.disabled')
            : t('footer.host', {
              version: typeof healthBody.version === 'string' ? healthBody.version : t('value.none'),
              mounts: asNumber(healthBody.mounts) ?? 0,
              cli: healthBody.cliAvailable === true ? t('label.available') : t('label.cliUnavailable'),
            });
      /** 操作错误优先；没有操作错误时把 `/health` 的失败也提升成错误条，避免轮询失败被静默。 */
      const displayError = error !== null
        ? error
        : (healthBody !== null && healthBody.ok === false
          ? { message: typeof healthBody.error === 'string' ? healthBody.error : t('error.invalidResponse'), hint: '' }
          : null);

      return h('div', { className: 'cg-page' },
        h('div', { className: 'cg-inner' },
          h('div', { className: 'cg-head' },
            h('div', { className: 'cg-headText' },
              h('h1', { className: 'cg-title' }, t('page.title')),
              h('p', { className: 'cg-subtitle' }, t('page.subtitle'))),
            h('div', { className: 'cg-headSide' },
              h('button', {
                type: 'button',
                className: 'cg-btn',
                onClick: () => {
                  void refreshAll(activePath);
                },
                disabled: loading === true,
              }, loading === true ? t('action.refreshing') : t('action.refresh')))),
          h(ErrorBar, { error: displayError }),
          h(NoticeBar, { text: notice }),
          h(ProjectSection, {
            projects: projectsBody,
            activePath,
            pathInput,
            onPathInput: setPathInput,
            onApplyPath: applyPath,
            onSetDefault: () => {
              void setDefaultProject();
            },
            busy: settingsBusy,
          }),
          h(CliVersionSection, {
            onCliChanged: () => {
              void refreshAll(activePath, { preserveError: true });
            },
          }),
          h(StatusSection, { status: statusBody, loading, warnings }),
          h(MaintainSection, {
            hasPath,
            indexState,
            running,
            elapsed,
            cancelRequested,
            busy,
            suggested: warnings.length > 0,
            onSync: () => {
              void runMaintenance('sync');
            },
            onIndex: () => {
              void runMaintenance('index');
            },
            onInit: () => {
              void runMaintenance('init');
            },
            onCancel: () => {
              void cancelRunning();
            },
          }),
          h(SearchSection, {
            query: queryText,
            kind: kindText,
            matches,
            busy: searchBusy,
            selectedName,
            onQuery: setQueryText,
            onKind: setKindText,
            onSearch: () => {
              void runSearch();
            },
            onPick: openSymbol,
          }),
          // @AI-Begin Yn4eQ 20261126 Claude Code
          h(GraphSection, {
            path: activePath,
            selectedName,
            onPick: openSymbol,
            onClear: () => setSelected(null),
          }),
          // @AI-End Yn4eQ 20261126 Claude Code
          h(DetailSection, {
            selected,
            tab,
            entry: detailEntry,
            depthText,
            onTab: setTab,
            onDepth: setDepthText,
            onRunImpact: runImpact,
            onPick: openSymbol,
            onRetry: retryDetail,
          }),
          h(AgentsSection, {
            agents: agentsBody,
            settings: settingsValues,
            cli,
            settingsBusy,
            reprobeBusy,
            diagnose,
            // @AI-Begin fW3g8 20261216 Claude Code
            agentToolBusy,
            onToggleAgentTool: (tool) => {
              void toggleAgentTool(tool);
            },
            // @AI-End fW3g8 20261216 Claude Code
            onToggle: (key, value) => {
              void toggleSetting(key, value);
            },
            onReprobe: () => {
              void reprobe();
            },
            onDiagnose: () => {
              void loadDiagnose();
            },
            onHideDiagnose: () => setDiagnose(null),
          }),
          h('div', { className: 'cg-footer' },
            h('span', null, healthText),
            h('span', null, t('hint.localOnly')),
            h(VersionCard))));
    }
    // @AI-End Pg9mH 20261126 Claude Code

    // @AI-Begin Ic3vL 20261126 Claude Code
    /**
     * 侧栏行图标：三个节点与三条连线，1.5px 线宽，颜色跟随 currentColor。
     * @param props - 侧栏请求的图标边长。
     * @returns 内联 SVG。
     */
    function PanelIcon({ size }) {
      const edge = typeof size === 'number' && Number.isFinite(size) ? size : 16;
      return h('svg', {
        width: edge,
        height: edge,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M5 5.4l6 1.2' }),
        h('path', { d: 'M4.6 6.2l1.6 4.2' }),
        h('path', { d: 'M11.4 7l-4 3.6' }),
        h('circle', { cx: 3.6, cy: 4.4, r: 1.4 }),
        h('circle', { cx: 12.4, cy: 6.6, r: 1.4 }),
        h('circle', { cx: 6.8, cy: 12.2, r: 1.4 }));
    }
    // @AI-End Ic3vL 20261126 Claude Code

    // @AI-Begin qmFkT 20261215 Claude Code
    /**
     * 会话头部入口按钮：携带当前工作目录跳转到 CodeGraph 主面板。
     * @param props - 标准会话 props（useProjection / useSession / sessionId）与 inject 注入的 openPanel。
     * @returns 头部按钮元素。
     */
    function SessionCodegraphEntry(props) {
      const source = props !== null && typeof props === 'object' ? props : {};
      const useProjection = typeof source.useProjection === 'function' ? source.useProjection : () => undefined;
      const projected = useProjection('workingDirectory');
      const cwd = typeof projected === 'string' ? projected : '';
      const useSession = typeof source.useSession === 'function' ? source.useSession : () => undefined;
      const sessionSnapshot = useSession((state) => state ?? null);
      const sessionId = typeof source.sessionId === 'string' && source.sessionId !== ''
        ? source.sessionId
        : (sessionSnapshot !== null
          && typeof sessionSnapshot === 'object'
          && typeof sessionSnapshot.sessionId === 'string'
          ? sessionSnapshot.sessionId
          : '');
      const openPanel = typeof source.openPanel === 'function' ? source.openPanel : () => {};
      const handleClick = () => {
        requestCodegraphTarget({ path: cwd, sessionId });
        openPanel();
      };
      const hint = t('entry.hint');
      return h('button', {
        type: 'button',
        className: 'cg-entry',
        title: hint,
        'aria-label': hint,
        onClick: handleClick,
      },
      h(PanelIcon, { size: 16 }),
      h('span', null, t('entry.label')));
    }
    // @AI-End qmFkT 20261215 Claude Code

    // @AI-Begin Ap6wS 20261126 Claude Code
    /**
     * 挂载插件面：字典对、样式表、`main` 面板与它的侧栏行（id 必须配对）。
     * 样式与清理都走 `ctx.effect`，插件卸载时 `<style>` 会一起移除。
     * @param ctx - Client 根上下文。
     * @returns void
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'codegraph: dictionaries');
      boundTranslate = ctx.locale.bind(NS);
      ctx.effect(() => {
        if (typeof document === 'undefined') return undefined;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = CSS_TEXT;
        document.head.appendChild(style);
        return () => {
          style.remove();
        };
      }, 'codegraph: styles');
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
      }, CodegraphPage));
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: PANEL_ORDER,
        locale: NS,
        label: () => t('panel.label'),
      }, PanelIcon));
      // @AI-Begin fRSXc 20261215 Claude Code
      const openPanel = () => {
        try {
          ctx.layout.selectPanel(PANEL_ID);
        } catch {
          // 宿主缺少 layout 或面板已被替换时保持当前面板。
        }
      };
      ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
        name: 'conversation.session.header.actions',
        id: 'codegraph-entry',
        order: 40,
        locale: NS,
        inject: () => ({ openPanel }),
      }, SessionCodegraphEntry));
      // @AI-End fRSXc 20261215 Claude Code
    }

    // @AI-Begin Zp6fR 20261126 Claude Code
    // 仅供 test/panel/graph-smoke.mjs 直接调用布局与图谱组件；宿主只读取 inject / apply，多一个字段不影响装载。
    return {
      // @AI-Begin yMY3A 20261215 Claude Code
      inject: ['slots', 'locale', 'layout'],
      // @AI-End yMY3A 20261215 Claude Code
      apply,
      __graphInternals: {
        layoutGraph,
        createGraphLayout,
        GraphSection,
        GRAPH_LEVELS,
        GRAPH_NODE_KINDS,
        GRAPH_EDGE_KINDS,
      },
    };
    // @AI-End Zp6fR 20261126 Claude Code
    // @AI-End Ap6wS 20261126 Claude Code
  },
});
