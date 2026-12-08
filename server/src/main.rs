use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use axum_server::Handle;
use clap::Parser;
use skystreet_server::{AppState, Limits, ServerConfig, serve, tls};
use tracing_subscriber::EnvFilter;

#[derive(Parser, Debug)]
#[command(
    name = "skystreet-server",
    version,
    about = "Сервер мультиплеера Skystreet: комнаты, ники, скины и позы игроков"
)]
struct Args {
    #[arg(long, default_value = "0.0.0.0:7777", help = "Адрес и порт")]
    listen: SocketAddr,

    #[arg(
        long,
        requires = "tls_key",
        conflicts_with = "self_signed",
        help = "Сертификат TLS (PEM), для wss://"
    )]
    tls_cert: Option<PathBuf>,

    #[arg(long, requires = "tls_cert", help = "Ключ сертификата TLS (PEM)")]
    tls_key: Option<PathBuf>,

    #[arg(
        long,
        help = "Самоподписанный сертификат для игры по локальной сети без своего домена"
    )]
    self_signed: bool,

    #[arg(
        long = "host",
        value_name = "ИМЯ",
        help = "Ещё одно имя или IP в самоподписанный сертификат (можно несколько раз)"
    )]
    hosts: Vec<String>,

    #[arg(
        long,
        value_name = "ПАПКА",
        help = "Где хранить самоподписанный сертификат"
    )]
    cert_dir: Option<PathBuf>,

    #[arg(long, default_value_t = Limits::default().max_players, help = "Игроков на сервере, всего")]
    max_players: usize,

    #[arg(long, default_value_t = Limits::default().room_size, help = "Игроков в одной комнате")]
    room_size: usize,

    #[arg(long, default_value_t = Limits::default().max_rooms, help = "Комнат на сервере")]
    max_rooms: usize,

    #[arg(
        long = "allow-origin",
        value_name = "URL",
        help = "Пускать только со страницы игры по этому адресу, например https://webring.github.io (можно несколько раз)"
    )]
    allow_origins: Vec<String>,
}

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .with_target(false)
        .init();
    let args = Args::parse();
    match run(args).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            tracing::error!("{e}");
            ExitCode::FAILURE
        }
    }
}

async fn run(args: Args) -> std::io::Result<()> {
    if args.max_players == 0 || args.room_size == 0 || args.max_rooms == 0 {
        return Err(std::io::Error::other(
            "--max-players, --room-size и --max-rooms должны быть больше нуля",
        ));
    }
    let tls = if let (Some(cert), Some(key)) = (&args.tls_cert, &args.tls_key) {
        Some(tls::load(cert, key).await?)
    } else if args.self_signed {
        let dir = args.cert_dir.clone().unwrap_or_else(tls::default_cert_dir);
        let made = tls::ensure_self_signed(&dir, &args.hosts)?;
        tracing::info!(
            "{} самоподписанный сертификат {} для: {}",
            if made.created {
                "создан"
            } else {
                "взят"
            },
            made.cert.display(),
            made.names.join(", ")
        );
        Some(tls::load(&made.cert, &made.key).await?)
    } else {
        None
    };
    let secure = tls.is_some();
    let state = AppState::new(ServerConfig {
        limits: Limits {
            max_players: args.max_players,
            room_size: args.room_size,
            max_rooms: args.max_rooms,
        },
        allowed_origins: args.allow_origins.clone(),
        tls: secure,
    });
    let handle: Handle<SocketAddr> = Handle::new();
    let shutdown = handle.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            tracing::info!("останавливаю сервер");
            shutdown.graceful_shutdown(Some(Duration::from_secs(1)));
        }
    });
    let announce = handle.clone();
    let port = args.listen.port();
    tokio::spawn(async move {
        let Some(addr) = announce.listening().await else {
            return;
        };
        let scheme = if secure { "wss" } else { "ws" };
        tracing::info!("сервер Skystreet слушает {addr}");
        let host = if addr.ip().is_unspecified() {
            tls::lan_ip().map(|ip| ip.to_string())
        } else {
            Some(addr.ip().to_string())
        };
        if let Some(host) = host {
            tracing::info!("адрес для игры: {scheme}://{host}:{port}/ws");
            if secure {
                tracing::info!(
                    "сертификат свой: один раз открой https://{host}:{port} в браузере шлема и подтверди переход"
                );
            }
        }
        if !secure {
            tracing::info!(
                "без TLS страница игры по https подключится только через bun run dev (адрес /ws) или через прокси с wss"
            );
        }
    });
    serve(args.listen, state, tls, handle).await
}
