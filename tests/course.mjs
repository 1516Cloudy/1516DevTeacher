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
  checkCommand,
  checkIssue,
  checkGuideStep,
  checkPlan,
  coachPrompt,
  comparison,
  demonstration,
  examples,
  guideFeedback,
  guidedPlan,
  ideaKey,
  independentProject,
  lessonName,
  lines,
  pass,
  planPrompt,
  practiceLine,
  practiceNext,
  practiceQuestion,
  practiceReport,
  practiceResults,
  progress,
  project,
  readHtml,
  readPlan,
  recordQuestion,
  reflect,
  repairNext,
  restore,
  retryProject,
  revision,
  sourceKey,
  suggestRetry,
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
  pass(p, '  实测符合所有预期  ', p.versions[p.current].checks.length, true, '', true);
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

test('方案至少有两步和两项不同检查，空格与末尾标点不算差异，指出空泛检查所在行', () => {
  const plan = { steps: '点加一\n点清零', checks: '加一后显示 1\n清零后显示 0' };
  assert.doesNotThrow(() => checkPlan(plan));
  for (const steps of ['点加一', '点加一\n？', '点加一\n点 加 一。'])
    assert.throws(() => checkPlan({ ...plan, steps }), /步骤/);
  for (const checks of ['加一后显示 1', '加一后显示 1\n加一后显示1！'])
    assert.throws(() => checkPlan({ ...plan, checks }), /验收/);
  assert.throws(() => checkPlan({ ...plan, checks: '试试。\n清零后显示 0' }), /第 1 项/);
  assert.throws(() => checkPlan({ ...plan, checks: '加一后显示 1\n\n看是否正常' }), /第 2 项/);
});

test('发送前复查改版和独立开发指令，允许简短具体的要求与修复反馈', () => {
  for (const command of ['请帮我做一个吧。', '写一下', '给我生成出来！', '照着做', '请按要求开发'])
    assert.throws(() => checkCommand({ mode: 3, command }), /操作/);
  for (const command of ['请改好一点', '优化一下。'])
    assert.throws(() => checkCommand({ mode: 2, command }), /改动|操作/);
  assert.doesNotThrow(() => checkCommand({ mode: 3, command: '做一个计数器，点一次加一' }));
  assert.doesNotThrow(() => checkCommand({ mode: 2, command: '加撤销' }));
  assert.doesNotThrow(() => checkCommand({ mode: 2, command: '改一下', fix: '负数仍能保存' }));
  for (const text of ['有问题', '修一下！', '请帮我修复', '出错了'])
    assert.throws(() => checkIssue(text), /复现步骤/);
  assert.doesNotThrow(() => checkIssue('输入负数点击保存，应该提示有问题，实际记录成功。'));
});

test('从一次失败提炼新检查，后续改版保留例子，去掉原故障和运行提示', () => {
  const p = guided();
  const before = structuredClone(p);
  const old = p.versions[0].checks;
  const issue = '记 0.10 和 0.20 元应增加 0.30 元，实际增加 0.00 元。';
  const check = '记 0.10 和 0.20 元，合计增加 0.30 元';
  for (const [feedback, item] of [
    ['', check], ['有问题', check], [issue, '验证'], [issue, '失败'],
    [issue, `${check}\n再试一次`], [issue, issue], [issue, old[0].replaceAll(' ', '') + '！'],
  ]) {
    assert.throws(() => repairNext(p, feedback, item));
    assert.deepEqual(p, before);
  }
  repairNext(p, issue, check, '运行提示原文');
  assert.equal(p.stage, 'prompt');
  assert.deepEqual(old, before.versions[0].checks);
  assert.deepEqual(lines(p.checks), [check, ...old]);
  const prompt = buildPrompt(p).prompt;
  assert.ok(prompt.includes(issue) && prompt.includes('运行提示原文'));
  assert.ok(prompt.endsWith([check, ...old].join('\n')));
  const draft = structuredClone(p);
  assert.throws(() => addVersion(p, first, '模型'));
  assert.deepEqual(p, draft);
  addVersion(p, page('<button>小数加法</button>'), '模型');
  const fixed = p.versions[1];
  assert.deepEqual(fixed.repair, { issue, check });
  assert.equal(comparison(p).after, check);
  assert.equal(comparison(p).keep, undefined);
  assert.equal(p.repairDraft, undefined);
  assert.throws(() => pass(p, '确认整数和负数', old.length, true, ''), /逐项/);
  assert.equal(fixed.passed, false);
  pass(p, '两笔小数合计 0.30 元，整数、负数和刷新也符合预期', old.length + 1, true, '');
  assert.throws(() => repairNext(p, issue, check));
  revision(p);
  changeNext(p, modification, extraCheck);
  const next = buildPrompt(p).prompt;
  assert.ok(next.endsWith([extraCheck, check, ...old].join('\n')));
  for (const raw of [issue, '运行提示原文']) assert.ok(!next.includes(raw));
  for (const raw of [issue, check, '运行提示原文']) assert.ok(!practiceReport([p]).includes(raw));
  addVersion(p, changed, '模型');
  assert.equal(p.versions[2].repair, undefined);
  pass(p, '能撤销，小数合计正确', old.length + 2, true, '');
});

