"use strict";
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const main = $("#main"),
  nav = $("#nav"),
  dialog = $("#dialog"),
  demo = document.body.hasAttribute("data-demo");
dialog.addEventListener("close", () => {
  if (!dialog.open) dialog.replaceChildren();
});
const esc = (text) =>
  String(text ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const fmt = (ts) =>
  new Date(ts * 1000).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const sample = {
  customer: "客户 A17",
  subject: "更换电源后，设备还是会重启",
  owner: "小周",
  extra: "H2 桌面机",
};
const initial = {
  title: "售后回访台",
  field: "产品型号",
  shared: false,
  delegate: false,
  receipt: false,
  hours: 48,
};
const labels = ["还原一单", "分配权限", "判断结单", "约定回访", "验收发布"];
const cases = [
  "还没回复，员工尝试结单",
  "客户只说收到了，员工尝试结单",
  "客户确认已解决，员工尝试结单",
  "客户说“还是坏的”，员工尝试结单",
  "转给同事后，原负责人查看此单",
  "员工转交自己负责的工单",
  "未单独约定时的提醒",
];
const feedback = {
  waiting: "暂未回复",
  received: "收到待试",
  resolved: "确认已解决",
  broken: "未解决 · 处理中",
};
let userState,
  draft,
  review,
  results,
  step = 0,
  view = "coach",
  example = { ...sample },
  role = "owner",
  response = "received",
  hours = 24,
  timer;
let filter = "open",
  query = "",
  source = "sample",
  generation = 0;
const config = () => draft.rules;
const item = (op, label, cls = "", data = "") =>
  `<button type="button" class="${cls}" data-op="${op}" ${data}>${label}</button>`;
const field = (label, name, value = "", max = 64, opts = "") =>
  `<label>${esc(label)}<input name="${name}" maxlength="${max}" value="${esc(value)}" ${opts}></label>`;
function message(text) {
  const n = $("#notice");
  n.textContent = text;
  n.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (n.hidden = true), 4500);
}
function report(err) {
  if (userState && err.status === 401) {
    dialog.close();
    userState = null;
    query = "";
    filter = "open";
    reset();
    main.replaceChildren();
    coach().catch((e) => message(e.message));
  }
  if (dialog.open && $("#issue")) $("#issue").textContent = err.message;
  else message(err.message);
}
function modal(title, body) {
  dialog.innerHTML = `<div class="split"><h2 id="modal-title">${title}</h2>${item("dismiss", "×", "close", 'aria-label="关闭"')}</div>${body}<p class="error" role="alert" id="issue"></p>`;
  if (!dialog.open) dialog.showModal();
}
async function api(op, extra = {}) {
  const res = await fetch("./api", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Teacher": "1" },
    body: JSON.stringify({ op, ...extra }),
  });
  if (op === "export" && res.ok) return res.blob();
  const data = await res
    .json()
    .catch(() => ({ error: "请检查填写的信息，刷新后再试" }));
  if (!res.ok) {
    const err = new Error(data.error || "服务暂时不可用");
    err.status = res.status;
    throw err;
  }
  return data;
}
function reset() {
  draft = userState?.draft
    ? structuredClone(userState.draft)
    : {
        rules: { ...(userState?.rules || initial) },
        base: userState?.version || 0,
        adjust: false,
      };
  review = null;
  step = 0;
  source = "sample";
  example = { ...sample };
  role = "owner";
  response = "received";
  hours = 24;
}
function header() {
  const u = userState?.user;
  if (demo) {
    $("#guest-entry").innerHTML =
      `访客退出后无法登录找回。${!u && step !== 4 ? item("guest", "免注册试用", "primary") : ""}`;
  }
  nav.innerHTML = u
    ? `${item("board", "回访台", view === "board" ? "active" : "")}${u.admin ? item("coach", "搭建应用", view === "coach" ? "active" : "") : ""}${item("team", "团队与说明", view === "team" ? "active" : "")}${item("logout", "退出", "quiet")}`
    : `${item("join", "加入团队")}${item("login", "登录", "outline")}`;
}
async function start() {
  userState = await api("initial");
  reset();
  if (userState && (userState.version || !userState.user.admin)) return board();
  return coach();
}
async function guest() {
  if (!demo || userState) return;
  const checked = $$('#publish [name="case"]').map((box) =>
    box.checked ? box.value : null,
  );
  const bar = $("header");
  bar.inert = main.inert = true;
  try {
    await api("guest");
    userState = await api("state");
    header();
    if (step < 4) {
      // Keep partially entered examples and the local CSV column mapping intact.
      $(".actions.end").insertAdjacentHTML("beforeend", item("save", "保存草稿"));
      $("main footer").textContent =
        `演练工单只在当前页面使用。${userState.user.team_name}`;
    }
    if (config().title.trim() && config().field.trim())
      await api("save", { draft });
    if (step === 4) {
      await coach();
      // Keep only confirmations whose outcomes still match the server preview.
      $$('#publish [name="case"]').forEach((box, i) => {
        box.checked = checked[i] === box.value;
      });
    }
    message("已进入临时工作区。访客退出后无法登录找回。");
  } finally {
    bar.inert = main.inert = false;
  }
}
function auth(kind) {
  const mode =
    kind === "login" ? "登录" : kind === "join" ? "加入团队" : "创建工作区";
  modal(
    mode,
    `<p>${kind === "join" ? "请向主管领取一次性邀请码。" : kind === "register" ? "你将成为团队主管。发布应用后即可邀请同事。" : "使用当前服务上的团队账号。"}</p><form id="account" data-kind="${kind}">
 ${kind === "register" ? field("团队名称", "team", "", 60, "required") : kind === "join" ? field("邀请码", "invite", "", 32, 'required minlength="32"') : ""}
 ${field("用户名", "name", "", 32, 'required autocomplete="username"')}${field("密码 · 至少 8 位", "password", "", 128, `type="password" required minlength="8" autocomplete="${kind === "login" ? "current-password" : "new-password"}"`)}
 <button class="primary">${mode}</button></form><div class="actions">${kind !== "login" ? item("login", "已有账号，去登录") : ""}${kind !== "register" ? item("register", "新建团队") : ""}${kind !== "join" ? item("join", "使用邀请码") : ""}</div>`,
  );
}
async function login(form) {
  const kind = form.dataset.kind,
    body = Object.fromEntries(new FormData(form));
  if (kind === "login") await api("login", body);
  else await api("register", { invite: "", team: "", ...body });
  dialog.close();
  userState = await api("state");
  filter = "open";
  query = "";
  if (kind === "register" && view === "coach" && draft.base === 0) {
    await api("save", { draft });
    return coach();
  }
  const trial =
    kind === "login" &&
    userState.user.admin &&
    view === "coach" &&
    (step > 0 ||
      source !== "sample" ||
      Object.keys(initial).some((key) => config()[key] !== initial[key]))
      ? { draft, step, source, example, response, hours }
      : null;
  reset();
  if (userState.version || !userState.user.admin) board();
  else await coach();
  if (trial) {
    modal(
      "继续刚才的试做吗？",
      `<p>把“${esc(trial.draft.rules.title)}”的规则带到${esc(userState.user.team_name)}。保存或进入验收时会替换团队草稿，正式版保持不变。</p><div class="actions"><button type="button" id="resume" class="primary">继续试做</button>${item("dismiss", "保留原工作区", "outline")}</div>`,
    );
    $("#resume").onclick = () => {
      dialog.close();
      ({ draft, step, source, example, response, hours } = trial);
      draft.base = userState.version;
      coach().catch(report);
    };
  }
}
const choice = (name, value, title, hint) =>
  `<label class="choice"><input type="radio" name="${name}" value="${value}" ${String(name === "adjust" ? draft.adjust : config()[name]) === String(value) ? "checked" : ""}><span><b>${title}</b>${hint ? `<small>${hint}</small>` : ""}</span></label>`;
