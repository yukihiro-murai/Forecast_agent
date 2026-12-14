// 初回の読取だけを合成シートで比較。Googleへの通信、認証、実データへの書込みは行わない。
import assert from 'node:assert/strict';
import { setUpEnv, MEMBER, OTHER, OUTSIDER } from './gas-mock.mjs';

function fixture(useBatch) {
  const env = setUpEnv();
  let clock = Date.parse('2027-03-31T23:49:58+09:00');
  env.ctx.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  };
  const output = [['FY2026'], ...Array.from({ length: 24 }, () => []), ['年度合計', 900, 1000, 1100]];
  env.seedPlan(env.makeBook('見本', {
    CONFIG: { values: [['項目', '値'], ['メーカー', '見本'], ['FY', 2026], ['担当者', '']] },
    OUTPUT: { values: output }
  }));
  env.run("appInsertRows_('ROLES', grants)", { grants: [
    { role_id: 'RA', email: MEMBER, role: 'ADMIN', scope_type: 'ALL', is_active: true },
    { role_id: 'RP', email: MEMBER, role: 'PLANNER', scope_type: 'CLIENT', client_id: 'C1',
      valid_from: '2027-03-31', valid_to: '2027-03-31', is_active: true }
  ] });
  env.as(MEMBER);
  env.boot();
  env.run('appBumpGen_()');
  const book = env.data(), sheet = book.getSheetByName, openBook = env.ctx.SpreadsheetApp.openById;
  const roles = sheet('ROLES'), active = roles.rows[0].indexOf('is_active');
  const reads = { batches: [], native: [], opens: 0 };
  const requests = [];
  let intercept;
  book.getSheetByName = name => { reads.native.push(name); return sheet(name); };
  env.ctx.SpreadsheetApp.openById = id => { reads.opens++; return openBook(id); };
  if (useBatch) {
    env.ctx.ScriptApp.getOAuthToken = () => 'fixture-only';
    env.ctx.UrlFetchApp = { fetch(url, opts) {
      const u = new URL(url);
      const names = u.searchParams.getAll('ranges').map(s => s.slice(1, -1));
      requests.push({ u, opts });
      reads.batches.push(names);
      const response = { spreadsheetId: book.getId(), valueRanges: names.map(name => {
        const values = sheet(name).rows.map(r => {
          const cells = [...r];
          while (cells.at(-1) === '') cells.pop();
          return cells;
        });
        return { range: name + '!A1:AZ1000', majorDimension: 'ROWS', values };
      }) };
      const status = intercept && intercept(response);
      return { getResponseCode: () => status || 200, getContentText: () => JSON.stringify(response) };
    } };
  }
  // HtmlOutput の書き戻しも模擬し、計測なし・拒否時の HTML に診断が混ざらないことを検査する。
  const create = env.ctx.HtmlService.createTemplateFromFile;
  env.ctx.HtmlService.createTemplateFromFile = name => {
    const template = create(name), evaluate = template.evaluate;
    template.evaluate = () => {
      const out = evaluate();
      out.getContent = () => out.html;
      out.setContent = html => { out.html = html; return out; };
      return out;
    };
    return template;
  };
  function render(startupTiming) {
    reads.batches = []; reads.opens = 0; reads.native = [];
    const html = env.ctx.doGet({ parameter: { startupTiming } }).getContent();
    assert.ok(!html.includes('fixture-only'));
    assert.equal(env.run('!!(APP_STORE_CACHE_.initialHome || APP_STORE_CACHE_.openingRoles)'), false);
    const boot = JSON.parse(/var B = (.*);\n/.exec(html)[1]);
    const attrs = html.match(/<html\b[^>]*>/)[0];
    if (startupTiming !== '1' || !boot.allowed) assert.doesNotMatch(attrs, /data-startup-/);
    return { boot, attrs };
  }
  return { env, open: () => render().boot, render, reads, requests, roles, id: book.getId(), setActive: v => { roles.rows[1][active] = v; },
    tick: ms => { clock += ms; }, respond: f => { intercept = f; } };
}

