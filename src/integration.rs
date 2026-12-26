//! Exercise the HTTP service, including extraction, cookies, transactions and the
//! actual on-disk database. Each test owns a different temporary workspace.
use crate::{App, db, demo, now, routes};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
    response::Response,
};
use serde_json::{Value, json};
use tempfile::TempDir;
use tower::ServiceExt;

const PASSWORD: &str = "test-only-password";
const BAD: StatusCode = StatusCode::BAD_REQUEST;
const DENIED: StatusCode = StatusCode::FORBIDDEN;

struct Site {
    router: Router,
    dir: TempDir,
}

impl Site {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let router = routes(App::open(dir.path(), true, false).unwrap());
        Self { router, dir }
    }

    async fn send(&self, cookie: &str, payload: Value) -> Response {
        let request = Request::post("/api")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, cookie)
            .header("x-teacher", "1")
            .body(Body::from(payload.to_string()))
            .unwrap();
        self.router.clone().oneshot(request).await.unwrap()
    }

    async fn expect(&self, cookie: &str, payload: Value, status: StatusCode) -> Value {
        let response = self.send(cookie, payload.clone()).await;
        let actual = response.status();
        let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
        assert_eq!(actual, status, "request {payload} returned {body:?}");
        let data: Value = serde_json::from_slice(&body).unwrap();
        if !status.is_success() {
            assert!(data["error"].is_string());
        }
        data
    }

    async fn ok(&self, cookie: &str, payload: Value) -> Value {
        self.expect(cookie, payload, StatusCode::OK).await
    }

    async fn register(&self, name: &str, invite: &str) -> String {
        let res = self.send("", signup(name, invite)).await;
        assert_eq!(res.status(), StatusCode::OK);
        let cookie = res.headers()[header::SET_COOKIE].to_str().unwrap();
        for attr in ["HttpOnly", "SameSite=Strict", "Secure"] {
            assert!(cookie.contains(attr));
        }
        cookie.split(';').next().unwrap().to_owned()
    }

    async fn state(&self, cookie: &str) -> Value {
        self.ok(cookie, json!({"op":"state"})).await
    }

    async fn preview(&self, cookie: &str, draft: &Value) -> Value {
        self.ok(cookie, json!({"op":"preview","draft":draft})).await
    }

    async fn publish(&self, cookie: &str, draft: &Value) {
        let review = self.preview(cookie, draft).await;
        let result = self.ok(cookie, publish(draft, &review)).await;
        assert_eq!(result["version"], draft["base"].as_i64().unwrap() + 1);
    }

    async fn csv(&self, cookie: &str) -> Vec<csv::StringRecord> {
        let response = self.send(cookie, json!({"op":"export"})).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert!(
            response.headers()[header::CONTENT_TYPE]
                .to_str()
                .unwrap()
                .starts_with("text/csv")
        );
        let body = to_bytes(response.into_body(), 1 << 20).await.unwrap();
        csv::Reader::from_reader(&body[..])
            .records()
            .map(|row| row.unwrap())
            .collect()
    }
}

async fn get_public(router: &Router, path: &str, mime: &str) -> Response {
    let response = router
        .clone()
        .oneshot(Request::get(path).body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK, "{path}");
    let headers = response.headers();
    assert_eq!(
        headers[header::CONTENT_TYPE],
        format!("{mime}; charset=utf-8"),
        "{path}"
    );
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert_eq!(headers[header::REFERRER_POLICY], "no-referrer");
    assert!(!headers.contains_key(header::SET_COOKIE));
    response
}

fn check_csp(response: &Response, expected: &[&str]) {
    let policy = response.headers()[header::CONTENT_SECURITY_POLICY]
        .to_str()
        .unwrap();
    let directives = policy.split(';').map(str::trim);
    // Check the first occurrence, as browsers ignore later duplicates.
    for required in expected {
        let name = required.split_whitespace().next();
        let actual = directives
            .clone()
            .find(|d| d.split_whitespace().next() == name);
        assert_eq!(actual, Some(*required), "checking {required} in {policy}");
    }
}

