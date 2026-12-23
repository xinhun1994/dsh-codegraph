// @AI-Begin Kc3pM 20261126 Claude Code
/**
 * Client 半的自检脚本（spec §4.6 + §5 第 8 条）。
 *
 * 只读 `client.js`，不启动浏览器：
 * 1. 抽出 zh / en 两个字典，断言键集完全一致、无空值、无重复键；
 * 2. 断言 loader id、PANEL_ID、PANEL_ORDER、ROUTES 前缀正确；
 * 3. 断言 `client.js` 里 `${ROUTES}/xxx` 的每个 xxx 都在契约 §3.7 的 21 条路由里，
 *    并反向断言 18 个不同路径全部被声明（`/settings`、`/agents`、`/version` 同时承载 GET 与 POST）；
 * 4. 断言每个代码块的 `@AI-Begin` / `@AI-End` 成对且同 ID；
 * 5. 按 §5 第 8 条自检 CSS：色值白名单、无渐变无阴影、字重只有 400/600、
 *    字号不小于 12px、圆角不超过 8px、过渡只做 opacity/transform、类名统一 `cg-` 前缀。
 *
 * 退出码：全部通过 0，任一失败 1。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const clientPath = join(here, '..', '..', 'client.js');
const source = readFileSync(clientPath, 'utf8');

let failures = 0;
let checks = 0;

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

/**
 * 从 client.js 里抽出一个 `const <name> = { ... };` 字典。
 * 逐行扫描到单独的 `};`，因为条目值里可能出现 `{count}` 这类插值占位，不能数花括号。
 * @param {string} text - 源文件。
 * @param {string} name - 变量名。
 * @returns {{entries: Array<{key: string, value: string}>} | {parseError: string} | null}
 */
function extractDictionary(text, name) {
  const lines = text.split(/\r?\n/);
  const marker = 'const ' + name + ' = {';
  const start = lines.findIndex((line) => line.trim() === marker);
  if (start < 0) return null;
  const entries = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (line === '};') return { entries };
    if (line === '' || line.startsWith('//')) continue;
    const match = /^'([^']+)':\s*'(.*)'(,)?$/.exec(line);
    if (match === null) return { parseError: line };
    entries.push({ key: match[1], value: match[2] });
  }
  return null;
}
// @AI-End Kc3pM 20261126 Claude Code

// @AI-Begin Rt7wQ 20261126 Claude Code
const zhDict = extractDictionary(source, 'zh');
const enDict = extractDictionary(source, 'en');

check('zh 字典可解析', zhDict !== null && zhDict.entries !== undefined && zhDict.entries.length > 0,
  zhDict !== null && zhDict.parseError !== undefined ? '无法解析的行：' + zhDict.parseError : '');
check('en 字典可解析', enDict !== null && enDict.entries !== undefined && enDict.entries.length > 0,
  enDict !== null && enDict.parseError !== undefined ? '无法解析的行：' + enDict.parseError : '');

if (zhDict !== null && zhDict.entries !== undefined && enDict !== null && enDict.entries !== undefined) {
  const zhEntries = zhDict.entries;
  const enEntries = enDict.entries;
  const zhKeys = zhEntries.map((entry) => entry.key);
  const enKeys = enEntries.map((entry) => entry.key);
  const zhSet = new Set(zhKeys);
  const enSet = new Set(enKeys);
  const missingInEn = zhKeys.filter((key) => !enSet.has(key));
  const extraInEn = enKeys.filter((key) => !zhSet.has(key));
  const emptyZh = zhEntries.filter((entry) => entry.value.trim() === '').map((entry) => entry.key);
  const emptyEn = enEntries.filter((entry) => entry.value.trim() === '').map((entry) => entry.key);
  const duplicateZh = zhKeys.filter((key, index) => zhKeys.indexOf(key) !== index);
  const duplicateEn = enKeys.filter((key, index) => enKeys.indexOf(key) !== index);

  check('zh 与 en 键集完全一致', missingInEn.length === 0 && extraInEn.length === 0,
    'en 缺 ' + JSON.stringify(missingInEn) + '，en 多 ' + JSON.stringify(extraInEn));
  check('zh 无空值', emptyZh.length === 0, JSON.stringify(emptyZh));
  check('en 无空值', emptyEn.length === 0, JSON.stringify(emptyEn));
  check('zh 无重复键', duplicateZh.length === 0, JSON.stringify(duplicateZh));
  check('en 无重复键', duplicateEn.length === 0, JSON.stringify(duplicateEn));
  check('字典键数量一致', zhKeys.length === enKeys.length, String(zhKeys.length) + ' vs ' + String(enKeys.length));
}

