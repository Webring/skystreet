use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: u32 = 1;
pub const MSG_STATE: u8 = 1;
pub const MAX_STATE_BYTES: usize = 240;
pub const SEND_RATE_HZ: u32 = 20;
pub const MAX_NAME_CHARS: usize = 20;
pub const MAX_ROOM_CHARS: usize = 32;
pub const MAX_TOKEN_CHARS: usize = 48;
pub const MAX_SKIN_PART_CHARS: usize = 24;
pub const MAX_SKIN_COLORS: usize = 4;
pub const DEFAULT_ROOM: &str = "общая";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Skin {
    pub id: String,
    pub helmet: String,
    pub suit: String,
    pub colors: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    pub name: String,
    pub map: String,
    pub hero: String,
    #[serde(default)]
    pub vehicle: Option<String>,
    pub skin: Skin,
}

#[derive(Debug, Deserialize)]
pub struct Hello {
    pub v: u32,
    #[serde(default)]
    pub room: String,
    #[serde(flatten)]
    pub profile: Profile,
}

#[derive(Debug, Deserialize)]
pub struct Ping {
    pub c: f64,
}

#[derive(Debug)]
pub enum ClientMsg {
    Hello(Hello),
    Info(Profile),
    Ping(Ping),
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProtocolError {
    BadJson,
    BadField(&'static str),
}

impl ProtocolError {
    pub fn message(self) -> String {
        match self {
            ProtocolError::BadJson => "сообщение не разобрать".to_string(),
            ProtocolError::BadField(f) => format!("неверное поле «{f}»"),
        }
    }
}

pub fn parse_client(text: &str) -> Result<ClientMsg, ProtocolError> {
    let value: serde_json::Value =
        serde_json::from_str(text).map_err(|_| ProtocolError::BadJson)?;
    let kind = value
        .get("t")
        .and_then(|t| t.as_str())
        .ok_or(ProtocolError::BadField("t"))?;
    match kind {
        "hello" => serde_json::from_value(value)
            .map(ClientMsg::Hello)
            .map_err(|_| ProtocolError::BadField("hello")),
        "info" => serde_json::from_value(value)
            .map(ClientMsg::Info)
            .map_err(|_| ProtocolError::BadField("info")),
        "ping" => serde_json::from_value(value)
            .map(ClientMsg::Ping)
            .map_err(|_| ProtocolError::BadField("ping")),
        _ => Ok(ClientMsg::Unknown),
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PlayerView {
    pub id: u16,
    pub name: String,
    pub map: String,
    pub hero: String,
    pub vehicle: Option<String>,
    pub skin: Skin,
}

#[derive(Debug, Serialize)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum ServerMsg<'a> {
    Welcome {
        v: u32,
        id: u16,
        room: &'a str,
        rate: u32,
        players: Vec<PlayerView>,
    },
    Join {
        player: PlayerView,
    },
    Info {
        player: PlayerView,
    },
    Leave {
        id: u16,
    },
    Pong {
        c: f64,
    },
    Error {
        code: &'a str,
        message: &'a str,
    },
}

impl ServerMsg<'_> {
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("сообщение сервера всегда сериализуется")
    }
}

fn clean_text(raw: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut space = false;
    for ch in raw.chars() {
        if ch.is_control() || is_invisible(ch) {
            continue;
        }
        if ch.is_whitespace() {
            space = !out.is_empty();
            continue;
        }
        if space {
            out.push(' ');
            space = false;
        }
        out.push(ch);
    }
    out.chars()
        .take(max_chars)
        .collect::<String>()
        .trim_end()
        .to_string()
}

fn is_invisible(ch: char) -> bool {
    matches!(
        ch,
        '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}' | '\u{00AD}'
    )
}

fn is_token(s: &str, max_chars: usize) -> bool {
    !s.is_empty()
        && s.len() <= max_chars
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'))
}

fn is_color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn clean_name(raw: &str) -> String {
    clean_text(raw, MAX_NAME_CHARS)
}

pub fn clean_room(raw: &str) -> String {
    let room = clean_text(raw, MAX_ROOM_CHARS).to_lowercase();
    if room.is_empty() {
        DEFAULT_ROOM.to_string()
    } else {
        room
    }
}

impl Skin {
    pub fn validate(mut self) -> Result<Skin, ProtocolError> {
        if !is_token(&self.id, MAX_TOKEN_CHARS) {
            return Err(ProtocolError::BadField("skin.id"));
        }
        if !is_token(&self.helmet, MAX_SKIN_PART_CHARS) {
            return Err(ProtocolError::BadField("skin.helmet"));
        }
        if !is_token(&self.suit, MAX_SKIN_PART_CHARS) {
            return Err(ProtocolError::BadField("skin.suit"));
        }
        if self.colors.is_empty()
            || self.colors.len() > MAX_SKIN_COLORS
            || !self.colors.iter().all(|c| is_color(c))
        {
            return Err(ProtocolError::BadField("skin.colors"));
        }
        for c in &mut self.colors {
            *c = c.to_ascii_lowercase();
        }
        Ok(self)
    }
}

impl Profile {
    pub fn validate(self) -> Result<Profile, ProtocolError> {
        if !is_token(&self.map, MAX_TOKEN_CHARS) {
            return Err(ProtocolError::BadField("map"));
        }
        if !is_token(&self.hero, MAX_TOKEN_CHARS) {
            return Err(ProtocolError::BadField("hero"));
        }
        if let Some(v) = &self.vehicle
            && !is_token(v, MAX_TOKEN_CHARS)
        {
            return Err(ProtocolError::BadField("vehicle"));
        }
        Ok(Profile {
            name: clean_name(&self.name),
            skin: self.skin.validate()?,
            ..self
        })
    }
}

pub fn state_frame(id: u16, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 3);
    out.push(MSG_STATE);
    out.extend_from_slice(&id.to_le_bytes());
    out.extend_from_slice(payload);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn skin() -> Skin {
        Skin {
            id: "pilot".into(),
            helmet: "visor".into(),
            suit: "stripe".into(),
            colors: vec!["#FF8800".into(), "#202020".into(), "#66ccff".into()],
        }
    }

