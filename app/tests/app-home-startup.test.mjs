/**
 * ホーム初期表示の学びの要約、一括読み込み、計測の範囲を模擬環境で確かめる。
 */
import assert from 'node:assert/strict';
import { setUpEnv, J, OWNER, MEMBER, OUTSIDER } from './gas-mock.mjs';

const env = setUpEnv();
const boot = () => J(env.boot());
const learnKey = roles => env.run('appReadCacheKey_(appAiLearningCacheKey_({ roles: __roles }))', { __roles: roles });
assert.equal(boot().home.learningSummary, undefined);
env.call('apiAiLearning()');
const full = learnKey([{role: 'ADMIN', scope_type: 'ALL'}]);
const client = id => learnKey([{role:'ADMIN', scope_type:'CLIENT', client_id:id}]);
assert.notEqual(client('A'), client('B'));
assert.notEqual(client('A'), full);
assert.ok(env.cache[full]);
const cacheService = env.ctx.CacheService;
const get = cacheService.getScriptCache;
const reads = [];
let failBatch = false;
cacheService.getScriptCache = () => {
  const obj = get(), all = obj.getAll;
  obj.getAll = keys => {
    reads.push(keys.length);
    if (failBatch && keys.length > 2) throw new Error('getAll failed');
    return all(keys);
  };
  return obj;
};
assert.deepEqual(boot().home.learningSummary, {health: [], pendingCount: 0, proposalCount: 0});
assert.deepEqual(reads, [2, 6], '通常の控えならホーム・学び・管理者の状態を一度に読む');

const flag = {key:'factor_clamp', planId:'P1', fy:2026};
const content = {
  health: [{ ...flag, clientName:'internal' }],
  pending: [{proposals:[{target:'internal'}, {}]}, {proposals:[{}]}],
  history: ['internal']
};
const json = JSON.stringify(content);
env.cache[full] = '2';
env.cache[full + '_0'] = json.slice(0, 15);
env.cache[full + '_1'] = json.slice(15);
const home = boot().home;
assert.deepEqual(home.learningSummary, {health: [flag], pendingCount: 2, proposalCount: 3});
assert.ok(home.system);
assert.equal(env.call('apiHome()').learningSummary, undefined, 'ホームの控えには要約を混ぜない');
env.as(MEMBER);
// 閲覧者のジョブは利用者側だけから取得する。スクリプト側に残る古いジョブは無視する。
const props = env.ctx.PropertiesService;
const getScript = props.getScriptProperties;
let scriptLists = 0;
props.getScriptProperties = () => {
  const obj = getScript(), list = obj.getProperties;
  obj.getProperties = () => { scriptLists++; return list(); };
  return obj;
};
const job = {id:'current', requestedBy: MEMBER, status:'QUEUED', kind:'PLAN.RUN', payload:{planId:'P1'}};
getScript().setProperty('APP_JOB_old', JSON.stringify({...job, id:'stale'}));
props.getUserProperties().setProperty('APP_JOB_current', JSON.stringify(job));
const memberBoot = boot();
assert.equal(memberBoot.activeJob.jobId, 'current');
assert.equal(scriptLists, 0, '閲覧者のジョブ確認でScript Properties全件を取得しない');
getScript().deleteProperty('APP_JOB_old');
props.getUserProperties().deleteProperty('APP_JOB_current');
props.getScriptProperties = getScript;
const member = memberBoot.home;
assert.equal(member.learningSummary, undefined);
assert.equal(member.system, undefined);
env.as(OUTSIDER);
assert.equal(boot().allowed, false);
env.as(OWNER);
failBatch = true;
assert.ok(boot().home.system, '一括取得の失敗時も個別に読み直す');
assert.equal(boot().home.learningSummary, undefined);
failBatch = false;
delete env.cache[full + '_1'];
assert.equal(boot().home.learningSummary, undefined);
env.cache[full] = '1';
for (const s of ['{', 'null', '{}', '{"pending":[{}],"health":[]}',
  JSON.stringify({...content, health:[{...flag, fy:{name:'internal'}}]})]) {
  env.cache[full + '_0'] = s;
  assert.equal(boot().home.learningSummary, undefined);
  const recovered = env.call('apiAiLearning()');
  assert.deepEqual(J(recovered.pending), [], '要約を作れない控えは詳細の取得でも使い回さない');
  assert.deepEqual(J(recovered.health), []);
  assert.ok(boot().home.learningSummary, '正しい控えに戻る');
}
env.cache[full + '_0'] = json;
assert.ok(boot().home.learningSummary);
env.run('appBumpGen_()');
assert.equal(boot().home.learningSummary, undefined, '書き込み後に古い要約は出さない');