check("loader id 为 'dsh-codegraph'", /id:\s*'dsh-codegraph'/.test(source));
check("PANEL_ID 为 'codegraph'", /const PANEL_ID = 'codegraph';/.test(source));
check('PANEL_ORDER 为 37', /const PANEL_ORDER = 37;/.test(source));
check("ROUTES 前缀为 '/api/dsh-codegraph'", /const ROUTES = '\/api\/dsh-codegraph';/.test(source));
check("注册了 main 面板与 key", source.includes("name: 'main'") && source.includes('key: PANEL_ID'));
check("注册了 sidebar.panellist 与配对 id/order",
  source.includes("name: 'sidebar.panellist'") && source.includes('id: PANEL_ID') && source.includes('order: PANEL_ORDER'));

/**
 * 契约 §3.7 的 21 条路由（`/settings`、`/agents`、`/version` 同时有 GET 与 POST，所以不同路径是 18 个）。
 * 硬编码在这里，client.js 只要引用别的路径就失败。
 */
const ROUTE_ROWS = [
  { method: 'GET', path: '/health' },
  { method: 'GET', path: '/status' },
  { method: 'GET', path: '/query' },
  { method: 'GET', path: '/callers' },
  { method: 'GET', path: '/callees' },
  { method: 'GET', path: '/impact' },
  { method: 'GET', path: '/node' },
  { method: 'POST', path: '/sync' },
  { method: 'POST', path: '/index' },
  { method: 'POST', path: '/init' },
  { method: 'GET', path: '/projects' },
  { method: 'GET', path: '/agents' },
  // @AI-Begin 78HXg 20261215 Claude Code
  { method: 'POST', path: '/agents' },
  // @AI-End 78HXg 20261215 Claude Code
  { method: 'GET', path: '/settings' },
  { method: 'POST', path: '/settings' },
  { method: 'POST', path: '/reprobe' },
  { method: 'POST', path: '/cancel' },
  { method: 'GET', path: '/version' },
  { method: 'POST', path: '/version' },
  { method: 'GET', path: '/diagnose' },
  // @AI-Begin Aq7gK 20261126 Claude Code
  { method: 'GET', path: '/graph' },
  // @AI-End Aq7gK 20261126 Claude Code
];
const allowedPaths = new Set(ROUTE_ROWS.map((row) => row.path));

// 引用层面：抓 `${ROUTES}` 后面的完整后缀（允许中间有 `/`），
// 这样 `${ROUTES}/status/extra` 这种多段 typo 不会在第一个 `/` 处被截断后蒙混过关。
const routeReferences = [...source.matchAll(/\$\{ROUTES\}(\/[A-Za-z0-9\-/]*)/g)].map((match) => match[1]);
const unknownReferences = routeReferences.filter((path) => !allowedPaths.has(path));
check('存在 ${ROUTES}/xxx 形式的引用', routeReferences.length > 0);
check('每个引用的路由整段都在契约 §3.7 清单里', unknownReferences.length === 0, JSON.stringify(unknownReferences));

