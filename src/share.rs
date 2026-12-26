//! Trial links are read capabilities. The separate write capability is returned
//! only to the publisher. Serve untrusted HTML as JSON, never as a document.
use crate::{App, Error, Result};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const HTML_LIMIT: usize = 100 * 1024;
const BODY_LIMIT: usize = 256 * 1024;
const DEMO_LIMIT: i64 = 1024;
const HOSTED_LIMIT: i64 = 4096;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Publish {
        title: String,
        html: String,
        id: Option<String>,
        secret: Option<String>,
    },
    Revoke {
        id: String,
        secret: String,
    },
    Read {
        id: String,
    },
}

fn connect(app: &App) -> Result<Connection> {
    let path = app.path.with_file_name(if app.demo {
        "shares-demo.sqlite3"
    } else {
        "shares.sqlite3"
    });
    let db = crate::db(&path)?;
    // A hard page limit backs up the per-file and active-link quotas.
    db.pragma_update(
        None,
        "max_page_count",
        if app.demo { 65_536 } else { 262_144 },
    )?;
    db.pragma_update(None, "secure_delete", true)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS shares (
            id TEXT PRIMARY KEY, secret_hash BLOB NOT NULL,
            title TEXT NOT NULL, html TEXT NOT NULL, expires INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS shares_expiry ON shares(expires) WHERE expires > 0;",
    )?;
    Ok(db)
}

fn purge(db: &Connection, time: i64) -> Result<()> {
    db.execute(
        "DELETE FROM shares WHERE expires > 0 AND expires <= ?",
        [time],
    )?;
    Ok(())
}

pub fn expire(app: &App, time: i64) -> Result<()> {
    if app.demo {
        purge(&connect(app)?, time)?;
    }
    Ok(())
}

fn token() -> Result<String> {
    let mut bytes = [0; 16];
    getrandom::getrandom(&mut bytes).map_err(|_| Error::internal())?;
    Ok(format!("{:032x}", u128::from_be_bytes(bytes)))
}

fn digest(secret: &str) -> [u8; 32] {
    Sha256::digest(secret.as_bytes()).into()
}

fn missing() -> Error {
    Error(
        StatusCode::NOT_FOUND,
        "试用链接不存在、已到期或已撤销".into(),
    )
}

// The immediate transaction keeps verification and the subsequent edit atomic.
fn authorize(tx: &Transaction<'_>, id: &str, secret: &str, time: i64) -> Result<()> {
    let valid = tx
        .query_row(
            "SELECT secret_hash = ? FROM shares WHERE id = ? AND (expires = 0 OR expires > ?)",
            params![digest(secret), id, time],
            |row| row.get::<_, bool>(0),
        )
        .optional()?
        .ok_or_else(missing)?;
    if !valid {
        return Err(Error::denied("操作密钥不正确，无法修改或撤销试用链接"));
    }
    Ok(())
}

fn check_capacity(tx: &Transaction<'_>, demo: bool, time: i64) -> Result<()> {
    if demo {
        purge(tx, time)?;
    }
    let limit = if demo { DEMO_LIMIT } else { HOSTED_LIMIT };
    let count: i64 = tx.query_row("SELECT COUNT(*) FROM shares", [], |row| row.get(0))?;
    if count >= limit {
        return Err(Error(
            StatusCode::TOO_MANY_REQUESTS,
            "试用链接已达容量上限，请稍后再试".into(),
        ));
    }
    Ok(())
}

fn publish(
    db: &mut Connection,
    demo: bool,
    title: &str,
    html: &str,
    id: Option<String>,
    secret: Option<String>,
) -> Result<Value> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 80 || title.chars().any(char::is_control) {
        return Err(Error::bad("请填写 1 至 80 个字符的作品标题"));
    }
    if html.len() > HTML_LIMIT {
        return Err(Error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "HTML 文件不能超过 100 KiB".into(),
        ));
    }
    // This is a format check, not a sanitizer. The preview sandbox is mandatory.
    if html.contains('\0')
        || !html
            .split_once('<')
            .is_some_and(|(_, rest)| rest.contains('>'))
    {
        return Err(Error::bad("请提供单个 UTF-8 HTML 文件的内容"));
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let time = crate::now();
    let expires = if demo {
        time + crate::demo::LIFETIME
    } else {
        0
    };
    let (id, secret) = match (id, secret) {
        (None, None) => {
            check_capacity(&tx, demo, time)?;
            let (id, secret) = (token()?, token()?);
            tx.execute(
                "INSERT INTO shares(id, secret_hash, title, html, expires) VALUES (?, ?, ?, ?, ?)",
                params![id, digest(&secret), title, html, expires],
            )?;
            (id, secret)
        }
        (Some(id), Some(secret)) => {
            authorize(&tx, &id, &secret, time)?;
            tx.execute(
                "UPDATE shares SET title = ?, html = ?, expires = ? WHERE id = ?",
                params![title, html, expires, id],
            )?;
            (id, secret)
        }
        _ => return Err(Error::bad("更新试用链接时需要同时提供链接编号和操作密钥")),
    };
    tx.commit()?;
    Ok(json!({"id":id, "secret":secret, "expires":expires}))
}

