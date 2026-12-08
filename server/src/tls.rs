use std::fs;
use std::io;
use std::net::{IpAddr, UdpSocket};
use std::path::{Path, PathBuf};

use axum_server::tls_rustls::RustlsConfig;

pub fn install_crypto() {
    if rustls::crypto::CryptoProvider::get_default().is_some() {
        return;
    }
    if rustls::crypto::aws_lc_rs::default_provider()
        .install_default()
        .is_err()
    {
        assert!(
            rustls::crypto::CryptoProvider::get_default().is_some(),
            "rustls refused the aws-lc-rs provider while no other provider is installed"
        );
    }
}

pub fn lan_ip() -> Option<IpAddr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("10.255.255.255:1").ok()?;
    let ip = socket.local_addr().ok()?.ip();
    if ip.is_unspecified() || ip.is_loopback() {
        None
    } else {
        Some(ip)
    }
}

pub fn default_cert_dir() -> PathBuf {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("APPDATA").map(PathBuf::from))
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("skystreet-server")
}

pub struct SelfSigned {
    pub cert: PathBuf,
    pub key: PathBuf,
    pub created: bool,
    pub names: Vec<String>,
}

pub fn ensure_self_signed(dir: &Path, hosts: &[String]) -> io::Result<SelfSigned> {
    let cert = dir.join("cert.pem");
    let key = dir.join("key.pem");
    let names_file = dir.join("names.txt");
    let mut names = vec!["localhost".to_string(), "127.0.0.1".to_string()];
    if let Some(ip) = lan_ip() {
        names.push(ip.to_string());
    }
    for h in hosts {
        if !names.contains(h) {
            names.push(h.clone());
        }
    }
    let wanted = names.join("\n");
    let same = fs::read_to_string(&names_file)
        .map(|s| s == wanted)
        .unwrap_or(false);
    if same && cert.exists() && key.exists() {
        return Ok(SelfSigned {
            cert,
            key,
            created: false,
            names,
        });
    }
    fs::create_dir_all(dir)?;
    let generated = rcgen::generate_simple_self_signed(names.clone())
        .map_err(|e| io::Error::other(format!("не удалось создать сертификат: {e}")))?;
    fs::write(&cert, generated.cert.pem())?;
    write_private(&key, generated.signing_key.serialize_pem().as_bytes())?;
    fs::write(&names_file, wanted)?;
    Ok(SelfSigned {
        cert,
        key,
        created: true,
        names,
    })
}

#[cfg(unix)]
fn write_private(path: &Path, data: &[u8]) -> io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)?;
    f.write_all(data)
}

#[cfg(not(unix))]
fn write_private(path: &Path, data: &[u8]) -> io::Result<()> {
    fs::write(path, data)
}

pub async fn load(cert: &Path, key: &Path) -> io::Result<RustlsConfig> {
    install_crypto();
    RustlsConfig::from_pem_file(cert, key).await.map_err(|e| {
        io::Error::new(
            e.kind(),
            format!(
                "не удалось прочитать сертификат {} и ключ {}: {e}",
                cert.display(),
                key.display()
            ),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn self_signed_is_created_once_and_loads() {
        let dir = std::env::temp_dir().join(format!("skystreet-tls-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let first = ensure_self_signed(&dir, &["game.local".to_string()]).unwrap();
        assert!(first.created);
        assert!(first.names.contains(&"game.local".to_string()));
        let second = ensure_self_signed(&dir, &["game.local".to_string()]).unwrap();
        assert!(!second.created);
        load(&second.cert, &second.key).await.unwrap();
        let third = ensure_self_signed(&dir, &["other.local".to_string()]).unwrap();
        assert!(third.created);
        fs::remove_dir_all(&dir).unwrap();
    }
}
