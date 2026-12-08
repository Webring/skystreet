use std::net::SocketAddr;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Bytes;
use axum::extract::ws::{CloseFrame, Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio::time::timeout;

use crate::lobby::{Limits, Lobby, Out};
use crate::protocol::{
    ClientMsg, MAX_STATE_BYTES, MSG_STATE, PROTOCOL_VERSION, ServerMsg, clean_room, parse_client,
};

pub const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
pub const PING_EVERY: Duration = Duration::from_secs(5);
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(20);
pub const MAX_MESSAGE_BYTES: usize = 4096;
pub const QUEUE: usize = 512;

const CLOSE_PROTOCOL: u16 = 4000;
const CLOSE_FULL: u16 = 4001;
const CLOSE_RATE: u16 = 4002;
const CLOSE_TIMEOUT: u16 = 4003;
const CLOSE_VERSION: u16 = 4004;

#[derive(Debug, Clone, Default)]
pub struct ServerConfig {
    pub limits: Limits,
    pub allowed_origins: Vec<String>,
    pub tls: bool,
}

pub struct AppState {
    pub lobby: Mutex<Lobby>,
    pub config: ServerConfig,
}

impl AppState {
    pub fn new(config: ServerConfig) -> Arc<Self> {
        Arc::new(AppState {
            lobby: Mutex::new(Lobby::new(config.limits)),
            config,
        })
    }

    pub fn lobby(&self) -> MutexGuard<'_, Lobby> {
        self.lobby
            .lock()
            .expect("lobby mutex poisoned: a previous lobby operation panicked")
    }
}

pub fn app(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/", get(index))
        .route("/status", get(status))
        .route("/ws", get(upgrade))
        .with_state(state)
}

fn escape_html(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '&' => "&amp;".to_string(),
            '<' => "&lt;".to_string(),
            '>' => "&gt;".to_string(),
            '"' => "&quot;".to_string(),
            '\'' => "&#39;".to_string(),
            c => c.to_string(),
        })
        .collect()
}

async fn index(State(st): State<Arc<AppState>>, headers: HeaderMap) -> Html<String> {
    let (players, rooms) = {
        let lobby = st.lobby();
        (lobby.players(), lobby.rooms())
    };
    let host = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("адрес-сервера:7777");
    let forwarded_tls = headers
        .get("x-forwarded-proto")
        .and_then(|h| h.to_str().ok())
        == Some("https");
    let scheme = if st.config.tls || forwarded_tls {
        "wss"
    } else {
        "ws"
    };
    let max = st.config.limits.max_players;
    Html(format!(
        "<!doctype html><html lang=\"ru\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Skystreet server</title>\
         <style>body{{font:18px system-ui,sans-serif;background:#11131a;color:#e1e2ec;max-width:40em;margin:3em auto;padding:0 16px}}code{{background:#282a31;padding:2px 6px;border-radius:6px}}</style></head>\
         <body><h1>Сервер Skystreet работает</h1><p>Игроков: {players} из {max}, комнат: {rooms}.</p>\
         <p>Адрес для игры: <code>{scheme}://{}/ws</code></p><p>Вернись на страницу игры и подключись.</p></body></html>",
        escape_html(host)
    ))
}

