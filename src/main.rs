mod auth;
mod workflow;
use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    env,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use workflow::{Draft, Rules};

#[derive(Debug)]
struct Error(StatusCode, String);
impl Error {
    fn bad(msg: &str) -> Self {
        Self(StatusCode::BAD_REQUEST, msg.into())
    }
    fn auth(msg: &str) -> Self {
        Self(StatusCode::UNAUTHORIZED, msg.into())
    }
    fn denied(msg: &str) -> Self {
        Self(StatusCode::FORBIDDEN, msg.into())
    }
    fn internal() -> Self {
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "服务暂时不可用，请稍后重试".into(),
        )
    }
}
impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        eprintln!("SQLite error: {:?}", e.sqlite_error_code());
        Self::internal()
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}
type Result<T> = std::result::Result<T, Error>;
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
fn db(path: &Path) -> Result<Connection> {
    let c = Connection::open(path)?;
    c.busy_timeout(Duration::from_secs(10))?;
    c.pragma_update(None, "foreign_keys", true)?;
    Ok(c)
}
fn init(path: &Path) -> Result<()> {
    let c = db(path)?;
    c.pragma_update(None, "journal_mode", "WAL")?;
    auth::init(&c)?;
    workflow::init(&c)?;
    workflow::tick(&c, now())
}
#[derive(Clone)]
struct App {
    path: PathBuf,
    secure: bool,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Register {
        name: String,
        password: String,
        team: String,
        invite: String,
    },
    Login {
        name: String,
        password: String,
    },
    Logout,
    Initial,
    State,
    Invite,
    Handoff {
        target: i64,
    },
    Rehearse {
        rules: Rules,
    },
    Save {
        draft: Draft,
    },
    Preview {
        draft: Draft,
    },
    Publish {
        draft: Draft,
        token: String,
        confirmed: Vec<String>,
    },
    Create {
        ticket: workflow::NewTicket,
    },
    Change {
        id: i64,
        rev: i64,
        action: workflow::Change,
    },
    History {
        id: i64,
    },
    Export,
}
fn cookie(headers: &HeaderMap) -> &str {
    headers
        .get(header::COOKIE)
        .and_then(|s| s.to_str().ok())
        .and_then(|s| s.split(';').find_map(|p| p.trim().strip_prefix("teacher=")))
        .unwrap_or("")
}
fn respond(c: &Connection, token: &str, req: Request, secure: bool) -> Result<Response> {
    use Request::*;
    let session = |key: &str| {
        let h = format!(
            "teacher={key}; Path=/; HttpOnly; SameSite=Strict; Max-Age={}{}",
            if key.is_empty() { 0 } else { 604800 },
            if secure { "; Secure" } else { "" }
        );
        ([(header::SET_COOKIE, h)], Json(json!({}))).into_response()
    };
    let time = now();
    match req {
        Rehearse { rules } => return Ok(Json(workflow::rehearse(&rules)?).into_response()),
        Register {
            name,
            password,
            team,
            invite,
        } => {
            return Ok(session(&auth::register(
                c, &name, &password, &team, &invite,
            )?));
        }
        Login { name, password } => return Ok(session(&auth::login(c, &name, &password)?)),
        Logout => {
            auth::logout(c, token)?;
            return Ok(session(""));
        }
        _ => {}
    }
    let u = match auth::current(c, token) {
        Err(Error(StatusCode::UNAUTHORIZED, _)) if matches!(req, Initial) => {
            return Ok(Json(Value::Null).into_response());
        }
        result => result?,
    };
    workflow::tick(c, time)?;
    let data: Value = match req {
        Initial | State => workflow::state(c, &u, time)?,
        Invite => json!({"code":auth::invite(c,&u)?}),
        Handoff { target } => {
            auth::handoff(c, &u, target)?;
            json!({})
        }
        Save { draft } => workflow::save(c, &u, &draft)?,
        Preview { draft } => workflow::preview(c, &u, &draft)?,
        Publish {
            draft,
            token,
            confirmed,
        } => workflow::publish(c, &u, &draft, &token, &confirmed, time)?,
        Create { ticket } => workflow::create(c, &u, ticket, time)?,
        Change { id, rev, action } => workflow::change(c, &u, id, rev, action, time)?,
        History { id } => workflow::history(c, &u, id)?,
        Export => {
            return Ok((
                [
                    (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
                    (
                        header::CONTENT_DISPOSITION,
                        "attachment; filename=follow-ups.csv",
                    ),
                ],
                workflow::export(c, &u)?,
            )
                .into_response());
        }
        _ => unreachable!(),
    };
    Ok(Json(data).into_response())
}
async fn api(
    State(s): State<App>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> Result<Response> {
    if headers.get("x-teacher").map(|h| h.as_bytes()) != Some(b"1") {
        return Err(Error::denied("请在应用内操作"));
    }
    tokio::task::spawn_blocking(move || {
        let mut c = db(&s.path)?;
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let response = respond(&tx, cookie(&headers), request, s.secure)?;
        tx.commit()?;
        Ok(response)
    })
    .await
    .map_err(|_| Error::internal())?
}
async fn secure_headers(req: axum::http::Request<Body>, next: axum::middleware::Next) -> Response {
    let mut response = next.run(req).await;
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    headers.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        concat!(
            "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; ",
            "img-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
        )
        .parse()
        .unwrap(),
    );
    response
}
fn routes(app: App) -> Router {
    let mut router = Router::new()
        .route("/api", post(api))
        .layer(DefaultBodyLimit::max(32768));
    for (url, mime, data) in [
        ("/", "text/html", include_str!("../web/index.html")),
        ("/app.js", "text/javascript", include_str!("../web/app.js")),
        ("/style.css", "text/css", include_str!("../web/style.css")),
        (
            "/devteacher.svg",
            "image/svg+xml",
            include_str!("../web/devteacher.svg"),
        ),
    ] {
        router = router.route(
            url,
            get(move || async move {
                (
                    [(header::CONTENT_TYPE, format!("{mime}; charset=utf-8"))],
                    data,
                )
            }),
        );
    }
    router
        .layer(axum::middleware::from_fn(secure_headers))
        .with_state(app)
}
#[tokio::main]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let addr = env::var("BIND_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:1519".into())
        .parse::<std::net::SocketAddr>()?;
    let secure = env::var("HTTPS_ONLY").as_deref() == Ok("1");
    if !addr.ip().is_loopback() && !secure {
        return Err("对外提供服务前请先配置 HTTPS 反向代理并设置 HTTPS_ONLY=1".into());
    }
    let dir = PathBuf::from(env::var_os("DATA_DIR").unwrap_or_else(|| "data".into()));
    std::fs::create_dir_all(&dir)?;
    let path = dir.join("teacher.sqlite3");
    init(&path).map_err(|_| "数据库初始化失败")?;
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let background = path.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let p = background.clone();
            if !matches!(
                tokio::task::spawn_blocking(move || workflow::tick(&db(&p)?, now())).await,
                Ok(Ok(()))
            ) {
                eprintln!("未能刷新站内提醒")
            }
        }
    });
    println!("1516软件教练 · {}", listener.local_addr()?);
    axum::serve(listener, routes(App { path, secure }))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

#[cfg(test)]
mod integration;
