// @AI-Begin Qa7mZ 20261126 Claude Code
/**
 * 面板挂载冒烟：在没有浏览器的前提下证明 `client.js` 真的挂得起来。
 *
 * 本机 GUI 需要 token 才能打开页面，浏览器侧拿不到有效入口，所以这里用纯 Node 复刻宿主：
 * 1. 用 `node:vm` 在隔离沙箱里执行 `client.js`（只提供 `window` / `document` / `fetch` / `console`，
 *    不污染真实全局），拦下 `window.__ModuleLoader__.load()` 的注册参数；
 * 2. 用假的 `ctx` 跑一遍 `apply()`，核对字典、样式、两个 slot 的注册参数与清理函数；
 * 3. 用最简 React 桩把 `main` 注册的面板组件调用一次，收集元素树里的文案。
 *
 * 刻意不用 try/catch 包住渲染或 apply：一旦抛错就让进程带着原始堆栈失败，
 * 这样「挂不起来」是红灯而不是被测试自己吞掉的绿灯。
 *
 * 退出码：全部通过 0，任一断言失败或运行期抛错 1。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
// @AI-End Qa7mZ 20261126 Claude Code

// @AI-Begin Wp3nR 20261126 Claude Code
const here = dirname(fileURLToPath(import.meta.url));
const clientPath = join(here, '..', '..', 'client.js');
const source = readFileSync(clientPath, 'utf8');

let checks = 0;
let failures = 0;

/**
 * 记录一条断言。
 * @param {string} name - 断言名。
 * @param {boolean} condition - 是否通过。
 * @param {string} [detail] - 失败时的细节。
 * @returns {void}
 */
function check(name, condition, detail) {
  checks += 1;
  if (condition) {
    console.log('ok   ' + name);
    return;
  }
  failures += 1;
  console.error('FAIL ' + name + (detail === undefined || detail === '' ? '' : ' — ' + detail));
}
// @AI-End Wp3nR 20261126 Claude Code

// @AI-Begin Ts8kL 20261126 Claude Code
/**
 * 最简 React 桩：只实现 `client.js` 用到的 createElement 与五个 hook。
 *
 * `useEffect` / `useLayoutEffect` 立即执行回调（忽略执行时机），
 * 用来验证首屏请求确实被发起、组件不会因为「effect 里的代码」炸掉。
 * 返回值固定 `undefined` 符合 hook 的签名。
 * @returns {object} React 桩。
 */
function createReactStub() {
  const noop = () => {};
  return {
    Fragment: Symbol.for('react.fragment'),
    createElement(type, props, ...children) {
      return {
        type,
        props: props === null || props === undefined ? {} : props,
        children: children.flat(Infinity),
      };
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, noop];
    },
    useRef(initial) {
      return { current: initial };
    },
    useMemo(factory) {
      return factory();
    },
    useCallback(callback) {
      return callback;
    },
    useEffect(effect) {
      effect();
      return undefined;
    },
    useLayoutEffect(effect) {
      effect();
      return undefined;
    },
  };
}
// @AI-End Ts8kL 20261126 Claude Code

// @AI-Begin Vb5cH 20261126 Claude Code
/**
 * 搭建隔离环境：假 `window` / `document` / `fetch`，并把所有可观测调用记进 `state`。
 *
 * - `document.createElement` 只被客户端用来造 `<style>`，所以每个节点都带 `remove()`；
 * - `window.setInterval` 只记账、不真正调度，避免测试进程被定时器挂住；
 * - `fetch` 对 `/settings` 立即返回 `effectivePath`，好让首屏的 `/projects` + `/status` + `/agents`
 *   三路并发请求真的发出去；其余路由永远 pending，组件不允许因挂起请求抛错，也不留真实网络依赖。
 * @returns {{state: object, window: object, document: object, fetch: Function}} 环境句柄。
 */