test('返回修复表单保留草稿，旧指令仅供对照，下一版只用本次确认的要求', () => {
  const p = guided();
  const original = p.versions[0];
  const firstIssue = '输入零后多了一条记录。';
  const check = '记 0 元时提示必须大于零';
  const error = '测试运行提示';
  repairNext(p, firstIssue, check, error);
  const extra = '另查上次手写的这句话。';
  p.command = p.command.replace(error, extra);
  const manual = p.command;
  restore(p, p.current);
  assert.equal(p.stage, 'test');
  assert.equal(p.command, original.command);
  assert.deepEqual(original.repairInput, {
    feedback: firstIssue, retest: check, error: '', previousCommand: manual,
  });
  const update = '已拒绝零元，但点保存后合计变成了零。';
  for (let n = 0; n < 2; n++) {
    repairNext(p, update, check);
    assert.equal(original.repairInput, undefined);
    assert.equal(p.alternateCommand, manual);
    const { prompt } = buildPrompt(p);
    assert.ok(prompt.includes(update) && prompt.includes(check));
    for (const text of [firstIssue, extra, error]) {
      assert.ok(!prompt.includes(text));
      assert.ok(!practiceReport([p]).includes(text));
    }
    if (!n) restore(p, p.current);
  }
  addVersion(p, changed, '模型');
  assert.equal(p.alternateCommand, undefined);
  assert.equal(p.versions[1].repairInput, undefined);
  assert.deepEqual(p.versions[1].repair, { issue: update, check });
  repairNext(p, '刷新后发现记录丢失。', '刷新后明细还在', error);
  p.command += extra;
  restore(p, 0);
  assert.equal(original.repairInput, undefined);
  restore(p, 1);
  const fixed = p.versions[1];
  assert.equal(fixed.repairInput.retest, '刷新后明细还在');
  assert.equal(fixed.repairInput.error, error);
  assert.ok(fixed.repairInput.previousCommand.endsWith(extra));
  pass(p, '核对两笔，合计正确', fixed.checks.length, true, '');
  assert.equal(fixed.repairInput, undefined);
});

test('已有检查时须单独确认重试，恢复旧版或再次修复不串用问题和草稿', () => {
  const p = guided();
  const issue = '输入负数仍保存成功。';
  const next = '刷新后账目消失。';
  const old = [...p.versions[0].checks];
  repairNext(p, issue, ' ');
  addVersion(p, page('<button>拒绝负数</button>'), '模型');
  const fixed = p.versions[1];
  assert.deepEqual(fixed.checks, old);
  assert.throws(() => pass(p, '整数合计正确', old.length, true, ''), /上次出错/);
  assert.equal(fixed.passed, false);
  repairNext(p, next);
  addVersion(p, page('<button>保存正数</button>'), '模型');
  assert.deepEqual(p.versions[2].repair, { issue: next, check: '' });
  assert.equal(comparison(p).from, 1);
  assert.equal(comparison(p).after, next);
  restore(p, 0);
  repairNext(p, '输 0 后多了一条记录。', '记 0 元时提示必须大于零');
  restore(p, 1);
  assert.equal(p.fix, '');
  assert.equal(p.repairDraft, undefined);
  assert.equal(p.command, fixed.command);
  assert.deepEqual(lines(p.checks), old);
  assert.equal(fixed.repair.issue, issue);
  assert.equal(fixed.issue, next);
  pass(p, '负数已被拒绝，刷新后记录在', old.length, true, '', true);
});