// 実際の HtmlOutput にある setContent も模擬。通常の表示と、権限がないときには時間を付けない。
const service = env.ctx.HtmlService;
const template = service.createTemplateFromFile;
service.createTemplateFromFile = name => {
  const t = template(name);
  const evaluate = t.evaluate;
  t.evaluate = () => {
    const out = evaluate();
    out.getContent = () => out.html;
    out.setContent = html => { out.html = html; return out; };
    return out;
  };
  return t;
};
const tag = startupTiming => env.ctx.doGet({parameter:{startupTiming}}).getContent().match(/<html\b[^>]*>/)[0];
// この3回は同じ10分枠。権限表を取り直した場合の属性は app-open-roles.test.mjs で確認。
const instant = Date.now();
env.ctx.Date = class extends Date {
  constructor(...args) { super(...(args.length ? args : [instant])); }
  static now() { return instant; }
};
assert.doesNotMatch(tag(''), /data-startup/);
assert.doesNotMatch(tag('yes'), /data-startup/);
const attrs = [...tag('1').matchAll(/data-startup-(\w+)-ms="\d+"/g)].map(m => m[1]);
assert.deepEqual(attrs.sort(), ['checks','data','html','identity','rolecache','roles','setup','total','user']);
env.as(OUTSIDER);
assert.doesNotMatch(tag('1'), /data-startup/);
// 初回の一覧再構成と、直後の再表示を別々に計数する。実表や共有キャッシュには接続しない。
{
  const first = setUpEnv();
  const output = [['FY2026 売上予測'], ...Array.from({length:24}, () => []), ['年度合計（予測）', 900, 1000, 1100]];
  first.seedPlan(first.makeBook('見本', {
    CONFIG: {values:[['項目','値'],['メーカー','見本'],['FY',2026],['担当者','']]},
    OUTPUT: {values: output}
  }));
  first.boot(); // 合成データの初期設定・移行は測定外。ここから読み取り結果の世代だけを切り替える。
  first.run('appBumpGen_()');
  const names = ['CLIENTS','FORECAST_RUNS','ENG_ROWS','ENG_PROCESS_STATUS','PLANS','PLAN_VERSIONS'];
  const counts = {lastRow:0, dataRange:0, batch:0, individual:0};
  for (const name of names) {
    const sheet = first.data().getSheetByName(name);
    const last = sheet.getLastRow;
    sheet.getLastRow = () => { counts.lastRow++; return last(); };
    // モック内部の getLastRow 呼び出しはアプリからの明示呼出回数に含めない。
    sheet.getDataRange = () => {
      counts.dataRange++;
      return sheet.getRange(1, 1, Math.max(1,last()), Math.max(1,sheet.getLastColumn()));
    };
  }
  const getCache = first.ctx.CacheService.getScriptCache;
  let failBatch = false;
  first.ctx.CacheService.getScriptCache = () => {
    const cache = getCache(), put = cache.put;
    cache.putAll = (values,ttl) => {
      counts.batch++;
      if (failBatch) throw new Error('synthetic cache issue');
      for (const [k,v] of Object.entries(values)) put(k,v,ttl);
    };
    cache.put = (key,v,ttl) => {
      if (key.startsWith('RC_')) counts.individual++;
      put(key,v,ttl);
    };
    return cache;
  };
  const cold=first.boot().home;
  assert.equal(cold.plans.length,1);
  console.log('first-open', JSON.stringify(counts));
  assert.equal(counts.lastRow,0);
  assert.equal(counts.dataRange,names.length);
  assert.equal(counts.batch,3);
  assert.equal(counts.individual,2,'doGet 以外の役割確認は従来の個別処理を維持');
  const snapshot={...counts};
  assert.deepEqual(first.boot().home.plans,cold.plans);
  assert.deepEqual(counts,snapshot,'warm boot needs no extra contacts with these tables');
  assert.ok(!first.run('APP_STORE_CACHE_.initialHome'));
  const chunkKey=first.run("appReadCacheKey_('fixture')");
  first.run("APP_STORE_CACHE_.initialHome=true; try { appCachedRead_('fixture',()=>({s:'あ'.repeat(62000)})); } finally { delete APP_STORE_CACHE_.initialHome; }");
  assert.equal(first.cache[chunkKey],'3');
  assert.equal(first.run("appCachedRead_('fixture',()=>null).s.length"),62000);
  delete first.cache[chunkKey+'_1'];
  assert.equal(first.run("appCachedRead_('fixture',()=>({s:'fresh'})).s"),'fresh');
  // 一時保管の一括失敗と範囲取得エラーでは同じ値を個別経路で取得する。
  first.run('appBumpGen_()');
  first.data().getSheetByName('ENG_ROWS').getDataRange=()=>{throw new Error('unavailable');};
  failBatch=true;
  assert.deepEqual(first.boot().home.plans,cold.plans);
  assert.ok(counts.lastRow>=1 && counts.individual>=snapshot.individual+8);
  const plans=first.data().getSheetByName('PLANS');
  plans.getRange(1,1).setValue('invalid');
  first.run('appBumpGen_()');
  assert.equal(first.boot().home,null,'head mismatch must fail closed');
  assert.ok(!first.run('APP_STORE_CACHE_.initialHome'),'always leave initial read mode');
}
console.log('app-home-startup: all tests passed');