async fn status(State(st): State<Arc<AppState>>) -> Response {
    let (players, rooms) = {
        let lobby = st.lobby();
        (lobby.players(), lobby.rooms())
    };
    let body = serde_json::json!({
        "name": "skystreet",
        "version": env!("CARGO_PKG_VERSION"),
        "protocol": PROTOCOL_VERSION,
        "players": players,
        "rooms": rooms,
        "maxPlayers": st.config.limits.max_players,
        "roomSize": st.config.limits.room_size,
    });
    let mut res = axum::Json(body).into_response();
    res.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

async fn upgrade(
    ws: WebSocketUpgrade,
    State(st): State<Arc<AppState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if !st.config.allowed_origins.is_empty() {
        let origin = headers
            .get(header::ORIGIN)
            .and_then(|o| o.to_str().ok())
            .unwrap_or("");
        if !st.config.allowed_origins.iter().any(|a| a == origin) {
            tracing::warn!(%peer, origin, "подключение с чужого сайта отклонено");
            return (StatusCode::FORBIDDEN, "origin not allowed").into_response();
        }
    }
    let forwarded = headers
        .get("x-forwarded-for")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(|s| s.trim().to_string());
    let who = forwarded.unwrap_or_else(|| peer.to_string());
    ws.max_message_size(MAX_MESSAGE_BYTES)
        .max_frame_size(MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| handle(socket, st, who))
}

struct Bucket {
    tokens: f64,
    cap: f64,
    per_sec: f64,
    at: Instant,
}

impl Bucket {
    fn new(cap: f64, per_sec: f64) -> Self {
        Bucket {
            tokens: cap,
            cap,
            per_sec,
            at: Instant::now(),
        }
    }

    fn take(&mut self) -> bool {
        let now = Instant::now();
        self.tokens =
            (self.tokens + now.duration_since(self.at).as_secs_f64() * self.per_sec).min(self.cap);
        self.at = now;
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

fn error_json(code: &str, message: &str) -> String {
    ServerMsg::Error { code, message }.to_json()
}

async fn reject(sink: &mut SplitSink<WebSocket, Message>, close: u16, code: &str, message: &str) {
    let _ = sink
        .send(Message::Text(error_json(code, message).into()))
        .await;
    let _ = sink
        .send(Message::Close(Some(CloseFrame {
            code: close,
            reason: Utf8Bytes::from(code.to_string()),
        })))
        .await;
}

fn kick(tx: &mpsc::Sender<Out>, close: u16, code: &'static str, message: &str) {
    let _ = tx.try_send(Out::Text(error_json(code, message).into()));
    let _ = tx.try_send(Out::Close(close, code));
}

async fn first_text(stream: &mut SplitStream<WebSocket>) -> Option<Utf8Bytes> {
    while let Some(msg) = stream.next().await {
        match msg {
            Ok(Message::Text(t)) => return Some(t),
            Ok(Message::Close(_)) | Err(_) => return None,
            Ok(_) => continue,
        }
    }
    None
}

async fn write_loop(mut sink: SplitSink<WebSocket, Message>, mut rx: mpsc::Receiver<Out>) {
    while let Some(out) = rx.recv().await {
        let msg = match out {
            Out::Text(t) => Message::Text(Utf8Bytes::from(t.as_ref())),
            Out::Binary(b) => Message::Binary(b),
            Out::Ping => Message::Ping(Bytes::new()),
            Out::Close(code, reason) => {
                let _ = sink
                    .send(Message::Close(Some(CloseFrame {
                        code,
                        reason: Utf8Bytes::from_static(reason),
                    })))
                    .await;
                break;
            }
        };
        if sink.send(msg).await.is_err() {
            break;
        }
    }
    let _ = sink.close().await;
}

async fn handle(socket: WebSocket, st: Arc<AppState>, who: String) {
    let (mut sink, mut stream) = socket.split();
    let hello = match timeout(HELLO_TIMEOUT, first_text(&mut stream)).await {
        Ok(Some(text)) => parse_client(&text),
        Ok(None) => return,
        Err(_) => {
            reject(
                &mut sink,
                CLOSE_TIMEOUT,
                "timeout",
                "не дождались приветствия",
            )
            .await;
            return;
        }
    };
    let hello = match hello {
        Ok(ClientMsg::Hello(h)) => h,
        Ok(_) => {
            reject(
                &mut sink,
                CLOSE_PROTOCOL,
                "bad_hello",
                "первым должно идти приветствие",
            )
            .await;
            return;
        }
        Err(e) => {
            reject(&mut sink, CLOSE_PROTOCOL, "bad_hello", &e.message()).await;
            return;
        }
    };
    if hello.v != PROTOCOL_VERSION {
        let msg = format!(
            "версия протокола {} не подходит, сервер ждёт {}: обнови игру или сервер",
            hello.v, PROTOCOL_VERSION
        );
        reject(&mut sink, CLOSE_VERSION, "version", &msg).await;
        return;
    }
    let profile = match hello.profile.validate() {
        Ok(p) => p,
        Err(e) => {
            reject(&mut sink, CLOSE_PROTOCOL, "bad_hello", &e.message()).await;
            return;
        }
    };
    let room = clean_room(&hello.room);
    let (tx, rx) = mpsc::channel(QUEUE);
    let joined = st.lobby().join(&room, profile.clone(), tx.clone());
    let joined = match joined {
        Ok(j) => j,
        Err(e) => {
            reject(&mut sink, CLOSE_FULL, e.code(), e.message()).await;
            return;
        }
    };
    let id = joined.id;
    tracing::info!(id, name = %joined.name, %room, map = %profile.map, %who, "игрок вошёл");
    let writer = tokio::spawn(write_loop(sink, rx));

    let mut ping = tokio::time::interval(PING_EVERY);
    ping.tick().await;
    let mut last = Instant::now();
    let mut states = Bucket::new(40.0, 30.0);
    let mut texts = Bucket::new(20.0, 5.0);
    let mut evicted = false;
    let reason = loop {
        tokio::select! {
            msg = stream.next() => {
                let msg = match msg {
                    Some(Ok(m)) => m,
                    Some(Err(e)) => break format!("ошибка соединения: {e}"),
                    None => break "соединение закрыто".to_string(),
                };
                last = Instant::now();
                match msg {
                    Message::Binary(data) => {
                        if data.len() > 1 && data.len() <= 1 + MAX_STATE_BYTES && data[0] == MSG_STATE && states.take() {
                            st.lobby().relay(id, &data[1..]);
                        }
                    }
                    Message::Text(text) => {
                        if !texts.take() {
                            kick(&tx, CLOSE_RATE, "rate", "слишком много сообщений");
                            break "слишком много сообщений".to_string();
                        }
                        match parse_client(&text) {
                            Ok(ClientMsg::Info(p)) => match p.validate() {
                                Ok(p) => {
                                    st.lobby().update(id, p);
                                }
                                Err(e) => {
                                    kick(&tx, CLOSE_PROTOCOL, "bad_message", &e.message());
                                    break e.message();
                                }
                            },
                            Ok(ClientMsg::Ping(p)) => {
                                let _ = tx.try_send(Out::Text(ServerMsg::Pong { c: p.c }.to_json().into()));
                            }
                            Ok(ClientMsg::Hello(_)) | Ok(ClientMsg::Unknown) => {}
                            Err(e) => {
                                kick(&tx, CLOSE_PROTOCOL, "bad_message", &e.message());
                                break e.message();
                            }
                        }
                    }
                    Message::Close(_) => break "игрок вышел".to_string(),
                    Message::Ping(_) | Message::Pong(_) => {}
                }
            }
            _ = ping.tick() => {
                if !st.lobby().contains(id) {
                    evicted = true;
                    break "не успевал получать данные".to_string();
                }
                if last.elapsed() > IDLE_TIMEOUT {
                    kick(&tx, CLOSE_TIMEOUT, "timeout", "нет ответа");
                    break "нет ответа".to_string();
                }
                let _ = tx.try_send(Out::Ping);
            }
        }
    };
    st.lobby().leave(id);
    drop(tx);
    tracing::info!(id, name = %joined.name, %room, %reason, "игрок вышел");
    if evicted {
        writer.abort();
    } else {
        let _ = timeout(Duration::from_secs(2), writer).await;
    }
}
