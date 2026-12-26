// node --test tests/course.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Load the browser module without changing this project's Node module settings.
const source = readFileSync(new URL('../web/course.js', import.meta.url));
const {
  addVersion,
  buildPrompt,
  changeNext,
  demonstration,
  examples,
  guidedPlan,
  lines,
  pass,
  planPrompt,
  progress,
  project,
  readHtml,
  readPlan,
  restore,
  revision,
  walkthrough,
} = await import(`data:text/javascript;base64,${source.toString('base64')}`);

const page = (body) => `<!doctype html><html><body>${body}</body></html>`;
const first = page('<input type="number"><button>记一笔</button>');
const changed = page('<input type="number"><button>记一笔</button><button>撤销</button>');
const other = page('<button onclick="this.textContent=Date.now()">记录阅读时间</button>');
const modification = '增加撤销最后一笔的功能，保留累计金额。';
const extraCheck = '记一笔 5 元，撤销后合计恢复原值';

function guided(replay = false) {
  const p = project(examples[0].idea);
  p.command = demonstration(p);
  addVersion(p, first, replay ? '示范' : '手动导入', replay);
  return p;
}
function accept(p) {
  pass(p, '  实测符合所有预期  ', p.versions[p.current].checks.length, true, '');
}
function independent(html, idea = examples[1].idea) {
  const p = project(idea, true);
  p.command = '添加按钮，点按时记录阅读时间。';
  p.checks = '点按后显示时间\n再点一次更新时间';
  addVersion(p, html, '手动导入');
  return p;
}

test('引导课提供样例，独立开发从空白方案开始', () => {
  const p = project(examples[0].idea);
  const blank = project(p.idea, true);
  assert.equal(p.mode, 1);
  assert.equal(p.first, examples[0].first);
  assert.equal(blank.mode, 3);
  assert.equal(blank.stage, 'plan');
  assert.notEqual(blank.id, p.id);
  for (const field of ['first', 'answer', 'steps', 'checks', 'command']) assert.equal(blank[field], '');
  assert.deepEqual(lines(' 第一项\r\n\n 第二项  '), ['第一项', '第二项']);
});

test('分步引导只使用学员给出的界面、规则、保存和测试决定', () => {
  const draft = {
    scope: '帮我练习面试',
    action: '输入一道问题\n按开始',
    rule: '超过一分钟就提醒',
    storage: '关闭页面后不保存之前的问题',
    result: '在问题上方显示时间',
    normal: '开始五秒后显示 5 秒',
    edge: '到一分钟时出现提醒',
  };
  const plan = guidedPlan(draft);
  assert.equal(plan.answer, draft.rule);
  assert.deepEqual(lines(plan.steps), ['输入一道问题 按开始', draft.storage, draft.result]);
  assert.deepEqual(lines(plan.checks), [draft.normal, draft.edge]);
  for (const { fields } of walkthrough)
    for (const [k] of fields) assert.throws(() => guidedPlan({ ...draft, [k]: '  ' }), /请先回答/);
  assert.throws(() => guidedPlan({ ...draft, edge: draft.normal }), /第二种/);
  const p = Object.assign(project('帮我计时'), plan);
  const command = demonstration(p);
  assert.ok(command.includes(draft.scope) && command.includes(draft.rule));
  assert.ok(command.includes(draft.edge) && !command.includes('商品'));
});

test('需求追问带上用户补充，开发指令包含步骤、验收和学员自己的要求', () => {
  const p = project(examples[0].idea);
  p.priorDecisions = '金额单位是人民币元，最多两位小数。';
  const plan = planPrompt(p);
  assert.match(plan.system, /JSON/);
  assert.ok(plan.prompt.includes(p.idea) && plan.prompt.includes(p.answer));
  assert.ok(plan.prompt.includes(p.priorDecisions));
  p.command = '优先适配手机单手操作。';
  p.share = { secret: 'private-publish-secret' };
  const sample = demonstration(p);
  const { system, prompt } = buildPrompt(p);
  for (const part of [p.idea, p.first, p.priorDecisions, p.answer, p.steps, p.checks]) {
    assert.ok(sample.includes(part));
    assert.ok(prompt.includes(part));
  }
  assert.ok(prompt.includes(p.command));
  assert.match(system, /HTML/);
  assert.match(system, /localStorage/);
  assert.doesNotMatch(prompt, /private-publish-secret|当前源码/);
});

