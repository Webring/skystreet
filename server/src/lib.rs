#![forbid(unsafe_code)]

pub mod lobby;
pub mod protocol;
pub mod server;
pub mod tls;

use std::io;
use std::net::SocketAddr;
use std::sync::Arc;

use axum_server::Handle;
use axum_server::tls_rustls::RustlsConfig;

pub use lobby::Limits;
pub use server::{AppState, ServerConfig, app};

pub async fn serve(
    addr: SocketAddr,
    state: Arc<AppState>,
    tls: Option<RustlsConfig>,
    handle: Handle<SocketAddr>,
) -> io::Result<()> {
    let service = app(state).into_make_service_with_connect_info::<SocketAddr>();
    match tls {
        Some(cfg) => {
            axum_server::bind_rustls(addr, cfg)
                .handle(handle)
                .serve(service)
                .await
        }
        None => axum_server::bind(addr).handle(handle).serve(service).await,
    }
}
