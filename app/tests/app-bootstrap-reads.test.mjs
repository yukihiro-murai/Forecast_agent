// 起動時の状態は同一リクエスト内でだけ再利用し、処理一覧と表示の境界を守る。
import assert from 'node:assert/strict';
import { setUpEnv, J, OWNER, OTHER } from './gas-mock.mjs';

const env = setUpEnv();
env.boot(); // 初回だけの移行を済ませてから状態表示を計測する。
env.props.PRIVATE_FIXTURE = 'server-only-fixture';
env.props.APP_JOB_demo = JSON.stringify({
  id: 'demo', kind: 'FORECAST', requestedBy: OWNER, status: 'QUEUED',
  payload: { planId: 'sample', internal: 'server-only-fixture' }
});
const expected = J(env.run('appHomeSystem_()'));
const singles = [];
let batches = 0;
let offline = false;
const service = env.ctx.PropertiesService;
for (const method of ['getScriptProperties', 'getUserProperties']) {
  const original = service[method];
  service[method] = () => {
    const store = original();
    const one = store.getProperty, all = store.getProperties;
    store.getProperty = key => { singles.push(key); return one(key); };
    store.getProperties = () => {
      batches++;
      if (offline) throw new Error('synthetic read failure');
      return all();
    };
    return store;
  };
}
const shown = env.boot();
assert.deepEqual(shown.home.system, expected);
assert.equal(batches, 2, '処理一覧の一括取得は置き場ごとに1回');
assert.deepEqual(singles.filter(k => /BACKUP|AUTO_RESEARCH|WRITE_JOURNAL|HOUSEKEEPING|BULK_STATE/.test(k)), []);
assert.equal(shown.activeJob.jobId, 'demo');
assert.deepEqual(shown.activeJob.payload, { planId: 'sample' });
assert(!JSON.stringify(shown).includes('server-only-fixture'));

env.props.AUTO_RESEARCH_ENABLED = 'false';
env.props.APP_JOB_demo = JSON.stringify({ id: 'demo', requestedBy: OTHER, status: 'QUEUED' });
const next = env.boot();
assert.equal(next.home.system.autoResearch.enabled, false);
assert.equal(next.activeJob, null);
assert.equal(batches, 4, '再訪時は必ず新しい状態を読む');
offline = true;
env.props.AUTO_RESEARCH_ENABLED = 'true';
const fallback = env.boot();
assert.equal(fallback.activeJob, null);
assert.equal(fallback.home.system.autoResearch.enabled, true, '一括取得に失敗しても状態表示は個別取得で復旧する');
assert(singles.includes('AUTO_RESEARCH_ENABLED'));
console.log('PASS bootstrap reads, display equivalence, job isolation, next request and fallback');
