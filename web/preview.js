// A trusted shell (runner.html online, an outer document offline) enforces
// frame-src 'none' on its sandboxed srcdoc child, including self-navigation.
const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data:; font-src data:; frame-src 'none'; worker-src 'none'; connect-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
const prefix = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off"><meta http-equiv="Content-Security-Policy" content="${policy}">`;
const limit = 65536;
const mounts = new WeakMap();

// These helpers are embedded in offline downloads. Keep them self-contained.
function quote(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, ch =>
    '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}

function projectStorage(key, limit, alertUser) {
  let warned = false;
  function warn() {
    if (!warned) alertUser('浏览器无法保存项目数据。请检查本地存储权限和剩余空间。');
    warned = true;
  }
  function valid(value) {
    if (typeof value !== 'string' || value.length > limit || new TextEncoder().encode(value).length > limit) return false;
    try {
      const rows = JSON.parse(value);
      return Array.isArray(rows) && rows.length <= 128 && rows.every(row =>
        Array.isArray(row) && row.length === 2 && row.every(part => typeof part === 'string'));
    } catch { return false; }
  }
  return {
    read() {
      try {
        const content = key && localStorage.getItem(key);
        if (valid(content)) return content;
      } catch { warn(); }
      return '[]';
    },
    receive({ kind, value }) {
      if (kind === 'error' && typeof value === 'string' && value.length <= 300) {
        alertUser(`作品运行提示：${value}`);
      } else if (key && kind === 'storage' && valid(value)) {
        try {
          if (value === '[]') localStorage.removeItem(key);
          else localStorage.setItem(key, value);
        } catch { warn(); }
      }
    },
  };
}

// This function runs only in the untrusted inner frame. No platform tokens,
// user identifiers, storage keys, confirmation logic or privileged APIs here.
function bootstrap(initial, limit) {
  'use strict';
  const report = text => parent.postMessage({kind: 'error', value: String(text).slice(0, 280)}, '*');
  window.addEventListener('error', event => {
    if (event.message) report(`脚本出错。${event.message}`);
    else if (event.target !== window) report('资源无法加载，请把图片、样式和脚本直接放进 HTML。');
  }, true);
  window.addEventListener('unhandledrejection', event => {
    report(`异步任务出错。${event.reason?.message || String(event.reason)}`);
  });
  let warned = false;
  document.addEventListener('securitypolicyviolation', () => {
    if (!warned) report('已拦截不允许的操作。请使用离线资源，避免外部请求、跳转或动态执行代码。');
    warned = true;
  });
  // The sandbox also prevents native submit events. Run the app's local
  // handlers for submit buttons without granting form or navigation access.
  window.addEventListener('click', event => {
    if (event.defaultPrevented) return;
    const submitter = event.target?.closest?.('button,input');
    const form = submitter?.form;
    if (!form || !['submit', 'image'].includes(submitter.type) || submitter.matches(':disabled')) return;
    event.preventDefault();
    if (!form.noValidate && !submitter.formNoValidate && !form.reportValidity()) return;
    form.dispatchEvent(new SubmitEvent('submit', {bubbles: true, cancelable: true, submitter}));
  });
  // CSP connect-src alone does not constrain all peer-connection APIs.
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection']) {
    if (name in window) Object.defineProperty(window, name, {value: undefined, configurable: false, writable: false});
  }
  let records = new Map(JSON.parse(initial));
  let pending = false;
  let snapshot = initial;
  function commit(next) {
    const content = JSON.stringify([...next]);
    if (next.size > 128 || content.length > limit || new TextEncoder().encode(content).length > limit) {
      report('本项目最多保存 128 项、合计 64 KiB 的数据。请清理部分数据后重试。');
      throw new DOMException('存储空间不足', 'QuotaExceededError');
    }
    records = next;
    snapshot = content;
    if (!pending) {
      pending = true;
      queueMicrotask(() => {
        pending = false;
        parent.postMessage({kind: 'storage', value: snapshot}, '*');
      });
    }
  }
  const api = Object.assign(Object.create(null), {
    key(index) { return [...records.keys()][Number(index) >>> 0] ?? null; },
    getItem(k) { return records.get(String(k)) ?? null; },
    setItem(k, v) { commit(new Map(records).set(String(k), String(v))); },
    removeItem(k) { const next = new Map(records); if (next.delete(String(k))) commit(next); },
    clear() { commit(new Map()); },
  });
  const storage = new Proxy(api, {
    get(target, k) {
      if (k === 'length') return records.size;
      return k in target ? target[k] : records.get(k);
    },
    set(target, k, value) { api.setItem(k, value); return true; },
    deleteProperty(target, k) { api.removeItem(k); return true; },
    ownKeys() { return [...records.keys()]; },
    has(target, key) { return key === 'length' || key in target || records.has(key); },
    getOwnPropertyDescriptor(target, k) {
      if (records.has(k)) return { configurable: true, enumerable: true, writable: true, value: records.get(k) };
    },
  });
  Object.defineProperty(window, 'localStorage', {value: storage, configurable: false, writable: false});
  document.currentScript.remove();
}