function createHarness() {
  const state = {
    loadCalls: 0,
    loadedConfig: null,
    createdElements: [],
    headChildren: [],
    documentListeners: [],
    intervalCalls: [],
    fetchCalls: [],
  };
  const head = {
    appendChild(node) {
      state.headChildren.push(node);
      return node;
    },
    removeChild(node) {
      const index = state.headChildren.indexOf(node);
      if (index >= 0) state.headChildren.splice(index, 1);
      return node;
    },
  };
  const document = {
    hidden: false,
    head,
    createElement(tag) {
      const node = {
        tagName: String(tag).toUpperCase(),
        id: '',
        textContent: '',
        removed: false,
        remove() {
          this.removed = true;
          const index = state.headChildren.indexOf(this);
          if (index >= 0) state.headChildren.splice(index, 1);
        },
      };
      state.createdElements.push(node);
      return node;
    },
    addEventListener(type, handler) {
      state.documentListeners.push({ type, handler });
    },
    removeEventListener(type, handler) {
      state.documentListeners = state.documentListeners.filter(
        (item) => item.type !== type || item.handler !== handler,
      );
    },
  };
  const window = {
    __ModuleLoader__: {
      load(config) {
        state.loadCalls += 1;
        state.loadedConfig = config;
      },
    },
    setInterval(handler, ms) {
      state.intervalCalls.push({ handler, ms });
      return state.intervalCalls.length;
    },
    clearInterval() {},
    confirm() {
      return false;
    },
  };
  const fetch = (url, init) => {
    const target = String(url);
    state.fetchCalls.push({ url: target, init });
    if (target === '/api/dsh-codegraph/settings') {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, effectivePath: 'D:/demo-project' }),
      });
    }
    return new Promise(() => {});
  };
  return { state, window, document, fetch };
}
// @AI-End Vb5cH 20261126 Claude Code

// @AI-Begin Nx2jD 20261126 Claude Code
/**
 * 深度收集元素树里的文本节点（字符串与数字），用于断言页面文案。
 * @param {*} node - 元素、数组或标量。
 * @param {string[]} out - 收集结果。
 * @returns {void}
 */
function collectText(node, out) {
  if (node === null || node === undefined || node === true || node === false) return;
  if (typeof node === 'string') {
    out.push(node);
    return;
  }
  if (typeof node === 'number') {
    out.push(String(node));
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, out);
    return;
  }
  if (typeof node === 'object' && 'type' in node && 'children' in node) {
    collectText(node.children, out);
  }
}
// @AI-End Nx2jD 20261126 Claude Code

// @AI-Begin Gs3fP 20261126 Claude Code
/**
 * 深度收集元素树里的元素节点，供结构化断言（例如定位 `h1.cg-title`）使用。
 * @param {*} node - 元素、数组或标量。
 * @param {object[]} out - 收集结果。
 * @returns {void}
 */
function collectElements(node, out) {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out);
    return;
  }
  if ('type' in node) {
    out.push(node);
    collectElements(node.children, out);
  }
}
// @AI-End Gs3fP 20261126 Claude Code

// @AI-Begin Bt6kY 20261126 Claude Code
/**
 * 递归展开元素树：把 `type` 为函数的元素按 React 的语义调用一次（传 props），
 * 这样各分区组件也被真正执行到，而不是只留一个未调用的元素描述。
 * 字符串 / 数字 / null 原样返回；数组逐项展开并抹平。
 * @param {*} node - 元素、数组或标量。
 * @returns {*} 展开后的树。
 */
function renderNode(node) {
  if (Array.isArray(node)) {
    const out = [];
    for (const child of node) {
      const rendered = renderNode(child);
      if (Array.isArray(rendered)) out.push(...rendered);
      else out.push(rendered);
    }
    return out;
  }
  if (node !== null && typeof node === 'object' && 'type' in node) {
    if (typeof node.type === 'function') return renderNode(node.type(node.props));
    return { type: node.type, props: node.props, children: renderNode(node.children) };
  }
  return node;
}
// @AI-End Bt6kY 20261126 Claude Code

// @AI-Begin Rd6tF 20261126 Claude Code
const harness = createHarness();
const react = createReactStub();

const requireCalls = [];
/**
 * 客户端 factory 的 require 桩：只认 `react`，其余模块直接失败。
 * @param {string} name - 模块名。
 * @returns {object} React 桩。
 */
function requireStub(name) {
  requireCalls.push(name);
  if (name === 'react') return react;
  throw new Error('mount-smoke 未提供模块：' + name);
}

const sandbox = createContext({
  window: harness.window,
  document: harness.document,
  fetch: harness.fetch,
  console,
});
runInContext(source, sandbox, { filename: 'client.js' });
// @AI-End Rd6tF 20261126 Claude Code