test('课程方案支持代码块，缺字段、坏 JSON 和不可用的步骤均拒绝导入', () => {
  const plan = {
    title: '  阅读   计时  ',
    first: '查看时长',
    question: '暂停后继续吗？',
    steps: ['开始', '暂停'],
    checks: ['开始时计时', '暂停后保持数字'],
  };
  const parsed = readPlan('```json\n' + JSON.stringify(plan) + '\n```');
  assert.equal(parsed.title, '阅读 计时');
  assert.deepEqual(lines(parsed.steps), plan.steps);
  assert.deepEqual(lines(parsed.checks), plan.checks);
  assert.throws(() => readPlan('{未结束'), /方案/);
  for (const bad of [
    { title: ' ' },
    { first: null },
    { question: 1 },
    { steps: ['一步'] },
    { checks: ['核对', ' '] },
    { checks: '列表' },
    { steps: [1, 2] },
  ]) {
    assert.throws(() => readPlan(JSON.stringify({ ...plan, ...bad })), /方案/);
  }
});

test('只提取实际回答中的完整互动网页，按 UTF-8 字节限制大小', () => {
  assert.equal(readHtml(`<think>${other}</think>\n\`\`\`html\n${first}\n\`\`\``), first);
  assert.throws(() => readHtml('<html><body><button>未完成'), /完整/);
  assert.throws(() => readHtml(page('<p>只有说明</p>')), /可操作/);
  assert.throws(() => readHtml(page('<button>' + '测'.repeat(35000) + '</button>')), /100 KiB/);
});

test('导入失败时保留当前工作，不允许用重复代码或空指令创建新版本', () => {
  const p = guided();
  const snapshot = structuredClone(p);
  assert.throws(() => addVersion(p, '<html>半份回答', '模型'), /完整/);
  assert.throws(() => addVersion(p, `\n${first}\n`, '模型'), /相同/);
  assert.deepEqual(p, snapshot);
  for (const field of ['checks', 'command']) {
    const incomplete = { ...p, [field]: ' ' };
    assert.throws(() => addVersion(incomplete, changed, '模型'), /指令|验收/);
  }
  assert.deepEqual(p, snapshot);
});

test('加载完成、无运行报错、逐项核对、记录实测结果后才可以通过', () => {
  const p = guided();
  const v = p.versions[0];
  const all = v.checks.length;
  assert.throws(() => revision(p), /验收/);
  for (const args of [
    ['完成', all, false, ''],
    ['完成', all, true, '脚本出错'],
    ['完成', all - 1, true, ''],
    ['  ', all, true, ''],
  ]) {
    assert.throws(() => pass(p, ...args));
    assert.equal(v.passed, false);
    assert.equal(p.stage, 'test');
    assert.equal(progress([p]), 0);
  }
  accept(p);
  assert.equal(v.observed, '实测符合所有预期');
  assert.equal(p.stage, 'done');
  assert.equal(progress([p]), 1);
  assert.throws(() => accept(p));
});

test('改版保留旧验收要求和当前源码，新增检查项也要实际复测', () => {
  const p = guided();
  accept(p);
  const old = structuredClone(p.versions[0]);
  revision(p);
  assert.equal(p.mode, 2);
  assert.equal(p.stage, 'change');
  assert.equal(p.command, '');
  assert.throws(() => changeNext(p, ' ', extraCheck));
  assert.throws(() => changeNext(p, modification, ' '));
  assert.throws(() => changeNext(p, modification, `${extraCheck}\n${old.checks[0]}`));
  changeNext(p, modification, `${extraCheck}\n${extraCheck}`);
  const { prompt } = buildPrompt(p);
  for (const part of [modification, first, extraCheck, ...old.checks]) assert.ok(prompt.includes(part));
  addVersion(p, changed, '外部 AI');
  const v = p.versions[1];
  assert.equal(v.parent, 0);
  assert.equal(v.base, 0);
  assert.deepEqual(v.checks, [extraCheck, ...old.checks]);
  assert.throws(() => pass(p, '只测了新功能', 1, true, ''));
  assert.equal(progress([p]), 1);
  accept(p);
  assert.deepEqual(p.versions[0], old);
  assert.equal(progress([p]), 2);
});