const direct = fixture(false), batched = fixture(true);
const both = fn => [direct, batched].forEach(fn);
function compare(label) {
  const expected = direct.open(), actual = batched.open();
  assert.deepEqual(actual, expected, label);
  console.log(label, 'native sheets', direct.reads.native.length, '->', batched.reads.native.length,
    'opens', direct.reads.opens, '->', batched.reads.opens, 'GET', batched.reads.batches.length);
  return actual;
}
const cold = compare('initial');
assert.equal(cold.user.isAdmin, true);
assert.equal(cold.home.plans.length, 1);
assert.equal(batched.reads.batches.length, 2);
assert.deepEqual(batched.reads.batches[0], ['ROLES']);
const group = batched.reads.batches[1];
assert.ok(group.includes('PLANS') && group.includes('CLIENTS') && !group.includes('ROLES'));
assert.ok(group.every(n => direct.reads.native.includes(n) && !batched.reads.native.includes(n)));
assert.ok(batched.reads.native.includes('ENG_ROWS'));
compare('warm');
assert.deepEqual(batched.reads, { batches: [], opens: 0, native: [] });
both(f => f.setActive('FALSE'));
assert.equal(compare('same bucket').user.isAdmin, true);
both(f => f.tick(3000));
assert.equal(compare('manual revoke').user.isAdmin, false);
assert.equal(direct.reads.opens, 1);
assert.deepEqual(batched.reads, { batches: [['ROLES']], opens: 0, native: [] });
both(f => { f.setActive('TRUE'); f.env.run('appBumpGen_()'); });
assert.equal(compare('generation').user.isAdmin, true);
both(f => f.tick(600000));
const next = compare('midnight and new fiscal year');
assert.equal(next.home.thisFy, '2027');
assert.ok(!next.user.roles.some(r => r.role === 'PLANNER'));
assert.deepEqual(batched.reads.batches, [['ROLES'], group]);
compare('same day');
assert.equal(batched.reads.batches.length, 0);
both(f => f.env.as(OTHER));
const other = compare('shared portfolio, separate approvals');
assert.equal(other.user.isAdmin, false);
assert.ok(!other.home.system);
assert.deepEqual(batched.reads, { batches: [['PLANS', 'PLAN_VERSIONS']], opens: 0, native: [] });
for (const { u, opts } of batched.requests) {
  assert.equal(u.origin, 'https://sheets.googleapis.com');
  assert.equal(u.pathname, '/v4/spreadsheets/' + batched.id + '/values:batchGet');
  assert.equal(u.searchParams.get('valueRenderOption'), 'UNFORMATTED_VALUE');
  assert.equal(opts.method, 'get');
  assert.equal(opts.followRedirects, false);
  assert.equal(opts.muteHttpExceptions, true);
  assert.ok(opts.timeoutSeconds > 0 && opts.timeoutSeconds <= 4);
  assert.equal(opts.headers.Authorization, 'Bearer fixture-only');
  assert.ok(!opts.payload && !u.href.includes('fixture-only'));
}
both(f => f.env.as(OUTSIDER));
assert.equal(compare('outsider').allowed, false);
assert.equal(batched.reads.batches.length, 0);

// 別のブック・違う表・欠けた応答・値型の違いを、そのまま権限として採用しない。
for (const corrupt of [
  () => 403, () => 429, () => { throw Error('offline'); },
  r => { r.spreadsheetId = 'other'; },
  r => { r.valueRanges[0].range = 'OTHER!A1:N2'; },
  r => { r.valueRanges[0].range = 'ROLES!A1:C2'; },
  r => { r.valueRanges[0].majorDimension = 'COLUMNS'; },
  r => { r.valueRanges[0].values[0][0] = 'bad'; },
  r => { r.valueRanges[0].values[1][6] = 46100; },
  r => { r.valueRanges[0].values[1] = {}; },
  r => { r.valueRanges.pop(); }
]) {
  const bad = fixture(true);
  bad.setActive('FALSE');
  bad.respond(r => {
    r.valueRanges[0].values[1][7] = 'TRUE';
    return corrupt(r);
  });
  bad.env.run('appBumpGen_()');
  const b = bad.open();
  assert.equal(b.user.isAdmin, false);
  assert.ok(b.home);
  assert.ok(bad.reads.native.includes('ROLES'));
  assert.deepEqual(bad.reads.batches[0], ['ROLES']);
}
const bad = fixture(true);
bad.respond(r => {
  if (r.valueRanges.length > 1) {
    r.valueRanges.find(x => x.range.startsWith('PLANS!')).values.length = 1;
    r.valueRanges.pop();
  }
});
bad.env.run('appBumpGen_()');
assert.equal(bad.open().home.plans.length, 1, '一部だけ受け取った一覧は使わない');
assert.ok(group.every(name => bad.reads.native.includes(name)));
bad.respond(null);
bad.setActive('TRUE');
bad.roles.rows[0][2] = 'broken';
bad.env.run('appBumpGen_()');
assert.equal(bad.open().user.isAdmin, false);
const before = bad.requests.length;
bad.env.run('appBumpGen_()');
bad.env.call('apiHome()');
assert.equal(bad.requests.length, before, '通常のAPIから呼ばない');
assert.deepEqual(bad.env.state.scopeRequests, []);

