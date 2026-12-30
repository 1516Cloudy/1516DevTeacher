// node --test tests/workbench.mjs  (set CHROME_BIN if Chrome is elsewhere)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const chrome =
  process.env.CHROME_BIN ||
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find(existsSync);

// Exercise the actual UI and sandbox using a fresh profile. The manual
// imports are local fixtures. No model, shared data or credentials are needed.
async function exercise(playback) {
  const $ = (selector) => document.querySelector(selector);
  const button = (op) => $(`[data-do="${op}"]`);
  const tick = () => new Promise((resolve) => setTimeout(resolve, 15));
  function check(condition, message) {
    if (!condition)
      throw Error(
        [
          message,
          $('#issue')?.textContent,
          $('#runtime')?.textContent,
          $('#toast:not([hidden])')?.textContent,
        ]
          .filter(Boolean)
          .join(' / '),
      );
  }
  async function until(predicate, message) {
    const deadline = performance.now() + 3000;
    while (!predicate()) {
      check(performance.now() < deadline, message);
      await tick();
    }
  }
  async function click(op, index) {
    const el = index === undefined ? button(op) : $(`[data-do="${op}"][data-i="${index}"]`);
    check(el && !el.disabled, `按钮不可用 ${op}`);
    el.click();
    await tick(); // Let the UI finish its asynchronous event handler.
  }
  function fill(id, value) {
    const el = $('#' + id);
    check(el && !el.readOnly, `不能填写 ${id}`);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  async function accept(expected, note) {
    const checks = document.querySelectorAll('.tests input');
    check(checks.length === expected && $('#canvas iframe'), '验收清单或预览缺失');
    for (const item of checks) if (!item.checked) item.click();
    fill('observed', note);
    // The sandbox's ready signal can arrive after its frame appears.
    await until(() => {
      if (button('download')) return true;
      check($('#runtime')?.hidden, '预览出现异常');
      button('pass')?.click();
      return false;
    }, '未能通过验收');
  }
  async function home(completed, next = -1) {
    await click('home');
    const track = [...document.querySelectorAll('.track li')];
    check(
      track.length === 3 &&
        track[0].textContent.includes('示范已验收') &&
        !track[0].textContent.includes('✓'),
      '首页应始终单独标记示范验收',
    );
    check(
      track.every(
        (el, i) =>
          el.classList.contains('passed') === (i > 0 && i <= completed) &&
          el.textContent.includes('自测通过') === el.classList.contains('passed') &&
          el.classList.contains('now') === (i === next),
      ),
      `示范不计通过，应另有 ${completed} 课通过，并按练习情况推荐下一步`,
    );
  }
  async function record({ outcome, observation, support, takeaway }) {
    await click('trial');
    check(!$('#outcome').value && !$('#observation').value, '新版本不应预填试用结果或观察');
    fill('observation', observation);
    await click('saveTrial');
    check($('#issue').textContent && $('#modal').open, '不可默认填报他人已完成');
    fill('outcome', outcome);
    await click('saveTrial');
    check(!$('#modal').open, '试用记录未保存');
    await click('reflect');
    check(!$('#support').value && !$('#takeaway').value, '新版本不应预填开发自评或复盘');
    fill('takeaway', takeaway);
    await click('saveReflection');
    check($('#issue').textContent && $('#modal').open, '必须自行选择实际获得的帮助');
    fill('support', support);
    fill('takeaway', '  ');
    await click('saveReflection');
    check($('#issue').textContent && $('#modal').open, '复盘必须写出自己的做法');
    fill('takeaway', takeaway);
    await click('saveReflection');
    check(!$('#modal').open, '复盘未保存');
  }
  async function checkExport(preview) {
    // Read the exact download payload without writing a file to the user's computer.
    const create = URL.createObjectURL;
    const clickLink = HTMLAnchorElement.prototype.click;
    let payload;
    try {
      URL.createObjectURL = (blob) => {
        payload = blob;
        return create.call(URL, blob);
      };
      HTMLAnchorElement.prototype.click = () => {};
      await click('exportReport');
      check(payload && (await payload.text()) === preview, '下载的练习摘要与预览不一致');
    } finally {
      URL.createObjectURL = create;
      HTMLAnchorElement.prototype.click = clickLink;
    }
  }
  async function answer(html) {
    fill('incoming', html);
    await click('import');
    check(!$('#modal').open && button('pass'), '手动导入未转到验收');
  }
  async function compare(examples, reset = false) {
    const frame = $('#canvas iframe');
    const note = '已试过原来的功能，还要对照结果';
    fill('observed', note);
    $('.tests input').click();
    const snapshot = localStorage.getItem('1516:teacher:projects:v2');
    await click('compare');
    const before = $('#compareBefore iframe');
    check(
      $('#modal').open && before && $('#compareAfter iframe') &&
        examples.every((text) => $('.compare-guide').textContent.includes(text)),
      '应同时提供两版可操作的预览和本次例子',
    );
    if (reset) {
      await click('resetComparison');
      check(!before.isConnected && $('#compareBefore iframe') && $('#compareAfter iframe'), '重试应重新载入两版');
    }
    await click('noteComparison');
    check(
      !$('#modal').open && !$('#modal iframe') && $('#canvas iframe') === frame &&
        document.activeElement === $('#observed') && $('#observed').value === note &&
        $('.tests input').checked && document.querySelectorAll('.tests :checked').length === 1 &&
        localStorage.getItem('1516:teacher:projects:v2') === snapshot,
      '对照后保留主预览、勾选、实测草稿和版本，回到实测输入框',
    );
    $('.tests input').click();
  }
  await until(() => button('startLesson'), '工作台未能加载');
  check(
    button('ledger')?.textContent.includes('跟着做') && button('startLesson').textContent.includes('示范'),
    '记账本的跟练和示范应有独立入口',
  );
  await click('startLesson');
  check(!$('#modal').open && $('#answer').value && $('#checks').value, '示范应直接提供可回放的方案');
  const demoPlan = { first: $('#first').value, steps: $('#steps').value };
  await click('planNext');
  await click('replay');
  check(!button('compare'), '初版没有可以对照的版本');
  await accept(3, '记账本示范已载入，核对三项要求');
  await home(0, 0);
  check(
    $('.next [data-do=ledger].primary') && $('.next [data-do=continue]'),
    '只验收示范应先推荐跟练，保留直接改版入口',
  );
  await click('open');
  await click('change');
  check(!$('#reviewCue'), '改版不应显示跟练的规则提醒');
  check($('.lesson').textContent.includes('记账本示范已载入，核对三项要求'), '改版时缺少上次实测');
  fill('command', '帮我改好一点');
  fill('newCheck', '试一下');
  if (!button('changeNext').disabled) await click('changeNext');
  check(button('changeNext') && !button('build'), '空泛的改动和验收办法不应进入开发');
  const modify = '增加一键清空按钮，保留原有的记账和合计功能。';
  const test = '点击清空后，记录清空且合计归零';
  fill('command', modify);
  fill('newCheck', test);
  const question = '清空之后再刷新，应该看到哪些记录？';
  $('#exampleTip summary').click();
  await click('hint');
  fill('incoming', question);
  await click('import');
  check($('.advice').textContent.includes(question), '当前改版没有显示导入的教练追问');
  await click('changeNext');
  fill('command', '帮我改一下');
  for (const op of ['context', 'build']) {
    await click(op);
    check(!$('#modal').open && !$('#toast').hidden, '核对时改回空泛指令也应先追问');
  }
  fill('command', modify);
  await click('build');
  const outgoing = $('#outgoing')?.value;
  check(
    [modify, test, playback].every((part) => outgoing?.includes(part)) &&
      !outgoing.includes(question) &&
      !outgoing.includes('记账本示范已载入，核对三项要求'),
    '改版指令缺少历史源码或新增要求',
  );
  const changed = playback.replace(
    '</body>',
    `<button onclick="localStorage.clear();renderRecords([]);calculateTotal([])">清空</button></body>`,
  );
  await answer(changed);
  const checklist = () => [...document.querySelectorAll('.tests label')].map((el) => el.textContent);
  const previous = checklist();
  await compare([test, previous[1]], true);
  await accept(4, '检查原来的三项功能和新增清空操作');
  const assisted = '本次练习 · 空白改版 · 教练追问 1 次 · 看过示例提示';
  check($('.practice').textContent.includes(assisted), '改版没有区分示例提示和教练追问');
  await click('reflect');
  fill('support', '有人替我完成了部分步骤');
  fill('takeaway', '同伴帮我写了保留哪些功能。');
  await click('saveReflection');
  await home(1);
  check(
    $('.home button.primary').textContent.includes('收起提示，再改一版') &&
      $('.next').textContent.includes('有人替我') &&
      button('independent'),
    '改版有帮助时，应保留自测结果并优先复练，仍可主动进入第三课',
  );
  const assistedId = button('retryCurrent').dataset.id;
  await click('startLesson');
  await click('planNext');
  await click('replay');
  await accept(3, '另一份示范，检查记账和合计');
  await home(1);
  check(
    $('.home .primary')?.dataset.id === assistedId && button('retryCurrent') && button('independent'),
    '验收另一份示范不能跳过上次改版的重练建议',
  );
  await click('retryCurrent');
  check(
    !$('#command').value &&
      !$('#newCheck').value &&
      !$('#tips').checkVisibility() &&
      previous.every((item) => $('.revisions').textContent.includes(item)),
    '从首页重练时应收起提示，保留检查并清空新指令',
  );
  await click('cancelChange');
  await click('retryChange');
  check(
    $('#tips')?.checkVisibility() === false &&
      !$('.lesson').textContent.includes(question) &&
      !$('#command').value &&
      !$('#newCheck').value &&
      previous.every((item) => $('.revisions').textContent.includes(item)),
    '复练应保留原检查，清空改动和新增检查，收起提示并移除上次追问',
  );
  fill('command', '在合计旁显示总笔数');
  fill('newCheck', '再记一笔，总笔数增加一');
  await home(1);
  check(
    $('.next [data-do="resume"].primary') &&
      $('.next').textContent.includes('收起提示') &&
      document.querySelectorAll('.home .primary').length === 1,
    '第二课复练草稿应能从首页直接继续',
  );
  const storageKey = '1516:teacher:projects:v2';
  const draftSnapshot = localStorage.getItem(storageKey);
  $(`.project:not([data-id="${assistedId}"])`).click();
  await tick();
  check(button('download'), '没有打开另一份示范');
  await home(1);
  check(
    localStorage.getItem(storageKey) === draftSnapshot &&
      $('.next [data-do="resume"]')?.dataset.id === assistedId,
    '只读查看其他作品不应改动项目记录或挤掉重练草稿',
  );
  await click('resume');
  check(
    $('#command')?.value === '在合计旁显示总笔数' &&
      $('#newCheck')?.value === '再记一笔，总笔数增加一' &&
      $('#tips')?.checkVisibility() === false &&
      !$('.lesson').textContent.includes(question),
    '恢复复练应保留改动和检查，继续收起提示',
  );
  await click('cancelChange');
  check(
    button('download') &&
      button('retryChange') &&
      $('.viewer .tools').textContent.includes('第 2 版') &&
      $('.practice').textContent.includes(assisted),
    '取消复练后应恢复原版和获得帮助的记录',
  );
  await home(1);
  await click('open');
  await click('versions');
  await click('restore', 0);
  await home(1);
  check(
    $('.next').textContent.includes('第 2 版') &&
      $('.next').textContent.includes('有人替我') &&
      $('.next .primary')?.textContent.includes('第 1 版') &&
      button('independent'),
    '恢复旧版后应明确哪次改版需要重练，以及从哪一版开始',
  );
  await click('retryCurrent');
  check(
    $('#command')?.value === '' &&
      $('#tips')?.checkVisibility() === false &&
      $('.viewer .tools').textContent.includes('第 1 版') &&
      document.querySelectorAll('.revisions>li').length === 3 &&
      !$('.revisions').textContent.includes(test),
    '恢复旧版后重练应沿用所选版本和检查，不能切换版本或新建项目',
  );
  await click('cancelChange');
  await click('versions');
  await click('restore', 1);
  await home(1);

  await click('open');
  await click('change');
  const confirmClear = '把清空改成先确认再删除，保留记账和合计功能。';
  const replacement = '点击清空后先显示确认选项，合计保持不变，点确认后合计归零';
  check(
    previous[0] === test &&
      previous.every((item, i) =>
        $(`li button[data-do="editCheck"][data-i="${i}"]`)?.closest('li').textContent.includes(item),
      ),
    '每项旧检查都应能单独改写',
  );
  fill('command', confirmClear);
  await click('editCheck', 0);
  fill('editCheck-0', '这是要撤销的检查');
  await click('undoCheck', 0);
  check(!$('#editCheck-0')?.value && button('editCheck'), '撤销后应恢复原检查');
  await click('editCheck', 0);
  fill('editCheck-0', replacement);
  check(!$('#newCheck').value, '改写旧检查不应自动添加新检查');
  await click('changeNext');
  await click('build');
  const replacementPrompt = $('#outgoing').value;
  check(
    ['原检查', '新检查', test, replacement, confirmClear, changed].every((part) =>
      replacementPrompt.includes(part),
    ) && !replacementPrompt.includes('这是要撤销的检查'),
    '修改现有规则时，指令应列出原检查和替换后的新检查',
  );
  const confirmed = playback.replace(
    '</body>',
    `<details><summary>清空</summary><button onclick="localStorage.clear();renderRecords([]);calculateTotal([])">确认</button></details></body>`,
  );
  await answer(confirmed);
  await compare([test, replacement, previous[1]]);
  const updated = checklist();
  check(
    !updated.includes(test) &&
      updated.includes(replacement) &&
      previous.slice(1).every((item) => updated.includes(item)),
    '改版后只应替换已过时的检查，其他检查都要保留',
  );
  await accept(4, '点清空时合计未变，再点确认后归零');
  await click('notes');
  const history = [...document.querySelectorAll('#modal details')].map((el) => el.textContent);
  check(
    history.length === 3 &&
      history[1].includes(assisted) &&
      history[2].includes('本次练习 · 空白改版 · 教练追问 0 次') &&
      !history[2].includes('看过示例提示') &&
      history[1].includes(test) &&
      !history[1].includes(replacement) &&
      history[2].includes(test) &&
      history[2].includes(replacement),
    '改版笔记应独立保留各版提示记录和检查的改写前后内容',
  );
  await click('close');
  await click('versions');
  await click('restore', 1);
  await click('change');
  check(
    !$('#editCheck-0')?.value &&
      !$('#newCheck').value &&
      $('.lesson').textContent.includes(test) &&
      !$('.lesson').textContent.includes(replacement),
    '恢复旧版后重新改版应从旧检查开始，不应沿用改写草稿',
  );
  await click('cancelChange');
  await home(1, 0);
  check(
    $('.next [data-do=ledger].primary') && !button('retryCurrent') && button('independent'),
    '只改过示范时应提醒跟练，回退到曾受助的版本不应覆盖新一次改版的历史',
  );
  await click('independent');
  check(button('create').textContent.includes('独立做新项目'), '改版后应允许主动进入独立开发');
  const oldTopic = '我想给自己做一个随手记账本，看看一共花了多少钱';
  for (const text of [oldTopic, oldTopic + '。', oldTopic + ' ！']) {
    fill('idea', text);
    await click('create');
    check(
      $('#idea')?.value === text &&
        !$('#toast').hidden &&
        $('#toast').textContent.includes('新用途'),
      '原题只改标点不应成为独立项目，仍应保留输入',
    );
  }
  const idea = '做一个随手计数器，给运动次数计数';
  fill('idea', idea);
  await click('create');
  check(
    !$('#steps').value && !$('#checks').value && !button('walk') && !$('#reviewCue'),
    '独立练习不应预填步骤或验收项',
  );
  fill('title', '运动计数');
  fill('first', demoPlan.first);
  fill('steps', demoPlan.steps);
  fill('checks', '打开时是零\n点两下显示二');
  await click('planNext');
  check(
    $('.lesson').textContent.includes('哪项测试能看出区别') && !$('#command').value,
    '换题后照搬旧方案应得到追问，仍由学员决定如何改',
  );
  await click('back');
  fill('first', '显示次数，按按钮累加');
  fill('steps', '显示零次\n按一次加一');
  await click('planNext');
  check(!$('.lesson').textContent.includes('哪项测试能看出区别'), '修改方案后应收起提醒');
  check($('#command').value === '', '第三课首次开发应让学员自己写指令');
  for (const command of ['', '照着做']) {
    fill('command', command);
    for (const op of ['context', 'build']) {
      await click(op);
      check(
        !$('#modal').open && !$('#outgoing') && !$('#toast').hidden && $('#command').value === command,
        `${op} 不应放行独立开发的${command ? '空泛' : '空白'}指令`,
      );
    }
  }
  fill('command', '加一个计数按钮，初始显示零，点击数字增加一');
  check(!$('#promptReview'), '独立练习不应套用第一课的指令讲解');
  await click('context');
  check(
    $('#outgoing')?.value.includes($('#command').value) && !$('#incoming'),
    '写明具体操作后应能核对完整指令',
  );
  await click('close');
  await click('build');
  check(!$('#outgoing').value.includes(playback), '独立项目误带上一个项目的源码');
  check(
    [test, replacement, confirmClear, '原检查', '新检查', changed, confirmed].every(
      (part) => !$('#outgoing').value.includes(part),
    ),
    '独立项目的首次指令不应带有其他项目的改版内容',
  );
  for (const html of [
    changed,
    changed.replaceAll('#147761', '#114d89'),
    playback.replaceAll('#147761', '#114d89'),
  ]) {
    fill('incoming', html);
    await click('import');
    check(
      $('#modal').open && $('#issue').textContent && $('#incoming').value === html,
      '独立开发不应允许复用旧作品或仅改样式，仍应保留回答',
    );
  }
  const counter =
    '<!doctype html><html><body><button onclick="this.textContent=Number(this.textContent)+1">0</button></body></html>';
  await answer(counter.replace('>0<', '>1<'));
  $('.tests input').click();
  await click('repair');
  fill('feedback', '有问题');
  await click('fix');
  check($('#modal').open && $('#issue').textContent.includes('复现'), '修复前应追问具体操作和结果');
  const feedback = '打开后显示一，应该从零开始。';
  const scratch = '手写的运行提示，稍后删除。';
  const retryCheck = '不点按钮，数字停在零。';
  const preview = $('#canvas iframe');
  fill('feedback', feedback);
  fill('error', scratch);
  fill('retest', retryCheck);
  await click('checkWork');
  check(
    !$('#modal').open && $('#canvas iframe') === preview && $('.tests input').checked &&
      button('repair').textContent.includes('继续写') && !$('#observed').value,
    '回到作品核对应保留当前预览和勾选，草稿不能替代实测',
  );
  await click('notes');
  check(
    [feedback, scratch, retryCheck].every((text) => !$('#modal').textContent.includes(text)),
    '未整理的草稿不应写入开发笔记',
  );
  await click('close');
  fill('observed', '重新操作时显示一');
  await click('home');
  await click('openCurrent');
  await click('repair');
  check(
    $('#feedback').value === feedback && $('#error').value === scratch && $('#retest').value === retryCheck,
    '回到同一版本继续修复应恢复草稿，不被新实测覆盖',
  );
  fill('feedback', '');
  fill('error', '');
  await click('close');
  await click('repair');
  check(!$('#feedback').value && !$('#error').value, '清空的问题和提示不应自动填回');
  fill('feedback', feedback);
  fill('retest', '打开时是零！');
  await click('fix');
  check($('#modal').open && $('#issue').textContent.includes('留空'), '已有的例子可以留空');
  fill('retest', '');
  await click('fix');
  check($('#command').value.includes(feedback), '修复指令未保留用户反馈');
  await click('notes');
  const failed = $('#modal details');
  check(
    failed.textContent.includes(feedback) && failed.querySelector('summary').textContent.includes('发现问题'),
    '有问题的版本应记录修复前的观察',
  );
  await click('close');
  await click('build');
  check(
    !$('#outgoing').value.includes(scratch) && !$('#outgoing').value.includes(retryCheck),
    '不应把删去的提示和测试发给模型',
  );
  await answer(counter);
  check(!$('.tests :checked') && !$('#observed').value, '修复版需要重新核对，不能带入上版勾选');
  await click('repair');
  check(
    $('#modal details').textContent.includes(feedback) && !$('#feedback').value &&
      !$('#retest').value && !$('#error').value,
    '再次修复可以回看上次问题，但不能把上次的问题当作这次的实测',
  );
  await click('close');
  await compare([feedback]);
  check($('#previousIssue').textContent.includes(feedback), '复测时应能对照原问题');
  for (const item of document.querySelectorAll('.tests input')) item.click();
  fill('observed', '初始为零，点击两次显示二');
  await until(() => {
    if ($('#toast').textContent.includes('上次出错')) return true;
    button('pass')?.click();
    return false;
  }, '没有新增例子时仍应单独确认复测');
  check(button('pass') && !$('#confirmedFix').checked, '不应自动勾选或放行未复测的版本');
  $('#confirmedFix').click();
  $('.tests input').click();
  await click('home');
  await click('openCurrent');
  check(
    $('#confirmedFix').checked && !$('.tests input').checked &&
      $('.tests input[value="1"]').checked && $('#observed').value === '初始为零，点击两次显示二',
    '离开同一版再继续，保留实际结果、复测确认和每一项最新的勾选状态',
  );
  await click('versions');
  await click('restore', 0);
  check(!$('.tests :checked') && !$('#confirmedFix'), '回退旧版后应重新核对');
  await click('versions');
  await click('restore', 1);
  check(
    !$('.tests :checked') && !$('#confirmedFix').checked && $('#observed').value === '初始为零，点击两次显示二',
    '重新恢复修复版应清空勾选和复测确认，仍能查阅这版的实测',
  );
  $('#confirmedFix').click();
  await accept(2, '初始为零，点击两次显示二');
  const repaired = {
    outcome: '提示后完成',
    observation: '帮忙找到计数按钮后能自己完成。',
    support: '有人替我完成了部分步骤',
    takeaway: '同伴帮我写出了复现问题的操作。',
  };
  const revised = {
    outcome: '独立完成',
    observation: '顺利计数两次，随后清零。',
    support: '自己完成',
    takeaway: '先想好清零后的结果，再加回归检查。',
  };
  await record(repaired);
  await home(2);
  check($('.next').textContent.includes(repaired.outcome), '自测和他人试用结果应分开');
  check(document.querySelectorAll('.shelf .project').length === 3, '未保留三个项目');
  await click('openCurrent');
  await click('change');
  check($('.lesson').textContent.includes(repaired.observation), '改版时应在本机提示上次试用观察');
  const revision = '保留原来的计数功能，增加归零按钮。';
  const reset = '点两次计数再归零，显示零';
  fill('command', revision);
  fill('newCheck', reset);
  await click('changeNext');
  await click('back');
  check($('#newCheck')?.value === reset, '独立项目改版应能返回修改验收要求');
  await click('changeNext');
  await click('build');
  const prompt = $('#outgoing').value;
  check(
    [counter, revision, reset].every((s) => prompt.includes(s)),
    '独立项目改版缺少源码、指令或检查',
  );
  check(
    !prompt.includes(repaired.observation) && !prompt.includes(repaired.takeaway),
    '改版指令泄露笔记',
  );
  const resetButton = `<button onclick="document.querySelector('button').textContent=0">归零</button>`;
  await answer(counter.replace('</body>', resetButton + '</body>'));
  await accept(3, '再计数后归零正常');
  await home(2);
  check(
    $('.next').textContent.includes('第 3 版') &&
      $('.next').textContent.includes('请让别人试用') &&
      !$('.next').textContent.includes(repaired.outcome),
    '独立项目改版后首页应提示试用当前版本',
  );
  await click('openCurrent');
  await record(revised);
  await click('notes');
  const notes = [...document.querySelectorAll('#modal details')].map((el) => el.textContent);
  check(notes.length === 3 && notes[2].includes('独立项目改版'), '独立项目改版分类有误');
  for (const [i, entry] of [
    [1, repaired],
    [2, revised],
  ]) {
    for (const field of [
      `开发过程自评 · ${entry.support}`,
      entry.takeaway,
      `他人试用 · ${entry.outcome}`,
      entry.observation,
    ]) {
      check(
        notes.every((text, j) => text.includes(field) === (i === j)),
        `第 ${i + 1} 版笔记混入其他版本`,
      );
    }
  }
  await click('close');
  for (const [i, entry] of [
    [1, repaired],
    [2, revised],
  ]) {
    await click('versions');
    $(`[data-do="restore"][data-i="${i}"]`).click();
    await tick();
    await click('reflect');
    check(
      $('#support').value === entry.support && $('#takeaway').value === entry.takeaway,
      '恢复后复盘错版',
    );
    await click('close');
    await home(2);
    check($('.next').textContent.includes(entry.outcome), '恢复后首页试用结果错版');
    if (i === 1) await click('openCurrent');
  }
  await click('report');
  const summary = $('#modal pre').textContent;
  for (const category of [
    '跟练项目',
    '预制示范 · 自测通过 · 3 项检查',
    '示范验收自评 · 未记录',
    '自己指挥 AI 改版 · 手动导入 · 自测通过 · 4 项检查',
    assisted,
    '本次练习 · 空白改版 · 教练追问 0 次',
    '独立项目',
    '独立做新项目 · 手动导入 · 发现问题 · 2 项检查',
    '独立做新项目 · 手动导入 · 自测通过 · 2 项检查',
    '第 3 版（当前） · 独立项目改版 · 手动导入 · 自测通过 · 3 项检查',
    ...[repaired, revised].map((v) => `开发过程自评 · ${v.support}\n  他人试用 · ${v.outcome}`),
  ])
    check(summary.includes(category), `练习摘要缺少分类 ${category}`);
  for (const privateText of [
    '随手计数器',
    '运动计数',
    '按一次加一',
    '初始为零',
    '再计数后归零正常',
    'onclick',
    question,
    modify,
    test,
    replacement,
    confirmClear,
    feedback,
    revision,
    reset,
    repaired.observation,
    repaired.takeaway,
    revised.observation,
    revised.takeaway,
  ])
    check(!summary.includes(privateText), '练习摘要泄露自由填写的内容或源码');
  await checkExport(summary);
  await click('close');
  for (const [op, index, title] of [
    ['ledger', undefined, '随手记账本'],
    ['example', 1, '阅读计时器'],
    ['example', 2, '备货清单'],
  ]) {
    await click('guided');
    await click(op, index);
    check(
      $('#modal').open &&
        $('#title').value === title &&
        ['guide-scope', 'guide-action', 'guide-result', 'first', 'answer', 'steps', 'checks'].every(
          (id) => $('#' + id)?.value === '',
        ),
      `${title} 跟练应直接提问，不能预填示范答案`,
    );
    await click('pauseGuide');
  }
  async function guideCorrection(id, value, message) {
    fill('guide-' + id, value);
    const cue = $('#guideCue');
    check(!cue.hidden && cue.textContent.includes(message), `${id} 应在输入时给出具体追问`);
    await click('walkNext');
    check($('#modal').open && $('#guide-' + id)?.value === value, `${id} 应停在本题并保留原话`);
  }
  await click('guided');
  fill('idea', '想在面试时控制每道题的时间');
  await click('startGuided');
  fill('guide-scope', '帮助练习面试');
  fill('guide-action', '按下开始按钮');
  await guideCorrection('result', '按下开始按钮。', '操作和结果');
  fill('guide-result', '显示经过的秒数');
  await click('walkNext');
  await guideCorrection('rule', '少了', '界限');
  fill('guide-rule', '超过一分钟提醒');
  check($('#guideCue').hidden, '补充明确规则后应收起追问');
  await click('pauseGuide');
  check(
    $('.next').textContent.includes('面试') && $('.next').textContent.includes('2/4'),
    '暂停跟练后首页应标出刚才的项目和问题进度',
  );
  await click('resume');
  check($('#modal').open && $('#guide-rule')?.value === '超过一分钟提醒', '应直接回到暂停的问题');
  await click('close');
  await home(2);
  await click('open');
  await click('walk');
  check($('#guide-rule')?.value === '超过一分钟提醒', '分步回答应能中途保存');
  await click('walkNext');
  fill('guide-storage', '关闭后不保留');
  await click('walkNext');
  await guideCorrection('normal', '试试', '结果');
  fill('guide-normal', '开始后两秒显示 2');
  await guideCorrection('edge', '开始后两秒显示 2！', '第二种');
  fill('guide-edge', '经过 61 秒时出现提醒');
  await click('walkNext');
  check(!$('#modal').open && $('#steps').value.includes('关闭后不保留'), '需求方案缺少数据决定');
  const guidedAnswers = ['title', 'first', 'answer', 'steps', 'checks'].map((id) => [
    id,
    $('#' + id).value,
  ]);
  const decisions = ['超过一分钟提醒', '开始后两秒显示 2', '经过 61 秒时出现提醒'];
  check(
    $('#reviewRule').textContent === $('#answer').value &&
      $('#reviewCue').textContent.includes('刚好等于') &&
      $('#reviewCheck').textContent.includes(decisions[2]),
    '跟练无需模型也应能核对规则和最后一个例子',
  );
  await click('hint');
  check(
    decisions.every((text) => $('#outgoing')?.value.includes(text)),
    '跟练追问应带上学员的规则和两项验收办法',
  );
  const guideQuestion = '计时刚好到第 60 秒时，应该出现提醒吗？';
  fill('incoming', guideQuestion);
  await click('import');
  check(
    !$('#modal').open &&
      $('.advice blockquote')?.textContent === guideQuestion &&
      guidedAnswers.every(([id, value]) => $('#' + id).value === value),
    '教练追问应单独展示并保留学员的原话',
  );
  await click('reviewRule');
  check(document.activeElement === $('#answer'), '应能直接返回规则输入框');
  const rule = $('#answer').value;
  fill('answer', '用时 < 60 秒不提醒');
  check($('#reviewRule').textContent === '用时 < 60 秒不提醒', '规则对照没有随修改更新');
  const originalChecks = $('#checks').value;
  fill('answer', '输入仅接受正整数');
  check(
    ['1.5', '拒绝', '当成 1'].every((part) => $('#reviewCue').textContent.includes(part)) &&
      $('#checks').value === originalChecks,
    '整数限制应追问如何区分拒绝和截断，不能代写验收办法',
  );
  fill('answer', '页数必须是整数，超过 20 页提醒');
  check(
    ['1.5', '刚好等于'].every((part) => $('#reviewCue').textContent.includes(part)),
    '整数限制和阈值应同时提醒',
  );
  fill('answer', '允许输入整数或小数，结果显示为整数');
  check(!$('#reviewCue').textContent, '仅限制显示格式时不应提醒拒绝小数');
  fill('answer', '点击结束才提醒');
  check(!$('#reviewCue').textContent, '修改规则后应移除不适用的数字检查');
  fill('answer', rule);
  await click('reviewCheck');
  check(document.activeElement === $('#checks'), '应能直接返回测试输入框');
  const checks = $('#checks').value;
  fill('checks', checks + '\n输入 <b> 也能计时\n');
  check($('#reviewCheck').textContent === '输入 <b> 也能计时', '应按纯文本显示最后一项非空测试');
  fill('checks', checks);
  await click('planNext');
  check(
    decisions.every((text) => $('#command').value.includes(text)) &&
      !$('#command').value.includes(guideQuestion),
    '开发指令应包含学员的规则和测试，并排除教练的追问',
  );
  await click('context');
  check(
    decisions.every((text) => $('#outgoing')?.value.includes(text)) &&
      !$('#outgoing').value.includes(guideQuestion),
    '发送给开发模型的完整内容应保留学员的规则和测试，并排除教练的追问',
  );
  await click('close');
  $('#promptReview summary').click();
  const review = $('#promptReview').innerText;
  check(
    ['帮助练习面试', '超过一分钟提醒', '关闭后不保留', '开始后两秒', '61 秒'].every((v) =>
      review.includes(v),
    ),
    '第一课应当用学员自己的决定逐项解释开发指令',
  );
  const generated = $('#command').value;
  const addition = '\n暂停时按钮显示「继续」，不要自动清零。';
  fill('command', generated + addition);
  await click('back');
  await click('planNext');
  check(
    $('#command').value === generated + addition && !$('#alternateCommand'),
    '返回查看未改动的方案，不应重写学员的开发指令',
  );
  await click('back');
  const newTitle = '面试练习计时器';
  fill('title', newTitle);
  await click('planNext');
  check(
    $('#command').value.includes(newTitle) && $('#command').value.endsWith(addition) &&
      $('#alternateCommand').value === generated + addition,
    '更新方案时应保留末尾补充和完整的原稿',
  );
  const manual = '把经过时间显示在「开始」下方。<b>最多显示 99 分钟。</b>';
  fill('command', manual);
  await click('back');
  fill('first', '帮我练习面试，计时到秒');
  await click('planNext');
  const updatedCommand = $('#command').value;
  check(
    updatedCommand.includes('计时到秒') && $('#alternateCommand').value === manual,
    '改动过方案和指令时，两份草稿都应可见',
  );
  await click('swapCommand');
  check($('#command').value === manual && $('#alternateCommand').value === updatedCommand, '可换回手写指令');
  await click('swapCommand');
  await click('context');
  check(
    $('#outgoing').value.includes(updatedCommand) && !$('#outgoing').value.includes(manual),
    '另一份草稿不应随当前指令发给 AI',
  );
  await click('close');
  await home(2);
  const timerId = $('.shelf .project').dataset.id;

  // Return to the version that needed help. A retry starts a separate project.
  const originalId = button('openCurrent').dataset.id;
  await click('openCurrent');
  await click('versions');
  await click('restore', 1);
  await click('retryProject');
  check(
    $('.lesson blockquote').textContent === idea &&
      ['first', 'steps', 'checks'].every((id) => $('#' + id).value === '') &&
      !button('walk') &&
      !$('#canvas') &&
      !button('versions'),
    '原题重练应只保留题目，留空方案、步骤、验收办法和作品',
  );
  await home(2);
  const original = $(`.shelf .project[data-id="${originalId}"]`);
  const draftId = button('openCurrent').dataset.id;
  check(
    original?.textContent.includes('3 个版本') &&
      draftId !== originalId &&
      $(`.shelf .project[data-id="${draftId}"]`)?.textContent.includes('原题重练 · 0 个版本') &&
      $('.next').textContent.includes('草稿') &&
      !$('.next').textContent.includes(repaired.outcome),
    '原题重练应保留原项目，另存空白草稿并提示继续',
  );
  await click('report');
  check(
    $('#modal pre').textContent.includes('原题重练 · 收到教练追问 0 次\n尚无可试用的版本'),
    '原题重练草稿应单独记录为尚无可试用版本',
  );
  await click('close');
  await click('openCurrent');
  fill('first', '按一次增加一组');
  fill('steps', '查看当前组数\n按增加按钮');
  fill('checks', '首次打开显示 0 组\n按一次显示 1 组');
  await click('planNext');
  check(!$('#command').value, '原题重练不能预填原项目的开发指令');
  fill('command', '从零开始显示组数，每按一次增加一组。');
  await click('build');
  check(!$('#outgoing').value.includes(counter), '重练指令不应包含旧作品');
  await answer(counter.replace('</button>', '</button> 组'));
  await accept(2, '重练后单击一次显示一组');
  await home(2);
  check($('.track li:last-child').textContent.includes(repaired.support), '原题重练覆盖了新题自评');
  await click('report');
  const repeated = $('#modal pre').textContent;
  check(
    repeated.includes('原题重练 · 手动导入 · 自测通过 · 2 项检查') &&
      repeated.includes('本次练习 · 原题重练 · 教练追问 0 次\n  开发过程自评 · 未记录\n  他人试用 · 未记录') &&
      repeated.includes(`开发过程自评 · ${repaired.support}\n  他人试用 · ${repaired.outcome}`) &&
      !repeated.includes(idea),
    '应分别记录原项目与重练结果，摘要不应泄露题目',
  );
  await click('close');
  $(`.shelf .project[data-id="${timerId}"]`).click();
  await tick();
  check($('#command').value === updatedCommand && $('#alternateCommand').value === manual, '重开草稿能继续核对');
  await click('build');
  const timer = '<!doctype html><html><body><button>开始计时</button></body></html>';
  await answer(timer);
  const early = '刚好到 60 秒就出现提醒，应该超过 60 秒才提醒。';
  const boundary = '计时刚好到 60 秒时不提醒';
  fill('observed', early);
  await click('repair');
  check($('#feedback').value === early && !$('#retest').value, '保留故障，留给学员自己写检查');
  fill('retest', '刚好 60 秒时不提醒');
  fill('error', '可删掉的运行提示');
  await click('fix');
  const ownEdit = '只改时间判断，保留按钮名称。';
  fill('command', $('#command').value.replace('可删掉的运行提示', ownEdit));
  await click('back');
  await click('close');
  await click('repair');
  check(
    $('#feedback').value === early && $('#retest').value === '刚好 60 秒时不提醒' && !$('#error').value,
    '返回修改应保留问题与例子，并尊重已删除的运行提示',
  );
  fill('retest', boundary);
  await click('fix');
  check(
    [boundary, ...checks.split('\n')].every((s) => $('#repairReview').innerText.includes(s)) &&
      $('#alternateCommand').readOnly && $('#alternateCommand').value.includes(ownEdit),
    '发送前应能核对新旧检查和上次的手写指令',
  );
  await click('build');
  check(
    $('#outgoing').value.includes(early) && $('#outgoing').value.endsWith(`${boundary}\n${checks}`) &&
      !$('#outgoing').value.includes(ownEdit) && !$('#outgoing').value.includes('可删掉的运行提示'),
    '应带上原问题和更新后的检查',
  );
  await answer(timer.replace('开始计时', '开始倒计时'));
  check(
    $('#previousIssue').innerText.includes(early) && !$('#confirmedFix') &&
      checklist().join('\n') === `${boundary}\n${checks}`,
    '复测时应单独展示上次问题，并把新增例子放在第一项',
  );
  for (const item of [...document.querySelectorAll('.tests input')].slice(1)) item.click();
  fill('observed', '两秒和第 61 秒均按预期显示。');
  await click('pass');
  check(button('pass') && !button('download'), '只核对原来的两项不应通过');
  await accept(3, '两秒显示 2，刚好 60 秒不提醒，61 秒才提醒。');
  await click('change');
  check($('.revisions').textContent.includes(boundary), '后续改版应保留新增检查');
  await click('cancelChange');
  await click('home');
  const projects = JSON.parse(localStorage.getItem(storageKey));
  projects[0].title = '另一个标签页保存的标题';
  const newer = JSON.stringify(projects);
  localStorage.setItem(storageKey, newer);
  await click('open');
  check(!$('#conflict').hidden && localStorage.getItem(storageKey) === newer, '旧标签页覆盖了新内容');
}

test(
  '工作台从示范、手动改版到独立开发、修复和原题重练',
  { skip: chrome ? false : '请设置 CHROME_BIN' },
  async () => {
    const read = (name) => readFileSync(new URL(`../web/${name}`, import.meta.url), 'utf8');
    const host =
      "default-src 'none'; script-src 'self'; frame-src 'self'; connect-src 'self'; img-src 'self'; style-src 'self'";
    const html = read('coach.html').replace(
      '</body>',
      '<script type="module" src="./check.js"></script></body>',
    );
    const pages = new Map([
      ['/', ['text/html', html, host]],
      ['/model', ['application/json', JSON.stringify({ enabled: false, providers: [] })]],
      ['/coach.css', ['text/css', read('coach.css')]],
      ['/devteacher.svg', ['image/svg+xml', read('devteacher.svg')]],
      [
        '/runner.html',
        ['text/html', read('runner.html'), "sandbox allow-scripts; frame-ancestors 'self'"],
      ],
      [
        '/check.js',
        [
          'text/javascript',
          `import {playback} from './playback.js';
      (${exercise.toString()})(playback).then(() => 'ok', String)
        .then(msg => fetch('/report', {method: 'POST', body: msg}));`,
        ],
      ],
    ]);
    for (const file of ['coach.js', 'course.js', 'playback.js', 'preview.js']) {
      pages.set('/' + file, ['text/javascript', read(file)]);
    }
    let report;
    const result = new Promise((resolve) => {
      report = resolve;
    });
    const server = createServer((request, response) => {
      if (request.url === '/report') {
        let body = '';
        request
          .setEncoding('utf8')
          .on('data', (chunk) => (body += chunk))
          .on('end', () => report(body));
        return response.writeHead(204).end();
      }
      if (request.method !== 'GET') report(`出现非预期请求 ${request.method} ${request.url}`);
      const page = pages.get(request.url);
      if (!page) return response.writeHead(404).end();
      if (page[2]) response.setHeader('Content-Security-Policy', page[2]);
      response.writeHead(200, { 'Content-Type': `${page[0]}; charset=utf-8` }).end(page[1]);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const profile = mkdtempSync(join(tmpdir(), 'teacher-workbench-'));
    const child = spawn(
      chrome,
      [
        '--headless',
        '--disable-background-networking',
        '--no-first-run',
        `--user-data-dir=${profile}`,
        `http://127.0.0.1:${server.address().port}/`,
      ],
      { stdio: 'ignore' },
    );
    child.on('error', (err) => report(err.message));
    const closed = new Promise((resolve) => child.once('close', resolve));
    closed.then(() => report('Chrome 提前退出'));
    const timer = setTimeout(() => report('浏览器测试超时'), 15000);
    try {
      assert.equal(await result, 'ok');
    } finally {
      clearTimeout(timer);
      server.close();
      child.kill();
      await closed;
      rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  },
);
