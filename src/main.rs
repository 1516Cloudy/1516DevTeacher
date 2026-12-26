mod auth;
mod demo;
mod model;
mod share;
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
#[derive(Clone)]
struct App {
    path: PathBuf,
    secure: bool,
    demo: bool,
}
impl App {
    fn open(dir: &Path, secure: bool, demo: bool) -> Result<Self> {
        let path = dir.join(if demo {
            "teacher-demo.sqlite3"
        } else {
            "teacher.sqlite3"
        });
        let app = Self { path, secure, demo };
        let mut c = app.connect()?;
        c.pragma_update(None, "journal_mode", "WAL")?;
        auth::init(&c)?;
        workflow::init(&c)?;
        if demo {
            c.execute_batch("CREATE INDEX IF NOT EXISTS demo_expiry ON teams(created_at)")?;
        }
        app.maintain(&mut c, now())?;
        Ok(app)
    }

    fn connect(&self) -> Result<Connection> {
        let c = db(&self.path)?;
        if self.demo {
            // Limit growth to 256 MiB with SQLite's default 4 KiB pages.
            c.pragma_update(None, "max_page_count", 65536)?;
        }
        Ok(c)
    }

    fn maintain(&self, c: &mut Connection, time: i64) -> Result<()> {
        share::expire(self, time)?;
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if self.demo {
            demo::expire(&tx, time)?;
        }
        workflow::tick(&tx, time)?;
        tx.commit()?;
        Ok(())
    }
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Guest,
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
fn respond(c: &Connection, token: &str, req: Request, app: &App) -> Result<Response> {
    use Request::*;
    let session = |key: &str| {
        let h = format!(
            "teacher={key}; Path=/; HttpOnly; SameSite=Strict; Max-Age={}{}",
            if key.is_empty() {
                0
            } else if app.demo {
                demo::LIFETIME
            } else {
                604800
            },
            if app.secure { "; Secure" } else { "" }
        );
        ([(header::SET_COOKIE, h)], Json(json!({}))).into_response()
    };
    let time = now();
    match req {
        Rehearse { rules } => return Ok(Json(workflow::rehearse(&rules)?).into_response()),
        Guest => {
            if !app.demo {
                return Err(Error::denied("当前服务未开放访客体验"));
            }
            if auth::current(c, token).is_ok() {
                return Err(Error::bad("当前已登录，请刷新页面"));
            }
            return Ok(session(&auth::guest(c)?));
        }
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
    if app.demo {
        demo::check_capacity(c, &req, u.team)?;
    }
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
        let mut c = s.connect()?;
        let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let response = respond(&tx, cookie(&headers), request, &s)?;
        tx.commit()?;
        Ok(response)
    })
    .await
    .map_err(|_| Error::internal())?
}
async fn secure_headers(req: axum::http::Request<Body>, next: axum::middleware::Next) -> Response {
    let runner = req.uri().path() == "/runner.html";
    let mut response = next.run(req).await;
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    headers.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    if runner {
        headers.insert("x-dns-prefetch-control", "off".parse().unwrap());
        headers.insert("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=(), clipboard-read=(), clipboard-write=()".parse().unwrap());
        headers.insert(header::CONTENT_SECURITY_POLICY, concat!(
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; ",
            "media-src data:; font-src data:; frame-src 'none'; worker-src 'none'; connect-src 'none'; ",
            "object-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts"
        ).parse().unwrap());
        return response;
    }
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        concat!(
            "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; ",
            "img-src 'self'; frame-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
        )
        .parse()
        .unwrap(),
    );
    response
}
fn routes(app: App) -> Router {
    let demo = app.demo;
    let page = move |index: &'static str| {
        axum::response::Html(if demo {
            index.replacen("<body>", "<body data-demo>", 1)
        } else {
            index.to_owned()
        })
    };
    let mut router = Router::new()
        .route(
            "/",
            get(move || async move { page(include_str!("../web/coach.html")) }),
        )
        .route(
            "/legacy",
            get(move || async move { page(include_str!("../web/index.html")) }),
        )
        .route("/api", post(api))
        .layer(DefaultBodyLimit::max(32768))
        .merge(model::router())
        .merge(share::router());
    for (url, mime, data) in [
        (
            "/coach.js",
            "text/javascript",
            include_str!("../web/coach.js"),
        ),
        (
            "/playback.js",
            "text/javascript",
            include_str!("../web/playback.js"),
        ),
        (
            "/course.js",
            "text/javascript",
            include_str!("../web/course.js"),
        ),
        ("/coach.css", "text/css", include_str!("../web/coach.css")),
        (
            "/preview.js",
            "text/javascript",
            include_str!("../web/preview.js"),
        ),
        (
            "/runner.html",
            "text/html",
            include_str!("../web/runner.html"),
        ),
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
    let demo = env::var("DEMO_MODE").as_deref() == Ok("1");
    let app = App::open(&dir, secure, demo).map_err(|_| "数据库初始化失败")?;
    let listener = tokio::net::TcpListener::bind(addr).await?;
    let background = app.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let service = background.clone();
            if !matches!(
                tokio::task::spawn_blocking(
                    move || service.maintain(&mut service.connect()?, now())
                )
                .await,
                Ok(Ok(()))
            ) {
                eprintln!("工作区定期维护失败")
            }
        }
    });
    println!("1516软件教练 · {}", listener.local_addr()?);
    axum::serve(listener, routes(app))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

#[cfg(test)]
mod integration;
