//! Only operator-configured or built-in chat endpoints may receive a request.
//! The quota database never stores prompts, replies, keys or raw cookies.
use crate::{App, Error, Result};
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use reqwest::{Client, Url};
use rusqlite::{TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{env, path::Path, sync::Arc, time::Duration};
use tokio::sync::Semaphore;

const MAX_REPLY: usize = 1024 * 1024;
const COOKIE: &str = "teacher_model=";

#[derive(Serialize)]
struct Provider {
    id: &'static str,
    label: &'static str,
    model: &'static str,
    #[serde(skip)]
    url: &'static str,
}
const PROVIDERS: [Provider; 2] = [
    Provider {
        id: "deepseek",
        label: "DeepSeek",
        model: "deepseek-flash",
        url: "https://api.deepseek.com/chat/completions",
    },
    Provider {
        id: "qwen",
        label: "通义千问（北京）",
        model: "qwen-plus",
        url: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
    },
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    provider: String,
    #[serde(default)]
    key: String,
    #[serde(default)]
    model: String,
    system: String,
    prompt: String,
}

struct Endpoint {
    url: Url,
    model: String,
    key: String,
}

fn valid_model(name: &str) -> bool {
    (1..=160).contains(&name.len())
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_+-./:".contains(&c))
}
fn valid_key(key: &str) -> bool {
    (1..=512).contains(&key.len()) && key.bytes().all(|c| c.is_ascii_graphic())
}

impl Endpoint {
    fn configured(address: &str, model: String, key: String) -> Option<Self> {
        let url = Url::parse(address).ok()?;
        let local = matches!(url.host_str()?, "127.0.0.1" | "localhost" | "[::1]");
        if !(url.scheme() == "https" || (local && url.scheme() == "http"))
            || !(valid_key(&key) || (local && key.is_empty()))
            || !valid_model(&model)
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.path().ends_with("/chat/completions")
        {
            return None;
        }
        Some(Self { url, model, key })
    }

    fn personal(request: &mut Request) -> Result<Self> {
        let provider = PROVIDERS
            .iter()
            .find(|p| p.id == request.provider)
            .ok_or_else(|| Error::bad("请选择支持的模型服务"))?;
        if request.model.is_empty() {
            request.model = provider.model.into();
        }
        if !valid_model(&request.model) {
            return Err(Error::bad("请检查模型名称"));
        }
        if !valid_key(&request.key) {
            return Err(Error::bad("请填写有效的模型 API 密钥"));
        }
        Ok(Self {
            url: Url::parse(provider.url).map_err(|_| Error::internal())?,
            model: std::mem::take(&mut request.model),
            key: std::mem::take(&mut request.key),
        })
    }
}

#[derive(Clone, Copy)]
struct Budget {
    daily: u32,
    session: u32,
}

impl Budget {
    // Reserve both counters before the network call. An empty hash denotes the
    // site-wide ceiling, which holds even if a visitor discards their cookie.
    fn reserve(self, path: &Path, visitor: &[u8; 32], day: i64) -> Result<()> {
        let mut db = crate::db(path)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS usage (
            day INTEGER NOT NULL, visitor BLOB NOT NULL, calls INTEGER NOT NULL,
            PRIMARY KEY (day, visitor)) WITHOUT ROWID",
        )?;
        tx.execute("DELETE FROM usage WHERE day < ?", [day])?;
        for (id, limit, reason) in [
            (
                &[][..],
                self.daily,
                "平台今日模型额度已用完，可改用自己的密钥",
            ),
            (
                &visitor[..],
                self.session,
                "你今日的模型额度已用完，可改用自己的密钥",
            ),
        ] {
            let changed = tx.execute(
                "INSERT INTO usage(day, visitor, calls) SELECT ?1, ?2, 1 WHERE ?3 > 0
                 ON CONFLICT(day, visitor) DO UPDATE SET calls = calls + 1 WHERE calls < ?3",
                params![day, id, limit],
            )?;
            if changed == 0 {
                return Err(Error(StatusCode::TOO_MANY_REQUESTS, reason.into()));
            }
        }
        tx.commit()?;
        Ok(())
    }
}