fn respond(app: &App, request: Request) -> Result<Value> {
    let mut db = connect(app)?;
    match request {
        Request::Read { id } => db
            .query_row(
                "SELECT title, html, expires FROM shares
                 WHERE id = ? AND (expires = 0 OR expires > ?)",
                params![id, crate::now()],
                |row| {
                    Ok(json!({
                        "title": row.get::<_, String>(0)?,
                        "html": row.get::<_, String>(1)?,
                        "expires": row.get::<_, i64>(2)?,
                    }))
                },
            )
            .optional()?
            .ok_or_else(missing),
        Request::Revoke { id, secret } => {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            authorize(&tx, &id, &secret, crate::now())?;
            tx.execute("DELETE FROM shares WHERE id = ?", [id])?;
            tx.commit()?;
            Ok(json!({}))
        }
        Request::Publish {
            title,
            html,
            id,
            secret,
        } => publish(&mut db, app.demo, &title, &html, id, secret),
    }
}

async fn api(
    State(app): State<App>,
    headers: HeaderMap,
    body: std::result::Result<Json<Request>, JsonRejection>,
) -> Result<Json<Value>> {
    if headers.get("x-teacher").map(|h| h.as_bytes()) != Some(b"1") {
        return Err(Error::denied("请在应用内操作"));
    }
    // Do not echo the request, which can contain the publisher's write key.
    let Json(request) = body.map_err(|err| {
        let status = err.status();
        let message = match status {
            StatusCode::PAYLOAD_TOO_LARGE => "请求不能超过 256 KiB",
            StatusCode::UNSUPPORTED_MEDIA_TYPE => "请使用 application/json",
            _ => "试用链接请求格式不正确",
        };
        Error(status, message.into())
    })?;
    tokio::task::spawn_blocking(move || respond(&app, request).map(Json))
        .await
        .map_err(|_| Error::internal())?
}

