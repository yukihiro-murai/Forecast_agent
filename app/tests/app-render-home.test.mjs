// Compare the two production UI slots with the existing evaluator, including fallback and user changes.
import assert from 'node:assert/strict';
import { setUpEnv, uiHtml, OTHER } from './gas-mock.mjs';

const env = setUpEnv();
const service = env.ctx.HtmlService;
const original = service.createTemplateFromFile;
let source = uiHtml, evaluations = 0, outputs = 0, failOutput = false;
service.createTemplateFromFile = name => {
  const t = original(name);
  const evaluate = t.evaluate;
  t.evaluate = () => { evaluations++; return evaluate(); };
  t.getRawContent = () => source;
  return t;
};
service.createHtmlOutput = html => {
  outputs++;
  if (failOutput) throw Error('synthetic failure');
  return { getContent: () => html, setTitle() { return this; }, addMetaTag() { return this; }, setFaviconUrl() { return this; } };
};
const template = original('UI');
template.charsJs = 'var a = "$& <?!= bootJson ?>";';
template.bootJson = JSON.stringify({ label: '$& $1 $' + "'" + ' </script>日本語' }).replace(/</g, '\\u003c');
const expected = template.evaluate().getContent();
const render = () => env.ctx.appRenderHomeHtml_(Object.assign(service.createTemplateFromFile('UI'), {
  charsJs: template.charsJs, bootJson: template.bootJson
})).getContent();
assert.equal(render(), expected);
assert.deepEqual([outputs,evaluations], [1,0]);
for (const raw of [uiHtml + '<?', uiHtml.replace('charsJs','other'),uiHtml.replace('<?!= bootJson ?>','')]) {
  source = raw;
  assert.equal(render(), expected);
}
assert.deepEqual([outputs,evaluations],[1,3]);
source = uiHtml;
failOutput = true;
assert.equal(render(),expected);
assert.equal(evaluations,4);
failOutput = false;
const open = () => JSON.parse(env.ctx.doGet().getContent().match(/var B = (.*);/)[1]);
assert.equal(open().user.isOwner,true);
env.as(OTHER);
assert.equal(open().user.isOwner,false);
assert.equal(outputs,4);
assert.equal(evaluations,4);
console.log('home HTML bytes='+Buffer.byteLength(uiHtml)+' evaluations=0 fallback=4 owner switch OK');
