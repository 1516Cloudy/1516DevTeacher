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
  coachPrompt,
  demonstration,
  examples,
  guidedPlan,
  independentProject,
  lessonName,
  lines,
  pass,
  planPrompt,
  practiceNext,
  practiceQuestion,
  practiceReport,
  progress,
  project,
  readHtml,
  readPlan,
  reflect,
  restore,
  revision,
  supportLevels,
  trialOutcomes,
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

test('改版会追问空泛草稿，也接受简短具体的操作和预期', () => {
  const p = guided();
  accept(p);
  revision(p);
  for (const text of ['帮我改好一点', '请优化一下。', '改进', '？']) {
    assert.throws(() => changeNext(p, text, extraCheck), /操作|变化/);
  }
  for (const example of ['试一下', '测试。', '没问题', '看看', '正常']) {
    assert.throws(() => changeNext(p, modification, example), /操作/);
  }
  assert.equal(p.stage, 'change');
  changeNext(p, '加撤销', '撤销后少一笔');
  assert.equal(lines(p.checks)[0], '撤销后少一笔');
});

test('旧检查不能改成空行、重复项或没有预期的占位文字', () => {
  const p = guided();
  accept(p);
  revision(p);
  const before = structuredClone(p.versions);
  const checks = before[0].checks;
  for (const draft of [
    { 0: '' },
    { 1: '试一下' },
    { 2: '第一项\n第二项' },
    { 0: checks[0] + '。' },
    { 0: checks[1] },
    { 0: extraCheck },
    { 1: '退一元', 2: '退一元' },
  ]) {
    p.checkDraft = draft;
    assert.throws(() => changeNext(p, modification, extraCheck));
    assert.equal(p.stage, 'change');
    assert.deepEqual(lines(p.checks), checks);
    assert.deepEqual(p.versions, before);
  }
  p.checkDraft = { 1: '输入负数后提示确认退款', 2: '刷新仍显示退款记录' };
  changeNext(p, '允许退款并提供撤销', extraCheck);
  assert.deepEqual(lines(p.checks), [extraCheck, checks[0], ...Object.values(p.checkDraft)]);
});