test('对照试用沿用实际起点，区分新增、修改和保留的检查', () => {
  const p = guided();
  assert.equal(comparison(p), null);
  accept(p);
  const [original, keep] = p.versions[0].checks;
  revision(p);
  changeNext(p, modification, extraCheck);
  addVersion(p, changed, '模型');
  assert.deepEqual(comparison(p), { from: 0, before: undefined, after: extraCheck, keep: original });
  restore(p, 0);
  revision(p);
  const replacement = '合计 10 元时记负 2 元，退款后合计 8 元';
  p.checkDraft = { 0: replacement };
  changeNext(p, '允许用负数退款', '');
  addVersion(p, page('<button>记退款</button>'), '模型');
  assert.deepEqual(comparison(p), { from: 0, before: original, after: replacement, keep });
  for (const parent of [undefined, null, -1, '0', 0.5, 2, 3]) {
    p.versions[2].parent = parent;
    assert.equal(comparison(p), null);
  }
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
  p.command = '上次返回前的过时指令';
  const review = coachPrompt(p);
  for (const key of ['scope', 'rule', 'normal', 'edge'])
    assert.ok(review.prompt.includes(draft[key]));
  assert.ok(review.prompt.includes(`学员的规则：${draft.rule}\n学员最后一次测试：${draft.edge}`));
  assert.doesNotMatch(review.prompt, /过时指令/);
  assert.match(review.system, /不代写/);
  p.checks = '\n ';
  assert.match(coachPrompt(p).prompt, /未填写/);
});

test('跟练把保存决定变成可修改的刷新检查，最后仍用边界例子追问，改版沿用已确认的检查', () => {
  const draft = {
    scope: '帮自己记支出',
    action: '填金额，点记一笔',
    result: '显示记录和合计',
    rule: '负数不计入',
    storage: '下次打开保留记录和合计',
    normal: '记 8 元和 2 元，合计增加 10 元',
    edge: '输入负数，合计不变',
  };
  const plan = guidedPlan(draft);
  const [normal, refresh, edge] = lines(plan.checks);
  assert.equal(normal, draft.normal);
  assert.match(refresh, /刷新预览.*下次打开保留记录和合计/);
  assert.equal(edge, draft.edge);
  const p = Object.assign(project('记支出'), plan);
  const review = coachPrompt(p).prompt;
  assert.ok(review.includes(`之前的测试：${normal}\n${refresh}`));
  assert.ok(review.includes(`学员最后一次测试：${edge}`));
  const specific = '刷新预览，刚才两笔还在，合计还是 10 元';
  p.checks = p.checks.replace(refresh, specific);
  p.command = demonstration(p);
  assert.ok(buildPrompt(p).prompt.includes(specific));
  assert.ok(!buildPrompt(p).prompt.includes(refresh));
  addVersion(p, first, '手动导入');
  accept(p);
  revision(p);
  assert.deepEqual(lines(p.checks), [normal, specific, edge]);

  for (const storage of ['金额和用途', '不保留草稿，只保存支出', '不存姓名，只记金额', '刷新后不清空', '记录\n合计']) {
    const checks = lines(guidedPlan({ ...draft, storage }).checks);
    assert.equal(checks.length, 3);
    assert.ok(checks[1].includes(storage.replace('\n', ' ')));
    assert.equal(checks[2], edge);
  }
  for (const storage of ['无需保存', '关闭后不保留', '不存', '临时计算', '刷新后清空']) {
    assert.deepEqual(lines(guidedPlan({ ...draft, storage }).checks), [normal, edge]);
  }
});

