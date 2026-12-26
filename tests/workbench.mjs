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

// Exercise the actual UI and sandbox using a fresh profile. The two manual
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
  async function click(op) {
    const el = button(op);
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
    for (const item of checks) item.click();
    fill('observed', note);
    // The sandbox's ready signal can arrive after its frame appears.
    await until(() => {
      if (button('download')) return true;
      check($('#runtime')?.hidden, '预览出现异常');
      button('pass')?.click();
      return false;
    }, '未能通过验收');
  }
  async function home(expected) {
    await click('home');
    check(
      document.querySelectorAll('.track li').length === 3 &&
        document.querySelectorAll('.track .passed').length === expected,
      `课程进度应为 ${expected}`,
    );
  }
  async function answer(html) {
    fill('incoming', html);
    await click('import');
    check(!$('#modal').open && button('pass'), '手动导入未转到验收');
  }
  await until(() => button('startLesson'), '工作台未能加载');
  await click('startLesson');
  await click('planNext');
  await click('replay');
  await accept(3, '记账本示范已载入，核对三项要求');
  await home(0);
  check(
    $('.track li').textContent.includes('示范已验收') && $('.track li:nth-child(2).now'),
    '示范验收后应提示改版，不能冒充真实生成',
  );
  await click('open');
  await click('change');
  const modify = '增加一键清空按钮，保留原有的记账和合计功能。';
  const test = '点击清空后，记录清空且合计归零';
  fill('command', modify);
  fill('newCheck', test);
  await click('changeNext');
  await click('build');
  const outgoing = $('#outgoing')?.value;
  check(
    [modify, test, playback].every((part) => outgoing?.includes(part)),
    '改版指令缺少历史源码或新增要求',
  );
  const changed = playback.replace(
    '</body>',
    `<button onclick="localStorage.clear();renderRecords([]);calculateTotal([])">清空</button></body>`,
  );
  await answer(changed);
  await accept(4, '检查原来的三项功能和新增清空操作');
  await home(2);
  check($('.track li').textContent.includes('示范已验收'), '应保留第一版的示范标记');

  check(button('create').textContent.includes('独立做新项目'), '改版后应默认进入独立开发');
  fill('idea', '做一个随手计数器，给运动次数计数');
  await click('create');
  check(!$('#steps').value && !$('#checks').value && !button('walk'), '独立练习不应预填步骤或验收项');
  fill('title', '运动计数');
  fill('first', '显示次数，按按钮累加');
  fill('steps', '显示零次\n按一次加一');
  fill('checks', '打开时是零\n点两下显示二');
  await click('planNext');
  fill('command', '加一个计数按钮，初始显示零，点击数字增加一');
  await click('build');
  check(!$('#outgoing').value.includes(playback), '独立项目误带上一个项目的源码');
  fill('incoming', changed);
  await click('import');
  check($('#modal').open && $('#issue').textContent, '独立开发不应允许复用旧作品');
  const counter =
    '<!doctype html><html><body><button onclick="this.textContent=Number(this.textContent)+1">0</button></body></html>';
  await answer(counter.replace('>0<', '>1<'));
  await click('repair');
  const feedback = '打开后显示一，应该从零开始。';
  fill('feedback', feedback);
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
  await answer(counter);
  await accept(2, '初始为零，点击两次显示二');
  await click('trial');
  await click('saveTrial');
  check($('#issue').textContent && $('#modal').open, '不可默认填报他人已完成');
  $('#outcome').value = '提示后完成';
  fill('observation', '帮忙找到计数按钮后能自己完成。');
  await click('saveTrial');
  await click('notes');
  check($('#modal').textContent.includes('帮忙找到计数按钮'), '笔记缺少试用观察');
  await click('close');
  await home(3);
  check($('.next').textContent.includes('提示后完成'), '自测和他人试用结果应分开');
  check(document.querySelectorAll('.shelf .project').length === 2, '未保留两个项目');
  await click('guided');
  fill('idea', '想在面试时控制每道题的时间');
  await click('create');
  await click('walk');
  fill('guide-scope', '帮助练习面试');
  fill('guide-action', '按下开始按钮');
  fill('guide-result', '显示经过的秒数');
  await click('walkNext');
  fill('guide-rule', '超过一分钟提醒');
  await click('close');
  await home(3);
  await click('open');
  await click('walk');
  check($('#guide-rule')?.value === '超过一分钟提醒', '分步回答应能中途保存');
  await click('walkNext');
  fill('guide-storage', '关闭后不保留');
  await click('walkNext');
  fill('guide-normal', '开始后两秒显示 2');
  fill('guide-edge', '经过 61 秒时出现提醒');
  await click('walkNext');
  check(!$('#modal').open && $('#steps').value.includes('关闭后不保留'), '需求方案缺少数据决定');
  await click('planNext');
  check(
    $('#command').value.includes('超过一分钟提醒') && $('#command').value.includes('61 秒'),
    '开发指令缺少学员的规则或测试',
  );
  await home(3);
  const key = '1516:teacher:projects:v2';
  const projects = JSON.parse(localStorage.getItem(key));
  projects[0].title = '另一个标签页保存的标题';
  const newer = JSON.stringify(projects);
  localStorage.setItem(key, newer);
  await click('open');
  check(!$('#conflict').hidden && localStorage.getItem(key) === newer, '旧标签页覆盖了新内容');
}

test(
  '工作台从示范、手动改版到独立开发与修复',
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