pub fn router() -> Router<App> {
    Router::new()
        .route(
            "/share",
            post(api).fallback(|| async {
                Error(StatusCode::METHOD_NOT_ALLOWED, "请使用 POST 请求".into())
            }),
        )
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{Body, to_bytes},
        http::{Request as HttpRequest, header},
    };
    use tower::ServiceExt;

    fn create() -> Value {
        json!({"op":"publish", "title":"记账本", "html":"<button>新增</button>"})
    }

    fn call(app: &App, payload: Value) -> Result<Value> {
        respond(app, serde_json::from_value(payload).unwrap())
    }

    #[test]
    fn only_the_publisher_can_update_renew_and_revoke() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::open(dir.path(), true, true).unwrap();
        let start = crate::now();
        let first = call(&app, create()).unwrap();
        let (id, secret) = (&first["id"], &first["secret"]);
        for token in [id, secret] {
            let text = token.as_str().unwrap();
            assert_eq!(text.len(), 32);
            assert!(
                text.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            );
        }
        assert_ne!(id, secret);
        assert!(
            (start + 86400..=crate::now() + 86400).contains(&first["expires"].as_i64().unwrap())
        );
        let read = json!({"op":"read", "id":id});
        let mut update = json!({"op":"publish", "id":id, "title":"第二版", "html":"<p>合计</p>"});
        assert_eq!(
            call(&app, update.clone()).unwrap_err().0,
            StatusCode::BAD_REQUEST
        );
        let other_key = call(&app, create()).unwrap()["secret"].clone();
        update["secret"] = other_key.clone();
        for op in [
            update.clone(),
            json!({"op":"revoke", "id":id, "secret":other_key}),
        ] {
            assert_eq!(call(&app, op).unwrap_err().0, StatusCode::FORBIDDEN);
        }
        assert_eq!(
            call(&app, read.clone()).unwrap(),
            json!({
                "title":"记账本", "html":"<button>新增</button>", "expires":first["expires"]
            })
        );
        let near_expiry = crate::now() + 120;
        connect(&app)
            .unwrap()
            .execute(
                "UPDATE shares SET expires=? WHERE id=?",
                params![near_expiry, id.as_str().unwrap()],
            )
            .unwrap();
        update["secret"] = secret.clone();
        let next = call(&app, update.clone()).unwrap();
        assert_eq!(&next["id"], id);
        assert_eq!(&next["secret"], secret);
        assert!(next["expires"].as_i64().unwrap() > near_expiry);
        assert_eq!(
            call(&app, read.clone()).unwrap(),
            json!({
                "title":"第二版", "html":"<p>合计</p>", "expires":next["expires"]
            })
        );
        let revoke = json!({"op":"revoke", "id":id, "secret":secret});
        call(&app, revoke.clone()).unwrap();
        for op in [read, update, revoke] {
            assert_eq!(call(&app, op).unwrap_err().0, StatusCode::NOT_FOUND);
        }
    }

    #[test]
    fn expired_links_are_unusable_before_cleanup_and_hosted_shares_are_separate() {
        let dir = tempfile::tempdir().unwrap();
        let demo = App::open(dir.path(), true, true).unwrap();
        let hosted = App::open(dir.path(), true, false).unwrap();
        let item = call(&demo, create()).unwrap();
        let saved = call(&hosted, create()).unwrap();
        assert_eq!(saved["expires"], 0);
        let read = json!({"op":"read", "id":item["id"]});
        let persistent = json!({"op":"read", "id":saved["id"]});
        assert_eq!(
            call(&demo, persistent.clone()).unwrap_err().0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            call(&hosted, read.clone()).unwrap_err().0,
            StatusCode::NOT_FOUND
        );
        let db = connect(&demo).unwrap();
        let time = crate::now();
        db.execute("UPDATE shares SET expires=?", [time]).unwrap();
        let mut update = create();
        update["id"] = item["id"].clone();
        update["secret"] = item["secret"].clone();
        for op in [
            read,
            update,
            json!({"op":"revoke", "id":item["id"], "secret":item["secret"]}),
        ] {
            let error = call(&demo, op).unwrap_err();
            assert_eq!((error.0, error.1), (StatusCode::NOT_FOUND, missing().1));
        }
        let count = || {
            db.query_row("SELECT COUNT(*) FROM shares", [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        expire(&demo, time - 1).unwrap();
        assert_eq!(count(), 1);
        expire(&demo, time).unwrap();
        assert_eq!(count(), 0);
        expire(&hosted, i64::MAX).unwrap();
        assert_eq!(call(&hosted, persistent).unwrap()["title"], "记账本");
    }

    #[test]
    fn capacity_is_reclaimed_when_a_link_expires() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::open(dir.path(), true, true).unwrap();
        let db = connect(&app).unwrap();
        db.execute(
            "WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < ?)
             INSERT INTO shares SELECT n, zeroblob(32), 'test', '<p/>', ? FROM seq",
            params![DEMO_LIMIT, crate::now() + 86400],
        )
        .unwrap();
        assert_eq!(
            call(&app, create()).unwrap_err().0,
            StatusCode::TOO_MANY_REQUESTS
        );
        db.execute("UPDATE shares SET expires = 1 WHERE id = '1'", [])
            .unwrap();
        // Only one of two simultaneous creations can claim the last free slot.
        let gate = std::sync::Barrier::new(2);
        let results = std::thread::scope(|scope| {
            let attempt = || {
                gate.wait();
                call(&app, create())
            };
            let other = scope.spawn(attempt);
            [attempt(), other.join().unwrap()]
        });
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert_eq!(
            results.into_iter().find_map(Result::err).unwrap().0,
            StatusCode::TOO_MANY_REQUESTS
        );
    }

    #[tokio::test]
    async fn http_requires_the_header_and_enforces_separate_json_and_html_limits() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::open(dir.path(), true, true).unwrap();
        let route = crate::routes(app);
        let publish =
            |html: String| json!({"op":"publish", "title":"网页", "html":html}).to_string();
        let limit = format!("<p>{}</p>", "a".repeat(HTML_LIMIT - 7));
        for (header_value, mime, body, expected) in [
            (
                "0",
                "application/json",
                create().to_string(),
                StatusCode::FORBIDDEN,
            ),
            (
                "1",
                "text/plain",
                create().to_string(),
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
            ),
            ("1", "application/json", "{".into(), StatusCode::BAD_REQUEST),
            (
                "1",
                "application/json",
                publish(limit.clone()),
                StatusCode::OK,
            ),
            (
                "1",
                "application/json",
                publish(limit + "中"),
                StatusCode::PAYLOAD_TOO_LARGE,
            ),
            (
                "1",
                "application/json",
                " ".repeat(BODY_LIMIT) + "{}",
                StatusCode::PAYLOAD_TOO_LARGE,
            ),
        ] {
            let req = HttpRequest::post("/share")
                .header("x-teacher", header_value)
                .header(header::CONTENT_TYPE, mime)
                .body(Body::from(body))
                .unwrap();
            let res = route.clone().oneshot(req).await.unwrap();
            assert_eq!(res.status(), expected);
            assert_eq!(res.headers()[header::CONTENT_TYPE], "application/json");
            assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
            assert_eq!(res.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
            let bytes = to_bytes(res.into_body(), 2048).await.unwrap();
            let reply: Value = serde_json::from_slice(&bytes).unwrap();
            if !expected.is_success() {
                assert!(reply["error"].is_string());
            }
        }
    }
}