test('回退恢复原指令与验收状态，从选定版本继续修改，不覆盖历史', () => {
  const p = guided();
  accept(p);
  revision(p);
  changeNext(p, modification, extraCheck);
  addVersion(p, changed, '模型');
  const history = structuredClone(p.versions);
  assert.throws(() => restore(p, -1));
  assert.equal(p.current, 1);
  restore(p, 0);
  assert.equal(p.current, 0);
  assert.equal(p.stage, 'done');
  assert.equal(p.command, history[0].command);
  assert.deepEqual(lines(p.checks), history[0].checks);
  restore(p, 1);
  assert.equal(p.stage, 'test');
  assert.equal(p.mode, 2);
  assert.equal(p.base, 0);
  assert.equal(p.command, modification);
  restore(p, 0);
  revision(p);
  changeNext(p, '增加一键清空', '清空后合计应为零');
  const { prompt } = buildPrompt(p);
  assert.ok(prompt.includes(first));
  assert.ok(!prompt.includes(changed) && !prompt.includes(extraCheck));
  addVersion(p, page('<button>清空</button>'), '模型');
  assert.equal(p.versions[2].parent, 0);
  assert.equal(p.versions[2].base, 0);
  assert.deepEqual(p.versions.slice(0, 2), history);
});

test('示范回放只供练习，自己完成改版并验收后可进入独立开发', () => {
  const p = guided(true);
  accept(p);
  assert.equal(progress([p]), 0);
  revision(p);
  changeNext(p, modification, extraCheck);
  addVersion(p, changed, '模型');
  assert.equal(progress([p]), 0);
  accept(p);
  assert.equal(progress([p]), 2);
});

test('第三课要求另一个项目、不同需求、新源码和已完成的验收', () => {
  const p = guided();
  accept(p);
  revision(p);
  changeNext(p, modification, extraCheck);
  addVersion(p, changed, '模型');
  accept(p);
  for (const duplicate of [independent(first), independent(changed), independent(other, p.idea)]) {
    accept(duplicate);
    assert.equal(progress([p, duplicate]), 2);
  }
  const fresh = independent(other);
  assert.equal(progress([p, fresh]), 2);
  accept(fresh);
  assert.equal(progress([fresh]), 0);
  assert.equal(progress([p, fresh]), 3);
  assert.equal(progress([fresh, p]), 3);
});

test('多个项目完成改版时，复制其中任意项目的旧版或新版都不计入第三课', () => {
  const ledger = guided();
  accept(ledger);
  revision(ledger);
  changeNext(ledger, modification, extraCheck);
  addVersion(ledger, changed, '模型');
  accept(ledger);

  const inventory = project(examples[2].idea);
  inventory.command = demonstration(inventory);
  addVersion(inventory, page('<button>添加商品</button>'), '模型');
  accept(inventory);
  revision(inventory);
  changeNext(inventory, '允许删除商品', '删除后不再显示');
  addVersion(inventory, page('<button>删除商品</button>'), '模型');
  accept(inventory);

  for (const v of [...ledger.versions, ...inventory.versions]) {
    const duplicate = independent(v.html);
    accept(duplicate);
    assert.equal(progress([ledger, inventory, duplicate]), 2);
  }
  const fresh = independent(other);
  accept(fresh);
  assert.equal(progress([ledger, fresh, inventory]), 3);
});

test('教练只能看到当前草稿与检查项，追问不携带作品源码和管理凭据', async () => {
  const { coachPrompt } = await import(`data:text/javascript;base64,${source.toString('base64')}`);
  const p = guided();
  accept(p);
  revision(p);
  p.command = modification;
  p.newCheck = extraCheck;
  p.share = { secret: 'private-publish-secret' };
  p.versions[0].trial = { observation: 'private-trial-note' };
  const { system, prompt } = coachPrompt(p);
  assert.match(system, /不代写/);
  for (const part of [p.idea, p.command, p.newCheck]) assert.ok(prompt.includes(part));
  assert.ok(!prompt.includes(first));
  assert.doesNotMatch(prompt, /private-publish-secret|private-trial-note/);
  assert.doesNotMatch(buildPrompt(p).prompt, /private-publish-secret|private-trial-note/);
});