    #[test]
    fn names_are_cleaned() {
        assert_eq!(clean_name("  Вася \n  Пупкин\u{200B}  "), "Вася Пупкин");
        assert_eq!(clean_name("\u{202E}abc"), "abc");
        assert_eq!(
            clean_name("очень длинное имя игрока на сервере")
                .chars()
                .count(),
            MAX_NAME_CHARS
        );
        assert_eq!(clean_name("12345678901234567890 x"), "12345678901234567890");
        assert_eq!(clean_name("1234567890123456789 x"), "1234567890123456789");
    }

    #[test]
    fn rooms_are_normalized() {
        assert_eq!(clean_room(""), DEFAULT_ROOM);
        assert_eq!(clean_room("   "), DEFAULT_ROOM);
        assert_eq!(clean_room("  Друзья   Навсегда "), "друзья навсегда");
    }

    #[test]
    fn skin_colors_are_checked_and_lowercased() {
        let s = skin().validate().unwrap();
        assert_eq!(s.colors[0], "#ff8800");
        let mut bad = skin();
        bad.colors = vec!["red".into()];
        assert_eq!(bad.validate(), Err(ProtocolError::BadField("skin.colors")));
        let mut many = skin();
        many.colors = vec!["#000000".into(); 5];
        assert!(many.validate().is_err());
        let mut part = skin();
        part.helmet = "<script>".into();
        assert_eq!(part.validate(), Err(ProtocolError::BadField("skin.helmet")));
    }

    #[test]
    fn hello_parses_with_flattened_profile() {
        let text = r##"{"t":"hello","v":1,"room":"Тест","name":"Аня","map":"test","hero":"odm","vehicle":null,"skin":{"id":"pilot","helmet":"visor","suit":"stripe","colors":["#ff8800"]},"extra":1}"##;
        match parse_client(text).unwrap() {
            ClientMsg::Hello(h) => {
                assert_eq!(h.v, 1);
                assert_eq!(h.room, "Тест");
                assert_eq!(h.profile.name, "Аня");
                assert_eq!(h.profile.vehicle, None);
            }
            other => panic!("ожидали hello, пришло {other:?}"),
        }
    }

    #[test]
    fn unknown_and_broken_messages() {
        assert!(matches!(
            parse_client(r#"{"t":"emote","x":1}"#),
            Ok(ClientMsg::Unknown)
        ));
        assert_eq!(parse_client("{").unwrap_err(), ProtocolError::BadJson);
        assert_eq!(
            parse_client(r#"{"x":1}"#).unwrap_err(),
            ProtocolError::BadField("t")
        );
        assert_eq!(
            parse_client(r#"{"t":"info","name":"x"}"#).unwrap_err(),
            ProtocolError::BadField("info")
        );
    }

    #[test]
    fn profile_rejects_bad_tokens() {
        let p = Profile {
            name: "x".into(),
            map: "test".into(),
            hero: "odm".into(),
            vehicle: Some("car".into()),
            skin: skin(),
        };
        assert!(p.clone().validate().is_ok());
        assert_eq!(
            Profile {
                map: "../x".into(),
                ..p.clone()
            }
            .validate(),
            Err(ProtocolError::BadField("map"))
        );
        assert_eq!(
            Profile {
                hero: String::new(),
                ..p.clone()
            }
            .validate(),
            Err(ProtocolError::BadField("hero"))
        );
        assert_eq!(
            Profile {
                vehicle: Some("a b".into()),
                ..p
            }
            .validate(),
            Err(ProtocolError::BadField("vehicle"))
        );
    }

    #[test]
    fn state_frame_prefixes_sender() {
        assert_eq!(state_frame(0x0203, &[9, 8]), vec![MSG_STATE, 3, 2, 9, 8]);
    }
}