#[tokio::test]
async fn coach_and_legacy_have_distinct_entrypoints_in_both_modes() {
    let site = Site::new();
    let demo = routes(App::open(site.dir.path(), true, true).unwrap());
    for (router, enabled) in [(&site.router, false), (&demo, true)] {
        for (path, script, stylesheet, excluded) in [
            ("/", "coach.js", "coach.css", "app.js"),
            (
                "/?app=0123456789abcdef0123456789abcdef",
                "coach.js",
                "coach.css",
                "app.js",
            ),
            ("/legacy", "app.js", "style.css", "coach.js"),
        ] {
            let response = get_public(router, path, "text/html").await;
            check_csp(
                &response,
                &[
                    "default-src 'none'",
                    "script-src 'self'",
                    "style-src 'self'",
                    "frame-src 'self'",
                    "connect-src 'self'",
                    "frame-ancestors 'none'",
                    "base-uri 'none'",
                    "form-action 'none'",
                ],
            );
            assert!(
                !response.headers()[header::CONTENT_SECURITY_POLICY]
                    .to_str()
                    .unwrap()
                    .contains("sandbox")
            );
            let page = to_bytes(response.into_body(), 65536).await.unwrap();
            let html = std::str::from_utf8(&page).unwrap();
            assert_eq!(html.contains("<body data-demo>"), enabled);
            assert!(html.contains(&format!(r#"src="./{script}""#)));
            assert!(html.contains(&format!(r#"href="./{stylesheet}""#)));
            assert!(!html.contains(excluded));
            if path != "/legacy" {
                assert!(html.contains(r#"type="module""#));
            }
        }
    }
    for (path, mime) in [
        ("/coach.js", "text/javascript"),
        ("/course.js", "text/javascript"),
        ("/playback.js", "text/javascript"),
        ("/preview.js", "text/javascript"),
        ("/app.js", "text/javascript"),
        ("/coach.css", "text/css"),
        ("/style.css", "text/css"),
        ("/devteacher.svg", "image/svg+xml"),
    ] {
        get_public(&site.router, path, mime).await;
    }
}

#[tokio::test]
async fn only_the_preview_runner_has_a_script_only_sandbox() {
    let site = Site::new();
    let response = get_public(&site.router, "/runner.html", "text/html").await;
    check_csp(
        &response,
        &[
            "sandbox allow-scripts",
            "default-src 'none'",
            "script-src 'unsafe-inline'",
            "style-src 'unsafe-inline'",
            "frame-ancestors 'self'",
            "frame-src 'none'",
            "worker-src 'none'",
            "connect-src 'none'",
            "object-src 'none'",
            "form-action 'none'",
            "base-uri 'none'",
            "img-src data:",
        ],
    );
    let headers = response.headers();
    assert_eq!(headers["x-dns-prefetch-control"], "off");
    let permissions = headers["permissions-policy"].to_str().unwrap();
    for feature in [
        "camera",
        "microphone",
        "geolocation",
        "clipboard-read",
        "clipboard-write",
    ] {
        assert!(permissions.contains(&format!("{feature}=()")));
    }
}

#[tokio::test]
async fn demo_is_opt_in_and_expires_only_old_demo_workspaces() {
    let mut site = Site::new();
    let guest = json!({"op":"guest"});
    site.expect("", guest.clone(), DENIED).await;
    let persistent = site.register("自托管主管", "").await;
    let demo = App::open(site.dir.path(), true, true).unwrap();
    let regular = std::mem::replace(&mut site.router, routes(demo.clone()));
    assert!(
        site.ok(&persistent, json!({"op":"initial"}))
            .await
            .is_null()
    );
    let response = site.send("", guest.clone()).await;
    assert_eq!(response.status(), StatusCode::OK);
    let cookie = response.headers()[header::SET_COOKIE].to_str().unwrap();
    assert!(cookie.contains("Max-Age=86400"));
    let first = cookie.split(';').next().unwrap();
    site.expect(first, guest.clone(), BAD).await;
    let user = &site.state(first).await["user"];
    assert_eq!(user["admin"], true);
    site.publish(first, &draft(0, 48, false)).await;
    site.ok(first, json!({"op":"save","draft":draft(1, 24, false)}))
        .await;
    site.ok(first, create(&user["id"], 1, Some(now() - 60)))
        .await;
    site.ok(first, json!({"op":"invite"})).await;
    let second = site.send("", guest).await;
    let second = second.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let other = site.state(second).await;
    assert_ne!(other["user"]["team"], user["team"]);
    assert_eq!(other["tickets"], json!([]));
    let mut conn = demo.connect().unwrap();
    let time = now();
    conn.execute(
        "UPDATE teams SET created_at=? WHERE id=?",
        [time - demo::LIFETIME, user["team"].as_i64().unwrap()],
    )
    .unwrap();
    demo.maintain(&mut conn, time - 1).unwrap();
    assert_eq!(site.state(first).await["tickets"][0]["notified"], true);
    demo.maintain(&mut conn, time).unwrap();
    assert!(site.ok(first, json!({"op":"initial"})).await.is_null());
    assert_eq!(site.state(second).await["user"], other["user"]);
    for table in [
        "events",
        "reminders",
        "tickets",
        "drafts",
        "versions",
        "invites",
    ] {
        let count: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0, "{table}");
    }
    site.router = regular;
    assert_eq!(site.state(&persistent).await["user"]["name"], "自托管主管");
}

fn signup(name: &str, invite: &str) -> Value {
    json!({"op":"register","name":name,"password":PASSWORD,"team":"售后","invite":invite})
}
fn draft(base: i64, hours: i64, adjust: bool) -> Value {
    json!({"base":base,"adjust":adjust,"rules":{"title":"回访台","field":"＋型号","receipt":false,"shared":false,"delegate":false,"hours":hours}})
}
fn publish(draft: &Value, review: &Value) -> Value {
    json!({"op":"publish","draft":draft,"token":review["token"],"confirmed":review["after"]})
}
fn create(owner: &Value, version: i64, due: Option<i64>) -> Value {
    json!({"op":"create","ticket":{"customer":"=1+2","subject":" +问题,测试","extra":"＠型号","owner":owner,"due":due,"version":version}})
}
fn change(id: &Value, rev: i64, action: Value) -> Value {
    json!({"op":"change","id":id,"rev":rev,"action":action})
}
fn ticket<'a>(state: &'a Value, id: &Value) -> &'a Value {
    state["tickets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == *id)
        .unwrap()
}

#[tokio::test]
async fn sessions_and_team_boundaries_apply_to_every_ticket_access() {
    let site = Site::new();
    let no_header = Request::post("/api")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(r#"{"op":"state"}"#))
        .unwrap();
    assert_eq!(
        site.router
            .clone()
            .oneshot(no_header)
            .await
            .unwrap()
            .status(),
        DENIED
    );
    site.expect("", json!({"op":"state"}), StatusCode::UNAUTHORIZED)
        .await;
    let admin = site.register("主管", "").await;
    let other = site.register("别组主管", "").await;
    let code = site.ok(&admin, json!({"op":"invite"})).await;
    let worker = site.register("-员工", code["code"].as_str().unwrap()).await;
    site.expect("", signup("重复使用", code["code"].as_str().unwrap()), BAD)
        .await;
    let owner = &site.state(&admin).await["user"]["id"];
    let employee = &site.state(&worker).await["user"]["id"];
    let outsider = &site.state(&other).await["user"]["id"];
    let first = draft(0, 48, false);
    site.expect(&admin, create(employee, 0, None), BAD).await;
    site.expect(&worker, json!({"op":"invite"}), DENIED).await;
    site.expect(&worker, json!({"op":"save","draft":first}), DENIED)
        .await;
    site.expect(&worker, json!({"op":"preview","draft":first}), DENIED)
        .await;
    site.ok(&admin, json!({"op":"save","draft":first})).await;
    assert_eq!(site.state(&admin).await["draft"], first);
    assert!(site.state(&worker).await["draft"].is_null());
    let review = site.preview(&admin, &first).await;
    site.expect(&worker, publish(&first, &review), DENIED).await;
    site.expect(&other, publish(&first, &review), BAD).await;
    site.ok(&admin, publish(&first, &review)).await;
    site.publish(&other, &first).await;
    site.expect(&admin, create(outsider, 1, None), DENIED).await;
    site.expect(&worker, create(owner, 1, None), DENIED).await;
    let id = &site.ok(&worker, create(employee, 1, None)).await["id"];
    let history = json!({"op":"history","id":id});
    let transfer = change(id, 1, json!({"kind":"transfer","owner":owner}));
    site.expect(&other, history.clone(), DENIED).await;
    site.expect(&other, transfer.clone(), DENIED).await;
    assert_eq!(site.state(&other).await["tickets"], json!([]));
    assert!(site.csv(&other).await.is_empty());
    let rows = site.csv(&worker).await;
    assert_eq!(rows.len(), 1);
    let cells: Vec<_> = rows[0].iter().skip(1).take(5).collect();
    assert_eq!(
        cells,
        ["'=1+2", "'+问题,测试", "'-员工", "'＋型号", "'＠型号"]
    );
    site.expect(
        &admin,
        change(id, 1, json!({"kind":"transfer","owner":outsider})),
        DENIED,
    )
    .await;
    site.expect(&worker, transfer.clone(), DENIED).await;
    site.expect(
        &worker,
        change(id, 1, json!({"kind":"exception","reason":"测试"})),
        DENIED,
    )
    .await;
    site.ok(&admin, transfer).await;
    site.expect(&worker, history.clone(), DENIED).await;
    site.expect(
        &worker,
        change(id, 2, json!({"kind":"feedback","status":"resolved"})),
        DENIED,
    )
    .await;
    assert_eq!(site.state(&worker).await["tickets"], json!([]));
    assert!(site.csv(&worker).await.is_empty());
    assert_eq!(site.ok(&admin, history).await.as_array().unwrap().len(), 2);
    site.ok(&worker, json!({"op":"logout"})).await;
    site.expect(&worker, json!({"op":"state"}), StatusCode::UNAUTHORIZED)
        .await;
}

#[tokio::test]
async fn feedback_checks_and_closed_tickets_survive_relogin() {
    let site = Site::new();
    let admin = site.register("主管", "").await;
    let owner = &site.state(&admin).await["user"]["id"];
    site.publish(&admin, &draft(0, 48, false)).await;
    let id = &site.ok(&admin, create(owner, 1, None)).await["id"];
    let close = |rev| change(id, rev, json!({"kind":"close"}));
    let feedback = |rev, status: &str| change(id, rev, json!({"kind":"feedback","status":status}));
    site.expect(&admin, close(1), BAD).await;
    site.ok(&admin, feedback(1, "received")).await;
    site.expect(&admin, close(2), BAD).await;
    site.expect(&admin, feedback(1, "resolved"), BAD).await;
    site.ok(&admin, feedback(2, "broken")).await;
    site.expect(&admin, close(3), BAD).await;
    site.ok(&admin, feedback(3, "resolved")).await;
    site.ok(&admin, close(4)).await;
    site.expect(&admin, feedback(5, "waiting"), DENIED).await;
    site.ok(&admin, json!({"op":"logout"})).await;
    let response = site
        .send("", json!({"op":"login","name":"主管","password":PASSWORD}))
        .await;
    let cookie = response.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let state = site.state(cookie).await;
    assert_eq!(ticket(&state, id)["closed"], true);
    assert_eq!(ticket(&state, id)["rev"], 5);
    let audit = site.ok(cookie, json!({"op":"history","id":id})).await;
    assert_eq!(audit.as_array().unwrap().len(), 5);
}

#[tokio::test]
async fn publishing_requires_fresh_confirmation_and_preserves_outstanding_work() {
    let site = Site::new();
    let admin = site.register("主管", "").await;
    let owner = &site.state(&admin).await["user"]["id"];
    let first = draft(0, 48, false);
    site.publish(&admin, &first).await;
    let relative = &site.ok(&admin, create(owner, 1, None)).await["id"];
    let fixed = &site.ok(&admin, create(owner, 1, Some(now() + 12000))).await["id"];
    let closed = &site.ok(&admin, create(owner, 1, None)).await["id"];
    site.ok(
        &admin,
        change(closed, 1, json!({"kind":"exception","reason":"重复工单"})),
    )
    .await;
    let notified = &site.ok(&admin, create(owner, 1, None)).await["id"];
    // Age a relative deadline without waiting two days or treating it as fixed.
    let conn = db(&site.dir.path().join("teacher.sqlite3")).unwrap();
    conn.execute(
        "UPDATE tickets SET created=created-180000, due=due-180000 WHERE id=?",
        [notified.as_i64().unwrap()],
    )
    .unwrap();
    let before = site.state(&admin).await;
    assert_eq!(ticket(&before, notified)["notified"], true);
    let future_only = site.preview(&admin, &draft(1, 24, false)).await;
    assert_eq!(future_only["impact"], json!([]));
    let next = draft(1, 24, true);
    let preview = site.preview(&admin, &next).await;
    assert_eq!(preview["notified"], 1);
    assert_eq!(preview["impact"].as_array().unwrap().len(), 1);
    assert_eq!(preview["impact"][0]["id"], *relative);
    let mut wrong = publish(&next, &preview);
    wrong["confirmed"] = preview["before"].clone();
    site.expect(&admin, wrong, BAD).await;
    site.ok(
        &admin,
        change(relative, 1, json!({"kind":"feedback","status":"received"})),
    )
    .await;
    site.expect(&admin, publish(&next, &preview), BAD).await;
    assert_eq!(site.state(&admin).await["version"], 1);
    site.publish(&admin, &next).await;
    let updated = site.state(&admin).await;
    let adjusted = ticket(&updated, relative);
    assert_eq!(
        adjusted["due"].as_i64().unwrap() - adjusted["created"].as_i64().unwrap(),
        86400
    );
    for id in [fixed, closed, notified] {
        assert_eq!(ticket(&before, id), ticket(&updated, id));
    }
    site.expect(&admin, create(owner, 1, None), BAD).await;
    let added = &site.ok(&admin, create(owner, 2, None)).await["id"];
    let mut rollback = draft(2, 48, false);
    rollback["rules"] = updated["versions"][1]["rules"].clone();
    site.publish(&admin, &rollback).await;
    let restored = site.state(&admin).await;
    assert_eq!(restored["version"], 3);
    assert_eq!(restored["rules"], first["rules"]);
    assert_eq!(restored["versions"].as_array().unwrap().len(), 3);
    assert_eq!(restored["tickets"].as_array().unwrap().len(), 5);
    assert_eq!(ticket(&restored, relative), adjusted);
    assert_eq!(ticket(&restored, added)["closed"], false);
    assert_eq!(ticket(&restored, notified)["notified"], true);
    let reminders: i64 = conn
        .query_row("SELECT COUNT(*) FROM reminders", [], |r| r.get(0))
        .unwrap();
    assert_eq!(reminders, 1);
}

#[tokio::test]
async fn rehearsal_matches_live_permissions_after_a_rule_change() {
    let site = Site::new();
    let admin = site.register("主管", "").await;
    let code = site.ok(&admin, json!({"op":"invite"})).await;
    let worker = site.register("小李", code["code"].as_str().unwrap()).await;
    let owner = &site.state(&admin).await["user"]["id"];
    let employee = &site.state(&worker).await["user"]["id"];
    site.publish(&admin, &draft(0, 48, false)).await;
    let id = &site.ok(&worker, create(employee, 1, None)).await["id"];
    site.ok(
        &worker,
        change(id, 1, json!({"kind":"feedback","status":"received"})),
    )
    .await;
    assert_eq!(ticket(&site.state(&worker).await, id)["can_close"], false);
    let mut updated = draft(1, 48, false);
    for flag in ["shared", "delegate", "receipt"] {
        updated["rules"][flag] = json!(true);
    }
    let simulation = site
        .ok("", json!({"op":"rehearse","rules":updated["rules"]}))
        .await;
    let review = site.preview(&admin, &updated).await;
    assert_eq!(review["after"], simulation);
    assert_eq!(review["impact"][0]["changes"].as_array().unwrap().len(), 3);
    site.ok(&admin, publish(&updated, &review)).await;
    let state = site.state(&worker).await;
    assert_eq!(ticket(&state, id)["can_close"], true);
    assert_eq!(ticket(&state, id)["can_transfer"], true);
    site.ok(
        &worker,
        change(id, 2, json!({"kind":"transfer","owner":owner})),
    )
    .await;
    let shared = site.state(&worker).await;
    for permission in ["can_edit", "can_close", "can_transfer"] {
        assert_eq!(ticket(&shared, id)[permission], false);
    }
    let close = change(id, 3, json!({"kind":"close"}));
    site.expect(&worker, close.clone(), DENIED).await;
    site.ok(&admin, close).await;
    assert_eq!(ticket(&site.state(&worker).await, id)["closed"], true);
}

#[tokio::test]
async fn shared_tickets_allow_only_the_assigned_employee_to_act_on_feedback() {
    let site = Site::new();
    let admin = site.register("主管", "").await;
    let code = site.ok(&admin, json!({"op":"invite"})).await;
    let first = site.register("小周", code["code"].as_str().unwrap()).await;
    let code = site.ok(&admin, json!({"op":"invite"})).await;
    let next = site.register("小李", code["code"].as_str().unwrap()).await;
    let mut rules = draft(0, 24, false);
    for flag in ["shared", "delegate", "receipt"] {
        rules["rules"][flag] = json!(true);
    }
    site.publish(&admin, &rules).await;
    let owner = &site.state(&first).await["user"]["id"];
    let target = &site.state(&next).await["user"]["id"];
    let id = &site.ok(&first, create(owner, 1, None)).await["id"];
    let feedback = |rev, status: &str| change(id, rev, json!({"kind":"feedback","status":status}));
    let close = |rev| change(id, rev, json!({"kind":"close"}));

    assert_eq!(ticket(&site.state(&next).await, id)["can_edit"], false);
    site.expect(&next, feedback(1, "received"), DENIED).await;
    site.ok(&first, feedback(1, "broken")).await;
    site.expect(&first, close(2), BAD).await;
    site.ok(
        &first,
        change(id, 2, json!({"kind":"transfer","owner":target})),
    )
    .await;
    site.expect(&next, close(3), BAD).await;
    site.ok(&next, feedback(3, "received")).await;
    site.expect(&first, close(4), DENIED).await;
    site.ok(&next, close(4)).await;
    assert_eq!(ticket(&site.state(&first).await, id)["closed"], true);
}
