import { mount, standalone } from './preview.js';
import {
  lessons,
  independentProject,
  lessonName,
  reflect,
  supportLevels,
  trialOutcomes,
  practiceQuestion,
  practiceNext,
  practiceReport,
  practiceResults,
  progress,
  practiceLine,
  suggestRetry,
  retryProject,
  recordQuestion,
  examples,
  walkthrough,
  guideFeedback,
  checkGuideStep,
  guidedPlan,
  ideaKey,
  sourceKey,
  lines,
  project,
  checkPlan,
  checkCommand,
  repairLabel,
  repairNext,
  coachPrompt,
  planPrompt,
  readPlan,
  demonstration,
  buildPrompt,
  readHtml,
  revision,
  restore,
  changeQuestion,
  changeNote,
  comparison,
  draftChanges,
  vagueCheck,
  changeNext,
  addVersion,
  pass,
} from './course.js';
import { playback } from './playback.js';

const $ = (s) => document.querySelector(s),
  main = $('#main'),
  top = $('#top'),
  modal = $('#modal');
const esc = (text) =>
  String(text ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const btn = (op, text, cls = '', extra = '') =>
  `<button type="button" class="${cls}" data-do="${op}" ${extra}>${esc(text)}</button>`;
const field = (label, id, value = '', hint = '', rows = 2, max = 1800) =>
  `<label>${esc(label)}${rows ? `<textarea id="${id}" rows="${rows}" maxlength="${max}" placeholder="${esc(hint)}">${esc(value)}</textarea>` : `<input id="${id}" maxlength="${max}" placeholder="${esc(hint)}" value="${esc(value)}">`}</label>`;
const actions = (...children) => `<div class="actions">${children.join('')}</div>`;
const demo = document.body.hasAttribute('data-demo');
const key = '1516:teacher:projects:v2';
let savedSnapshot;
const conflictMessage =
  '项目已在另一页改动。为避免覆盖，这一页已暂停保存。请先复制草稿或下载作品，再刷新页面。';
let projects = [],
  p,
  mode = 1,
  stop,
  ready = false,
  runtimeError = '',
  pending = false,
  timer,
  exchange,
  sharing,
  memoryOnly = false;
let provider = 'manual',
  apiKey = '',
  modelName = '',
  config = { providers: [] },
  browserAI = false;
const lmOpts = {
  expectedInputs: [{ type: 'text', languages: ['zh'] }],
  expectedOutputs: [{ type: 'text', languages: ['zh'] }],
};
const active = () => p?.versions[p.current];
const fmt = (when) =>
  new Date(when).toLocaleString('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
function tell(message) {
  clearTimeout(timer);
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  timer = setTimeout(() => (toast.hidden = true), 5500);
}
const comparisonFrames = [];
function clearComparison() {
  for (const dispose of comparisonFrames.splice(0)) dispose();
}
function popup(title, body) {
  clearComparison();
  modal.innerHTML = `<div class="row"><h2 id="caption">${esc(title)}</h2>${btn('close', '关闭', 'quiet')}</div>${body}<p class="error" id="issue" role="alert"></p>`;
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
}
function close() {
  clearComparison();
  modal.close();
  modal.replaceChildren();
}
function problem(e) {
  const msg = e?.message || '操作没有完成，请重试。';
  if (modal.open && $('#issue')) $('#issue').textContent = msg;
  else tell(msg);
}
function save({ viewing = false } = {}) {
  if (p && !viewing) p.edited = Date.now();
  try {
    if (localStorage.getItem(key) !== savedSnapshot) {
      memoryOnly = true;
      $('#conflict').hidden = false;
      $('#conflict').textContent = conflictMessage;
      return;
    }
    // Opening a project still checks for conflicts, but is not a new edit.
    if (viewing) return;
    const updated = JSON.stringify(projects);
    localStorage.setItem(key, updated);
    savedSnapshot = updated;
    memoryOnly = false;
  } catch {
    memoryOnly = true;
    tell('本机存储空间不足，本次修改只在当前页面保留。请下载源码，清理空间后重试。');
  }
}
async function request(route, payload, signal) {
  const result = await fetch('./' + route, {
    method: payload ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Teacher': '1' },
    body: payload ? JSON.stringify(payload) : undefined,
    signal,
  });
  const data = await result.json().catch(() => ({}));
  if (!result.ok) {
    const e = Error(
      data.error ||
        (result.status === 429 ? '请求较多，请稍后重试。' : '服务暂时没有响应，请稍后再试。'),
    );
    e.status = result.status;
    throw e;
  }
  return data;
}
const providerName = () =>
  provider === 'server'
    ? config.model === 'default_model'
      ? '平台模型'
      : config.model
    : provider === 'manual'
      ? '复制到其他 AI'
      : provider === 'browser'
        ? '浏览器内置 AI'
        : config.providers.find((a) => a.id === provider)?.label || provider;
const logo = `<a class="brand" href="./"><img width="39" height="39" src="./devteacher.svg" alt="">1516软件教练</a>`;
function header() {
  top.innerHTML = `<div class="bar">${logo}<nav>${btn('home', '我的项目', 'quiet')}${btn('settings', provider === 'manual' ? '连接大模型' : providerName(), 'light')}</nav></div>`;
}
function canWalk(x) {
  return (
    x.mode === 1 &&
    x.stage === 'plan' &&
    !x.planSource &&
    ![x.steps, x.checks, x.answer, x.priorDecisions].some((s) => s?.trim())
  );
}
function inGuide(x) {
  return canWalk(x) && Number.isInteger(x.guideDraft?.index) && !!walkthrough[x.guideDraft.index];
}
function nextStep(x) {
  if (inGuide(x)) {
    const i = x.guideDraft.index;
    return `分步引导 ${i + 1}/${walkthrough.length} · ${walkthrough[i].title}`;
  }
  if (x.stage === 'plan') return '继续填写方案草稿';
  if (x.stage === 'change')
    return x.practice?.start === 'retry' ? '收起提示，继续写改动' : '写改动和验收办法';
  if (x.stage === 'prompt') return x.fix ? '核对修复指令' : '核对指令，交给 AI';
  if (x.stage === 'test') return `试用第 ${x.current + 1} 版，核对结果`;
  return '已验收';
}
function projectList(ordered) {
  return projects.length
    ? `<section class="shelf"><div class="row"><h2>我的项目</h2>${btn('report', '三次练习摘要', 'light')}</div>${ordered
        .map(
          (x) =>
            `<button class="project" data-do="open" data-id="${esc(x.id)}"><strong>${esc(x.title || x.idea)}</strong><small>${esc(lessonName(x))} · ${x.versions.length} 个版本 · ${nextStep(x)} · ${fmt(x.edited)}</small><b>继续 ›</b></button>`,
        )
        .join('')}<small>项目和练习记录保存在此浏览器。</small></section>`
    : '';
}
function resumePanel(current) {
  const op = independentProject(current) ? 'openCurrent' : 'resume';
  const next = inGuide(current) ? '继续回答 →' : '接着做 →';
  return `<div class="next"><div><small>上次做到这里 · ${esc(lessonName(current))}</small><p>${esc(current.title || current.idea)} · ${nextStep(current)}</p></div>${btn(op, next, 'primary', `data-id="${esc(current.id)}"`)}</div>`;
}
function independentStatus(current) {
  if (!current || current.stage !== 'done') return '';
  const v = current.versions[current.current];
  const resume = btn('openCurrent', '回到项目 →', 'light', `data-id="${esc(current.id)}"`);
  if (!v) return '';
  const result = v.trial?.outcome;
  const text = !result
    ? '已通过自测。请让别人试用这一版，看看他能否独自完成任务。'
    : `他人试用结果为「${result}」。${result === trialOutcomes[0] ? '回想一下，开发时哪些决定是你自己做的？' : '根据试用者卡住的地方再改一版。'}`;
  const retry = suggestRetry(v)
    ? btn(
        'retryCurrent',
        v.mode === 2 ? '收起提示，再改一版 →' : '只看题目，自己重做 →',
        'primary',
        `data-id="${esc(current.id)}" data-mode="${esc(v.mode)}"`,
      )
    : '';
  return `<div class="next"><p>${esc(current.title)} · 第 ${current.current + 1} 版${current.repeat ? ' · 原题重练' : ''}<br>${esc(text)}<br><small>${esc(selfReview(v))}</small></p>${retry}${resume}</div>`;
}
function selfReview(v) {
  const level = v.reflection?.support;
  return `${v.replay ? '示范验收' : '开发过程'}自评 · ${supportLevels.includes(level) ? level : '未记录'}`;
}
function home(independent) {
  const results = practiceResults(projects);
  const n = progress(projects, results);
  const ordered = [...projects].sort((a, b) => b.edited - a.edited);
  const recent = ordered[0];
  // Recommend from the latest accepted attempt, even after browsing a
  // different project or choosing an older version as the new starting point.
  const [first, changed, fresh] = results;
  const attempt = changed ?? first;
  const movedOn = fresh && (fresh.accepted ?? fresh.at) >= (changed.accepted ?? changed.at);
  const owner =
    independent === undefined && attempt && !movedOn && suggestRetry(attempt)
      ? projects.find((x) => x.versions.includes(attempt))
      : undefined;
  const resume = independent === undefined && [recent, owner].find((x) => x && x.stage !== 'done');
  const retry = !resume && owner;
  const demoOnly = !first && projects.some((x) => x.versions.some((v) => v.passed && v.replay));
  const follow = !independent && !resume && !retry && demoOnly && n < 3;
  independent ??= n >= 2 && !retry && !follow;
  $('#toast').hidden = true;
  p = null;
  mode = independent ? 3 : 1;
  stop?.();
  header();
  const nextLesson = resume ? resume.mode - 1 : retry ? attempt.mode - 1 : follow ? 0 : n;
  const summary = [
    demoOnly ? '示范已验收 · 练过如何测试' : '学会说明白想法和验收办法',
    '写出改动要求，试一次新旧功能',
    '换个题目，从零安排整个项目',
  ];
  const track = lessons
    .map((name, i) => {
      const v = results[i];
      const title = v ? ['第一版', '改版', '新项目'][i] + ' · 自测通过' : name;
      const detail = v ? selfReview(v) + (suggestRetry(v) ? '。建议再练一次。' : '') : summary[i];
      return `<li class="${v ? 'passed' : n < 3 && nextLesson === i ? 'now' : ''}"><span>0${i + 1}</span><div><strong>${title}</strong><small>${esc(detail)}</small></div></li>`;
    })
    .join('');
  const next = ordered.find((x) => {
    const v = x.versions[x.current];
    return x.stage === 'done' && v?.mode === 1 && (demoOnly || !v.replay);
  });
  const switchTopic = n >= 2 && !independent ? btn('independent', '独立做新项目 →', 'light') : '';
  let heading = independent ? '这次，你来带着 AI 做。' : '你想做一个什么软件？';
  let description = independent
    ? '选一个不同的用途，自己设计步骤、指挥模型并验收。遇到困难仍然可以求助。'
    : '教练带你拆需求、给 AI 下指令，再亲手试用和改进第一版。';
  let panel = '';
  if (resume) {
    heading = '接着上次的进度做。';
    description = '草稿已经保留。可以继续当前项目，也可以在下方另开一个。';
    panel = resumePanel(resume);
  } else if (retry) {
    const change = attempt.mode === 2;
    const tested = retry.versions.indexOf(attempt);
    const restored = change && tested !== retry.current;
    heading = change ? '再试一次，自己指挥 AI 改版。' : '这次，自己拆一遍需求。';
    description = change
      ? '上次的作品和检查都在。这次先自己写清改哪里、保留什么、怎样验证。'
      : '原来的作品会保留。上次别人帮忙做的那一步，这次试着自己决定。';
    const again = btn(
      'retryCurrent',
      restored
        ? `收起提示，从第 ${retry.current + 1} 版再改 →`
        : change
          ? '收起提示，再改一版 →'
          : '保留题目，自己拆一遍 →',
      'primary',
      `data-id="${esc(retry.id)}" data-mode="${esc(attempt.mode)}"`,
    );
    const skip = change
      ? switchTopic
      : btn('continue', '直接改版', 'light', `data-id="${esc(retry.id)}"`);
    const help = change ? `<br>${esc(practiceLine(attempt))}` : '';
    panel = `<div class="next"><p>${esc(retry.title)} · 第 ${tested + 1} 版已通过自测<br><small>${esc(selfReview(attempt))}${help}</small></p>${again}${skip}</div>`;
  } else if (follow) {
    heading = '跟着教练做出自己的第一版。';
    description = '你已经用示范练过验收了。现在自己定规则、写测试，再让 AI 生成软件。';
    panel = `<div class="next"><p>随手记账本 · 从四步引导开始，原来的作品会保留。</p>${btn('ledger', '跟着做一版 →', 'primary')}${switchTopic || (next ? btn('continue', '直接改版', 'light', `data-id="${esc(next.id)}"`) : '')}</div>`;
  } else if (next && n <= 1 && !independent) {
    heading = '这次，由你来指挥 AI 改版。';
    description = '先想好要改哪一处，再想一想，怎样确认原来好用的地方都还在？';
    panel = `<div class="next"><p>${esc(next.title)} · 第一版已完成，接下来自己写指令。</p>${btn('continue', '继续改版 →', 'primary', `data-id="${esc(next.id)}"`)}</div>`;
  }
  main.innerHTML = `<div class="home"><section class="intro"><div class="overline">${independent && !resume ? '独立练习 · 新题目' : '项目工作台'}</div><h1>${heading}</h1><p>${description}</p></section>
  ${panel}
  <section class="composer"><textarea aria-label="你的软件想法" placeholder="${independent ? '说说这个新项目想解决什么问题…' : '比如，我想给自己做一个随手记账本，看看一共花了多少钱。'}" id="idea" maxlength="800" rows="3"></textarea><div class="row"><small>先做一个人用的小工具，记录保存在本机</small>${
    independent
      ? btn('create', '独立做新项目 →', resume ? 'light' : 'primary')
      : actions(
          btn('create', '自己写方案', 'quiet'),
          btn('startGuided', '教练带我做 →', panel ? 'light' : 'primary'),
        )
  }</div></section>
  ${
    independent
      ? btn('guided', '想再跟教练练一次', 'quiet')
      : `<div class="pick"><small>选题跟练</small>${follow ? '' : btn('ledger', '跟着做记账本', 'chip')}${examples
          .slice(1)
          .map((e, i) => btn('example', e.title, 'chip', `data-i="${i + 1}"`))
          .join('')}${btn('startLesson', '免密钥看记账本示范', 'quiet')}</div>`
  }
  ${!independent && provider === 'manual' ? '<p class="method">跟练先用四步理清想法。生成软件时，可以连接大模型，或复制指令给常用的 AI。</p>' : ''}
  ${retry || follow ? '' : switchTopic}
  ${independent ? independentStatus(ordered.find(independentProject)) : ''}
  ${projectList(ordered)}<ol class="track" aria-label="三次练习的作品自测记录">${track}</ol>
  ${n ? '<p class="method">这里只列每一步最近通过自测的作品。原题重练单独记录。回想一下，拆题、指挥 AI 和验收时，哪些决定是你自己做的？</p>' : ''}
  <footer><span>请只用虚构数据练习，勿提交隐私和密钥。</span><a href="./legacy">旧版售后回访工具</a></footer></div>`;
  window.scrollTo(0, 0);
}
function intro(text, reason) {
  return `<div class="coach"><img src="./devteacher.svg" width="34" height="34" alt=""><div><h2>${esc(text)}</h2><p>${esc(reason)}</p></div></div>`;
}
// Give first-time builders questions about the chosen topic without putting any
// of the example's decisions in their draft or in the model's request.
const topicQuestions = [
  {
    rule: '手滑输了负数，记账本应该拒绝、当成退款，还是有别的做法？',
    hints: {
      scope: '给谁记账？他最想知道什么？',
      action: '记一笔早餐钱，要填哪几项？',
      result: '记完后，在哪里能看到刚才的变化？',
      rule: '说说你选的做法，合计要不要变？',
      storage: '明天再打开，要看到哪些记录和数字？',
      normal: '先记两笔，自己算一下应该看到多少',
      edge: '再试一笔负数，怎样知道规则生效了？',
    },
  },
  {
    rule: '暂停后再点开始，是接着计时还是重新计时？',
    hints: {
      scope: '谁要计时？他想知道什么？',
      action: '开始阅读时点哪里？读到一半呢？',
      result: '时间要怎样显示？',
      rule: '从暂停到继续，数字应该怎样变化？',
      storage: '关掉页面再打开，还能接着上次读吗？',
      normal: '计时几秒再暂停，预期看到什么？',
      edge: '暂停几秒再点开始，数字会从哪里开始？',
    },
  },
  {
    rule: '“快卖完了”是还剩几件？刚好到这个数量时，应该提醒吗？',
    hints: {
      scope: '谁在管库存？看完清单想知道什么？',
      action: '新到一箱货，要填哪几项？点哪里？',
      result: '怎样一眼看出哪些商品需要补货？',
      rule: '用具体的件数说清楚，什么时候提醒，什么时候不提醒',
      storage: '明天打开时，还需要今天的哪些信息？',
      normal: '录入一种商品和数量，你预期看到什么？',
      edge: '刚好到你定的数量时，应该有什么变化？',
    },
  },
];
function guideCue() {
  const d = p.guideDraft;
  const feedback = guideFeedback(d.index, d);
  const el = $('#guideCue');
  el.textContent = feedback;
  el.hidden = !feedback;
  $('#issue').textContent = '';
}
function walk(index) {
  if (!canWalk(p) || !walkthrough[index]) throw Error('请在空白的第一版草稿里使用分步引导。');
  const draft = (p.guideDraft ??= { scope: p.first });
  draft.index = index;
  save();
  const { title, why, fields } = walkthrough[index];
  const topic = topicQuestions[examples.findIndex((item) => item.idea === p.idea)];
  const reason = index === 1 && topic ? topic.rule : why;
  const last = index === walkthrough.length - 1;
  const progress = walkthrough
    .map(
      (step, i) =>
        `<li${i === index ? ' aria-current="step"' : ''} class="${i <= index ? 'filled' : ''}">${esc(step.title)}</li>`,
    )
    .join('');
  popup(
    `${index + 1} / ${walkthrough.length}　${title}`,
    `<ol class="guideSteps" aria-label="跟练进度">${progress}</ol>
     <div class="guideIdea">${esc(p.idea)}</div><p>${esc(reason)}</p>` +
      (last
        ? `<div class="hint">你定的规则　${esc(draft.rule)}<br>重新打开时　${esc(draft.storage)}</div>`
        : '') +
      fields
        .map(([id, label, hint]) =>
          field(
            label,
            'guide-' + id,
            draft[id],
            topic?.hints[id] ?? hint,
            2,
            id === 'scope' ? 800 : 300,
          ),
        )
        .join('') +
      '<p class="hint" id="guideCue" role="status" hidden></p>' +
      actions(
        btn('walkNext', last ? '整理成我的开发方案' : '下一步 →', 'primary'),
        index ? btn('walkBack', '上一步', 'quiet') : '',
        btn('pauseGuide', '下次接着做', 'quiet'),
      ) +
      `<small>${memoryOnly ? '暂未保存，请先复制你的回答。' : '回答保存在此浏览器，确认方案后再交给 AI。'}</small>`,
  );
  guideCue();
  $('#caption').tabIndex = -1;
  $('#caption').focus({ preventScroll: true });
}
function walkNext() {
  const draft = p.guideDraft;
  // An older saved draft may already have advanced beyond an incomplete step.
  for (let i = 0; i <= draft.index; i++) {
    try {
      checkGuideStep(i, draft);
    } catch (error) {
      if (i !== draft.index) walk(i);
      if ($('#guideCue').textContent !== error.message) $('#issue').textContent = error.message;
      const missing = walkthrough[i].fields.find(([id]) => !draft[id]?.trim());
      if (missing) $('#guide-' + missing[0]).focus();
      else
        ($('#guideCue').hidden ? $('#issue') : $('#guideCue')).scrollIntoView({ block: 'nearest' });
      return;
    }
  }
  if (draft.index < walkthrough.length - 1) return walk(draft.index + 1);
  Object.assign(p, guidedPlan(draft));
  const topic = topicQuestions[examples.findIndex((item) => item.idea === p.idea)];
  if (topic) p.question = topic.rule;
  p.practice = { start: 'walk', questions: 0 };
  delete p.guideDraft;
  render();
  $('#title').scrollIntoView({ block: 'center' });
  tell('已用你的回答整理好方案。读一遍，再看看怎么告诉 AI。');
}
function reflectionNote(v) {
  return v.reflection ? `${selfReview(v)}\n${practiceQuestion(v)}\n${v.reflection.takeaway}` : '';
}
function practicePanel(v) {
  const retry = suggestRetry(v);
  const advice = v.reflection || retry ? practiceNext(p, v) : practiceQuestion(v);
  let action = '';
  if (v.mode === 1 && !v.replay)
    action = btn('retryProject', '保留题目，自己拆一遍 →', retry ? 'primary' : 'quiet');
  if (retry && v.mode === 2) action = btn('retryChange', '收起提示，再改一版 →', 'primary');
  if (retry && v.mode === 3) action = btn('retryProject', '只看题目，自己重做 →', 'primary');
  return `<section class="practice"><strong>${esc(selfReview(v))}</strong><small>${esc(practiceLine(v))}</small><p>${esc(advice)}</p>${actions(action, btn('reflect', v.reflection ? '查看或修改复盘' : '用自己的话复盘', 'light'))}</section>`;
}
function reflectionPanel(v) {
  popup(
    `第 ${p.current + 1} 版 · 回想自己的做法`,
    `<p>${v.replay ? '这次只回顾试用示范的过程。' : '想一想，谁决定了做什么、怎样告诉 AI、怎样测试？让 AI 写程序是练习的一部分。'}</p>
     <label>${v.replay ? '你是怎样验收示范的？' : '你是怎样完成这些决定的？'}<select id="support"><option value="">请选择实际情况</option>${supportLevels
       .map((s) => `<option${s === v.reflection?.support ? ' selected' : ''}>${s}</option>`)
       .join('')}</select></label>` +
      field(
        practiceQuestion(v),
        'takeaway',
        v.reflection?.takeaway,
        '只写自己的做法，别写个人信息',
        4,
        800,
      ) +
      actions(btn('saveReflection', '保存这次复盘', 'primary')) +
      '<small>可选。回答只记入本机开发笔记，不发送给模型，也不随作品发布。练习摘要仅列出所选的帮助程度。</small>',
  );
}
function trialNote(v) {
  return v.trial ? `他人试用 · ${v.trial.outcome}\n${v.trial.observation}` : '';
}
function trialPanel(v) {
  popup(
    '记录他人试用',
    `<p>把第 ${p.current + 1} 版交给另一人，只说要完成的任务。先别教他怎么点，观察他在哪里犹豫、最终做到了什么。</p>
     ${p.share && p.share.index !== p.current ? `<blockquote>已发布的链接仍指向第 ${p.share.index + 1} 版。请先更新链接，或直接交给对方这一版的下载文件。</blockquote>` : ''}
     <label>试用者完成任务了吗？<select id="outcome"><option value="">请选择实际结果</option>${trialOutcomes
       .map((s) => `<option${s === v.trial?.outcome ? ' selected' : ''}>${s}</option>`)
       .join('')}</select></label>` +
      field(
        '他试了什么？哪里需要改进？',
        'observation',
        v.trial?.observation,
        '只写过程和结果，不写姓名或其他个人信息',
        4,
        800,
      ) +
      actions(btn('saveTrial', '保存到这一版的笔记', 'primary')) +
      '<small>观察记录保存在本机，不会发送给模型或随作品分享。练习摘要只列出所选结果。</small>',
  );
}
function tips() {
  const question = changeQuestion(p.command);
  if (question) return question;
  const tests = [...Object.values(p.checkDraft || {}), ...lines(p.newCheck)];
  if (tests.some(vagueCheck)) return '写下你会做的操作和预期结果。别人照着试，能看出哪里改对了吗？';
  if (!/保留|照旧|维持|仍|不变|不改|不动|别改|原有|之前|继续|不影响|不要|原来的/.test(p.command))
    return '再想一想，哪些原有功能或数据必须保留？把它写进指令，避免 AI 顺手改掉。';
  if (!tests.length)
    return '改了原来的规则吗？改写受影响的检查。如果只是增加功能，就写一个新例子。';
  return '最后检查一下，换一个输入或碰到特殊情况时，结果还符合预期吗？';
}
function checkEditor(item, i) {
  const editing = Object.hasOwn(p.checkDraft || {}, i);
  const op = editing ? 'undoCheck' : 'editCheck';
  const label = editing ? '撤销改写' : '改写这项';
  return `${esc(item)} ${btn(op, label, 'quiet', `data-i="${i}" aria-label="${label}，第 ${i + 1} 项"`)}${
    editing
      ? field(
          '这次应该看到什么？',
          'editCheck-' + i,
          p.checkDraft[i],
          '写一条操作和新的预期结果',
          2,
          800,
        )
      : ''
  }`;
}
const steps = ['需求和步骤', '指挥 AI', '试用验收', '交付'];
function reviewCue(rule) {
  const cues = [];
  if (/超过|低于|高于|大于|小于|多于|少于|至少|至多|不满|[<>≤≥]/.test(rule))
    cues.push('试试刚好等于这个数，再试一个略小、一个略大的数。哪几次应该触发这条规则？');
  const text = rule.replace(/\s/g, '');
  const integerOnly =
    /(?:^|[^不无])(?:[只仅](?:能|可|接受|允许|限)?|须|要求)(?:输入|填入|填写|填|是|为)?(?:正|非负|大于[0零]的)?整数(?!部分|[或和、]小数)/;
  if (
    integerOnly.test(text) ||
    /^(?:正|非负)?整数[。！]?$/.test(text) ||
    /(?:拒绝|不接受|不允许|不能|不得)(?:输入|填写)?小数/.test(text)
  )
    cues.push('输入 1.5 后，从哪里能看出软件是拒绝了这次输入，还是把它当成 1 处理了？');
  return cues.join(' ');
}
function advice() {
  const entry = p.hints?.at(-1);
  const relevant =
    p.practice?.questions !== 0 &&
    entry?.stage === p.stage &&
    entry.mode === p.mode &&
    (p.stage !== 'change' || entry.version === p.current);
  const ask = btn('hint', '请 AI 教练提一个问题', 'light');
  const question = relevant ? `<blockquote>${esc(entry.text)}</blockquote>` : '';
  if (p.mode === 1 && p.stage === 'plan') {
    return `<div class="advice"><strong>按这条规则做，能得到你写的结果吗？</strong>
      <p>我的规则　<span id="reviewRule">${esc(p.answer)}</span></p>
      <p>最后一项测试　<span id="reviewCheck">${esc(lines(p.checks).at(-1))}</span></p>
      <small id="reviewCue">${reviewCue(p.answer)}</small>
      ${actions(btn('reviewRule', '回去改规则', 'quiet'), btn('reviewCheck', '回去改测试', 'quiet'))}
      ${ask}<small>AI 可能理解错。对照上面两句话，自己决定要改哪里。</small>${question}</div>`;
  }
  return `<div class="advice">${ask}<small>把当前草稿给模型看，请它找出容易忽略的地方。你来做决定。</small>${question}</div>`;
}
function prepareGuidedCommand() {
  const next = demonstration(p);
  const base = p.commandBase;
  if (!p.command.trim() || p.command === base) {
    p.command = next;
  } else if (next !== base && next !== p.command) {
    // The plan and the learner's draft both changed. Only carry over a
    // literal addition. Keep arbitrary rewrites available for comparison.
    p.alternateCommand = p.command;
    const addition = base && p.command.startsWith(base) ? p.command.slice(base.length) : '';
    p.command = next.endsWith(addition) ? next : next + addition;
  }
  p.commandBase = next;
}
function commandComparison() {
  if (!p.alternateCommand) return '';
  if (p.fix)
    return `<details open id="commandComparison"><summary>上次手改的修复指令</summary>
      <p>这份草稿只供对照。要保留哪一句，请把它写进下方的指令里。</p>
      <textarea aria-label="上次手改的修复指令" readonly id="alternateCommand" rows="4">${esc(p.alternateCommand)}</textarea></details>`;
  if (p.mode !== 1) return '';
  return `<details open id="commandComparison"><summary>方案改过了，核对两份指令</summary>
    <p>你上次补写的要求还适用吗？对照新方案，把要保留的内容写进下方编辑框。只有编辑框里的指令会随当前方案发送。</p>
    <label>另一份草稿<textarea readonly id="alternateCommand" rows="5">${esc(p.alternateCommand)}</textarea></label>
    ${btn('swapCommand', '交换两份草稿', 'light')}</details>`;
}
function promptReview() {
  if (p.fix) {
    const note = p.repairDraft?.check
      ? '第一项是你刚写的例子。这次修好后再试，下次改版也会保留。'
      : '修好后先重做出错的操作，再核对原来的检查。';
    return `<details open id="repairReview"><summary>修好后怎么试？</summary>
      <small>${note}</small>${bullets(lines(p.checks))}</details>`;
  }
  if (p.mode === 2) {
    const changes = draftChanges(p);
    return `${changes.length ? `<blockquote>${esc(changeNote(changes))}</blockquote>` : ''}
      <details open><summary>这次要通过的检查</summary>${bullets(lines(p.checks))}
      <small>核对每一项，想想有没有两项要求会让 AI 做出相反的结果。</small></details>`;
  }
  if (p.mode !== 1) {
    const reused =
      !p.repeat &&
      projects.some(
        (x) =>
          x !== p &&
          x.versions.length &&
          ideaKey(x.first) === ideaKey(p.first) &&
          ideaKey(x.steps) === ideaKey(p.steps),
      );
    const reminder = reused
      ? '<p class="hint">第一版的范围和步骤与旧项目相同。这次要解决什么新问题？哪项测试能看出区别？需要时可以返回上一步修改。</p>'
      : '';
    return `${reminder}<details><summary>回看我的原话与任务</summary><p>${esc(p.idea)}</p>${bullets(lines(p.steps))}<h3>这次要通过的检查</h3>${bullets(lines(p.checks))}</details>`;
  }
  return `<details id="promptReview"><summary>只把最初那句话发给 AI，会漏掉什么？</summary>
    <blockquote>${esc(p.idea)}</blockquote>
    <p>先猜一处 AI 可能理解错的地方，再对照你刚才做的决定。</p>
    <h3>告诉它先做到哪一步</h3><p>${esc(p.first)}</p>
    <h3>说清遇到特殊情况怎么办</h3><p>${esc(p.question)}</p>
    <blockquote>${esc([p.priorDecisions, p.answer].filter(Boolean).join('\n'))}</blockquote>
    <h3>按实际操作顺序拆开任务</h3>${bullets(lines(p.steps))}
    <h3>提前写下可以验证的结果</h3>${bullets(lines(p.checks))}
    <p>合上这段说明，在下面的指令里找出那条规则和检验它的例子。如果缺了一项，返回上一步补全。</p></details>`;
}
function repairStatus(draft) {
  if (memoryOnly) return '草稿未能保存，刷新前请先复制。';
  return draft
    ? '草稿已保存在这个浏览器。核对后点「继续写修复反馈」。'
    : '可以来回试，草稿只留在当前浏览器的这一版。';
}
function repairPanel(v) {
  const guided = p.mode === 1;
  const draft = v.repairInput;
  const previous = v.repair
    ? `<details><summary>回看上次的问题</summary><blockquote>${esc(v.repair.issue)}</blockquote>${
        guided ? '<p>照着上次的步骤再试。哪一步已经对了？从哪一步开始，结果还和预期不同？</p>' : ''
      }</details>`
    : '';
  popup(
    '告诉 AI 哪里需要修复',
    previous +
      field(
        '做了什么，应该怎样，实际怎样',
        'feedback',
        draft?.feedback ?? (v.issue || v.observed),
        '写下能再次遇到同一问题的操作',
        3,
      ) +
      field('运行提示 · 可删改', 'error', draft?.error ?? runtimeError, '没有则留空', 1) +
      `<details><summary>原来的检查能发现这个问题吗？</summary>${bullets(v.checks)}</details>` +
      field(
        '补一项检查 · 清单已有就留空',
        'retest',
        draft?.retest,
        guided ? '例如，记 0.10 元和 0.20 元，合计应增加 0.30 元' : '操作和正确结果',
        2,
        800,
      ) +
      (guided
        ? '<p>这里写操作和正确结果。下次改版再试这个例子，就能发现同样的错误。</p>'
        : '<small>补充的检查会带到下次改版。</small>') +
      actions(btn('fix', '整理修复指令', 'primary'), btn('checkWork', '回到作品核对', 'light')) +
      `<small id="repairStatus">${repairStatus(draft)}</small>`,
  );
}
function retestPanel(v) {
  if (!v.repair) return '';
  return `<blockquote id="previousIssue"><strong>上次遇到的问题</strong>\n${esc(v.repair.issue)}</blockquote>${
    v.repair.check
      ? '<small>先试第一项，看看上次的问题有没有解决。</small>'
      : `<label class="confirm-fix"><input id="confirmedFix" type="checkbox"${v.verification?.confirmedFix === true ? ' checked' : ''}><span>我按上次的操作重试，确认问题已解决</span></label>`
  }`;
}
function compareVersions(v) {
  const pair = comparison(p);
  if (!pair || p.stage !== 'test') return;
  const sides = [
    ['compareBefore', `修改前 · 第 ${pair.from + 1} 版`, p.versions[pair.from]],
    ['compareAfter', `修改后 · 第 ${p.current + 1} 版`, v],
  ];
  const panels = sides.map(([id, title]) =>
    `<section><h3>${title}</h3><p class="error" role="alert"></p><div class="sample" id="${id}"></div></section>`,
  );
  popup(
    '用同一组输入试两版',
    `<div class="compare-guide">
      ${pair.before ? `<p><strong>原来的规则</strong>　${esc(pair.before)}</p>` : ''}
      <p><strong>${v.repair ? '重试上次出错的操作' : '这次要改的地方'}</strong>　${esc(pair.after || '先想一想，哪一步的结果应该不同？')}</p>
      <p><strong>再试一项应该保持的功能</strong>　${esc(pair.keep || '自己选一个原来做对的例子。')}</p>
    </div>
    <small>两份副本各自从空白数据开始，关闭后清空。要确认旧记录还在，请回到作品预览。</small>
    <div class="comparison">${panels.join('')}</div>
    <p>哪一步的结果变了？哪一步和原来一样？把看到的结果写下来。</p>` +
      actions(btn('noteComparison', '回去记录实测', 'primary'), btn('resetComparison', '清空副本再试', 'light')),
  );
  for (const [id, title, version] of sides) {
    const container = $('#' + id);
    const warning = container.previousElementSibling;
    // Omit the project key. Each sample keeps its own temporary data in memory.
    const dispose = mount(container, version.html, {
      onError(message) {
        warning.textContent = message;
      },
    });
    container.querySelector('iframe').title = title;
    comparisonFrames.push(dispose);
  }
}
function lesson() {
  const idx = { plan: 0, change: 1, prompt: 1, test: 2, done: 3 }[p.stage],
    v = active();
  const list = steps
    .map(
      (x, i) =>
        `<li class="${idx === i ? 'now' : idx > i ? 'passed' : ''}">${idx > i ? '✓' : i + 1}　${x}</li>`,
    )
    .join('');
  let card = '';
  if (p.stage === 'plan') {
    const guided = p.mode === 1;
    const walked = guided && p.practice?.start === 'walk';
    card =
      intro(
        walked
          ? '核对你刚才做的决定'
          : guided
            ? '先做一件能从头用到尾的事'
            : p.repeat
              ? '这次只看题目'
              : '你来定第一版的范围',
        walked
          ? '教练把你的回答整理成了方案。对照规则，看最后一项测试能不能试出 AI 理解错的地方。'
          : guided
            ? '想清楚给谁用、点哪里、做完看到什么。先定下规则，再让 AI 写程序。'
            : p.repeat
              ? '原项目还在。先合上笔记，自己决定做哪些部分、怎样指挥 AI 和检验结果。重练会单独记录。'
              : '自己决定做哪些部分，至少写两步和两项不同的验收办法。',
      ) +
      `<blockquote>${esc(p.idea)}</blockquote>` +
      (canWalk(p)
        ? `<div class="hint" id="walkGuide">从界面、规则、数据到验收，每次想清楚一部分。无需连接模型。${btn('walk', p.guideDraft ? '继续分步引导 →' : '教练带我一步步想 →', 'light')}</div>`
        : '') +
      (walked
        ? '<h3>一　定下第一版</h3>'
        : guided
          ? `<div class="guide">${p.idea === examples[0].idea && !p.planSource && p.practice?.start === 'example' ? '<p class="hint">先读下面三个步骤。想免密钥练习，可以保留这份示例，在页面下方点「看看怎么告诉 AI」，接着载入示范。</p>' : ''}${btn('ask', p.first ? '请 AI 重新拆解需求' : '请 AI 帮我拆解需求', p.first ? 'quiet' : 'light')}<small>${p.first ? '重新拆解会替换草稿里的范围、步骤和验收办法。' : '想不清从哪一步开始？请 AI 帮你列出草稿，再由你做决定。'}</small></div><h3>一　定下第一版</h3>`
          : '') +
      field('项目名', 'title', p.title, '给项目起个短名字', 0, 80) +
      field('第一版要做什么', 'first', p.first, guided ? '先做一件事，其他功能以后再加' : '', 2, 800) +
      (guided && p.priorDecisions
        ? field(
            '之前的决定 · 可修改或删掉',
            'priorDecisions',
            p.priorDecisions,
            '',
            3,
            Math.max(p.priorDecisions.length, 2400),
          )
        : '') +
      (guided ? field(p.question, 'answer', p.answer, '你的决定会进入开发指令', 2, 600) : '') +
      (guided
        ? '<h3>二　把过程拆开</h3><small>从打开到用完，想想要输入什么、点哪里、哪些结果要保存。</small><details><summary>一个软件要做哪些部分？</summary><p>界面让人完成操作，比如填金额、点保存。规则决定输入是否有效，比如拒绝负数。数据决定下次打开还剩什么，比如每笔支出。最后让界面显示结果，比如最新合计。试着用自己的项目把这几步串起来。</p></details>'
        : '') +
      field(
        '按什么顺序做 · 每行一步',
        'steps',
        p.steps,
        guided ? '分成至少两步，例如先输入，再计算' : '',
        3,
        1000,
      ) +
      (guided
        ? '<h3>三　提前想好怎么试</h3><small>先试正常操作。要保留数据时，刷新预览再核对。最后试一次输错或刚好到界限的情况。</small>'
        : '') +
      field(
        '怎么知道做对了 · 每行一项',
        'checks',
        p.checks,
        guided ? '至少两项，例如正常输入一次，再试一次错误输入' : '',
        3,
        1600,
      ) +
      (!guided || walked ? advice() : '') +
      actions(btn('planNext', guided ? '看看怎么告诉 AI →' : '自己写指令 →', 'primary'));
  } else if (p.stage === 'change') {
    const retry = p.practice?.start === 'retry';
    const tip = `<p id="tips" class="hint" aria-live="polite">${tips()}</p>`;
    card =
      intro(
        retry ? '自己再改一版' : '这次想改什么？',
        retry
          ? '原作品和检查都在。选一处新的改动，先自己写。需要时再展开下面的提示。'
          : '先自己写指令，说明改什么、保留什么。再想一想，做同样的操作，哪些结果应该变？',
      ) +
      (!retry && v.trial
        ? `<blockquote>上次的试用观察，仅供你参考\n${esc(v.trial.observation)}</blockquote>`
        : '') +
      field('我给 AI 的修改指令', 'command', p.command, '用自己的话说', 3, 4000) +
      (retry ? '' : tip) +
      `<h3>上次的检查还适用吗？</h3><small>只改写结果会变的那一项。其余检查会保留，改完要再试一次。</small>
      <ol class="items revisions">${v.checks.map((item, i) => `<li>${checkEditor(item, i)}</li>`).join('')}</ol>
      <details><summary>上一次实际测出了什么？</summary><blockquote>${esc(v.observed)}</blockquote><p>先看当前的数据，再重做上次的操作。想想这次应该变化多少，哪些结果必须和原来一样。</p></details>` +
      field(
        '新增检查 · 只改写旧检查时可留空',
        'newCheck',
        p.newCheck,
        '新增功能怎么试？每行一个例子，写清操作和预期结果',
        2,
        800,
      ) +
      `<details id="exampleTip"><summary>卡住了，给我一个提示</summary>${retry ? tip : ''}<p>给记账本加总笔数，可以多记一笔，看看笔数怎么变。如果改成允许负数退款，之前用来检查负数的例子应该怎样改？</p></details>` +
      advice() +
      actions(
        btn('changeNext', '核对并交给 AI →', 'primary'),
        btn('cancelChange', '暂不修改', 'quiet'),
      );
  } else if (p.stage === 'prompt') {
    const replay = canReplay();
    card =
      intro(
        p.fix ? '把问题讲给 AI 听' : p.mode === 1 ? '看看一句话怎样变成开发指令' : '你来指挥 AI',
        p.fix
          ? '把你的操作、预期与实际结果一起发给模型，让它修复后再试。'
          : p.mode === 1
            ? '核对下面的指令。目标、范围和验收例子让模型知道该做什么，也知道何时做完。'
            : '写清目标和限制，核对随指令一起发送的内容。',
      ) +
      promptReview() +
      commandComparison() +
      field(
        '给大模型的指令 · 可以编辑',
        'command',
        p.command,
        '由你来下达开发指令',
        p.mode === 2 ? 4 : 8,
        Math.max(8000, p.command.length),
      ) +
      (p.mode === 3 && !p.fix ? advice() : '') +
      `<small>发送时会附上项目目标、${p.mode === 2 ? '' : '步骤、'}验收要求${v ? '和当前源码' : ''}。${provider === 'manual' ? '复制给常用的 AI 后，把完整回答粘回来。' : '模型服务可能计费。'}</small>` +
      actions(
        btn('build', provider === 'manual' ? '复制指令并导入回答' : '交给 AI 开发 →', 'primary'),
        btn('context', '查看完整指令', 'quiet'),
      ) +
      (replay
        ? `<div class="hint">免密钥练习 · 直接试用预先生成的记账本，学习怎样验收。${btn('replay', '载入记账本示范', 'light')}</div>`
        : '') +
      actions(
        btn('back', p.fix ? '返回修改问题和检查' : '返回上一步', 'quiet'),
        btn('settings', '更换模型方式', 'quiet'),
      );
  } else if (p.stage === 'test') {
    card =
      intro(
        v.repair ? '上次出错的操作，这次对了吗？' : '先试一遍，再决定是否通过',
        '请操作作品预览，核对每项结果。有一项不符，就把问题交给 AI 修复。',
      ) +
      retestPanel(v) +
      (comparison(p)
        ? `<div class="hint">先想一想，什么应该变，什么要保持原样？${btn('compare', '对照试用两版', 'light')}</div>`
        : '') +
      `${v.replay ? '<p class="hint">这是示范验收练习。修复示范也会保留在这里。想练习从头开发，可以回到「我的项目」选题跟练。</p>' : ''}${btn('jumpPreview', '去操作作品 ↓', 'light jump')}<div class="tests">${v.checks
        .map(
          (item, i) =>
            `<label><input type="checkbox" value="${i}"${v.verification?.checked?.[i] === true ? ' checked' : ''}><span>${esc(item)}</span></label>`,
        )
        .join('')}</div>` +
      field(
        v.repair ? '重新操作后，实际看到了什么？' : '实际看到了什么',
        'observed',
        v.observed,
        v.repair
          ? '写下这次的结果，对照上次出错的地方。'
          : p.idea === examples[0].idea
            ? '写下原来的合计、加两笔后的合计，以及输错时的提示。'
            : '写下你的操作、看到的结果和遇到的问题。',
        2,
      ) +
      actions(
        btn('pass', '验收通过 →', 'primary'),
        btn('repair', repairLabel(v), 'light'),
      );
  } else {
    card =
      intro(
        v.replay ? '记账本示范已验收' : `第 ${p.current + 1} 版已验收`,
        v.replay
          ? practiceNext(p, v)
          : independentProject(p)
            ? v.trial
              ? '回看试用结果，再决定接下来要改什么。'
              : '请另一个人试用这一版，观察他能否独自完成关键操作。'
            : v.mode === 1
              ? suggestRetry(v)
                ? '原来的作品会保留。可以自己再拆一次需求，也可以直接改版。'
                : '接下来加一项自己需要的功能，练习独立指挥 AI。'
              : suggestRetry(v)
                ? '作品已经可以交付。想练习自己下指令，可以收起提示再改一版。'
                : '试着换一个用途，从空白项目开始。',
      ) +
      `<blockquote>${esc(v.observed)}</blockquote>` +
      actions(
        btn('download', '下载可运行 HTML', 'primary'),
        btn('share', '发布试用链接', 'light'),
      ) +
      `<p class="hint">下载和发布只包含程序。每位使用者的数据独立保存在自己的浏览器里。${demo ? '试用链接有效期为 24 小时。' : ''}</p>` +
      (independentProject(p)
        ? `${v.trial ? `<blockquote>${esc(trialNote(v))}</blockquote>` : ''}${btn('trial', v.trial ? '修改试用记录' : '记录他人试用', 'light')}`
        : '') +
      practicePanel(v) +
      actions(
        v.replay ? btn('ledger', '跟着做一版 →', 'primary') : '',
        btn(
          'change',
          v.mode === 1
            ? '我来指挥 AI 改版 →'
            : v.mode === 2 && suggestRetry(v)
              ? '带着提示再改一版'
              : '再改一版',
          v.mode === 1 && !v.replay && !suggestRetry(v) ? 'primary' : 'light',
        ),
        v.mode !== 1
          ? btn(
              'independent',
              suggestRetry(v) ? '换个题目，独立做新项目 →' : '独立做新项目 →',
              suggestRetry(v) ? 'light' : 'primary',
            )
          : '',
        btn('notes', '开发笔记', 'quiet'),
      );
  }
  return `<aside><ol class="steps">${list}</ol><div class="lesson">${card}</div></aside>`;
}
const bullets = (items) => `<ol class="items">${items.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`;
function canReplay() {
  return (
    !!playback &&
    !p.versions.length &&
    p.mode === 1 &&
    p.idea === examples[0].idea &&
    p.command === demonstration(examples[0]) &&
    p.command === demonstration(p)
  );
}
function previewPanel() {
  const v = active();
  const content = v
    ? '<div class="canvas" id="canvas"></div>'
    : `<div class="paper"><div class="overline">项目草稿</div><h2 id="sheet-title">${esc(p.title)}</h2><p id="sheet-first">${esc(p.first || p.idea)}</p><h3>使用步骤</h3><div id="sheet-steps">${bullets(lines(p.steps)) || ''}</div><h3>验收办法</h3><div id="sheet-checks">${bullets(lines(p.checks))}</div><p class="muted">代码生成后，这里会换成可以亲手操作的应用。</p></div>`;
  return `<section class="viewer"><div class="tools"><strong>${v ? `作品预览 · 第 ${p.current + 1} 版` : '我的设计'}</strong>${v ? actions(btn('reload', '刷新预览', 'quiet'), btn('code', '源码', 'quiet'), btn('versions', '版本', 'quiet')) : ''}</div><div id="runtime" role="status" hidden></div>${content}${v && p.stage === 'test' ? btn('jumpTest', '返回验收清单 ↑', 'light jump') : ''}</section>`;
}
function run(html, id) {
  stop?.();
  runtimeError = '';
  ready = false;
  const status = $('#runtime');
  status.hidden = true;
  stop = mount($('#canvas'), html, {
    key: id,
    onStatus() {
      ready = true;
    },
    onError(msg) {
      runtimeError = msg;
      status.hidden = false;
      status.textContent = msg;
    },
  });
}
function render({ viewing = false } = {}) {
  $('#toast').hidden = true;
  close();
  stop?.();
  save({ viewing });
  header();
  const v = active();
  main.innerHTML = `<div class="workspace"><div class="project-head"><div><small>${esc(lessonName(p))} · ${memoryOnly ? '未保存' : '保存在本机'}</small><h1>${esc(p.title)}</h1></div>${actions(p.share ? btn('manage', '链接管理', 'light') : '', btn('notes', '开发笔记', 'quiet'))}</div><div class="desk">${lesson()}${previewPanel()}</div></div>`;
  if (v) run(v.html, p.id);
  window.scrollTo(0, 0);
}
function settings() {
  const options = [
    ...(config.enabled ? [{ id: 'server', label: `平台模型 · ${config.model}` }] : []),
    ...(browserAI ? [{ id: 'browser', label: '浏览器内置模型' }] : []),
    ...config.providers,
    { id: 'manual', label: '复制指令给其他 AI，再粘贴回答' },
  ];
  popup(
    '连接大模型',
    `<p>设置只在本次打开页面时生效。换一种方式也能继续同一个项目。</p><label>使用方式<select id="provider">${options.map((o) => `<option value="${esc(o.id)}" ${o.id === provider ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label><div id="credentials"></div>${actions(btn('connect', '使用这个方式', 'primary'))}`,
  );
  providerFields();
}
function providerFields() {
  const id = $('#provider').value,
    choice = config.providers.find((o) => o.id === id);
  $('#credentials').innerHTML = choice
    ? `<p>输入你在服务商处申请的 API 密钥。调用时密钥和项目内容经本站服务器转发给所选服务商，密钥不写入项目或数据库。用量由服务商计费。</p><label>API 密钥<input type="password" id="credential" autocomplete="off" maxlength="512" placeholder="仅本次页面有效"></label>${field('模型名', 'model', choice.model, '', 0, 100)}`
    : id === 'manual'
      ? `<p>不用填写密钥。到开发步骤时，复制指令给常用的大模型。把完整回复贴回来，平台会读取方案或运行代码。</p>${!browserAI ? '<small>当前浏览器没有可用的内置模型。</small>' : ''}`
      : id === 'browser'
        ? '<p>由浏览器在你的设备上运行。首次使用可能下载较大的模型文件，请在网络和存储空间充足时继续。</p>'
        : '<p>开发指令和源码将发送给管理员配置的模型服务。请只用示例数据，避免输入隐私和密钥。</p>';
  if (choice && id === provider) {
    $('#credential').value = apiKey;
    $('#model').value = modelName;
  }
}
function compose(type) {
  return type === 'ask' ? planPrompt(p) : type === 'hint' ? coachPrompt(p) : buildPrompt(p);
}
function applyAnswer(type, text, source) {
  if (type === 'hint') {
    const message = text?.trim();
    if (!message || message.length > 600 || /<html|```/i.test(message))
      throw Error('请让模型只给一个简短的追问。');
    recordQuestion(p, message, source);
    close();
    save();
    $('.advice').outerHTML = advice();
    $('.advice').scrollIntoView({ block: 'center' });
    return;
  }
  if (type === 'ask') {
    const plan = readPlan(text);
    if (plan.question !== p.question) {
      if (p.answer.trim())
        p.priorDecisions = [p.priorDecisions, p.question + ' ' + p.answer].filter(Boolean).join('\n');
      p.answer = '';
    }
    Object.assign(p, plan);
    delete p.guideDraft;
    p.planSource = source;
    p.practice = { start: 'model', questions: 0 };
  } else {
    const sourceHtml = readHtml(text);
    // A visual change is a valid revision. Check for style-only copies when starting a project.
    const keyFor = !p.versions.length ? sourceKey : (html) => html.trim();
    const incoming = keyFor(sourceHtml);
    const sample = incoming === keyFor(playback);
    if (
      independentProject(p) &&
      (sample ||
        projects.some((x) => x !== p && x.versions.some((v) => keyFor(v.html) === incoming)))
    )
      throw Error(
        p.repeat
          ? '这次的代码和旧作品相同。请换一种做法，按你这次的要求重新生成。'
          : '除样式外，这份程序和已有作品相同。换题时请告诉 AI 要解决的新问题、用户的操作和预期结果。只想换样式，可以回原项目改版。',
      );
    if (sample && p.mode !== 1)
      throw Error('请用你自己的要求生成新程序。记账本示范只能用于第一次练习。');
    const replay = sample && p.mode === 1;
    addVersion(p, sourceHtml, replay && !p.fix ? '记账本教学示范 · 预先生成' : source, replay);
  }
  render();
  if (type === 'build' && active()?.repair) return;
  tell(type === 'ask' ? '已得到建议，请确认范围并回答追问。' : '已载入新版本，请亲自操作预览。');
}
function manual(type, showOnly = false) {
  const { system, prompt } = compose(type);
  exchange = { type, text: system + '\n\n' + prompt };
  popup(
    showOnly ? '将发送给模型的内容' : '与常用的 AI 协作',
    `<p>以下内容包含项目要求${active() && type === 'build' ? '和当前源码' : ''}。请确认没有隐私信息。</p><label>1　复制内容，发给你的大模型<textarea readonly id="outgoing" rows="6">${esc(exchange.text)}</textarea></label>${actions(btn('copyPrompt', '复制完整指令', 'light'))}${showOnly ? '' : field('2　把 AI 的完整回答粘到这里', 'incoming', '', type === 'ask' ? '粘贴包含 JSON 的回答' : type === 'hint' ? '粘贴教练的追问' : '粘贴包含完整 HTML 的回答', 6, 180000) + actions(btn('import', type === 'ask' ? '导入开发建议' : type === 'hint' ? '记录追问' : '导入并运行', 'primary'))}`,
  );
}
let controller;
async function invoke(type) {
  if (provider === 'manual') return manual(type);
  const { system, prompt } = compose(type);
  const abort = new AbortController();
  controller = abort;
  popup(
    type === 'ask' ? '教练正在拆解需求' : type === 'hint' ? '教练正在看你的草稿' : 'AI 正在编写程序',
    `<p class="busy">${esc(providerName())} 正在处理。完成后请核对结果，之前的版本会保留。</p>${btn('close', '取消本次请求', 'light')}`,
  );
  let text;
  try {
    if (provider === 'browser') {
      const session = await LanguageModel.create({ ...lmOpts, signal: abort.signal });
      try {
        text = await session.prompt(system + '\n' + prompt, { signal: abort.signal });
      } finally {
        session.destroy();
      }
    } else {
      ({ text } = await request(
        'model',
        {
          provider,
          system,
          prompt,
          ...(provider === 'server' ? {} : { model: modelName, key: apiKey }),
        },
        abort.signal,
      ));
    }
    if (!abort.signal.aborted) applyAnswer(type, text, providerName());
  } catch (e) {
    if (abort.signal.aborted) return;
    popup(
      '本次没有生成可用结果',
      `<p>${esc(e.message)}</p><p>项目和原来的源码都已保留。你也可以将本次指令交给其他模型。</p>${actions(btn('manual' + type, '复制指令并导入回答', 'light'), btn('settings', '模型设置', 'quiet'))}`,
    );
  } finally {
    controller = null;
  }
}
function testResult(v) {
  const observation = v.observed?.trim();
  const issue = v.issue && `发现问题 · ${v.issue}`;
  if (observation === v.issue) return issue || '待试用';
  return [observation, issue].filter(Boolean).join('\n') || '待试用';
}
function notes() {
  popup(
    '开发笔记',
    `<h3>${esc(p.title)}</h3><blockquote>${esc(p.idea)}</blockquote>${p.planSource ? `<small>方案来自 ${esc(p.planSource)}，由你确认</small>` : ''}<p>${esc(p.first)}</p>${p.priorDecisions ? `<blockquote>${esc(p.priorDecisions)}</blockquote>` : ''}${p.answer ? `<p>${esc(p.question)}<br>${esc(p.answer)}</p>` : ''}${bullets(lines(p.steps))}${p.hints?.length ? '<h3>我请教过的问题</h3>' + bullets(p.hints.map((h) => lessonName(p, h) + ' · ' + h.text)) : ''}${p.versions.map((v, i) => `<details><summary>第 ${i + 1} 版 · ${esc(lessonName(p, v))} · ${v.passed ? '已验收' : v.issue ? '发现问题' : '待验收'}</summary><p>${esc(v.source)} · ${fmt(v.at)}</p><small>${esc(practiceLine(v))}</small><pre>${esc(v.command)}</pre>${v.changes?.length ? `<blockquote>${esc(changeNote(v.changes))}</blockquote>` : ''}${bullets(v.checks)}<p>${esc(testResult(v))}</p>${v.reflection ? `<pre>${esc(reflectionNote(v))}</pre>` : ''}${v.trial ? `<blockquote>${esc(trialNote(v))}</blockquote>` : ''}</details>`).join('')}<p>下次开始时，先想清楚给谁用、做一件什么事、怎样试出对错，再告诉模型哪些功能要保留。</p>${btn('exportNotes', '下载笔记', 'light')}`,
  );
}
function versions() {
  popup(
    '版本记录',
    `<p>切换版本会保留全部源码和验收记录。本机填写的数据不会随源码回退。发布的链接需要单独更新。</p>${p.versions
      .map(
        (v, i) =>
          `<article><strong>第 ${i + 1} 版 · ${v.passed ? '已验收' : '待验收'}</strong><p>${esc(v.command.slice(0, 140))}</p><small>${esc(v.source)} · ${fmt(v.at)}</small>${i === p.current ? '<p>当前版本</p>' : actions(btn('restore', '恢复此版本', 'light', `data-i="${i}"`))}</article>`,
      )
      .reverse()
      .join('')}`,
  );
}
function download(name, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime })),
    a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function bump(text) {
  const status = $('#copyStatus');
  if (status) status.remove();
  const p = document.createElement('p');
  p.id = 'copyStatus';
  p.setAttribute('role', 'status');
  p.textContent = text;
  modal.prepend(p);
}
async function copy(id) {
  const t = $(id);
  t.focus();
  t.select();
  try {
    await navigator.clipboard.writeText(t.value);
    if (modal.open) bump('已复制');
    else tell('已复制');
  } catch {
    bump('请手动复制选中的文字。');
  }
}
const urlFor = (id) => new URL('./#app=' + id, location.href).href;
function sharePanel() {
  const s = p.share,
    v = active();
  popup(
    '试用链接',
    `<p>任何拿到链接的人都可以运行并查看这份程序。只上传标题和代码，不含笔记与试用数据。请先检查源码中没有隐私或密钥。清除本机站点数据后将无法管理链接。</p>${s ? `<label>已发布第 ${s.index + 1} 版<input readonly id="url" value="${esc(urlFor(s.id))}"></label><small>${s.expires ? fmt(s.expires * 1000) + ' 到期' : '有效至主动撤销'}</small>${actions(btn('copyLink', '复制链接', 'primary'), `<a href="${esc(urlFor(s.id))}" target="_blank" rel="noopener">打开试用</a>`, btn('revoke', '撤销链接', 'quiet'))}` : '<p>暂未发布。</p>'}${v?.passed && (!s || s.index !== p.current) ? `<p>${demo ? '发布后链接有效 24 小时。' : '发布后可随时撤销。'}${s ? '将替换同一链接下的旧版。' : ''}</p>${btn('publish', s ? '更新到当前版本' : '确认发布试用链接', 'primary')}` : ''}`,
  );
}
async function publish() {
  const v = active();
  if (!v?.passed || runtimeError || !ready) throw Error('请等待验收通过的预览成功加载。');
  save();
  if (!$('#conflict').hidden) throw Error(conflictMessage);
  if (memoryOnly) throw Error('浏览器没有足够空间保存链接管理凭据。请先下载作品或释放空间。');
  const old = p.share;
  if (!old) {
    try {
      const reserved = savedSnapshot + ' '.repeat(512);
      localStorage.setItem(key, reserved);
      savedSnapshot = reserved;
    } catch {
      throw Error('保存链接管理凭据需要更多浏览器存储空间。');
    }
  }
  try {
    const result = await request('share', {
      op: 'publish',
      html: v.html,
      title: p.title,
      id: old?.id,
      secret: old?.secret,
    });
    p.share = { ...result, index: p.current };
    save();
    if (memoryOnly && !old) {
      await request('share', { op: 'revoke', id: result.id, secret: result.secret });
      delete p.share;
      throw Error('无法安全保存管理凭据，已撤销本次发布。请检查本机保存状态。');
    }
    render();
    sharePanel();
  } catch (e) {
    if (e.status === 404) {
      delete p.share;
      save();
      sharePanel();
    }
    throw e;
  }
}
async function showShared(id) {
  top.innerHTML = `<div class="bar">${logo}<small>用户作品 · 试用版</small></div>`;
  try {
    if (!/^[a-f0-9]{32}$/.test(id)) throw Error('试用地址不完整。');
    sharing = await request('share', { op: 'read', id });
    sharing.id = id;
    main.innerHTML = `<div class="home"><div class="intro"><div class="overline">别人分享给你的应用</div><h1>${esc(sharing.title)}</h1><p>作品由用户提供，请勿填写密码或隐私信息。试用数据仅保存在此浏览器。</p>${sharing.expires ? `<p>${fmt(sharing.expires * 1000)} 到期</p>` : ''}${btn('launch', '打开试用', 'primary')}</div></div>`;
  } catch (e) {
    main.innerHTML = `<div class="home"><h1>无法打开作品</h1><p>${esc(e.message)}</p><a href="./">返回软件教练</a></div>`;
  }
}
function requireValue(id) {
  const el = $('#' + id);
  if (!el.value.trim()) {
    el.focus();
    throw Error(
      '请先填写「' + (el.parentElement.firstChild.textContent.trim().slice(0, 36) || '本项') + '」。',
    );
  }
  return el.value.trim();
}
async function action(op, b) {
  const i = Number(b.dataset.i);
  if (op === 'close') {
    controller?.abort();
    close();
    return;
  }
  if (op === 'launch') {
    main.innerHTML = '<div id="runtime" hidden></div><div class="public" id="canvas"></div>';
    run(sharing.html, 'shared:' + sharing.id);
    return;
  }
  if (op === 'settings') return settings();
  if (op === 'connect') {
    const choice = $('#provider').value;
    const secret = $('#credential') ? requireValue('credential') : '';
    modelName = $('#model') ? requireValue('model') : '';
    provider = choice;
    apiKey = secret;
    close();
    if (p) render({ viewing: true });
    else header();
    tell('已选择' + providerName());
    return;
  }
  if (op === 'jumpPreview') return $('.viewer').scrollIntoView();
  if (op === 'jumpTest') return $('.lesson').scrollIntoView();
  if (op === 'home') return home();
  if (op === 'independent' || op === 'guided') {
    const draft = $('#idea')?.value;
    home(op === 'independent');
    if (draft) $('#idea').value = draft;
    return;
  }
  if (['create', 'startGuided', 'ledger', 'example', 'startLesson'].includes(op)) {
    const topic =
      op === 'example' ? examples[i] : ['ledger', 'startLesson'].includes(op) ? examples[0] : null;
    const guide = ['startGuided', 'ledger', 'example'].includes(op);
    const idea = topic?.idea || $('#idea').value.trim();
    if (!idea)
      throw Error(
        mode === 3 ? '先说说这次要解决什么新问题。' : '先说说想做什么，也可以点一个示例。',
      );
    const independent = op === 'create' && mode === 3;
    const topicKey = ideaKey(idea);
    if (independent && (!topicKey || projects.some((x) => ideaKey(x.idea) === topicKey)))
      throw Error(
        '请换一个新用途。想一想，这次要帮谁解决什么不同的问题？原来的项目可以在下方继续改版。',
      );
    p = project(idea, independent, { blank: op !== 'startLesson' });
    if (topic) p.title = topic.title;
    if (guide) p.guideDraft = { index: 0 };
    projects.push(p);
    render();
    if (guide) walk(0);
    return;
  }
  if (op === 'report')
    return popup(
      '三次练习摘要',
      `<p>摘要包含本浏览器所有项目的编号、版本、练习方式、提示和结果，不包含你写的文字。下载前请核对。</p><pre>${esc(practiceReport(projects))}</pre>` +
        btn('exportReport', '下载练习摘要', 'primary'),
    );
  if (op === 'exportReport')
    return download('1516软件教练-练习摘要.txt', practiceReport(projects), 'text/plain');
  if (['open', 'openCurrent', 'resume', 'continue', 'retryCurrent'].includes(op)) {
    p = projects.find((x) => x.id === b.dataset.id);
    if (op === 'continue' && p.stage === 'done') revision(p);
    if (op === 'retryCurrent') {
      if (b.dataset.mode === '2') revision(p, true);
      else {
        p = retryProject(p);
        projects.push(p);
      }
    }
    render({ viewing: op !== 'continue' && op !== 'retryCurrent' });
    if (op === 'resume' && inGuide(p)) walk(p.guideDraft.index);
    return;
  }
  const v = active();
  switch (op) {
    case 'walk':
      return walk(p.guideDraft?.index || 0);
    case 'walkNext':
      return walkNext();
    case 'walkBack':
      return walk(p.guideDraft.index - 1);
    case 'pauseGuide':
      if (memoryOnly) throw Error('本次回答尚未保存，请先复制回答。');
      close();
      return home();
    case 'reflect':
      if (v?.passed) return reflectionPanel(v);
      return;
    case 'saveReflection':
      reflect(p, requireValue('support'), requireValue('takeaway'));
      break;
    case 'trial':
      if (v?.passed && independentProject(p)) return trialPanel(v);
      return;
    case 'saveTrial': {
      const outcome = requireValue('outcome');
      if (!v?.passed || !independentProject(p) || !trialOutcomes.includes(outcome))
        throw Error('请先选择试用结果。');
      v.trial = { outcome, observation: requireValue('observation') };
      break;
    }
    case 'planNext':
      for (const f of ['title', 'first', 'steps', 'checks']) p[f] = requireValue(f);
      if (p.mode === 1) p.answer = requireValue('answer');
      checkPlan(p);
      if (p.mode === 1) prepareGuidedCommand();
      p.stage = 'prompt';
      break;
    case 'swapCommand':
      [p.command, p.alternateCommand] = [p.alternateCommand, p.command];
      render();
      $('#command').focus();
      return;
    case 'change':
    case 'retryChange':
      revision(p, op === 'retryChange');
      break;
    case 'retryProject':
      p = retryProject(p);
      projects.push(p);
      break;
    case 'editCheck':
    case 'undoCheck': {
      const row = b.closest('li');
      if (op === 'editCheck') (p.checkDraft ??= {})[i] = '';
      else delete p.checkDraft[i];
      row.innerHTML = checkEditor(v.checks[i], i);
      $('#tips').textContent = tips();
      row.querySelector('textarea, [data-do=editCheck]').focus();
      save();
      return;
    }
    case 'changeNext':
      changeNext(p, requireValue('command'), $('#newCheck').value);
      break;
    case 'cancelChange':
      restore(p, p.current);
      break;
    case 'back':
      if (p.fix) {
        restore(p, p.current);
        render();
        return repairPanel(v);
      }
      // Projects saved on the prompt screen before draft comparison shipped.
      if (p.mode === 1) p.commandBase ??= demonstration(p);
      p.stage = p.mode === 2 ? 'change' : 'plan';
      if (p.stage === 'change') p.checks = v.checks.join('\n');
      break;
    case 'context':
    case 'build': {
      p.command = requireValue('command');
      checkCommand(p);
      save();
      return op === 'context' ? manual('build', true) : invoke('build');
    }
    case 'reviewRule':
    case 'reviewCheck': {
      const field = op === 'reviewRule' ? $('#answer') : $('#checks');
      field.focus();
      field.scrollIntoView({ block: 'center' });
      return;
    }
    case 'hint':
      return invoke('hint');
    case 'manualhint':
      return manual('hint');
    case 'ask':
      return invoke('ask');
    case 'manualask':
      return manual('ask');
    case 'manualbuild':
      return manual('build');
    case 'copyPrompt':
      return copy('#outgoing');
    case 'import':
      return applyAnswer(exchange.type, requireValue('incoming'), '外部 AI · 手动导入');
    case 'replay':
      if (!canReplay()) throw Error('已改动要求，请让模型按你的指令生成。');
      addVersion(p, playback, '记账本教学示范 · 预先生成', true);
      break;
    case 'reload':
      return run(v.html, p.id);
    case 'compare':
    case 'resetComparison':
      return compareVersions(v);
    case 'noteComparison':
      close();
      return $('#observed').focus();
    case 'pass':
      pass(
        p,
        $('#observed').value,
        document.querySelectorAll('.tests :checked').length,
        ready,
        runtimeError,
        $('#confirmedFix')?.checked,
      );
      delete v.verification;
      break;
    case 'repair':
      return repairPanel(v);
    case 'checkWork':
      close();
      $('#canvas iframe')?.focus({ preventScroll: true });
      return $('.viewer').scrollIntoView({ block: 'nearest' });
    case 'fix':
      repairNext(p, requireValue('feedback'), $('#retest').value, $('#error').value);
      delete v.verification;
      break;
    case 'versions':
      return versions();
    case 'restore':
      restore(p, i);
      // Restoring an unfinished version starts a new test of that version.
      delete active().verification;
      break;
    case 'code':
      return popup(
        '单文件网页源码',
        `<pre>${esc(v.html)}</pre>` +
          actions(btn('raw', '下载源码', 'light'), btn('download', '下载可运行 HTML', 'primary')),
      );
    case 'raw':
      return download(p.title + '.html.txt', v.html, 'text/plain');
    case 'download':
      return download(p.title + '.html', standalone(v.html), 'text/html;charset=utf-8');
    case 'notes':
      return notes();
    case 'exportNotes':
      return download(
        p.title + '-开发笔记.txt',
        [
          p.idea,
          p.first,
          p.priorDecisions || '',
          p.answer,
          p.steps,
          ...(p.hints || []).map((h) => lessonName(p, h) + ' · 教练追问\n' + h.text),
          ...p.versions.map((x, j) =>
            [
              `第 ${j + 1} 版 · ${x.source}`,
              practiceLine(x),
              x.command,
              changeNote(x.changes),
              '验收要求',
              ...x.checks,
              '实测',
              testResult(x),
              reflectionNote(x),
              trialNote(x),
            ]
              .filter(Boolean)
              .join('\n'),
          ),
        ].join('\n\n'),
        'text/plain',
      );
    case 'share':
    case 'manage': {
      if (p.share?.expires && p.share.expires <= Date.now() / 1000) {
        try {
          await request('share', { op: 'read', id: p.share.id });
        } catch (e) {
          if (e.status === 404) {
            delete p.share;
            save();
          }
        }
      }
      return sharePanel();
    }
    case 'publish':
      return publish();
    case 'copyLink':
      return copy('#url');
    case 'revoke': {
      try {
        await request('share', { op: 'revoke', id: p.share.id, secret: p.share.secret });
      } catch (e) {
        if (e.status !== 404) throw e;
      }
      delete p.share;
      render();
      tell('试用链接已失效。');
      return;
    }
    default:
      return;
  }
  render();
}
modal.addEventListener('cancel', (e) => {
  e.preventDefault();
  if (pending && !controller) return;
  controller?.abort();
  close();
});
document.addEventListener('click', async (event) => {
  const b = event.target.closest('[data-do]');
  if (!b) return;
  const op = b.dataset.do;
  if (pending) {
    if (op === 'close' && controller) {
      controller.abort();
      close();
    }
    return;
  }
  pending = true;
  try {
    await action(op, b);
  } catch (e) {
    problem(e);
  } finally {
    pending = false;
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'provider') providerFields();
  if (p?.stage === 'test' && e.target.matches('.tests input, #confirmedFix')) {
    active().verification = {
      checked: Array.from(document.querySelectorAll('.tests input'), (el) => el.checked),
      confirmedFix: $('#confirmedFix')?.checked,
    };
    save();
  }
});
document.addEventListener(
  'toggle',
  (e) => {
    if (e.target.id === 'exampleTip' && e.target.open && p?.stage === 'change' && p.practice) {
      p.practice.example = true;
      save();
    }
  },
  true,
);
document.addEventListener('input', (e) => {
  if (!p) return;
  const { id, value } = e.target;
  if (p.stage === 'test' && ['feedback', 'retest', 'error'].includes(id)) {
    const draft = (active().repairInput ??= {});
    draft[id] = value;
    $('[data-do=repair]').textContent = repairLabel(active());
    save();
    $('#repairStatus').textContent = repairStatus(draft);
    return;
  }
  if (id.startsWith('guide-') && p.guideDraft) {
    p.guideDraft[id.slice(6)] = value;
    guideCue();
    save();
    return;
  }
  if (id.startsWith('editCheck-') && p.stage === 'change') {
    p.checkDraft[id.slice(10)] = value;
    $('#tips').textContent = tips();
    save();
    return;
  }
  if (
    ['title', 'first', 'steps', 'answer', 'priorDecisions', 'checks', 'command', 'newCheck'].includes(id)
  )
    p[id] = value;
  else if (id === 'observed') active().observed = value;
  else return;
  const sheet = $('#sheet-' + id);
  if (sheet) {
    if (['steps', 'checks'].includes(id)) sheet.innerHTML = bullets(lines(value));
    else sheet.textContent = value;
  }
  if ($('#tips')) $('#tips').textContent = tips();
  if (id === 'answer' && $('#reviewRule')) {
    $('#reviewRule').textContent = value;
    $('#reviewCue').textContent = reviewCue(value);
  }
  if (id === 'checks' && $('#reviewCheck')) $('#reviewCheck').textContent = lines(value).at(-1) || '';
  if ($('#walkGuide')) $('#walkGuide').hidden = !canWalk(p);
  if (id === 'command' && $('[data-do=replay]')) $('[data-do=replay]').disabled = !canReplay();
  save();
});
async function init() {
  const share =
    new URLSearchParams(location.hash.slice(1)).get('app') ??
    new URL(location.href).searchParams.get('app');
  if (share !== null) return showShared(share);
  try {
    const raw = localStorage.getItem(key);
    const list = JSON.parse(raw || '[]');
    if (!Array.isArray(list)) throw Error();
    projects = list;
    savedSnapshot = raw;
  } catch {
    tell('本地存储不可用，请及时下载作品。');
  }
  try {
    const settings = await request('model', undefined, AbortSignal.timeout(5000));
    if (!Array.isArray(settings.providers)) throw Error();
    config = settings;
  } catch {
    tell('暂时无法连接模型服务，可以手动导入。');
  }
  try {
    browserAI =
      !!window.LanguageModel &&
      ['available', 'downloadable', 'downloading'].includes(await LanguageModel.availability(lmOpts));
  } catch {}
  if (config.enabled) provider = 'server';
  home();
}
// A link can be pasted into the current tab or opened in a separate one.
window.addEventListener('hashchange', (event) => {
  if ([event.oldURL, event.newURL].some((url) => new URL(url).hash.startsWith('#app=')))
    location.reload();
});
init().catch(problem);