// @AI-Begin Fg2rM 20261126 Claude Code
const loaded = harness.state.loadedConfig;
check('client.js 调用了一次 __ModuleLoader__.load', harness.state.loadCalls === 1, String(harness.state.loadCalls));
check('loader id 为 dsh-codegraph', loaded !== null && loaded.id === 'dsh-codegraph', JSON.stringify(loaded?.id));
check('loader 提供 factory 函数', loaded !== null && typeof loaded.factory === 'function');

const plugin = loaded !== null && typeof loaded.factory === 'function' ? loaded.factory(requireStub) : null;
check('factory 只请求了 react 模块', requireCalls.length === 1 && requireCalls[0] === 'react', JSON.stringify(requireCalls));
check('factory 返回对象', plugin !== null && typeof plugin === 'object');
// @AI-Begin kvQHN 20261215 Claude Code
check('inject 恰含 slots、locale 与 layout',
  plugin !== null && Array.isArray(plugin.inject) && plugin.inject.length === 3
    && plugin.inject.includes('slots') && plugin.inject.includes('locale') && plugin.inject.includes('layout'),
  JSON.stringify(plugin?.inject));
// @AI-End kvQHN 20261215 Claude Code
check('apply 是函数', plugin !== null && typeof plugin.apply === 'function');
// @AI-End Fg2rM 20261126 Claude Code

// @AI-Begin Hy7vJ 20261126 Claude Code
const effectCalls = [];
const effectCleanups = [];
const injectCalls = [];
const registerCalls = [];
// @AI-Begin NF9aJ 20261215 Claude Code
const selectPanelCalls = [];
// @AI-End NF9aJ 20261215 Claude Code
const localeRegisters = [];
const localeBinds = [];
const registeredDicts = new Map();
let boundTranslate = null;

/**
 * 按命名空间翻译：优先 zh（冒烟只认中文文案），缺键回显键名并做 `{name}` 插值。
 * @param {string} ns - 语言命名空间。
 * @returns {Function} translate(key, params)。
 */
function makeTranslate(ns) {
  return (key, params) => {
    const dicts = registeredDicts.get(ns);
    const zh = dicts !== undefined && dicts.zh !== null && typeof dicts.zh === 'object' ? dicts.zh : {};
    const template = Object.prototype.hasOwnProperty.call(zh, key) ? zh[key] : key;
    if (params === undefined) return template;
    return template.replace(/\{(\w+)\}/g, (match, name) => (
      params[name] === undefined ? match : String(params[name])
    ));
  };
}

const ctx = {
  effect(effect, label) {
    effectCalls.push(label);
    const cleanup = effect();
    effectCleanups.push(cleanup);
    return cleanup;
  },
  locale: {
    register(ns, dicts) {
      registeredDicts.set(ns, dicts);
      localeRegisters.push({ ns, dicts });
      return () => {};
    },
    bind(ns) {
      localeBinds.push(ns);
      boundTranslate = makeTranslate(ns);
      return boundTranslate;
    },
  },
  slots: {
    inject(slot, callback) {
      injectCalls.push(slot);
      return callback();
    },
    register(meta, component) {
      registerCalls.push({ meta, component });
      return () => {};
    },
  },
  // @AI-Begin MfBc8 20261215 Claude Code
  layout: {
    selectPanel(id) {
      selectPanelCalls.push(id);
    },
  },
  // @AI-End MfBc8 20261215 Claude Code
};

// 同步执行 apply；若抛错会直接带堆栈中断脚本，下面的断言只有执行完毕才会被记录。
plugin.apply(ctx);
// @AI-End Hy7vJ 20261126 Claude Code

// @AI-Begin Jk4wT 20261126 Claude Code
check('ctx.effect 登记了 2 个副作用', effectCalls.length === 2, JSON.stringify(effectCalls));
check('副作用清理函数都是函数',
  effectCleanups.length === 2 && effectCleanups.every((cleanup) => typeof cleanup === 'function'),
  JSON.stringify(effectCleanups.map((cleanup) => typeof cleanup)));

check('locale.register 调用一次', localeRegisters.length === 1, String(localeRegisters.length));
const localeRegister = localeRegisters[0];
check('字典注册在 dsh-codegraph 命名空间下',
  localeRegister !== undefined && localeRegister.ns === 'dsh-codegraph',
  JSON.stringify(localeRegister?.ns));
const dicts = localeRegister === undefined ? null : localeRegister.dicts;
check('字典同时提供 zh 与 en',
  dicts !== null && dicts !== undefined && typeof dicts.zh === 'object' && typeof dicts.en === 'object');