// 通信が停止中の再試行は抑える。新しい権限を取り直す時刻と、更新時の無効化は変えない。
const recovering = fixture(true);
recovering.respond(() => 403);
assert.equal(recovering.open().user.isAdmin, true);
assert.equal(recovering.requests.length, 1);
recovering.respond(null);
recovering.setActive('FALSE');
recovering.tick(600000);
assert.equal(recovering.open().user.isAdmin, false);
assert.equal(recovering.requests.length, 1);
assert.ok(recovering.reads.native.includes('ROLES'));
recovering.setActive('TRUE');
recovering.env.run('appBumpGen_()');
assert.equal(recovering.open().user.isAdmin, true);
assert.equal(recovering.requests.length, 1);
const key = recovering.env.run('APP_STARTUP_NATIVE_KEY');
assert.equal(recovering.env.cache[key], '1');
delete recovering.env.cache[key]; // 印の失効
recovering.tick(1800000);
assert.equal(recovering.open().user.isAdmin, true);
assert.deepEqual(recovering.reads.batches, [['ROLES'], group], '日をまたいで再開したためホームも新たに集計する');
console.log('startup reads: access boundaries, day change, invalid responses and native fallback OK');

// 診断する実行だけに固定分類を返す。HTTP 失敗時に本文がなくても分類できる。
const marker = 'fixture-only"><private>';
const fail = () => { throw Error(marker); };
const faults = [
  ...[400, 401, 403, 404, 408, 429, 503, 302, marker].map(status => [
    status === 503 ? 'http-5xx' : status === 302 || status === marker ? 'http-other' : 'http-' + status,
    f => { f.env.ctx.UrlFetchApp.fetch = () => ({ getResponseCode: () => status, getContentText: fail }); }
  ]),
  ['token-error', f => { f.env.ctx.ScriptApp.getOAuthToken = fail; }],
  ['fetch-error', f => { f.env.ctx.UrlFetchApp.fetch = fail; }],
  ['response-error', f => { f.env.ctx.UrlFetchApp.fetch = () => ({ getResponseCode: () => 200, getContentText: fail }); }],
  ['invalid-json', f => { f.env.ctx.UrlFetchApp.fetch = () => ({ getResponseCode: () => 200, getContentText: () => marker }); }]
];
const malformed = [
  ['payload', r => { r.spreadsheetId = marker; }],
  ['payload', r => { r.valueRanges = []; }],
  ['range', r => { r.valueRanges[0].range = marker; }],
  ['header', r => { r.valueRanges[0].values[0][0] = marker; }],
  ['row', r => { r.valueRanges[0].values[1] = {}; }],
  ['cell-type', r => { r.valueRanges[0].values[1][7] = true; }]
];
const results = attrs => Object.fromEntries([...attrs.matchAll(/data-startup-(\w+)-result="([^"]+)"/g)].map(m => [m[1], m[2]]));
for (const [reason, setup] of [...faults, ...malformed]) {
  const f = fixture(true);
  f.setActive('FALSE');
  const blocks = faults.some(([name]) => name === reason);
  if (blocks) setup(f);
  else f.respond(r => { if (r.valueRanges.length === 1) setup(r); });
  const { boot, attrs } = f.render('1');
  assert.equal(boot.user.isAdmin, false);
  assert.equal(boot.home.plans.length, 1);
  assert.match(attrs, /data-startup-rolebatchmiss-ms="\d+"/);
  assert.doesNotMatch(attrs, /NaN|fixture-only|ROLES|https:|@/);
  assert.deepEqual(f.env.state.scopeRequests, []);
  assert.ok(f.env.logs.every(m => !m.includes('fixture-only')));
  assert.equal(f.env.cache[key], blocks ? '1' : undefined);
  assert.equal(results(attrs).rolebatch, reason);
  assert.equal(results(attrs).homebatch, blocks ? 'backoff' : 'ok');
  assert.deepEqual(results(f.render('1').attrs), {}, '直後の控えに前回の診断を載せない');
}
const diagnostic = fixture(true);
const first = diagnostic.render('1');
assert.deepEqual(first.boot, cold);
assert.deepEqual(results(first.attrs), { rolebatch: 'ok', homebatch: 'ok' });
assert.match(first.attrs, /data-startup-rolebatch-ms="\d+"/);
diagnostic.env.as(OTHER);
diagnostic.respond(() => 429);
const approval = diagnostic.render('1');
assert.deepEqual(results(approval.attrs), { approvalbatch: 'http-429' });
assert.match(approval.attrs, /data-startup-approvalbatchmiss-ms="\d+"/);
diagnostic.tick(600000);
const cooldown = diagnostic.render('1');
assert.equal(results(cooldown.attrs).rolebatch, 'backoff');
assert.doesNotMatch(cooldown.attrs, /rolebatch(miss)?-ms/);
assert.deepEqual(diagnostic.reads.batches, []);
diagnostic.env.as(OUTSIDER);
assert.equal(diagnostic.render('1').boot.allowed, false);
const standard = fixture(true);
standard.respond(() => 403);
assert.equal(standard.open().allowed, true);
standard.tick(600000);
assert.equal(standard.render('yes').boot.allowed, true);
const partial = fixture(true);
partial.respond(r => { if (r.valueRanges.length > 1) r.valueRanges.pop(); });
assert.deepEqual(results(partial.render('1').attrs), { rolebatch: 'ok', homebatch: 'payload' });
assert.equal(results(fixture(false).render('1').attrs).rolebatch, 'unavailable');
const errorInfo = reason => JSON.stringify({ error: { message: marker, details: [
  { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, metadata: { project: marker } }
] } });
const forbidden = [
  [errorInfo('SERVICE_DISABLED'), 'http-403-service-disabled'],
  [errorInfo('ACCESS_TOKEN_SCOPE_INSUFFICIENT'), 'http-403-scope'],
  [errorInfo('IAM_PERMISSION_DENIED'), 'http-403-iam'],
  [errorInfo(marker), 'http-403'],
  [errorInfo('SERVICE_DISABLED').replace('google.rpc.ErrorInfo', 'unknown'), 'http-403'],
  [errorInfo('SERVICE_DISABLED').padEnd(65537), 'http-403'],
  [marker, 'http-403']
];
for (const [text, expected] of forbidden) {
  const f = fixture(true);
  let reads = 0;
  f.env.ctx.UrlFetchApp.fetch = () => ({ getResponseCode: () => 403, getContentText: () => { reads++; return text; } });
  const page = f.render('1');
  assert.equal(results(page.attrs).rolebatch, expected);
  assert.equal(reads, 1);
  assert.ok(f.env.logs.every(m => !m.includes('fixture-only')));
  assert.equal(f.env.cache[key], '1');
  assert.deepEqual(page.boot, cold);
}
const normal = fixture(true);
let errorReads = 0;
normal.env.ctx.UrlFetchApp.fetch = () => ({ getResponseCode: () => 403, getContentText: () => { errorReads++; return marker; } });
assert.deepEqual(normal.open(), cold);
assert.equal(errorReads, 0, '通常起動では 403 の追加診断を行わない');
console.log('startup diagnostics:', forbidden.length, 'structured 403 and unknown reason cases OK');
console.log('startup diagnostics:', faults.length + malformed.length, 'failure cases, privacy, fallback and phase boundaries OK');