function question() {
  const r = config();
  switch (step) {
    case 0:
      return `<h1>最近哪件事漏掉了？</h1><p>从一次漏回访开始，做出团队能用的回访台。</p>
 <div class="tabs">${[
   ["sample", "先用示例"],
   ["story", "讲一次经历"],
   ["csv", "导入 CSV"],
 ]
   .map(([k, v]) =>
     item("source", v, k === source ? "active" : "", `data-value="${k}"`),
   )
   .join("")}</div>
 ${source === "story" ? `<label>用一句话描述发生的事<textarea id="story" maxlength="300" placeholder="例如，客户 A17 换了电源还会重启，小周忘了回访。">${example.subject === sample.subject ? "" : esc(example.subject)}</textarea></label><small>这段话将作为问题描述。请补上代号和负责人。</small>` : source === "csv" ? `<label>选一份已脱敏的 CSV<input type="file" id="csv" accept=".csv,text/csv"></label><small>读取首条记录，用于演练。支持 UTF-8，最多 256 KB。不会上传表格或创建真实工单。</small><div id="mapping"></div>` : ""}
 <div class="grid">${field("应用名称", "title", r.title, 32)}${field("自定义字段名", "field", r.field, 20)}</div>
 <details ${source === "sample" ? "" : "open"}><summary>修改演练工单</summary><div class="grid">${field("客户代号", "customer", example.customer)}${field("负责人", "owner", example.owner, 32)}</div>${source === "story" ? "" : field("遇到的问题", "subject", example.subject, 300)}${field("附加信息", "extra", example.extra, 100)}</details>`;
    case 1:
      return `<h1>${esc(example.owner)}请假，谁能转交？</h1><p>先定谁能操作，再决定谁能看到这张单。</p>${choice("delegate", false, "只由主管转交", "员工需要联系主管交接")}${choice("delegate", true, "员工也能转交自己的单", "接手后由新负责人继续处理")}<h3>其他同事能看这张单吗？</h3>${choice("shared", false, "仅负责人和主管可看")}${choice("shared", true, "全组可看，其他同事只读")}`;
    case 2:
      return `<h1>“收到了，明天试。”</h1><p>客户这样回复，现在能结单吗？</p>${choice("receipt", false, "继续回访", "客户明确说已解决，才能结单")}${choice("receipt", true, "收到就可以结单", "员工明确选了“收到待试”或“确认已解决”")}<aside>如果客户说“还是坏的”呢？<br>这时仍要处理。切换反馈试一下，任何回复都不会自动结单。</aside>`;
    case 3:
      return `<h1>隔多久再问一次？</h1><p>按自然小时计算。周五下午发出方案，24 小时后就是周六下午。暂不支持工作日历。</p>${choice("hours", 24, "24 小时后提醒", "次日同一时间")}${choice("hours", 48, "48 小时后提醒", "两天后同一时间")}${draft.base ? `<h3>哪些工单采用这次提醒时间？</h3>${choice("adjust", false, "只对新工单生效")}${choice("adjust", true, "也调整未提醒的在途工单", "保留手动约定时间和已发提醒")}` : ""}`;
  }
}
function panel() {
  const r = config(),
    canSee = role !== "other" || results[4] === "允许",
    canAct = role !== "other",
    allowed = results[Object.keys(feedback).indexOf(response)] === "允许";
  const why = [
    "你给工单加了一个字段。改名后，旧单仍会保留原来的字段和值。",
    "能看和能改是两种权限。交接以后，原负责人不能再修改。",
    "反馈记录的是事实，结单是另一项操作。主管可以写下理由，仅对一单例外放行。",
    "单独约定的时间优先。已关闭的单会离开待办。",
  ][step];
  return `<div class="split"><strong class="kicker">演练区</strong><small>示例数据 · 不会通知同事</small></div>
 <h2>${esc(r.title || "未命名应用")}</h2><div class="tabs">${[
   ["owner", example.owner || "负责人"],
   ["other", "其他同事"],
   ["admin", "主管"],
 ]
   .map(([k, v]) =>
     item("role", esc(v), role === k ? "active" : "", `data-value="${k}"`),
   )
   .join("")}</div>
 <div class="paper">${
   canSee
     ? `<div class="split"><small>回访单 #001</small><span class="tag">${feedback[response]}</span></div><h3>${esc(example.subject || "待填写问题")}</h3>
 <dl><dt>客户</dt><dd>${esc(example.customer || "待填写")}</dd><dt>负责人</dt><dd>${esc(example.owner || "待填写")}</dd><dt>${esc(r.field || "字段")}</dt><dd>${esc(example.extra || "—")}</dd><dt>下次回访</dt><dd>登记后 ${r.hours} 小时</dd></dl>
 ${canAct ? `<label>模拟客户反馈<select id="response">${options(feedback, response)}</select></label>` : ""}
 ${step === 3 ? `<label>模拟时钟<select id="hours">${options({ 0: "刚发出方案", 24: "24 小时后", 48: "48 小时后" }, hours)}</select></label><aside>${hours >= r.hours ? (role === "admin" ? "已进入主管逾期列表" : "负责人收到一条站内提醒") : "提醒时间还没到"}</aside>` : ""}
 <div class="actions">${item("tryclose", "试着结单", "primary", canAct && allowed ? "" : "disabled")}${item("trytransfer", "试着转交", "outline", role === "admin" || (role === "owner" && r.delegate) ? "" : "disabled")}</div>
 <small>${!canAct ? "同事只有查看权限" : allowed ? "可以结单，完成后停止提醒。" : response === "broken" ? "问题还在，继续处理。" : "还没得到必要确认，保留回访。"}</small>`
     : "<h3>同事看不到这张单</h3><p>转交后，原负责人也无法打开旧链接。</p>"
 }</div>
 <details open class="tip"><summary>教练提示</summary><p>${why}</p></details>`;
}
function options(obj, selected) {
  return Object.entries(obj)
    .map(
      ([id, label]) =>
        `<option value="${esc(id)}" ${String(selected) === id ? "selected" : ""}>${esc(label)}</option>`,
    )
    .join("");
}
function overview(r) {
  return `<dl><dt>应用</dt><dd>${esc(r.title)}</dd><dt>附加字段</dt><dd>${esc(r.field)}</dd><dt>查看</dt><dd>${r.shared ? "全组可见" : "仅本人和主管"}</dd><dt>转交</dt><dd>${r.delegate ? "负责人或主管" : "仅主管"}</dd><dt>结单</dt><dd>${r.receipt ? "收到或已解决" : "确认已解决"}</dd><dt>提醒</dt><dd>登记后 ${r.hours} 小时</dd></dl>`;
}
function acceptance() {
  const delta = review?.impact || [],
    changed = review?.before,
    enter = demo
      ? item("guest", "免注册试用并继续", "primary") + item("register", "创建工作区")
      : item("register", "创建工作区并继续", "primary");
  return `<section class="work"><h1>逐条核对，再交给团队</h1><p>勾选你认可的结果。不同意时，可以返回上一步修改。</p>
 <form id="publish">${cases.map((label, i) => `<label class="case"><input type="checkbox" name="case" value="${esc(results[i])}" required><span>${label}</span><b>${changed && changed[i] !== results[i] ? `<s>${esc(changed[i])}</s> → ` : ""}${esc(results[i])}</b></label>`).join("")}
 <div class="actions">${item("back", "上一步", "outline")}${userState ? `<button class="primary" ${review?.unmodified ? "disabled" : ""}>发布第 ${draft.base + 1} 版</button>` : enter}${userState ? "" : item("login", "登录")}</div>
 <small>${review?.unmodified ? "规则和提醒都没变，无需重复发布。" : userState ? "发布后，员工即可使用。旧版本会保留。" : demo ? "免注册试用会保留当前草稿。访客退出后无法登录找回。" : "注册后请按团队实际情况核对一次。"}</small></form></section>
 <section class="preview"><div class="split"><b>本次变更</b><span class="tag">跨团队隔离检查通过</span></div>${overview(config())}
 <div class="paper"><h3>${review ? `${delta.length} 张工单受影响` : "首次发布"}</h3><p>权限和结单条件对所有工单即时生效。提醒时间${draft.adjust ? "也会调整未提醒的相对时间工单" : "只用于新单"}。</p>
 ${review ? `<p>其他 ${review.total - delta.length} 张不变。已发提醒 ${review.notified} 条，不会重复发。</p>` : ""}${delta.map((x) => `<small>#${x.id} ${esc(x.customer)} · ${esc(x.changes.join("、"))}</small>`).join("")}</div></section>`;
}
async function coach() {
  view = "coach";
  header();
  const serial = ++generation;
  const reviewing = step === 4 && userState;
  const data = reviewing
    ? await api("preview", { draft })
    : await api("rehearse", { rules: config() });
  if (serial !== generation || view !== "coach") return;
  review = reviewing ? data : null;
  results = reviewing ? review.after : data;
  main.innerHTML = `<div class="track">${labels.map((name, i) => item("step", `<span>${i < step ? "✓" : i + 1}</span>${name}`, i === step ? "current" : i < step ? "done" : "", `data-index="${i}" ${i > step ? "disabled" : ""}`)).join("")}</div>
 <div class="layout">${step === 4 ? acceptance() : `<section class="work"><div class="split"><strong class="kicker">回访应用搭建</strong><small>${draft.base ? `第 ${draft.base} 版 · 修改草稿` : "试做第一版"}</small></div>${question()}<div class="actions end">${step ? item("back", "上一步", "outline") : ""}${item("next", step === 3 ? "查看影响并验收" : "下一步", "primary")}${userState ? item("save", "保存草稿") : ""}</div></section><section class="preview" id="preview">${panel()}</section>`}</div>
 <footer>演练工单只在当前页面使用。${userState ? esc(userState.user.team_name) : "试做无需注册。"}</footer>`;
}
const memberName = (id) =>
  userState.members.find((m) => m.id === id)?.name || "未分配";