const zhKeys = dicts !== null && dicts !== undefined && typeof dicts.zh === 'object' ? Object.keys(dicts.zh) : [];
const enKeys = dicts !== null && dicts !== undefined && typeof dicts.en === 'object' ? Object.keys(dicts.en) : [];
check('zh 字典非空', zhKeys.length > 0, String(zhKeys.length));
check('en 字典与 zh 键集一致',
  zhKeys.length === enKeys.length && zhKeys.every((key) => Object.prototype.hasOwnProperty.call(dicts.en, key)),
  String(zhKeys.length) + ' vs ' + String(enKeys.length));
check('zh 字典含 page.title', zhKeys.includes('page.title'));

check('locale.bind 绑定一次且命名空间正确',
  localeBinds.length === 1 && localeBinds[0] === 'dsh-codegraph', JSON.stringify(localeBinds));
check('绑定的翻译函数返回 zh 文案',
  typeof boundTranslate === 'function' && boundTranslate('page.subtitle').includes('查看当前项目的 CodeGraph 索引状态'));

const styleElements = harness.state.createdElements;
const style = styleElements[0];
check('注入了一个 <style>', styleElements.length === 1, String(styleElements.length));
check('style 的 id 为 dsh-codegraph-style', style !== undefined && style.id === 'dsh-codegraph-style', style?.id);
check('style.textContent 非空', style !== undefined && typeof style.textContent === 'string' && style.textContent.length > 0);
check('style.textContent 含 .cg- 选择器', style !== undefined && typeof style.textContent === 'string' && style.textContent.includes('.cg-'));
check('style 已挂到 document.head', style !== undefined && harness.state.headChildren.includes(style));

// @AI-Begin KnXgJ 20261215 Claude Code
check('slots.inject 调用了 main、sidebar.panellist 与 conversation.session.header.actions',
  injectCalls.length === 3 && injectCalls[0] === 'main' && injectCalls[1] === 'sidebar.panellist'
    && injectCalls[2] === 'conversation.session.header.actions',
  JSON.stringify(injectCalls));
check('slots.register 调用了三次', registerCalls.length === 3, String(registerCalls.length));
// @AI-End KnXgJ 20261215 Claude Code

const mainSlot = registerCalls[0];
const sideSlot = registerCalls[1];
check("main 面板 key 为 codegraph",
  mainSlot !== undefined && mainSlot.meta.name === 'main' && mainSlot.meta.key === 'codegraph'
    && mainSlot.meta.locale === 'dsh-codegraph',
  JSON.stringify(mainSlot?.meta));
check('main 面板注册了组件函数', mainSlot !== undefined && typeof mainSlot.component === 'function');
check('sidebar.panellist 的 id / order / locale 正确',
  sideSlot !== undefined && sideSlot.meta.name === 'sidebar.panellist' && sideSlot.meta.id === 'codegraph'
    && sideSlot.meta.order === 37 && sideSlot.meta.locale === 'dsh-codegraph',
  JSON.stringify(sideSlot?.meta));
check('sidebar.panellist 的 label() 返回非空字符串',
  sideSlot !== undefined && typeof sideSlot.meta.label === 'function'
    && typeof sideSlot.meta.label() === 'string' && sideSlot.meta.label() !== '',
  JSON.stringify(sideSlot !== undefined && typeof sideSlot.meta.label === 'function' ? sideSlot.meta.label() : null));
check('sidebar.panellist 注册了图标组件函数', sideSlot !== undefined && typeof sideSlot.component === 'function');

// 侧栏图标也要真的画一次：只断言 typeof 会漏掉图标内部的渲染错误。
const iconElement = sideSlot.component({ size: 16 });
const iconElements = [];
collectElements(renderNode(iconElement), iconElements);
check('侧栏图标可渲染且画出三个节点',
  iconElement !== null && typeof iconElement === 'object' && iconElement.type === 'svg'
    && iconElements.filter((element) => element.type === 'circle').length === 3,
  JSON.stringify(iconElements.map((element) => element.type)));

// @AI-Begin Ztbja 20261215 Claude Code
const headerSlot = registerCalls[2];
check('conversation.session.header.actions 的 id / order / locale 正确',
  headerSlot !== undefined && headerSlot.meta.name === 'conversation.session.header.actions'
    && headerSlot.meta.id === 'codegraph-entry' && headerSlot.meta.order === 40
    && headerSlot.meta.locale === 'dsh-codegraph',
  JSON.stringify(headerSlot?.meta));
