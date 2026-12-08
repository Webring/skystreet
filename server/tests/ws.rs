use std::net::SocketAddr;
use std::time::Duration;

use axum_server::Handle;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use skystreet_server::{AppState, Limits, ServerConfig, serve};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn start(config: ServerConfig) -> (SocketAddr, Handle<SocketAddr>) {
    let handle: Handle<SocketAddr> = Handle::new();
    let state = AppState::new(config);
    let h = handle.clone();
    tokio::spawn(async move {
        serve("127.0.0.1:0".parse().unwrap(), state, None, h)
            .await
            .unwrap()
    });
    let addr = handle
        .listening()
        .await
        .expect("server must start listening");
    (addr, handle)
}

fn hello(name: &str, room: &str, map: &str) -> String {
    json!({
        "t": "hello", "v": 1, "room": room, "name": name, "map": map, "hero": "odm", "vehicle": null,
        "skin": { "id": "pilot", "helmet": "visor", "suit": "stripe", "colors": ["#ff8800", "#202020", "#66ccff"] }
    })
    .to_string()
}

async fn recv(ws: &mut Ws) -> Message {
    loop {
        let msg = timeout(Duration::from_secs(3), ws.next())
            .await
            .expect("no message in 3 s")
            .expect("stream ended")
            .expect("ws error");
        if !matches!(msg, Message::Ping(_) | Message::Pong(_)) {
            return msg;
        }
    }
}

async fn recv_json(ws: &mut Ws) -> Value {
    match recv(ws).await {
        Message::Text(t) => serde_json::from_str(&t).unwrap(),
        other => panic!("expected text, got {other:?}"),
    }
}

async fn join(addr: SocketAddr, name: &str, room: &str, map: &str) -> (Ws, Value) {
    let (mut ws, _) = connect_async(format!("ws://{addr}/ws")).await.unwrap();
    ws.send(Message::text(hello(name, room, map)))
        .await
        .unwrap();
    let welcome = recv_json(&mut ws).await;
    assert_eq!(welcome["t"], "welcome", "{welcome}");
    (ws, welcome)
}

async fn silent(ws: &mut Ws) -> bool {
    loop {
        match timeout(Duration::from_millis(300), ws.next()).await {
            Err(_) => return true,
            Ok(Some(Ok(Message::Ping(_) | Message::Pong(_)))) => continue,
            Ok(_) => return false,
        }
    }
}

#[tokio::test]
async fn two_players_see_each_other_and_relay_states() {
    let (addr, _h) = start(ServerConfig::default()).await;
    let (mut a, wa) = join(addr, "Аня", "Друзья", "test").await;
    assert_eq!(wa["room"], "друзья");
    assert_eq!(wa["rate"], 20);
    let a_id = wa["id"].as_u64().unwrap() as u16;
    let (mut b, wb) = join(addr, "Боря", "друзья", "test").await;
    assert_eq!(wb["players"][0]["name"], "Аня");
    assert_eq!(wb["players"][0]["skin"]["colors"][2], "#66ccff");
    let j = recv_json(&mut a).await;
    assert_eq!(j["t"], "join");
    assert_eq!(j["player"]["name"], "Боря");

    a.send(Message::binary(vec![1u8, 10, 20, 30]))
        .await
        .unwrap();
    match recv(&mut b).await {
        Message::Binary(data) => {
            let id = a_id.to_le_bytes();
            assert_eq!(data.as_ref(), &[1, id[0], id[1], 10, 20, 30]);
        }
        other => panic!("expected binary, got {other:?}"),
    }
    assert!(
        silent(&mut a).await,
        "sender must not get its own state back"
    );

    b.close(None).await.unwrap();
    let l = recv_json(&mut a).await;
    assert_eq!(l["t"], "leave");
    assert_eq!(l["id"], wb["id"]);
}

#[tokio::test]
async fn other_maps_and_rooms_get_no_states() {
    let (addr, _h) = start(ServerConfig::default()).await;
    let (mut a, _) = join(addr, "a", "r", "test").await;
    let (mut b, _) = join(addr, "b", "r", "gorod").await;
    let (mut c, _) = join(addr, "c", "x", "test").await;
    assert_eq!(recv_json(&mut a).await["t"], "join");
    a.send(Message::binary(vec![1u8, 1, 2])).await.unwrap();
    assert!(silent(&mut b).await);
    assert!(silent(&mut c).await);

    b.send(Message::text(
        json!({ "t": "info", "name": "b", "map": "test", "hero": "flight", "vehicle": "heli",
                "skin": { "id": "night", "helmet": "mask", "suit": "plain", "colors": ["#101010"] } })
        .to_string(),
    ))
    .await
    .unwrap();
    let info = recv_json(&mut a).await;
    assert_eq!(info["t"], "info");
    assert_eq!(info["player"]["vehicle"], "heli");
    assert_eq!(info["player"]["skin"]["helmet"], "mask");
    assert_eq!(recv_json(&mut b).await["t"], "info");
    a.send(Message::binary(vec![1u8, 5])).await.unwrap();
    assert!(matches!(recv(&mut b).await, Message::Binary(_)));
}