const members = (ids, selected) =>
  options(
    Object.fromEntries(
      ids.map((m) => [m.id, m.name + (m.admin ? " · 主管" : "")]),
    ),
    selected,
  );
function board() {
  view = "board";
  header();
  const { user: u, rules: r, version: v, tickets } = userState;
  main.innerHTML = `<section class="page"><div class="split"><div><strong class="kicker">${esc(u.team_name)} · ${esc(u.name)}${u.admin ? "（主管）" : ""}</strong><h1>${esc(r.title)}</h1></div><div class="actions">${item("refresh", "刷新")}${v ? item("export", "导出 CSV", "outline") + item("new", "登记工单", "primary") : ""}</div></div>
 ${
   !v
     ? `<p>主管发布第一版后，团队就可以登记工单。</p>${u.admin ? item("coach", "继续搭建", "primary") : ""}`
     : `<div class="split tools"><div class="tabs">${[
         ["open", "待回访"],
         ["mine", "我的待办"],
         [
           "late",
           `已到期 ${tickets.filter((t) => !t.closed && t.notified).length}`,
         ],
         ["closed", "已结单"],
       ]
         .map(([k, l]) =>
           item("filter", l, k === filter ? "active" : "", `data-value="${k}"`),
         )
         .join(
           "",
         )}</div><input type="search" aria-label="搜索工单" id="search" placeholder="搜索客户、问题或负责人" value="${esc(query)}"></div><div id="list"></div><footer>第 ${v} 版 · ${r.hours} 自然小时后提醒 · 最近更新 ${fmt(userState.now)}</footer>`
 }</section>`;
  if (v) list();
}
function list() {
  const u = userState.user;
  const rows = userState.tickets.filter(
    (t) =>
      (filter === "closed"
        ? t.closed
        : !t.closed &&
          (filter === "mine"
            ? t.owner === u.id
            : filter === "late"
              ? t.notified
              : true)) &&
      [t.customer, t.subject, t.extra, memberName(t.owner)]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  $("#list").innerHTML = rows.length
    ? rows
        .map(
          (t) =>
            `<button class="line" data-op="detail" data-id="${t.id}"><span><small>#${t.id} · ${esc(t.customer)}</small><b>${esc(t.subject)}</b></span><span>${esc(memberName(t.owner))}</span><span>${feedback[t.status]}</span><span class="${!t.closed && t.notified ? "late" : ""}">${t.closed ? "已结单" : `${t.notified ? "已到期 · " : ""}${fmt(t.due)}`}</span><span>›</span></button>`,
        )
        .join("")
    : `<div class="empty"><h2>${query ? "没找到匹配的工单" : filter === "open" ? "还没有待回访的工单" : "这个列表暂时为空"}</h2><p>${query ? "试试更短的关键词。" : filter === "open" ? "登记客户代号和遇到的问题，系统会按约定时间提醒。" : "切换列表查看其他工单。"}</p></div>`;
}
function newTicket() {
  const { rules: r, user: u, members: m } = userState;
  modal(
    "登记工单",
    `<p>请使用客户代号，避免填写敏感信息。</p><form id="new">${field("客户代号", "customer", "", 64, "required")}${field("遇到的问题", "subject", "", 300, "required")}${field(r.field, "extra", "", 100)}<label>交给谁处理<select name="owner">${members(u.admin ? m : [u], u.id)}</select></label><label>约定回访时间（可选）<input type="datetime-local" name="due"></label><small>留空时，在登记 ${r.hours} 小时后提醒。</small><button class="primary">保存工单</button></form>`,
  );
}
async function detail(id) {
  const hist = await api("history", { id });
  const t = userState.tickets.find((x) => x.id === id);
  if (!t) return;
  const others = userState.members.filter((m) => m.id !== t.owner);
  modal(
    `回访单 #${id}`,
    `<div id="record" data-id="${id}"><h3>${esc(t.customer)} · ${esc(t.subject)}</h3><p>${esc(t.label)} · ${esc(t.extra || "未填")}</p><p>${esc(memberName(t.owner))} 负责 · ${t.closed ? "已结单" : fmt(t.due) + " 回访"}</p>
 ${
   t.can_edit
     ? `<label>客户实际反馈<select id="status">${options(feedback, t.status)}</select></label><div class="actions">${item("feedback", "保存反馈", "primary")}${item("close", "按规则结单", "outline", t.can_close ? "" : "disabled")}</div><small id="reason">${t.can_close ? "已符合结单条件，结单后会停止提醒。" : t.status === "broken" ? "客户反馈仍未解决，继续处理。" : "请先保存满足规则的反馈。"}</small>
 <details><summary>修改回访时间</summary><form id="schedule"><label>新约定<input type="datetime-local" name="due" required></label><button class="outline">重新安排</button></form></details>
 ${t.can_transfer ? `<details><summary>转交工单</summary>${others.length ? `<form id="transfer"><label>新负责人<select name="owner">${members(others)}</select></label><button class="outline">确认转交</button></form>` : "<p>先通过“团队与说明”邀请同事。</p>"}</details>` : ""}
 ${userState.user.admin ? `<details><summary>仅此单例外结单</summary><form id="exception">${field("写明理由，不改变团队规则", "reason", "", 160, "required")}<button class="danger">记录例外并结单</button></form></details>${item("edit", "这里应该怎样处理？修改团队规则")}` : ""}`
     : `<p>${feedback[t.status]} · ${t.closed ? "已结单" : "只有负责人和主管可编辑"}</p>`
 }
 <h3>处理记录</h3>${hist.map((h) => `<p class="event">${esc(h.event.replace(/UNIX (\d+)/, (_, n) => fmt(Number(n))))}<small>${esc(h.name)} · ${fmt(h.at)}</small></p>`).join("")}</div>`,
  );
}
async function change(action) {
  const id = Number($("#record").dataset.id),
    t = userState.tickets.find((x) => x.id === id);
  await api("change", { id, rev: t.rev, action });
  dialog.close();
  await refresh();
  if (action.kind === "feedback") await detail(id);
  message("处理记录已保存");
}
function team() {
  view = "team";
  header();
  const { user: u, rules: r, members: m, version: v, versions } = userState;
  main.innerHTML = `<div class="layout team"><section class="work"><strong class="kicker">${esc(u.team_name)} · ${esc(u.name)}</strong><h1>团队与说明</h1><h3>团队成员</h3>${m.map((p) => `<div class="member split"><span>${esc(p.name)}${p.id === u.id ? "（你）" : ""}</span>${p.admin ? '<span class="tag">主管</span>' : u.admin ? item("handoff", "交接主管权限", "quiet", `data-id="${p.id}"`) : "员工"}</div>`).join("")}
 ${u.admin ? `<div class="actions">${item("invite", "生成邀请码", "primary")}${item("coach", "搭建应用", "outline")}</div><small>同事在同一个服务地址打开“加入团队”。邀请码 24 小时内可用一次。</small><h3>发布记录</h3>${versions.map((h) => `<details><summary>第 ${h.version} 版 · ${fmt(h.at)} · ${esc(h.by)}</summary>${overview(h.rules)}${cases.map((c, i) => `<small>${c} · ${esc(h.cases[i])}</small>`).join("")}${v !== h.version ? item("restore", "以此版规则重新验收", "outline", `data-id="${h.version}"`) : ""}</details>`).join("") || "<p>还没有发布记录。</p>"}` : ""}</section>
 <section class="preview guide"><div class="split"><strong class="kicker">操作说明</strong>${v ? item("print", "打印或另存 PDF", "outline") : ""}</div><h2>${esc(r.title)} · ${v ? `第 ${v} 版` : "待发布"}</h2>${overview(r)}<div class="paper"><h3>怎样处理一张单</h3><ol><li>登记客户代号和问题，按需填写${esc(r.field)}。单独约定的回访时间优先。</li><li>查看“我的待办”。到期后有站内提醒，联系客户后选择反馈并保存。</li><li>${r.receipt ? "收到待试或确认已解决后可结单" : "只有客户确认已解决后才能结单"}。还有问题时保留在处理中。</li><li>${r.delegate ? "负责人可自行转交" : "请主管转交工单"}。主管如需例外结单，必须留下单独的理由，不影响其他单。</li></ol><p>如需查看某张单的例外理由，打开已结单列表并查看处理记录。</p></div></section></div>`;
}
async function refresh() {
  userState = await api("state");
  if (view === "team") team();
  else board();
}
function download(blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "回访记录.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function validate() {
  const r = config();
  if (!r.title.trim() || !r.field.trim()) throw Error("请填写应用名称和字段名");
  if (
    !example.customer.trim() ||
    !example.owner.trim() ||
    !example.subject.trim()
  )
    throw Error("请补全演练工单的客户、负责人和问题");
}
async function click(b) {
  const { op, value } = b.dataset;
  const id = Number(b.dataset.id);
  switch (op) {
    case "guest":
      return guest();
    case "login":
    case "register":
    case "join":
      return auth(op);
    case "dismiss":
      return dialog.close();
    case "logout":
      await api("logout");
      userState = null;
      query = "";
      filter = "open";
      reset();
      return coach();
    case "step":
      step = Number(b.dataset.index);
      break;
    case "source":
      if (source === value) return;
      source = value;
      example =
        source === "sample"
          ? { ...sample }
          : { customer: "", subject: "", owner: "", extra: "" };
      break;
    case "back":
      step--;
      break;
    case "next":
      validate();
      if (step === 3 && userState) await api("save", { draft });
      if (role === "other") role = "owner";
      step++;
      break;
    case "save":
      validate();
      await api("save", { draft });
      return message("草稿已保存，正式版未改变");
    case "role":
      role = value;
      $("#preview").innerHTML = panel();
      return;
    case "tryclose":
      return modal(
        "演练通过",
        "<p>这张单可以结单，将离开待办并停止提醒。演练不会修改正式工单。</p>" +
          item("dismiss", "继续演练", "primary"),
      );
    case "trytransfer":
      role = "other";
      $("#preview").innerHTML = panel();
      return message(
        `已模拟转交。原负责人现在${config().shared ? "只能查看" : "无法查看"}这张单。`,
      );
    case "board":
      view = "board";
      return refresh();
    case "filter":
      filter = value;
      return board();
    case "team":
      view = "team";
      return refresh();
    case "refresh":
      return refresh();
    case "coach":
    case "edit": {
      const ticketId = op === "edit" ? Number($("#record").dataset.id) : null;
      dialog.close();
      userState = await api("state");
      if (!userState.user.admin) return board();
      reset();
      if (ticketId) {
        const t = userState.tickets.find((x) => x.id === ticketId);
        if (!t || t.closed) return board();
        example = {
          customer: `工单 #${t.id}`,
          subject: t.subject,
          owner: memberName(t.owner),
          extra: t.label === config().field ? t.extra : "",
        };
        response = t.status;
        step = 2;
        message(
          `正在演练工单 #${t.id} 的反馈。修改规则需重新验收，原单保持不变。`,
        );
      }
      break;
    }
    case "restore":
      reset();
      draft.rules = {
        ...userState.versions.find((h) => h.version === id).rules,
      };
      step = 3;
      message(`已载入第 ${id} 版规则。重新发布后才会生效。`);
      break;
    case "invite": {
      const { code } = await api("invite");
      return modal(
        "邀请码已生成",
        `<p>把下面的代码私下交给一位同事。请在 24 小时内使用。</p><input aria-label="邀请码" readonly value="${esc(code)}"><div class="actions">${item("copy", "复制邀请码", "primary")}</div>`,
      );
    }
    case "copy":
      await navigator.clipboard.writeText($("dialog input").value);
      b.textContent = "已复制";
      return;
    case "handoff":
      return modal(
        "确认交接主管权限？",
        `<p>${esc(memberName(id))} 将成为主管。你将转为员工，未使用的邀请码立即失效。</p>${item("handoffConfirm", "确认交接", "danger", `data-id="${id}"`)}`,
      );
    case "handoffConfirm":
      await api("handoff", { target: id });
      dialog.close();
      return start();
    case "print":
      return window.print();
    case "export":
      return download(await api("export"));
    case "new":
      return newTicket();
    case "detail":
      return detail(id);
    case "feedback":
      return change({ kind: "feedback", status: $("#status").value });
    case "close":
      return change({ kind: "close" });
    default:
      return;
  }
  await coach();
  window.scrollTo(0, 0);
}
async function submit(f) {
  const data = Object.fromEntries(new FormData(f));
  switch (f.id) {
    case "account":
      return login(f);
    case "publish":
      await api("publish", {
        draft,
        token: review.token,
        confirmed: new FormData(f).getAll("case"),
      });
      userState = await api("state");
      reset();
      board();
      message(`第 ${userState.version} 版已生效。可以登记${demo ? "虚构" : "正式"}工单了。`);
      return;
    case "new":
      await api("create", {
        ticket: {
          ...data,
          version: userState.version,
          owner: Number(data.owner),
          due: data.due ? new Date(data.due).getTime() / 1000 : null,
        },
      });
      dialog.close();
      filter = "open";
      query = "";
      await refresh();
      return message("工单已登记");
    case "transfer":
      return change({ kind: "transfer", owner: Number(data.owner) });
    case "schedule":
      return change({
        kind: "reschedule",
        due: new Date(data.due).getTime() / 1000,
      });
    case "exception":
      return change({ kind: "exception", reason: data.reason });
  }
}
function parseCSV(text) {
  const rows = [[]];
  let cell = "",
    quote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quote && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quote = !quote;
    } else if (!quote && [",", "\r", "\n"].includes(ch)) {
      rows.at(-1).push(cell.trim());
      cell = "";
      if (ch !== ",") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        if (rows.length === 2) return rows;
        rows.push([]);
      }
    } else cell += ch;
  }
  if (quote) throw Error("CSV 引号没有闭合");
  rows.at(-1).push(cell.trim());
  return rows;
}
async function csvInput(file) {
  if (!file) return;
  if (file.size > 262144) throw Error("请提供不超过 256 KB 的脱敏示例");
  const [headers, row] = parseCSV(await file.text());
  if (!row || row.length !== headers.length || headers.length > 64)
    throw Error("请检查 CSV 的表头和第一条数据，最多 64 列");
  const names = {
    customer: "客户代号",
    subject: "遇到的问题",
    owner: "负责人",
    extra: "附加信息",
  };
  const opts = {
    "-1": "不使用该列",
    ...headers.map(
      (h, i) =>
        `${i + 1} · ${h.slice(0, 30)}${/姓名|手机|证件|邮箱|电话|地址|密码/.test(h) ? "（请检查隐私）" : ""}`,
    ),
  };
  $("#mapping").innerHTML =
    "<p>仅选择已脱敏的列，检查下方预览。</p>" +
    Object.entries(names)
      .map(
        ([key, label]) =>
          `<label>${label}<select data-map="${key}">${options(
            opts,
            headers.findIndex(
              (x) =>
                x === (key === "extra" ? config().field : label) ||
                (key === "subject" && x === "问题"),
            ),
          )}</select></label>`,
      )
      .join("");
  for (const select of $$("[data-map]")) {
    const fill = () => {
      const key = select.dataset.map,
        input = $(`[name="${key}"]`);
      input.value = (row[Number(select.value)] || "")
        .replace(/[\r\n\t]/g, " ")
        .slice(0, input.maxLength);
      example[key] = input.value;
      $("#preview").innerHTML = panel();
    };
    select.onchange = fill;
    fill();
  }
}
document.addEventListener("input", (e) => {
  const t = e.target;
  if (t.id === "search") {
    query = t.value;
    list();
    return;
  }
  if (view !== "coach" || dialog.open || !$("#preview")) return;
  if (t.id === "story") example.subject = t.value.replace(/[\n\r]/g, " ");
  else if (["title", "field"].includes(t.name)) config()[t.name] = t.value;
  else if (Object.hasOwn(example, t.name)) example[t.name] = t.value;
  else return;
  $("#preview").innerHTML = panel();
});
async function changed(t) {
  if (t.id === "csv") return csvInput(t.files[0]);
  if (t.id === "status") {
    $('[data-op="close"]').disabled = true;
    $("#reason").textContent = "请先保存新的反馈。";
    return;
  }
  if (!$("#preview")) return;
  if (t.id === "response") response = t.value;
  else if (t.id === "hours") hours = Number(t.value);
  else if (t.type === "radio") {
    if (t.name === "adjust") draft.adjust = t.value === "true";
    else
      config()[t.name] =
        t.name === "hours" ? Number(t.value) : t.value === "true";
    const seq = ++generation;
    const next = await api("rehearse", { rules: config() });
    if (seq !== generation || !$("#preview")) return;
    results = next;
  } else return;
  $("#preview").innerHTML = panel();
  if (["response", "hours"].includes(t.id)) $("#" + t.id)?.focus();
}
document.addEventListener("change", (e) => changed(e.target).catch(report));
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-op]");
  if (!b || b.disabled) return;
  b.disabled = true;
  click(b)
    .catch(report)
    .finally(() => (b.disabled = false));
});
document.addEventListener("submit", (e) => {
  e.preventDefault();
  const b = e.submitter;
  if (b) b.disabled = true;
  submit(e.target)
    .catch(report)
    .finally(() => {
      if (b) b.disabled = false;
    });
});
setInterval(async () => {
  if (
    view === "board" &&
    !dialog.open &&
    !document.hidden &&
    document.activeElement?.id !== "search"
  ) {
    try {
      const next = await api("state");
      if (
        view === "board" &&
        !dialog.open &&
        document.activeElement?.id !== "search"
      ) {
        userState = next;
        board();
      }
    } catch (e) {
      report(e);
    }
  }
}, 30000);
start().catch((err) => {
  main.textContent = "工作区暂时无法打开，请刷新后重试。";
  report(err);
});
