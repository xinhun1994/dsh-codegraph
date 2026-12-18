// @AI-Begin Ta1t1 20261217 Claude Code
/**
 * 面板路由来源白名单（trustedAddresses）回归测试。
 *
 * 全部用假请求 / 假响应与内存状态，不启动子进程、不读写 ~/.dsh。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveConfig } from '../lib/config.js';
import { createRoutes, isTrustedRequest, ROUTES_PREFIX } from '../lib/routes.js';
// @AI-End Ta1t1 20261217 Claude Code

// @AI-Begin Ta1t2 20261217 Claude Code
/** 造一个只带 method / url / headers / socket 的假请求。 */
function makeReq(remoteAddress, headers = {}, extra = {}) {
  return {
    method: 'GET',
    url: ROUTES_PREFIX + '/health',
    headers: { host: '127.0.0.1:3080', ...headers },
    socket: { remoteAddress },
    ...extra,
  };
}

/** 造记录状态码与响应体的假响应。 */
function makeRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers ?? {};
    },
    end(chunk) {
      if (chunk !== undefined) this.body += String(chunk);
    },
  };
  return res;
}

/** 用给定配置构造最小 Host 状态并挂出路由表。 */
function mountRoutes(config) {
  const state = {
    version: '0.1.0-test',
    startedAt: Date.now(),
    closed: false,
    config: resolveConfig(config),
    mounts: { roots: () => [] },
    cli: { available: false, version: '', error: '', layout: '', probedAt: 0 },
    logger: {},
  };
  const routes = new Map(createRoutes(state).map((route) => [route.path, route.handler]));
  return routes.get(ROUTES_PREFIX + '/health');
}
// @AI-End Ta1t2 20261217 Claude Code

// @AI-Begin Ta1t3 20261217 Claude Code
test('resolveConfig({}) 默认 trustedAddresses 为 []', () => {
  assert.deepEqual(resolveConfig({}).trustedAddresses, []);
  assert.deepEqual(resolveConfig({ trustedAddresses: ['100.73.254.60'] }).trustedAddresses, ['100.73.254.60']);
});

test('默认只认本机回环：非回环来源 403', async () => {
  assert.equal(isTrustedRequest(makeReq('127.0.0.1')), true);
  assert.equal(isTrustedRequest(makeReq('::1')), true);
  assert.equal(isTrustedRequest(makeReq('::ffff:127.0.0.1')), true);
  assert.equal(isTrustedRequest(makeReq('100.73.254.60')), false);
  assert.equal(isTrustedRequest(makeReq(null)), false);

  const handler = mountRoutes({});
  const res = makeRes();
  await handler(makeReq('100.73.254.60'), res);
  assert.equal(res.statusCode, 403);
  const body = JSON.parse(res.body);
  assert.match(body.error, /仅允许本机回环访问（127\.0\.0\.1 \/ localhost）/);
  assert.match(body.error, /本次请求来源：100\.73\.254\.60/);
  assert.match(body.error, /trustedAddresses/);
});
// @AI-End Ta1t3 20261217 Claude Code

// @AI-Begin Ta1t4 20261217 Claude Code
test('精确 IP 与 IPv4 CIDR 放行，IPv4-mapped 来源同样命中', () => {
  // 精确 IP
  assert.equal(isTrustedRequest(makeReq('100.73.254.60'), ['100.73.254.60']), true);
  // CIDR
  assert.equal(isTrustedRequest(makeReq('100.73.254.60'), ['100.64.0.0/10']), true);
  assert.equal(isTrustedRequest(makeReq('192.168.31.5'), ['192.168.31.0/24']), true);
  assert.equal(isTrustedRequest(makeReq('192.168.32.1'), ['192.168.31.0/24']), false);
  // IPv4-mapped 来源
  assert.equal(isTrustedRequest(makeReq('::ffff:100.73.254.60'), ['100.73.254.60']), true);
  assert.equal(isTrustedRequest(makeReq('::ffff:100.73.254.60'), ['100.64.0.0/10']), true);
  // 规则里的 IPv4-mapped 写法也可归一化
  assert.equal(isTrustedRequest(makeReq('100.73.254.60'), ['::ffff:100.73.254.60']), true);
  // 精确 IPv6（大小写不敏感）
  assert.equal(isTrustedRequest(makeReq('fd7a:115c:a1e0::1'), ['FD7A:115C:A1E0::1']), true);
});