// 映射层面：解析 API 对象的 `key: `${ROUTES}/path``，断言 key 与 path 逐字对应，
// 否则 callers/callees 互换这种"路径集合不变、接线却错了"的改动会静默通过。
const apiStart = source.indexOf('const API = {');
const apiEnd = apiStart < 0 ? -1 : source.indexOf('\n    };', apiStart);
const apiBlock = apiStart >= 0 && apiEnd > apiStart ? source.slice(apiStart, apiEnd) : '';
const apiPairs = [...apiBlock.matchAll(/^\s*([A-Za-z0-9_]+):\s*`\$\{ROUTES\}(\/[^`]*)`,?\s*$/gm)]
  .map((match) => ({ key: match[1], path: match[2] }));
const wrongPairs = apiPairs.filter((pair) => pair.path !== '/' + pair.key);
// @AI-Begin Bs9hL 20261126 Claude Code
check('API 声明了 18 条路径', apiPairs.length === 18, String(apiPairs.length));
// @AI-End Bs9hL 20261126 Claude Code
check('API 键与路由逐字对应', apiPairs.length > 0 && wrongPairs.length === 0, JSON.stringify(wrongPairs));
check('API 声明数与 ${ROUTES} 引用数一致', apiPairs.length === routeReferences.length,
  String(apiPairs.length) + ' vs ' + String(routeReferences.length));

const declaredPaths = new Set(apiPairs.map((pair) => pair.path));
const missingRoutes = [...allowedPaths].filter((path) => !declaredPaths.has(path));
// @AI-Begin Ct3jM 20261126 Claude Code
check('契约 §3.7 的 18 个不同路径全部已声明', missingRoutes.length === 0, JSON.stringify(missingRoutes));
// @AI-Begin yubhB 20261215 Claude Code
check('路由清单确为 21 行 / 18 个路径', ROUTE_ROWS.length === 21 && allowedPaths.size === 18,
  String(ROUTE_ROWS.length) + ' 行 / ' + String(allowedPaths.size) + ' 路径');
// @AI-End yubhB 20261215 Claude Code
// @AI-End Ct3jM 20261126 Claude Code
// @AI-End Rt7wQ 20261126 Claude Code

// @AI-Begin Bz5nL 20261126 Claude Code
// @AI-Begin UNLYG 20261215 Claude Code
const beginMarker = /@AI-Begin ([A-Za-z0-9]{5}) \d{8} Claude Code/g;
const endMarker = /@AI-End ([A-Za-z0-9]{5}) \d{8} Claude Code/g;
// @AI-End UNLYG 20261215 Claude Code
const begins = [...source.matchAll(beginMarker)].map((match) => match[1]);
const ends = [...source.matchAll(endMarker)].map((match) => match[1]);
const beginCount = (source.match(/@AI-Begin/g) ?? []).length;
const endCount = (source.match(/@AI-End/g) ?? []).length;
/** 用栈检查 Begin/End 的嵌套关系：End 必须闭合最近一个尚未闭合的 Begin，交错标记会失败。 */
const markerStack = [];
const nestingErrors = [];
for (const line of source.split(/\r?\n/)) {
  // @AI-Begin PronB 20261215 Claude Code
  const begin = /@AI-Begin ([A-Za-z0-9]{5}) \d{8} Claude Code/.exec(line);
  const end = /@AI-End ([A-Za-z0-9]{5}) \d{8} Claude Code/.exec(line);
  // @AI-End PronB 20261215 Claude Code
  if (begin !== null && end !== null) {
    nestingErrors.push('同一行同时出现 Begin 与 End');
  } else if (begin !== null) {
    markerStack.push(begin[1]);
  } else if (end !== null) {
    const top = markerStack.pop();
    if (top !== end[1]) nestingErrors.push('End ' + end[1] + ' 与最近的 Begin ' + String(top) + ' 不匹配');
  }
}
if (markerStack.length > 0) nestingErrors.push('未闭合：' + JSON.stringify(markerStack));
const uniqueBegins = new Set(begins);

check('AI 标记 Begin 全部符合格式', beginCount === begins.length, String(beginCount) + ' 处 / ' + String(begins.length) + ' 处合规');
check('AI 标记 End 全部符合格式', endCount === ends.length, String(endCount) + ' 处 / ' + String(ends.length) + ' 处合规');
check('AI 标记数量一致', begins.length === ends.length, String(begins.length) + ' vs ' + String(ends.length));
check('AI 标记严格成对嵌套', nestingErrors.length === 0, JSON.stringify(nestingErrors.slice(0, 3)));
check('AI 标记 ID 不重复', uniqueBegins.size === begins.length, String(uniqueBegins.size) + ' 个唯一 ID');

const cssStart = source.indexOf('const CSS_TEXT = [');
const cssEnd = source.indexOf("].join('\\n');", cssStart);
const cssBlock = cssStart >= 0 && cssEnd > cssStart ? source.slice(cssStart, cssEnd) : '';
const cssText = [...cssBlock.matchAll(/'([^']*)'/g)].map((match) => match[1]).join('\n');

check('CSS_TEXT 可抽取', cssStart >= 0 && cssEnd > cssStart && cssText.length > 0);

if (cssText.length > 0) {
  const ALLOWED_COLORS = new Set(['#FFFFFF', '#F7F7F5', '#111111', '#6B6B6B', '#1A6EFF', '#EAEAEA']);
  const hexMatches = [...cssText.matchAll(/#[0-9A-Fa-f]{3,8}\b/g)].map((match) => match[0]);
  const badColors = hexMatches.filter((value) => value.length !== 7 || !ALLOWED_COLORS.has(value.toUpperCase()));
  check('CSS 只用 6 个允许的六位色值', badColors.length === 0, JSON.stringify([...new Set(badColors)]));
  check('CSS 不用函数式颜色', !/(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\s*\(/i.test(cssText));

  // 命名色：只检查声明值（冒号之后），避免把 `white-space` 这类属性名误判成颜色。
  const NAMED_COLORS = new Set((
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood '
    + 'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray '
    + 'darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen '
    + 'darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue '
    + 'firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew '
    + 'hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan '
    + 'lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray '
    + 'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue '
    + 'mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred '
    + 'midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid '
    + 'palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple '
    + 'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue '
    + 'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white '
    + 'whitesmoke yellow yellowgreen'
  ).split(' '));
  const namedColorHits = [];
  for (const declaration of cssText.split(/[;{}]/)) {
    const separator = declaration.indexOf(':');
    if (separator < 0) continue;
    const words = declaration.slice(separator + 1).toLowerCase().match(/[a-z][a-z-]*/g) ?? [];
    if (words.some((word) => NAMED_COLORS.has(word))) namedColorHits.push(declaration.trim());
  }
  check('CSS 不用命名色', namedColorHits.length === 0, JSON.stringify(namedColorHits.slice(0, 5)));

  const accentLines = cssText.split('\n').filter((line) => line.toUpperCase().includes('#1A6EFF'));
  const badAccentLines = accentLines.filter((line) => !line.includes('cg-btn--primary'));
  check('强调色只出现在主行动按钮上', accentLines.length > 0 && badAccentLines.length === 0, JSON.stringify(badAccentLines));

  check('CSS 无渐变', !/gradient/i.test(cssText));
  check('CSS 无投影', !/box-shadow/i.test(cssText));

  const weightValues = [...cssText.matchAll(/font-weight:([^;}]+)/g)].map((match) => match[1].trim());
  const badWeights = weightValues.filter((value) => value !== '400' && value !== '600');
  check('字重只用 400 / 600', weightValues.length > 0 && badWeights.length === 0, JSON.stringify(badWeights));

  const sizeValues = [...cssText.matchAll(/font-size:([^;}]+)/g)].map((match) => match[1].trim());
  const badSizes = sizeValues.filter((value) => {
    const match = /^(\d+(?:\.\d+)?)px$/.exec(value);
    if (match === null) return true;
    const number = Number(match[1]);
    return number < 12 || [13, 15, 16, 28].indexOf(number) < 0;
  });
  check('字号只写 px 且属于 13/15/16/28', sizeValues.length > 0 && badSizes.length === 0, JSON.stringify(badSizes));

  const lineHeights = [...cssText.matchAll(/line-height:([^;}]+)/g)].map((match) => match[1].trim());
  const badLineHeights = lineHeights.filter((value) => value !== '1.6');
  check('行高统一为 1.6', lineHeights.length > 0 && badLineHeights.length === 0, JSON.stringify(badLineHeights));

  const radii = [...cssText.matchAll(/border-radius:([^;}]+)/g)]
    .flatMap((match) => [...match[1].matchAll(/(\d+(?:\.\d+)?)px/g)].map((part) => Number(part[1])));
  const badRadii = radii.filter((value) => value > 8);
  check('圆角都不超过 8px', radii.length > 0 && badRadii.length === 0, JSON.stringify(badRadii));

  const transitions = [...cssText.matchAll(/transition:([^;}]+)/g)].map((match) => match[1].trim());
  const badTransitions = transitions.filter((value) => value.split(',').some((part) => {
    const property = part.trim().split(/\s+/)[0];
    return property !== 'opacity' && property !== 'transform';
  }));
  check('过渡只做 opacity / transform', transitions.length > 0 && badTransitions.length === 0, JSON.stringify(badTransitions));

  const classNames = [...cssText.matchAll(/\.([A-Za-z][A-Za-z0-9_-]*)/g)].map((match) => match[1]);
  const badClasses = classNames.filter((name) => !name.startsWith('cg-'));
  check('类名统一 cg- 前缀', classNames.length > 0 && badClasses.length === 0, JSON.stringify([...new Set(badClasses)]));
}
// @AI-End Bz5nL 20261126 Claude Code

// @AI-Begin Yh2sD 20261126 Claude Code
if (failures === 0) {
  console.log('\n全部通过：' + String(checks) + ' 项断言。');
  process.exit(0);
}
console.error('\n失败：' + String(failures) + ' / ' + String(checks) + ' 项断言未通过。');
process.exit(1);
// @AI-End Yh2sD 20261126 Claude Code