struct Gateway {
    server: Option<Endpoint>,
    budget: Budget,
    tokens: u32,
    client: Client,
    slots: Semaphore,
}

fn client(timeout: Duration) -> Client {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(10))
        .timeout(timeout)
        .build()
        .expect("无法初始化模型网络客户端")
}

fn setting(name: &str, default: u32) -> u32 {
    // An invalid billing limit must not silently grant the full default budget.
    env::var(name).map_or(default, |s| s.parse().unwrap_or(0))
}

pub fn router() -> Router<App> {
    let budget = Budget {
        daily: setting("TEACHER_MODEL_DAILY_LIMIT", 100),
        session: setting("TEACHER_MODEL_SESSION_LIMIT", 10),
    };
    let server = Endpoint::configured(
        &env::var("TEACHER_MODEL_URL").unwrap_or_default(),
        env::var("TEACHER_MODEL_NAME").unwrap_or_default(),
        env::var("TEACHER_MODEL_KEY").unwrap_or_default(),
    )
    .filter(|_| budget.daily > 0 && budget.session > 0);
    routes(Arc::new(Gateway {
        server,
        budget,
        slots: Semaphore::new(4),
        client: client(Duration::from_secs(150)),
        tokens: match setting("TEACHER_MODEL_MAX_TOKENS", 8192) {
            0 => 8192,
            n => n,
        },
    }))
}

fn routes(gateway: Arc<Gateway>) -> Router<App> {
    Router::new()
        .route(
            "/model",
            get(describe).post(generate).fallback(|| async {
                Error(
                    StatusCode::METHOD_NOT_ALLOWED,
                    "请使用 GET 或 POST 请求".into(),
                )
            }),
        )
        .layer(Extension(gateway))
        .layer(DefaultBodyLimit::max(256 * 1024))
}

struct Visitor {
    hash: [u8; 32],
    cookie: Option<String>,
}
impl Visitor {
    fn from_headers(headers: &HeaderMap, secure: bool) -> Result<Self> {
        let token = headers
            .get(header::COOKIE)
            .and_then(|s| s.to_str().ok())
            .and_then(|s| s.split(';').find_map(|p| p.trim().strip_prefix(COOKIE)))
            .filter(|s| {
                s.len() == 48
                    && s.bytes()
                        .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            });
        if let Some(token) = token {
            return Ok(Self {
                hash: Sha256::digest(token).into(),
                cookie: None,
            });
        }
        let mut bytes = [0; 24];
        getrandom::getrandom(&mut bytes).map_err(|_| Error::internal())?;
        use std::fmt::Write;
        let mut token = String::with_capacity(48);
        for b in bytes {
            write!(token, "{b:02x}").map_err(|_| Error::internal())?;
        }
        let flags = if secure { "; Secure" } else { "" };
        Ok(Self {
            hash: Sha256::digest(&token).into(),
            cookie: Some(format!(
                "{COOKIE}{token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400{flags}"
            )),
        })
    }

    fn respond(self, result: Result<Json<Value>>) -> Response {
        match self.cookie {
            Some(cookie) => ([(header::SET_COOKIE, cookie)], result).into_response(),
            None => result.into_response(),
        }
    }
}

async fn describe(
    State(app): State<App>,
    Extension(gateway): Extension<Arc<Gateway>>,
    headers: HeaderMap,
) -> Result<Response> {
    let visitor = Visitor::from_headers(&headers, app.secure)?;
    Ok(visitor.respond(Ok(Json(json!({
        "enabled": gateway.server.is_some(),
        "model": gateway.server.as_ref().map_or("", |s| &s.model),
        "providers": PROVIDERS,
    })))))
}