function parts(html) {
  if (typeof html !== 'string') throw new TypeError('请提供单文件 HTML 源码。');
  return [prefix + '<script>(' + bootstrap.toString() + ')(', `,${limit});</script>` + html];
}

export function mount(container, html, {key, onStatus = () => {}, onError = () => {}} = {}) {
  mounts.get(container)?.();
  const [before, after] = parts(html);
  const frame = document.createElement('iframe');
  frame.title = '作品预览';
  frame.className = 'teacher-preview';
  frame.width = frame.height = '100%';
  frame.setAttribute('frameborder', '0');
  frame.sandbox = 'allow-scripts';
  frame.referrerPolicy = 'no-referrer';
  frame.src = new URL('./runner.html', import.meta.url).href;
  let port, closed = false, ready = false;
  const active = () => !closed && frame.parentNode === container;
  const storage = projectStorage(key == null || key === '' ? null : `1516:work:v1:${key}`, limit, onError);
  const timeout = setTimeout(() => {
    if (!active() || ready) return;
    cleanup();
    onError('预览加载超时。请检查运行页是否可访问，以及作品中是否存在阻塞脚本。');
  }, 15000);
  function connect(event) {
    if (!active() || !event.isTrusted || event.source !== frame.contentWindow || event.origin !== 'null'
      || event.data !== '1516:runner:v1' || event.ports.length !== 1) return;
    window.removeEventListener('message', connect);
    port = event.ports[0];
    port.onmessage = ({ data }) => {
      if (!active() || !data) return;
      if (data.kind === 'ready') {
        if (ready) return;
        ready = true;
        clearTimeout(timeout);
        onStatus('ready');
      } else storage.receive(data);
    };
    port.postMessage(before + quote(storage.read()) + after);
  }
  function cleanup() {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    window.removeEventListener('message', connect);
    port?.close();
    frame.remove();
    mounts.delete(container);
  }
  mounts.set(container, cleanup);
  window.addEventListener('message', connect);
  container.replaceChildren(frame);
  return cleanup;
}

function offline(before, after, key, limit) {
  const storage = projectStorage(key, limit, text => {
    const notice = document.getElementById('notice');
    notice.textContent = text;
    notice.hidden = false;
  });
  const frame = document.createElement('iframe');
  frame.title = '应用内容';
  frame.sandbox = 'allow-scripts';
  frame.referrerPolicy = 'no-referrer';
  frame.srcdoc = before + quote(storage.read()) + after;
  window.addEventListener('message', event => {
    if (event.isTrusted && event.origin === 'null' && event.source === frame.contentWindow && event.data)
      storage.receive(event.data);
  });
  document.body.append(frame);
}

export function standalone(html) {
  const [before, after] = parts(html);
  const id = crypto.getRandomValues(new Uint32Array(4)).join('-');
  // Never interpolate untrusted markup directly into the host, including closing
  // tags, comments or script delimiters. No preview data is included in exports.
  return `${prefix}<title>我的应用</title>
<style>html,body,iframe{width:100%;height:100%;margin:0;border:0;display:block}body{display:flex;flex-direction:column}iframe{min-height:0;flex:1}#notice{margin:0;padding:10px;background:#fff3d2;color:#5e3612;font:14px/1.6 system-ui;overflow-wrap:anywhere}</style></head>
<body><p id="notice" role="status" hidden></p><script>
${quote.toString()}
${projectStorage.toString()}
(${offline.toString()})(${quote(before)},${quote(after)},"1516:offline:${id}",${limit});
</script></body></html>`;
}