const headerInjected = headerSlot !== undefined && typeof headerSlot.meta.inject === 'function'
  ? headerSlot.meta.inject()
  : null;
check('header slot 的 inject 返回 openPanel',
  headerInjected !== null && typeof headerInjected === 'object' && typeof headerInjected.openPanel === 'function',
  JSON.stringify(headerInjected));
let projectionKey = '';
const entryElement = headerSlot !== undefined && typeof headerSlot.component === 'function'
  ? headerSlot.component({
    useProjection(key) {
      projectionKey = key;
      return 'D:/demo-project';
    },
    sessionId: 'sess-demo',
    openPanel: headerInjected === null ? undefined : headerInjected.openPanel,
  })
  : null;
const entryTree = renderNode(entryElement);
const entryTexts = [];
collectText(entryTree, entryTexts);
const entryElements = [];
collectElements(entryTree, entryElements);
const entryButton = entryElements.find((element) => (
  element.type === 'button' && element.props !== null && element.props !== undefined
    && typeof element.props.className === 'string' && element.props.className.includes('cg-entry')
));
const entryIcons = entryElements.filter((element) => element.type === 'svg');
check('header 组件渲染出 CodeGraph 文案与 16px 图标',
  projectionKey === 'workingDirectory'
    && entryTexts.join('').includes('CodeGraph')
    && entryIcons.length === 1 && entryIcons[0].props.width === 16,
  JSON.stringify({ projectionKey, texts: entryTexts, icons: entryIcons.map((element) => element.props.width) }));
check('header 按钮点击后切换到 codegraph 面板',
  entryButton !== undefined && typeof entryButton.props.onClick === 'function',
  JSON.stringify(entryButton?.props));
let headerClickError = null;
if (entryButton !== undefined && typeof entryButton.props.onClick === 'function') {
  try {
    entryButton.props.onClick();
  } catch (error) {
    headerClickError = error;
  }
}
check('点击后 layout.selectPanel 收到 codegraph',
  headerClickError === null && selectPanelCalls.includes('codegraph'),
  JSON.stringify({ error: headerClickError === null ? '' : String(headerClickError), calls: selectPanelCalls }));
// @AI-End Ztbja 20261215 Claude Code
// @AI-End Jk4wT 20261126 Claude Code

// @AI-Begin Mv9xS 20261126 Claude Code
// 直接调用组件一次；不包 try/catch —— 渲染期抛错应当带着原始堆栈失败。
const pageElement = mainSlot.component();
const renderedTree = renderNode(pageElement);
const texts = [];
collectText(renderedTree, texts);
const pageText = texts.join('\n');
const renderedElements = [];
collectElements(renderedTree, renderedElements);

check('页面组件返回元素对象',
  pageElement !== null && typeof pageElement === 'object' && pageElement.type === 'div',
  typeof pageElement?.type);
check('页面根节点 class 为 cg-page', pageElement?.props?.className === 'cg-page', JSON.stringify(pageElement?.props?.className));

const titleElement = renderedElements.find((element) => (
  element.type === 'h1' && element.props !== null && element.props !== undefined && element.props.className === 'cg-title'
));
const titleTexts = [];
collectText(titleElement === undefined ? null : titleElement.children, titleTexts);
check('渲染出 h1.cg-title 且文案为 page.title', titleElement !== undefined && titleTexts.join('') === 'CodeGraph',
  JSON.stringify(titleTexts));
check('渲染树包含中文副标题', pageText.includes('查看当前项目的 CodeGraph 索引状态'));

// 结构化核对八个 section 各自的标题：整页文本 includes 会被副标题 / 空态文案蒙混过关。
// 每个 section 的标题是 `h2.cg-sectionTitle > span` 的第一个 span。
// @AI-Begin Du5kQ 20261126 Claude Code
const EXPECTED_SECTIONS = ['项目', 'CodeGraph CLI', '索引状态', '索引维护', '符号搜索', '代码图谱', '详情', 'Agent 集成'];
// @AI-End Du5kQ 20261126 Claude Code
const sectionTitles = renderedElements
  .filter((element) => element.type === 'section' && element.props !== null
    && element.props !== undefined && element.props.className === 'cg-section')
  .map((section) => {
    const heading = Array.isArray(section.children)
      ? section.children.find((child) => child !== null && typeof child === 'object' && child.type === 'h2')
      : undefined;
    const label = heading !== undefined && Array.isArray(heading.children)
      ? heading.children.find((child) => child !== null && typeof child === 'object' && child.type === 'span')
      : undefined;
    const labelTexts = [];
    collectText(label === undefined ? null : label.children, labelTexts);
    return labelTexts.join('');
  });