async fn generate(
    State(app): State<App>,
    Extension(gateway): Extension<Arc<Gateway>>,
    headers: HeaderMap,
    body: std::result::Result<Json<Request>, JsonRejection>,
) -> Result<Response> {
    if headers.get("x-teacher").map(|h| h.as_bytes()) != Some(b"1") {
        return Err(Error::denied("请在应用内操作"));
    }
    let Json(request) = body.map_err(|err| {
        let status = err.status();
        Error(
            status,
            match status {
                StatusCode::PAYLOAD_TOO_LARGE => "请求不能超过 256 KiB",
                StatusCode::UNSUPPORTED_MEDIA_TYPE => "请使用 application/json",
                _ => "模型请求格式不正确",
            }
            .into(),
        )
    })?;
    if request.prompt.trim().is_empty() {
        return Err(Error::bad("请描述你想做的软件或需要修改的地方"));
    }
    if request.prompt.len() > 110 * 1024 || request.system.len() > 16 * 1024 {
        return Err(Error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "给模型的内容过长，请缩短后重试".into(),
        ));
    }
    let visitor = Visitor::from_headers(&headers, app.secure)?;
    let result = gateway.complete(app, visitor.hash, request).await;
    Ok(visitor.respond(result))
}

impl Gateway {
    async fn complete(
        &self,
        app: App,
        visitor: [u8; 32],
        mut request: Request,
    ) -> Result<Json<Value>> {
        let _slot = self.slots.try_acquire().map_err(|_| {
            Error(
                StatusCode::TOO_MANY_REQUESTS,
                "当前使用模型的人较多，请稍后重试".into(),
            )
        })?;
        let personal;
        let endpoint = if request.provider == "server" {
            let server = self.server.as_ref().ok_or_else(|| {
                Error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "平台暂未开启模型，请选择自己的模型服务".into(),
                )
            })?;
            if !request.key.is_empty()
                || (!request.model.is_empty() && request.model != server.model)
            {
                return Err(Error::bad("平台模型配置不能更改"));
            }
            let budget = self.budget;
            tokio::task::spawn_blocking(move || {
                budget.reserve(
                    &app.path.with_file_name("model-budget.sqlite3"),
                    &visitor,
                    crate::now() / 86400,
                )
            })
            .await
            .map_err(|_| Error::internal())??;
            server
        } else {
            personal = Endpoint::personal(&mut request)?;
            &personal
        };
        let mut body = json!({
            "model": endpoint.model,
            "stream": false,
            "max_tokens": self.tokens,
            "messages": [
                {"role":"system", "content":request.system},
                {"role":"user", "content":request.prompt},
            ],
        });
        match endpoint.url.host_str() {
            Some("api.deepseek.com") => body["thinking"] = json!({"type":"disabled"}),
            Some("dashscope.aliyuncs.com") => body["enable_thinking"] = json!(false),
            _ => (),
        }
        let mut post = self.client.post(endpoint.url.clone()).json(&body);
        if !endpoint.key.is_empty() {
            post = post.bearer_auth(&endpoint.key);
        }
        let mut reply = post.send().await.map_err(network_error)?;
        if !reply.status().is_success() {
            let message = match reply.status() {
                StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                    "模型鉴权失败，请检查密钥和服务区域"
                }
                StatusCode::PAYMENT_REQUIRED => "模型服务余额不足，请检查账户额度",
                StatusCode::TOO_MANY_REQUESTS => "模型服务繁忙或额度不足，请稍后重试",
                StatusCode::BAD_REQUEST | StatusCode::NOT_FOUND => {
                    "模型服务未接受请求，请检查模型名称或缩短内容"
                }
                _ => "模型服务暂时不可用，请稍后重试",
            };
            return Err(Error(StatusCode::BAD_GATEWAY, message.into()));
        }
        let invalid = || {
            Error(
                StatusCode::BAD_GATEWAY,
                "模型没有返回可用内容，请重试".into(),
            )
        };
        let mut data = Vec::new();
        while let Some(chunk) = reply.chunk().await.map_err(network_error)? {
            if data.len() + chunk.len() > MAX_REPLY {
                return Err(invalid());
            }
            data.extend_from_slice(&chunk);
        }
        let value: Value = serde_json::from_slice(&data).map_err(|_| invalid())?;
        let text = value["choices"][0]["message"]["content"]
            .as_str()
            .filter(|s| {
                !s.trim().is_empty() && (endpoint.key.is_empty() || !s.contains(&endpoint.key))
            })
            .ok_or_else(invalid)?;
        Ok(Json(json!({"text":text})))
    }
}