test('非法 / 不命中来源 403，非法规则忽略', () => {
  assert.equal(isTrustedRequest(makeReq('192.168.32.1'), ['192.168.31.0/24']), false);
  assert.equal(isTrustedRequest(makeReq('100.73.254.60'), ['', 'not-an-ip', '100.64.0.0/33', 42]), false);
  assert.equal(isTrustedRequest(makeReq('::ffff:100.73.254.60'), ['100.64.0.0/10']), true);
  assert.equal(isTrustedRequest(makeReq('100.73.254.60'), ['100.73.254.61']), false);
});
// @AI-End Ta1t4 20261217 Claude Code

// @AI-Begin Ta1t5 20261217 Claude Code
test('sec-fetch-site: cross-site 一律拒绝，即使来源已放行', () => {
  assert.equal(
    isTrustedRequest(makeReq('100.73.254.60', { 'sec-fetch-site': 'cross-site' }), ['100.64.0.0/10']),
    false,
  );
  assert.equal(
    isTrustedRequest(makeReq('127.0.0.1', { 'sec-fetch-site': 'cross-site' })),
    false,
  );
  assert.equal(
    isTrustedRequest(makeReq('100.73.254.60', { 'sec-fetch-site': 'same-origin' }), ['100.64.0.0/10']),
    true,
  );
});

test('Host / Origin 同源校验：非回环 Host 仅在来源命中 trustedAddresses 时放行', () => {
  const nonLoopbackHost = { host: '100.73.254.60:3080' };
  // 来源命中白名单 + 非回环 Host → 放行
  assert.equal(
    isTrustedRequest(makeReq('100.73.254.60', nonLoopbackHost), ['100.73.254.60']),
    true,
  );
  // 来源未命中白名单 + 非回环 Host → 拒绝
  assert.equal(isTrustedRequest(makeReq('100.73.254.60', nonLoopbackHost), []), false);
  // 来源命中白名单但 Host 仍是回环 → 放行
  assert.equal(
    isTrustedRequest(makeReq('100.73.254.60', { host: 'localhost:3080' }), ['100.64.0.0/10']),
    true,
  );
  // 回环来源 + 非回环 Host → 拒绝
  assert.equal(isTrustedRequest(makeReq('127.0.0.1', nonLoopbackHost), ['100.64.0.0/10']), false);
  // Origin 必须与 Host 一致
  assert.equal(
    isTrustedRequest(
      makeReq('100.73.254.60', { ...nonLoopbackHost, origin: 'http://100.73.254.60:3080' }),
      ['100.73.254.60'],
    ),
    true,
  );
  assert.equal(
    isTrustedRequest(
      makeReq('100.73.254.60', { ...nonLoopbackHost, origin: 'http://evil.example' }),
      ['100.73.254.60'],
    ),
    false,
  );
});
// @AI-End Ta1t5 20261217 Claude Code

// @AI-Begin Ta1t6 20261217 Claude Code
test('路由守卫使用 config.trustedAddresses 放行 / 拒绝', async () => {
  const handler = mountRoutes({ trustedAddresses: ['100.64.0.0/10', 'fd7a:115c:a1e0::1'] });

  // 回环来源与回环 Host → 200
  const loopback = makeRes();
  await handler(makeReq('127.0.0.1'), loopback);
  assert.equal(loopback.statusCode, 200);
  assert.equal(JSON.parse(loopback.body).ok, true);

  // 非回环来源 + 非回环 Host，命中 CIDR → 200
  const trusted = makeRes();
  await handler(makeReq('100.73.254.60', { host: '100.73.254.60:3080' }), trusted);
  assert.equal(trusted.statusCode, 200);

  // IPv4-mapped 来源命中白名单 → 200
  const mapped = makeRes();
  await handler(makeReq('::ffff:100.73.254.60', { host: '100.73.254.60:3080' }), mapped);
  assert.equal(mapped.statusCode, 200);

  // 不命中白名单 → 403
  const denied = makeRes();
  await handler(makeReq('192.168.32.1', { host: '192.168.32.1:3080' }), denied);
  assert.equal(denied.statusCode, 403);
  assert.match(JSON.parse(denied.body).error, /本次请求来源：192\.168\.32\.1/);

  // cross-site → 403
  const crossSite = makeRes();
  await handler(
    makeReq('100.73.254.60', { host: '100.73.254.60:3080', 'sec-fetch-site': 'cross-site' }),
    crossSite,
  );
  assert.equal(crossSite.statusCode, 403);
});
// @AI-End Ta1t6 20261217 Claude Code