test('改规则、修复、继续改版和回退分别使用当时的检查，不复活过时的描述', () => {
  const p = project(examples[2].idea);
  const [before, keep] = lines(p.checks);
  const after = '输入 4 件和 5 件时都需要补货';
  p.command = demonstration(p);
  addVersion(p, page('<button>存数量</button>'), '模型');
  accept(p);
  const original = structuredClone(p.versions[0]);
  revision(p);
  p.checkDraft = { 0: after };
  p.checks += '\n已撤销的检查';
  const hint = coachPrompt(p).prompt;
  assert.ok(hint.includes(before) && hint.includes(after) && hint.includes(keep));
  assert.doesNotMatch(hint, /已撤销|存数量/);
  changeNext(p, '正好 5 件也要提醒', '');
  const saved = JSON.parse(JSON.stringify(p));
  const prompt = buildPrompt(saved).prompt;
  assert.ok(prompt.includes(before) && prompt.endsWith(after + '\n' + keep));
  assert.ok(!prompt.includes(p.answer));
  addVersion(saved, page('<button>显示数量</button>'), '模型');
  assert.deepEqual(saved.versions[1].changes, [{ index: 0, before, after }]);
  assert.deepEqual(saved.versions[1].checks, [after, keep]);
  assert.equal(saved.checkDraft, undefined);
  saved.fix = '修改后未更新提醒';
  saved.command = saved.fix;
  saved.stage = 'prompt';
  const repair = buildPrompt(saved).prompt;
  assert.ok(repair.includes(after) && !repair.includes(before));
  addVersion(saved, page('<button>修改后刷新</button>'), '模型');
  assert.equal(saved.versions[2].changes, undefined);
  accept(saved);
  revision(saved);
  changeNext(saved, '加删除', '删除后商品消失');
  const next = buildPrompt(saved).prompt;
  assert.ok(next.includes(after) && !next.includes(before));
  restore(saved, 0);
  assert.equal(saved.newCheck, undefined);
  assert.deepEqual(saved.versions[0], original);
  assert.deepEqual(lines(saved.checks), [before, keep]);
  assert.ok(!practiceReport([saved]).includes(after));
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

test('教练只能看到当前草稿与检查项，追问不携带作品源码和管理凭据', () => {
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

test('复盘由学员自行选择，每次练习给出相应的回顾问题和下一步', () => {
  const p = guided();
  const v = p.versions[0];
  assert.throws(() => reflect(p, supportLevels[0], '提前想好规则'), /验收/);
  accept(p);
  for (const bad of ['', '未知', undefined])
    assert.throws(() => reflect(p, bad, '先验证规则'), /帮助/);
  assert.throws(() => reflect(p, supportLevels[0], '   '), /做法/);
  assert.equal(v.reflection, undefined);
  assert.match(practiceQuestion(v), /规则/);
  reflect(p, supportLevels[0], '  先验证规则  ');
  assert.equal(v.reflection.takeaway, '先验证规则');
  assert.match(practiceNext(p, v), /保留项/);
  reflect(p, supportLevels[1], '有人提醒我考虑负数');
  assert.match(practiceNext(p, v), /提示/);
  reflect(p, supportLevels[2], '请人帮我设计了测试');
  assert.match(practiceNext(p, v), /自己重做/);
  revision(p);
  assert.throws(() => reflect(p, supportLevels[0], '不能覆盖旧版复盘'), /验收/);
  assert.equal(v.reflection.support, supportLevels[2]);
  changeNext(p, modification, extraCheck);
  addVersion(p, changed, '外部 AI · 手动导入');
  accept(p);
  assert.match(practiceQuestion(p.versions[1]), /保留/);
  assert.match(practiceNext(p, p.versions[1]), /换个题目/);
});

test('已有的独立项目连续改版仍属第三课，切换版本会切换试用和复盘', () => {
  const p = independent(other);
  accept(p);
  const original = p.versions[0];
  assert.match(practiceQuestion(original), /新题目/);
  original.trial = { outcome: trialOutcomes[1], observation: 'private-trial-note' };
  reflect(p, supportLevels[0], 'private-review');
  assert.match(practiceNext(p, original), /再让别人试/);
  for (const step of ['暂停', '继续']) {
    revision(p);
    assert.equal(lessonName(p), '独立项目改版');
    changeNext(p, `保留计时，增加${step}`, `点击${step}能生效`);
    const hint = coachPrompt(p).prompt;
    assert.match(hint, /独立项目改版/);
    assert.doesNotMatch(hint + buildPrompt(p).prompt, /private-/);
    addVersion(p, page(`<button>${step}</button>`), '平台模型');
    accept(p);
    const current = p.versions[p.current];
    assert.equal(current.reflection, undefined);
    assert.equal(current.trial, undefined);
    assert.match(practiceNext(p, current), /别人/);
  }
  p.versions[2].trial = { outcome: trialOutcomes[0], observation: 'private-new-trial' };
  reflect(p, supportLevels[1], 'private-new-review');
  const saved = JSON.parse(JSON.stringify(p));
  assert.deepEqual(saved.versions.map((v) => v.mode), [3, 2, 2]);
  for (const i of [2, 0, 1, 2]) {
    restore(saved, i);
    assert.equal(independentProject(saved), true);
    assert.equal(lessonName(saved), i ? '独立项目改版' : '独立做新项目');
    assert.deepEqual(saved.versions[i], p.versions[i]);
    assert.match(practiceReport([saved]), new RegExp(`第 ${i + 1} 版（当前）`));
  }
  assert.equal(progress([saved]), 0);
});

test('练习摘要仅输出固定分类和计数，区分示范、手动导入和模型返回', () => {
  const sample = guided(true);
  accept(sample);
  reflect(sample, supportLevels[0], 'private-sample');
  assert.match(practiceQuestion(sample.versions[0]), /示范/);
  assert.match(practiceNext(sample, sample.versions[0]), /验收/);
  const p = independent(other);
  p.share = { secret: 'private-share' };
  p.hints = [{ text: 'private-question', source: 'private-provider' }];
  const v = p.versions[0];
  v.source = 'private-model-name';
  accept(p);
  v.reflection = { support: 'private-bad-value', takeaway: 'private-takeaway' };
  v.trial = { outcome: 'private-bad-outcome', observation: 'private-observation' };
  const text = practiceReport([sample, guided(), p, project('private-idea')]);
  assert.match(text, /预制示范 · 自测通过[\s\S]+示范验收自评 · 自己完成/);
  assert.match(text, /手动导入 · 待验收/);
  assert.match(text, /收到教练追问 1 次/);
  assert.match(text, /模型返回 · 自测通过/);
  assert.match(text, /开发过程自评 · 未记录\n  他人试用 · 未记录/);
  assert.match(text, /尚无可试用的版本/);
  assert.doesNotMatch(text, /private-|<button|阅读|实测符合|记一笔 5 元/i);
  delete v.source;
  assert.match(practiceReport([p]), /来源未记录/);
});