test('输入时只追问当前步骤的明确问题，点击下一步时才要求答全', () => {
  for (const [index, { fields }] of walkthrough.entries()) {
    assert.equal(guideFeedback(index, {}), '');
    assert.throws(() => checkGuideStep(index, {}), { message: `请先回答「${fields[0][1]}」` });
  }
  const partial = { scope: '计数', action: '点加一', result: ' ', rule: '少了' };
  assert.equal(guideFeedback(0, partial), '');
  assert.throws(() => checkGuideStep(0, partial), /请先回答.*显示什么/);
  assert.equal(guideFeedback(3, { normal: '点一下显示 1' }), '');
  assert.equal(checkGuideStep(2, { storage: '不存', rule: '少了' }), undefined);
});

test('即时反馈、下一步和整理方案使用相同追问，改正后保留简短的决定', () => {
  const draft = {
    scope: '提醒补货',
    action: '填件数',
    result: '显示提醒',
    rule: '少于5件提醒',
    storage: '不存',
    normal: '填4件提醒',
    edge: '填5件不提醒',
  };
  for (const [index, change, message] of [
    [0, { result: ' 填 件数。' }, /操作和结果/],
    [0, { action: '操作一下' }, /哪个按钮/],
    [0, { result: '有变化' }, /看到的具体结果/],
    [1, { rule: '少了。' }, /界限/],
    [1, { rule: '快卖完了' }, /界限/],
    [1, { rule: '看情况' }, /触发条件/],
    [2, { storage: '保存' }, /哪些内容/],
    [3, { edge: '填 4 件提醒！' }, /第二种情况/],
    [3, { normal: '试试' }, /正常使用/],
    [3, { edge: '看是否正常' }, /输错/],
  ]) {
    const answer = { ...draft, ...change };
    const feedback = guideFeedback(index, answer);
    assert.match(feedback, message);
    assert.throws(() => checkGuideStep(index, answer), { message: feedback });
    assert.throws(() => guidedPlan(answer), { message: feedback });
    assert.equal(guideFeedback(index, draft), '');
    assert.equal(checkGuideStep(index, draft), undefined);
  }
  for (const rule of ['禁负数', '去重', '不为空', '少了5件就提示', '<5']) {
    const answer = { ...draft, rule };
    assert.equal(guideFeedback(1, answer), '');
    assert.equal(guidedPlan(answer).answer, rule);
  }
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
  assert.match(system, /若要求输入整数.*Number\.isSafeInteger.*不能用 parseInt/);
  assert.doesNotMatch(prompt, /private-publish-secret|当前源码|旧记录可能/);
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

test('验收空话需要补充实测，明确失败引向修复，具体观察不按关键词误判', () => {
  const p = guided();
  const all = p.versions[0].checks.length;
  const before = structuredClone(p);
  for (const actual of ['没问题。', '都正常', '试试', '通过', 'OK', '测试通过'])
    assert.throws(() => pass(p, actual, all, true, ''), /实际操作.*结果/);
  for (const actual of ['失败了！', '有问题', '未通过', '报错了', '不符合预期'])
    for (const checked of [0, all])
      assert.throws(() => pass(p, actual, checked, true, ''), /发现问题，去修复/);
  assert.deepEqual(p, before);
  const observation = '输入负数时显示保存失败，合计仍是 10 元';
  pass(p, observation, all, true, '');
  assert.equal(p.versions[0].observed, observation);
  assert.equal(p.stage, 'done');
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
  assert.match(prompt, /旧记录可能缺少新字段.*首次打开/);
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

test('方案起步方式分别记录，计划与指令阶段的追问累计到同一版', () => {
  assert.deepEqual(project(examples[0].idea).practice, { start: 'example', questions: 0 });
  assert.deepEqual(project('给花浇水').practice, { start: 'blank', questions: 0 });
  for (const [start, label] of [['walk', '分步回答'], ['model', 'AI 拆解']])
    assert.ok(practiceLine({ practice: { start, questions: 0 } }).includes(label));
  const p = project(examples[1].idea, true);
  assert.deepEqual(p.practice, { start: 'new', questions: 0 });
  recordQuestion(p, '是否需要暂停？', '手动导入');
  p.stage = 'prompt';
  p.command = '点击记录阅读时间';
  p.checks = '点击后显示时间\n再次点击后更新时间';
  recordQuestion(p, '重复点击怎么办？', '教练');
  assert.deepEqual(p.hints.map((h) => [h.stage, h.mode, h.version]), [
    ['plan', 3, -1],
    ['prompt', 3, -1],
  ]);
  const draft = p.practice;
  assert.throws(() => addVersion(p, '不完整', '模型'), /完整/);
  assert.equal(p.practice.questions, 2);
  addVersion(p, other, '手动导入');
  assert.equal(p.practice, undefined);
  assert.notEqual(p.versions[0].practice, draft);
  assert.match(practiceLine(p.versions[0]), /空白新项目 · 教练追问 2 次/);
  assert.equal(suggestRetry(p.versions[0]), true);
  assert.match(practiceNext(p, p.versions[0]), /只看题目/);
});

test('同一次改版的修复沿用提示，取消、恢复和下一次重练都不改写旧记录', () => {
  const p = guided(true);
  accept(p);
  revision(p);
  assert.deepEqual(p.practice, { start: 'change', questions: 0 });
  recordQuestion(p, '撤销后怎样算合计？', '教练');
  p.practice.example = true;
  changeNext(p, modification, extraCheck);
  addVersion(p, changed, '模型');
  const v = p.versions[1];
  assert.match(practiceLine(v), /空白改版 · 教练追问 1 次 · 看过示例提示/);
  p.stage = 'prompt';
  p.fix = v.issue = '撤销后合计没有变化';
  p.command = '修复撤销时的合计';
  addVersion(p, page('<button>撤销并重新合计</button>'), '模型');
  const fixed = p.versions[2];
  assert.deepEqual(fixed.practice, v.practice);
  assert.notEqual(fixed.practice, v.practice);
  accept(p);
  assert.match(practiceNext(p, fixed), /自己写指令和检查/);
  const history = structuredClone(p.versions);
  revision(p, true);
  assert.deepEqual(p.practice, { start: 'retry', questions: 0 });
  recordQuestion(p, '清空前要确认吗？', '教练');
  restore(p, p.current);
  assert.equal(p.practice, undefined);
  assert.deepEqual(p.versions, history);
  revision(p);
  p.practice.example = true;
  restore(p, 0);
  assert.equal(p.practice, undefined);
  restore(p, 2);
  revision(p, true);
  changeNext(p, '加清空', '清空后合计为零');
  addVersion(p, page('<button>全部清空</button>'), '模型');
  const retry = p.versions[3];
  assert.match(practiceLine(retry), /收起提示再改 · 教练追问 0 次$/);
  assert.equal(suggestRetry(retry), false);
  assert.deepEqual(p.versions.slice(0, 3), history);
  assert.match(practiceReport([p]), /收到教练追问 2 次/);
});

test('旧项目与异常记录保持未知，摘要和模型输入不泄露提示内容或来源', () => {
  const p = project(examples[0].idea);
  delete p.practice;
  recordQuestion(p, 'private-question', 'private-provider');
  p.command = demonstration(p);
  addVersion(p, first, '手动导入');
  const v = p.versions[0];
  assert.equal(v.practice, undefined);
  assert.match(practiceLine(v), /未记录/);
  assert.equal(suggestRetry(v), false);
  for (const practice of [
    { start: 'private-label', questions: 1 },
    { start: 'constructor', questions: 0 },
    ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '1', 'private-count', null].map((questions) => ({
      start: 'example', questions,
    })),
  ]) {
    v.practice = practice;
    assert.match(practiceLine(v), /未记录/);
    assert.equal(suggestRetry(v), false);
    assert.doesNotMatch(practiceReport([p]), /private-|constructor/);
  }
  for (const compose of [planPrompt, buildPrompt, coachPrompt])
    assert.doesNotMatch(compose(p).prompt, /private-/);
});

test('第一课允许跟着提示做完，只有明确代做才建议再拆一次需求', () => {
  const p = guided();
  accept(p);
  const v = p.versions[0];
  v.practice.questions = 1;
  assert.equal(suggestRetry(v), false);
  assert.match(practiceNext(p, v), /加一项小功能/);
  reflect(p, supportLevels[1], '试了边界值');
  assert.equal(suggestRetry(v), false);
  reflect(p, supportLevels[2], '需要自己定规则');
  assert.equal(suggestRetry(v), true);
  assert.equal(suggestRetry({ ...v, replay: true }), false);
});

test('第一课重做只保留题目，预制示范和改版不能这样重做', () => {
  const p = guided();
  assert.throws(() => retryProject(p), /验收/);
  accept(p);
  const fresh = retryProject(p);
  assert.notEqual(fresh.id, p.id);
  assert.equal(fresh.idea, examples[0].idea);
  assert.equal(fresh.mode, 1);
  assert.equal(fresh.stage, 'plan');
  assert.ok(!fresh.repeat);
  assert.deepEqual(fresh.practice, { start: 'blank', questions: 0 });
  for (const field of ['first', 'answer', 'steps', 'checks', 'command']) assert.equal(fresh[field], '');
  assert.deepEqual(fresh.versions, []);
  const sample = guided(true);
  accept(sample);
  assert.throws(() => retryProject(sample));
  revision(p);
  changeNext(p, modification, extraCheck);
  addVersion(p, changed, '手动导入');
  accept(p);
  assert.throws(() => retryProject(p));
});

test('第三课重做从原题空白起步，不顶替已验收的新题或改版', () => {
  const p = guided(true);
  accept(p);
  revision(p);
  changeNext(p, modification, extraCheck);
  addVersion(p, changed, '手动导入');
  accept(p);
  const fresh = independent(other);
  accept(fresh);
  fresh.share = { secret: 'private-token' };
  fresh.hints = [{ text: 'private-question' }];
  reflect(fresh, supportLevels[2], 'private-review');
  const original = structuredClone(fresh);
  const repeat = retryProject(fresh);
  assert.deepEqual(fresh, original);
  assert.notEqual(repeat.id, fresh.id);
  assert.equal(repeat.repeat, true);
  assert.equal(lessonName(repeat), '原题重练');
  const blank = project(fresh.idea, true);
  assert.deepEqual(repeat, {
    ...blank, id: repeat.id, repeat: true, practice: { start: 'repeat', questions: 0 },
  });
  repeat.command = '开始后显示秒数';
  repeat.checks = '点开始后计时\n暂停后秒数不变';
  addVersion(repeat, page('<button>开始计时</button>'), '模型');
  accept(repeat);
  repeat.versions[0].accepted = fresh.versions[0].accepted + 1;
  revision(repeat);
  assert.equal(lessonName(repeat), '原题重练改版');
  changeNext(repeat, '加清零', '点清零后显示零秒');
  addVersion(repeat, page('<button>清零</button>'), '模型');
  accept(repeat);
  assert.equal(progress([p, repeat]), 2);
  const projects = [repeat, fresh, p];
  const results = practiceResults(projects);
  assert.deepEqual(results, [undefined, p.versions[1], fresh.versions[0]]);
  assert.equal(progress(projects, results), 3);
  assert.match(practiceReport(projects), /项目 1 · 原题重练 · 收到教练追问 0 次/);
});

test('按验收时间选取最近的练习，旧记录回退到创建时间，恢复旧版不改变结果', () => {
  const p = guided();
  accept(p);
  const old = guided();
  accept(old);
  delete old.versions[0].accepted;
  old.versions[0].at = 20;
  p.versions[0].at = 10;
  p.versions[0].accepted = 30;
  assert.equal(practiceResults([old, p])[0], p.versions[0]);
  old.versions[0].at = 40;
  assert.equal(practiceResults([p, old])[0], old.versions[0]);
  revision(p);
  changeNext(p, modification, extraCheck);
  addVersion(p, changed, '模型');
  accept(p);
  restore(p, 0);
  assert.equal(practiceResults([p])[1], p.versions[1]);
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

test('新题忽略全角、空白、大小写与句末标点，保留数字和运算符的差别', () => {
  assert.equal(ideaKey('算 ＢＭＩ ！。\n'), ideaKey('算bmi?'));
  assert.notEqual(ideaKey('按 1.5 倍计费'), ideaKey('按 15 倍计费'));
  assert.notEqual(ideaKey('练习 1+2'), ideaKey('练习 1-2'));
  assert.notEqual(ideaKey('x<5'), ideaKey('x>5'));
});

test('仅改样式仍是原作品，脚本、正文和历史版本保持原样', () => {
  const script = '<script>const label = "a b";</script>';
  const red = page(
    '<style media="all">button {color: red}</style><button>记一笔</button>' + script,
  );
  const blue = red.replace('red', 'blue');
  assert.equal(sourceKey(red), sourceKey(blue));
  assert.notEqual(sourceKey(red), sourceKey(blue.replace('a b', 'ab')));
  assert.notEqual(sourceKey(red), sourceKey(blue.replace('记一笔', '退一笔')));
  const p = guided();
  p.versions[0].html = red;
  accept(p);
  revision(p);
  changeNext(p, '把按钮改成蓝色', '打开后看到蓝色按钮');
  addVersion(p, blue, '模型');
  accept(p);
  const copy = independent(red.replace('red', 'green'));
  const same = independent(other, p.idea.slice(0, -1) + ' ！');
  for (const item of [copy, same]) accept(item);
  const saved = structuredClone([p, copy, same]);
  assert.equal(progress([p, copy, same]), 2);
  assert.deepEqual([p, copy, same], saved);
  const fresh = independent(other);
  accept(fresh);
  const later = guided();
  later.idea = fresh.idea;
  later.versions[0].html = other;
  later.versions[0].at = fresh.versions[0].at + 10;
  assert.equal(progress([later, fresh, p]), 3);
});

test('修复示范仍属于示范练习，自己写改动后单独记为改版', () => {
  const p = guided(true);
  p.fix = '按钮文字看不清，应该加深。';
  addVersion(p, first.replace('<button>', '<button style="color:black">'), '模型');
  accept(p);
  assert.deepEqual(practiceResults([p]), [undefined]);
  assert.match(practiceReport([p]), /示范修复 · 模型返回 · 自测通过/);
  revision(p);
  changeNext(p, modification, extraCheck);
  addVersion(p, changed, '模型');
  accept(p);
  assert.deepEqual(practiceResults([p]), [undefined, p.versions[2], undefined]);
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

test('开发求助和试用结果分开记录，先建议自己重练，不替学员判断是否依赖他人', () => {
  const p = independent(other);
  accept(p);
  const v = p.versions[0];
  v.trial = { outcome: trialOutcomes[2], observation: 'private-observation' };
  assert.equal(suggestRetry(v), false);
  assert.match(practiceNext(p, v), /再让别人试/);
  reflect(p, supportLevels[1], 'private-review');
  assert.equal(suggestRetry(v), true);
  assert.match(practiceNext(p, v), /回想当时的提示/);
  v.trial.outcome = trialOutcomes[0];
  reflect(p, supportLevels[2], 'private-review');
  assert.equal(suggestRetry(v), true);
  assert.match(practiceNext(p, v), /自己重做/);
  assert.match(practiceReport([p]), /开发过程自评 · 有人替我完成了部分步骤\n  他人试用 · 独立完成/);
  reflect(p, supportLevels[0], 'private-review');
  assert.equal(suggestRetry(v), false);
  v.practice.questions = 1;
  assert.equal(suggestRetry(v), true);
  assert.match(practiceNext(p, v), /只看题目/);
  assert.match(practiceReport([p]), /开发过程自评 · 自己完成/);
  assert.equal(suggestRetry({ practice: { start: 'change', questions: 0, example: true } }), true);
  assert.equal(suggestRetry({ ...v, replay: true }), false);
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
