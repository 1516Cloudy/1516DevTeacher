// node --test tests/preview.mjs  (set CHROME_BIN if Chrome is elsewhere)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const chrome = process.env.CHROME_BIN || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(existsSync);

// A tiny app reports its own storage view. No access to the parent DOM is needed.
const app = `<form action="/forbidden"><input required><button><span>计数</span></button>
  <button type="button">普通按钮</button><input type="submit"></form><script>
  const form = document.querySelector('form');
  const clicks = [];
  form.addEventListener('submit', event => {
    event.preventDefault();
    clicks.push(event.submitter);
  });
  const [field, button, ordinary, send] = form.elements;
  button.click();
  field.value = '1';
  ordinary.click();
  button.addEventListener('click', e => e.preventDefault(), {once: true});
  button.click();
  button.querySelector('span').click();
  send.click();
  if (clicks.length !== 2 || clicks[0] !== button || clicks[1] !== send) top.postMessage({count: -1}, '*');
  const count = Number(localStorage.count || 0);
  localStorage.count = count + 1;
  if (localStorage.getItem('host') || window.origin !== 'null') throw Error('项目未隔离');
  top.postMessage({count}, '*');
</script><!-- </script> -->`;

async function check(mount, app) {
  const target = document.querySelector('main');
  localStorage.host = 'private';
  const nextCount = () => new Promise(resolve => {
    function read(event) {
      if (event.origin !== 'null' || !Number.isInteger(event.data?.count)) return;
      window.removeEventListener('message', read);
      resolve(event.data.count);
    }
    window.addEventListener('message', read);
  });
  async function preview(key, expected) {
    const count = nextCount();
    const ready = new Promise((resolve, reject) => mount(target, app, {key, onStatus: resolve, onError: reject}));
    const status = await ready;
    const actual = await count;
    if (actual === -1) throw Error('应用内表单未能正确提交');
    if (status !== 'ready' || actual !== expected) throw Error(`项目 ${key} 未按预期恢复`);
    for (let i = 0; i < 100; i++) {
      const snapshot = localStorage.getItem(`1516:work:v1:${key}`);
      if (snapshot === JSON.stringify([['count', String(expected + 1)]])) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw Error('未保存项目');
  }
  await preview('one', 0);
  await preview('two', 0);
  await preview('one', 1);
  const error = await new Promise(resolve => mount(target, '<script>throw Error("测试报错")</script>', {onError: resolve}));
  if (!error.includes('测试报错')) throw Error(error);
  const blocked = await new Promise(resolve => mount(target, '<img src="/forbidden">', {onError: resolve}));
  if (!blocked.includes('拦截') && !blocked.includes('资源')) throw Error(blocked);
  const frame = document.createElement('iframe');
  frame.src = '/export.html';
  const count = nextCount();
  target.replaceChildren(frame);
  if (await count !== 0) throw Error('导出文件携带了预览数据');
  if (localStorage.host !== 'private') throw Error('主站存储被更改');
}

test('作品预览、隔离、保存、报错与导出', {skip: chrome ? false : '请设置 CHROME_BIN'}, async () => {
  const read = name => readFileSync(new URL(`../web/${name}`, import.meta.url));
  const module = read('preview.js');
  const {standalone} = await import(`data:text/javascript;base64,${module.toString('base64')}`);
  const host = "default-src 'none'; script-src 'self'; frame-src 'self'; connect-src 'self'";
  const pages = new Map([
    ['/', ['text/html', '<main></main><script type="module" src="/check.js"></script>', host]],
    ['/check.js', ['text/javascript', `import {mount} from './preview.js';
      (${check.toString()})(mount, ${JSON.stringify(app)}).then(() => 'ok', String)
        .then(msg => fetch('/report', {method: 'POST', body: msg}));`]],
    ['/preview.js', ['text/javascript', module]],
    ['/runner.html', ['text/html', read('runner.html'), "sandbox allow-scripts; frame-ancestors 'self'"]],
    ['/export.html', ['text/html', standalone(app)]],
  ]);
  let report;
  const result = new Promise(resolve => { report = resolve; });
  const server = createServer((request, response) => {
    if (request.url.startsWith('/forbidden')) report('预览框尝试访问外部资源');
    if (request.url === '/report') {
      let body = '';
      request.setEncoding('utf8').on('data', chunk => body += chunk).on('end', () => report(body));
      return response.writeHead(204).end();
    }
    const page = pages.get(request.url);
    if (!page) return response.writeHead(404).end();
    if (page[2]) response.setHeader('Content-Security-Policy', page[2]);
    response.writeHead(200, {'Content-Type': `${page[0]}; charset=utf-8`}).end(page[1]);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const profile = mkdtempSync(join(tmpdir(), 'teacher-preview-'));
  const child = spawn(chrome, ['--headless', '--disable-background-networking', '--no-first-run',
    `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}/`], {stdio: 'ignore'});
  child.on('error', err => report(err.message));
  const closed = new Promise(resolve => child.once('close', resolve));
  closed.then(() => report('Chrome 提前退出'));
  const timer = setTimeout(() => report('浏览器测试超时'), 15000);
  try {
    assert.equal(await result, 'ok');
  } finally {
    clearTimeout(timer);
    server.close();
    child.kill();
    await closed;
    rmSync(profile, {recursive: true, force: true, maxRetries: 3});
  }
});