#[tokio::test]
async fn ping_is_answered() {
    let (addr, _h) = start(ServerConfig::default()).await;
    let (mut a, _) = join(addr, "a", "r", "test").await;
    a.send(Message::text(r#"{"t":"ping","c":1234.5}"#))
        .await
        .unwrap();
    let pong = recv_json(&mut a).await;
    assert_eq!(pong, json!({ "t": "pong", "c": 1234.5 }));
}

#[tokio::test]
async fn wrong_version_is_rejected_with_reason() {
    let (addr, _h) = start(ServerConfig::default()).await;
    let (mut ws, _) = connect_async(format!("ws://{addr}/ws")).await.unwrap();
    let mut msg: Value = serde_json::from_str(&hello("a", "r", "test")).unwrap();
    msg["v"] = json!(99);
    ws.send(Message::text(msg.to_string())).await.unwrap();
    let err = recv_json(&mut ws).await;
    assert_eq!(err["t"], "error");
    assert_eq!(err["code"], "version");
    match recv(&mut ws).await {
        Message::Close(Some(frame)) => assert_eq!(u16::from(frame.code), 4004),
        other => panic!("expected close, got {other:?}"),
    }
}

#[tokio::test]
async fn bad_skin_is_rejected() {
    let (addr, _h) = start(ServerConfig::default()).await;
    let (mut ws, _) = connect_async(format!("ws://{addr}/ws")).await.unwrap();
    let mut msg: Value = serde_json::from_str(&hello("a", "r", "test")).unwrap();
    msg["skin"]["colors"] = json!(["javascript:alert(1)"]);
    ws.send(Message::text(msg.to_string())).await.unwrap();
    let err = recv_json(&mut ws).await;
    assert_eq!(err["code"], "bad_hello");
    assert!(err["message"].as_str().unwrap().contains("skin.colors"));
}

#[tokio::test]
async fn full_room_is_reported() {
    let config = ServerConfig {
        limits: Limits {
            max_players: 10,
            room_size: 1,
            max_rooms: 4,
        },
        ..Default::default()
    };
    let (addr, _h) = start(config).await;
    let (_a, _) = join(addr, "a", "r", "test").await;
    let (mut ws, _) = connect_async(format!("ws://{addr}/ws")).await.unwrap();
    ws.send(Message::text(hello("b", "r", "test")))
        .await
        .unwrap();
    let err = recv_json(&mut ws).await;
    assert_eq!(err["code"], "room_full");
}

#[tokio::test]
async fn oversized_and_unknown_binary_is_dropped() {
    let (addr, _h) = start(ServerConfig::default()).await;
    let (mut a, _) = join(addr, "a", "r", "test").await;
    let (mut b, _) = join(addr, "b", "r", "test").await;
    assert_eq!(recv_json(&mut a).await["t"], "join");
    a.send(Message::binary(vec![1u8; 242])).await.unwrap();
    a.send(Message::binary(vec![9u8, 1, 2])).await.unwrap();
    a.send(Message::binary(vec![1u8])).await.unwrap();
    assert!(silent(&mut b).await);
    a.send(Message::binary(vec![1u8; 241])).await.unwrap();
    assert!(matches!(recv(&mut b).await, Message::Binary(d) if d.len() == 243));
}

#[tokio::test]
async fn text_flood_is_kicked() {
    let (addr, _h) = start(ServerConfig::default()).await;
    let (mut a, _) = join(addr, "a", "r", "test").await;
    for i in 0..40 {
        if a.send(Message::text(format!(r#"{{"t":"ping","c":{i}}}"#)))
            .await
            .is_err()
        {
            break;
        }
    }
    let mut kicked = false;
    while let Ok(Some(Ok(msg))) = timeout(Duration::from_secs(3), a.next()).await {
        if let Message::Text(t) = &msg {
            let v: Value = serde_json::from_str(t).unwrap();
            if v["t"] == "error" {
                assert_eq!(v["code"], "rate");
                kicked = true;
            }
        }
        if matches!(msg, Message::Close(_)) {
            break;
        }
    }
    assert!(kicked);
}

#[tokio::test]
async fn origin_allowlist() {
    let config = ServerConfig {
        allowed_origins: vec!["https://game.example".into()],
        ..Default::default()
    };
    let (addr, _h) = start(config).await;
    assert!(connect_async(format!("ws://{addr}/ws")).await.is_err());
    let mut req = tokio_tungstenite::tungstenite::client::IntoClientRequest::into_client_request(
        format!("ws://{addr}/ws"),
    )
    .unwrap();
    req.headers_mut()
        .insert("origin", "https://game.example".parse().unwrap());
    assert!(connect_async(req).await.is_ok());
}

#[tokio::test]
async fn status_reports_counts() {
    let (addr, _h) = start(ServerConfig::default()).await;
    let (_a, _) = join(addr, "a", "r", "test").await;
    let mut tcp = TcpStream::connect(addr).await.unwrap();
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    tcp.write_all(b"GET /status HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
        .await
        .unwrap();
    let mut body = String::new();
    tcp.read_to_string(&mut body).await.unwrap();
    assert!(body.contains("access-control-allow-origin: *"), "{body}");
    let json: Value = serde_json::from_str(body.split("\r\n\r\n").nth(1).unwrap()).unwrap();
    assert_eq!(json["players"], 1);
    assert_eq!(json["rooms"], 1);
    assert_eq!(json["protocol"], 1);
}
