// 単体の doGet だけで権限表をまとめて読む。時計とシートは合成データ。
import assert from 'node:assert/strict';
import { setUpEnv, MEMBER, OWNER, OUTSIDER } from './gas-mock.mjs';

const env = setUpEnv();
let now = Date.parse('2026-12-13T12:59:50+09:00');
env.ctx.Date = class extends Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
};
env.run(`appInsertRows_('ROLES', [
  { role_id:'RL-A', email:member, role:'ADMIN', scope_type:'ALL', is_active:true },
  { role_id:'RL-B', email:member, role:'PLANNER', scope_type:'CLIENT', client_id:'C1', is_active:true }
])`, { member: MEMBER });
env.as(MEMBER);
env.boot(); // 初期設定に伴う既存の移行を先に実行し、以後の版更新と切り分ける。
env.run('appBumpGen_()');
const sh = env.data().getSheetByName('ROLES');
const last = sh.getLastRow, width = sh.getLastColumn();
const count = { last:0, ranges:0, values:0, batch:0, single:0 };
let mode = 'normal';
sh.getLastRow = () => { count.last++; return last(); };
sh.getDataRange = () => {
  count.ranges++;
  if (mode === 'unavailable') throw new Error('synthetic range failure');
  const range = sh.getRange(1, 1, last(), mode === 'extra' ? width + 1 : width);
  const get = range.getValues;
  range.getValues = () => { count.values++; return get(); };
  return range;
};
const cache = env.ctx.CacheService.getScriptCache;
let roleKey;
env.ctx.CacheService.getScriptCache = () => {
  const c = cache(), put = c.put;
  c.putAll = (entries, ttl) => {
    if (Object.hasOwn(entries, roleKey)) {
      count.batch++;
      if (mode === 'quota') throw new Error('synthetic cache failure');
    }
    Object.entries(entries).forEach(([k,v]) => put(k,v,ttl));
  };
  c.put = (k,v,ttl) => {
    if (k === roleKey || k === roleKey + '_0') count.single++;
    put(k,v,ttl);
  };
  return c;
};
const template = env.ctx.HtmlService.createTemplateFromFile;
env.ctx.HtmlService.createTemplateFromFile = name => {
  const t = template(name), evaluate = t.evaluate;
  t.evaluate = () => {
    const out = evaluate();
    out.getContent = () => out.html;
    out.setContent = html => { out.html = html; return out; };
    return out;
  };
  return t;
};
function open(profile = true) {
  roleKey = env.run("appReadCacheKey_('ROLES\\u0001' + Math.floor(Date.now()/600000))");
  const html = env.ctx.doGet({parameter: profile ? {startupTiming:'1'} : {}}).getContent();
  const boot = JSON.parse(/var B = (.*);\n/.exec(html)[1]);
  const attrs = html.match(/<html\b[^>]*>/)[0];
  assert.equal(env.run("'openingRoles' in APP_STORE_CACHE_"), false);
  if (!profile || !boot.allowed) assert.doesNotMatch(attrs, /data-startup/);
  return { boot, attrs };
}

const cold = open();
assert.equal(cold.boot.user.isAdmin, true);
assert.deepEqual(count, {last:0,ranges:1,values:1,batch:1,single:0});
for (const part of ['user','roles','rolecache','roleopen','rolelookup','rolerange','rolevalues','rolewrite']) {
  assert.match(cold.attrs, new RegExp('data-startup-' + part + '-ms="[0-9]+"'));
}
const warm = open();
assert.deepEqual(warm.boot.user, cold.boot.user);
assert.doesNotMatch(warm.attrs, /data-startup-role(open|lookup|range|values|write)-ms/);
assert.equal(count.ranges, 1);

// 手修正の次の10分境界で付与を外す。データ更新は同じ時間帯でもすぐに反映する。
const active = sh.rows[0].indexOf('is_active');
sh.rows[1][active] = 'FALSE';
now += 5000;
assert.equal(open(false).boot.user.isAdmin, true);
now += 6000;
const changed = open(false).boot.user;
assert.equal(changed.isAdmin, false);
assert(changed.roles.some(r=>r.role==='PLANNER' && r.clientId==='C1' && r.scopeType==='CLIENT'));
assert.deepEqual(count, {last:0,ranges:2,values:2,batch:2,single:0});
sh.rows[2][active] = 'FALSE';
env.run('appBumpGen_()');
assert(!open().boot.user.roles.some(r=>r.role==='PLANNER'));
assert.equal(count.ranges,3);
const openCounts = {...count};

// 途中の断片が欠けても前回の付与は返さない。
delete env.cache[roleKey + '_0'];
sh.rows[1][active] = 'TRUE';
assert.equal(open().boot.user.isAdmin, true);
assert.equal(count.ranges,4);
for (mode of ['extra','unavailable']) {
  env.run('appBumpGen_()');
  const before = {...count};
  const fallback = open();
  assert.equal(fallback.boot.user.isAdmin,true);
  assert.match(fallback.attrs,/data-startup-rolefallback-ms="[0-9]+"/);
  assert.equal(count.last,before.last+1);
  assert.equal(count.values,before.values);
}
mode = 'quota';
env.run('appBumpGen_()');
assert.equal(open().boot.user.isAdmin,true);
assert.equal(count.single,2);
const saved = {...count};
assert.equal(open().boot.user.isAdmin,true);
assert.deepEqual(count,saved);

mode = 'normal';
// 台帳そのものが読めない時は、以前の管理者権限を再利用しない。
const originalRange = sh.getRange;
sh.getRange = () => { throw new Error('synthetic denied'); };
env.run('appBumpGen_()');
assert.equal(open().boot.user.isAdmin, false);
assert.equal(count.batch, saved.batch);
sh.getRange = originalRange;
sh.rows[0][2] = 'invalid';
env.run('appBumpGen_()');
assert.equal(open().boot.user.isAdmin, false);
assert.equal(count.batch,saved.batch,'壊れた見出しで権限表を保管しない');
env.as(OWNER);
assert.equal(open().boot.user.isAdmin,true);
env.as(OUTSIDER);
const denied = open();
assert.equal(denied.boot.allowed,false);
assert.deepEqual(denied.boot.user.roles,[]);
assert.equal(denied.boot.home,undefined);
console.log('open roles: initial, warm, boundary, generation', JSON.stringify(openCounts),'fallback and permissions ok');