fn network_error(err: reqwest::Error) -> Error {
    if err.is_timeout() {
        Error(
            StatusCode::GATEWAY_TIMEOUT,
            "模型响应超时，请缩短内容后重试".into(),
        )
    } else {
        Error(
            StatusCode::BAD_GATEWAY,
            "无法连接模型服务，请稍后重试".into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{Body, to_bytes},
        http::Request as HttpRequest,
        routing::post,
    };
    use tempfile::tempdir;
    use tower::ServiceExt;

    const MOCK_KEY: &str = "mock-credential-never-echo";
    const PROMPT: &str = "private-project-description";

    fn gateway(server: Option<Endpoint>) -> Gateway {
        Gateway {
            server,
            tokens: 8192,
            slots: Semaphore::new(1),
            client: client(Duration::from_secs(2)),
            budget: Budget {
                daily: 25,
                session: 12,
            },
        }
    }

    async fn mock(key: &str) -> Endpoint {
        let server = Router::new()
            .route(
                "/v1/chat/completions",
                post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                    let input = body["messages"][1]["content"].as_str().unwrap();
                    let secret = format!("{MOCK_KEY} {PROMPT}");
                    let answer = |s: &str| {
                        Json(json!({"choices":[{"message":{"content":s}}]})).into_response()
                    };
                    match input {
                        "reject" => (StatusCode::UNAUTHORIZED, secret).into_response(),
                        "redirect" => (
                            StatusCode::TEMPORARY_REDIRECT,
                            [(header::LOCATION, "/next")],
                            secret,
                        )
                            .into_response(),
                        "slow" => {
                            tokio::time::sleep(Duration::from_secs(3)).await;
                            answer("late")
                        }
                        "too_big" => answer(&"x".repeat(MAX_REPLY)),
                        "leak" => answer(MOCK_KEY),
                        "empty" => answer("  "),
                        "malformed" => secret.into_response(),
                        _ => {
                            let authenticated = headers.get(header::AUTHORIZATION).is_some();
                            if authenticated {
                                assert_eq!(
                                    headers[header::AUTHORIZATION],
                                    format!("Bearer {MOCK_KEY}")
                                );
                            }
                            assert_eq!(body["model"], "local:test");
                            assert_eq!(body["stream"], false);
                            assert_eq!(body["max_tokens"], 8192);
                            assert_eq!(
                                body["messages"][0],
                                json!({"role":"system","content":"teach"})
                            );
                            assert_eq!(body["messages"][1]["role"], "user");
                            answer(if authenticated { "ok" } else { "local" })
                        }
                    }
                }),
            )
            .route(
                "/next",
                post(|| async { Json(json!({"choices":[{"message":{"content":"redirected"}}]})) }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/v1/chat/completions",
            listener.local_addr().unwrap()
        );
        tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
        Endpoint::configured(&url, "local:test".into(), key.into()).unwrap()
    }

    fn body(prompt: &str) -> Value {
        json!({"provider":"server", "system":"teach", "prompt":prompt})
    }

    async fn call(
        router: &Router,
        payload: Option<Value>,
        cookie: &str,
        marker: bool,
    ) -> (StatusCode, Value, String) {
        let mut builder = HttpRequest::builder()
            .uri("/model")
            .header(header::COOKIE, cookie);
        if marker {
            builder = builder.header("x-teacher", "1");
        }
        let request = match payload {
            Some(data) => builder
                .method("POST")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(data.to_string())),
            None => builder.body(Body::empty()),
        }
        .unwrap();
        let response = router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let cookie = response
            .headers()
            .get(header::SET_COOKIE)
            .map_or("", |s| s.to_str().unwrap())
            .to_string();
        let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
        let value: Value = serde_json::from_slice(&bytes).unwrap();
        for secret in [MOCK_KEY, PROMPT, "127.0.0.1"] {
            assert!(!value.to_string().contains(secret));
        }
        if !status.is_success() {
            assert!(value["error"].is_string());
        }
        (status, value, cookie)
    }

    #[test]
    fn enforces_operator_and_personal_endpoint_policies() {
        for url in [
            "http://example.com/chat/completions",
            "ftp://127.0.0.1/chat/completions",
            "https://user:pass@example.com/chat/completions",
            "https://example.com/chat/completions?key=test",
            "https://example.com/chat/completions#fragment",
            "https://example.com/v1",
        ] {
            assert!(Endpoint::configured(url, "valid".into(), MOCK_KEY.into()).is_none());
        }
        assert!(
            Endpoint::configured(
                "https://example.com/chat/completions",
                "ok".into(),
                String::new()
            )
            .is_none()
        );
        assert!(
            Endpoint::configured(
                "http://[::1]:8888/chat/completions",
                "ok".into(),
                String::new()
            )
            .is_some()
        );
        for p in PROVIDERS {
            let mut request: Request = serde_json::from_value(
                json!({"provider":p.id, "key":MOCK_KEY, "system":"", "prompt":"x"}),
            )
            .unwrap();
            let endpoint = Endpoint::personal(&mut request).unwrap();
            assert_eq!(endpoint.url.as_str(), p.url);
            assert_eq!(endpoint.model, p.model);
            assert_eq!(endpoint.key, MOCK_KEY);
        }
    }

    #[tokio::test]
    async fn validates_before_connecting_and_hides_secrets() {
        let dir = tempdir().unwrap();
        let app = App::open(dir.path(), true, false).unwrap();
        let router = routes(Arc::new(gateway(None))).with_state(app);
        let (_, desc, cookie) = call(&router, None, "teacher_model=invalid", false).await;
        assert_eq!(desc["enabled"], false);
        assert_eq!(desc["model"], "");
        assert_eq!(desc["providers"].as_array().unwrap().len(), 2);
        assert!(!desc.to_string().contains("https:"));
        assert!(
            cookie.starts_with(COOKIE)
                && cookie.contains("HttpOnly; SameSite=Strict")
                && cookie.ends_with("; Secure")
        );
        assert_eq!(call(&router, Some(body(PROMPT)), "", false).await.0, 403);
        assert_eq!(call(&router, Some(body(PROMPT)), "", true).await.0, 503);
        for (field, val, status) in [
            ("url", "https://example.com".into(), 422),
            ("provider", "other".into(), 400),
            ("prompt", "  ".into(), 400),
            ("prompt", "x".repeat(110 * 1024 + 1), 413),
            ("system", "x".repeat(16 * 1024 + 1), 413),
            ("prompt", "x".repeat(256 * 1024), 413),
        ] {
            let mut req = body(PROMPT);
            req[field] = json!(val);
            assert_eq!(call(&router, Some(req), "", true).await.0.as_u16(), status);
        }
        for (key, name) in [("", ""), ("bad\r\nheader", ""), (MOCK_KEY, "bad\nmodel")] {
            let req =
                json!({"provider":"qwen", "prompt":PROMPT, "system":"", "key": key, "model": name});
            assert_eq!(call(&router, Some(req), "", true).await.0, 400);
        }
        assert!(!dir.path().join("model-budget.sqlite3").exists());
    }

    #[tokio::test]
    async fn accepts_local_model_without_key_or_login_and_bounds_concurrency() {
        let dir = tempdir().unwrap();
        let app = App::open(dir.path(), false, true).unwrap();
        let upstream = Arc::new(gateway(Some(mock("").await)));
        let router = routes(upstream.clone()).with_state(app);
        let (_, desc, cookie) = call(&router, None, "", false).await;
        assert_eq!(desc["enabled"], true);
        assert_eq!(desc["model"], "local:test");
        assert!(!cookie.contains("; Secure"));
        let cookie = cookie.split(';').next().unwrap();
        let occupied = upstream.slots.acquire().await.unwrap();
        assert_eq!(call(&router, Some(body(PROMPT)), cookie, true).await.0, 429);
        drop(occupied);
        for field in ["model", "key"] {
            let mut req = body(PROMPT);
            req[field] = json!(MOCK_KEY);
            assert_eq!(call(&router, Some(req), cookie, true).await.0, 400);
        }
        let path = dir.path().join("model-budget.sqlite3");
        assert!(!path.exists());
        let (status, output, renewed) =
            call(&router, Some(body(&"x".repeat(110 * 1024))), cookie, true).await;
        assert_eq!(status, 200);
        assert_eq!(output, json!({"text":"local"}));
        assert!(renewed.is_empty());
        let bytes = std::fs::read(path).unwrap();
        assert!(
            !bytes
                .windows(48)
                .any(|w| w == cookie[COOKIE.len()..].as_bytes())
        );
    }

    #[tokio::test]
    async fn counts_failed_requests_across_restarts_and_does_not_follow_redirects() {
        let dir = tempdir().unwrap();
        let app = App::open(dir.path(), false, false).unwrap();
        let limited = || async {
            let mut gw = gateway(Some(mock(MOCK_KEY).await));
            gw.budget = Budget {
                daily: 2,
                session: 1,
            };
            routes(Arc::new(gw)).with_state(app.clone())
        };
        let router = limited().await;
        let (status, _, cookie) = call(&router, Some(body("redirect")), "", true).await;
        assert_eq!(status, 502);
        let cookie = cookie.split(';').next().unwrap();
        assert!(cookie.starts_with(COOKIE));
        drop(router);
        let router = limited().await;
        assert_eq!(call(&router, Some(body(PROMPT)), cookie, true).await.0, 429);
        let (status, output, _) = call(&router, Some(body(PROMPT)), "", true).await;
        assert_eq!(status, 200);
        assert_eq!(output, json!({"text":"ok"}));
        assert_eq!(call(&router, Some(body(PROMPT)), "", true).await.0, 429);
    }

    #[tokio::test]
    async fn rejects_malformed_oversized_or_sensitive_replies_and_times_out() {
        let dir = tempdir().unwrap();
        let app = App::open(dir.path(), false, false).unwrap();
        let router = routes(Arc::new(gateway(Some(mock(MOCK_KEY).await)))).with_state(app.clone());
        for prompt in ["malformed", "empty", "leak", "too_big", "reject"] {
            assert_eq!(call(&router, Some(body(prompt)), "", true).await.0, 502);
        }
        let mut gw = gateway(Some(mock("").await));
        gw.client = client(Duration::from_millis(75));
        let router = routes(Arc::new(gw)).with_state(app);
        assert_eq!(call(&router, Some(body("slow")), "", true).await.0, 504);
    }

    #[test]
    fn concurrent_reservations_stay_within_daily_ceiling_until_next_day() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("budget.sqlite3");
        let budget = Budget {
            daily: 3,
            session: 2,
        };
        let threads: Vec<_> = (0..12)
            .map(|n| {
                let path = path.clone();
                std::thread::spawn(move || budget.reserve(&path, &[n; 32], 8))
            })
            .collect();
        let mut successes = 0;
        for thread in threads {
            match thread.join().unwrap() {
                Ok(()) => successes += 1,
                Err(e) => assert_eq!(e.0, 429),
            }
        }
        assert_eq!(successes, 3);
        budget.reserve(&path, &[0; 32], 9).unwrap();
        let db = crate::db(&path).unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM usage", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
    }
}