// @AI-Begin Ev7mR 20261126 Claude Code
check('八个 section 各自渲染出 sectionTitle',
  sectionTitles.length === EXPECTED_SECTIONS.length
    && EXPECTED_SECTIONS.every((label) => sectionTitles.includes(label)),
  JSON.stringify(sectionTitles));
check('图谱 section 位于符号搜索与详情之间',
  sectionTitles.indexOf('符号搜索') >= 0
    && sectionTitles.indexOf('代码图谱') === sectionTitles.indexOf('符号搜索') + 1
    && sectionTitles.indexOf('详情') === sectionTitles.indexOf('代码图谱') + 1,
  JSON.stringify(sectionTitles));
// @AI-End Ev7mR 20261126 Claude Code

check('渲染树包含首屏加载态文案', pageText.includes('加载中…') && pageText.includes('刷新中…'));
check('渲染树包含页脚回环提示', pageText.includes('面板路由仅接受本机回环访问。'));
check('渲染文本里没有漏翻的字典键',
  !/(?:^|\n)(?:page|section|action|label|field|status|state|toggle|hint|footer|meta|notice|warn|tab|error|value|maint|confirm|agent|placeholder)\./.test(pageText));

// 让 /settings 的微任务链推进一拍，观察 refreshAll 里真正的三路并发请求。
await new Promise((resolve) => {
  setImmediate(resolve);
});

const fetchUrls = harness.state.fetchCalls.map((call) => call.url);
check('首屏发起了 /settings 请求',
  fetchUrls.some((url) => url === '/api/dsh-codegraph/settings'), JSON.stringify(fetchUrls));
check('首屏发起了 /health 轮询请求',
  fetchUrls.some((url) => url === '/api/dsh-codegraph/health'), JSON.stringify(fetchUrls));
check('首屏发起了 /version 版本查询',
  fetchUrls.some((url) => url === '/api/dsh-codegraph/version'), JSON.stringify(fetchUrls));
check('settings 就绪后并发请求 /projects',
  fetchUrls.some((url) => url === '/api/dsh-codegraph/projects'), JSON.stringify(fetchUrls));
check('settings 就绪后并发请求 /status 且带上生效路径',
  fetchUrls.some((url) => url.startsWith('/api/dsh-codegraph/status?path=')), JSON.stringify(fetchUrls));
check('settings 就绪后并发请求 /agents 且带上生效路径',
  fetchUrls.some((url) => url.startsWith('/api/dsh-codegraph/agents?path=')), JSON.stringify(fetchUrls));
check('所有请求都落在 /api/dsh-codegraph 前缀下',
  fetchUrls.length > 0 && fetchUrls.every((url) => url.startsWith('/api/dsh-codegraph')),
  JSON.stringify(fetchUrls));
check('首屏 health 轮询已登记 interval',
  harness.state.intervalCalls.length === 1 && harness.state.intervalCalls[0].ms === 5000,
  JSON.stringify(harness.state.intervalCalls.map((item) => item.ms)));
// @AI-End Mv9xS 20261126 Claude Code

// @AI-Begin Zr8cN 20261126 Claude Code
// 清理函数若在调用期抛错，会直接带堆栈中断脚本。
if (typeof effectCleanups[0] === 'function') effectCleanups[0]();
if (typeof effectCleanups[1] === 'function') effectCleanups[1]();
check('样式清理函数移除了 <style>',
  style !== undefined && style.removed === true && !harness.state.headChildren.includes(style));
// @AI-End Zr8cN 20261126 Claude Code

// @AI-Begin Pd3uE 20261126 Claude Code
if (failures === 0) {
  console.log('\n全部通过：' + String(checks) + ' 项断言。');
  process.exit(0);
}
console.error('\n失败：' + String(failures) + ' / ' + String(checks) + ' 项断言未通过。');
process.exit(1);
// @AI-End Pd3uE 20261126 Claude Code
