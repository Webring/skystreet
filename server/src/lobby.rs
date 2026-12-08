use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use axum::body::Bytes;
use tokio::sync::mpsc::{self, error::TrySendError};

use crate::protocol::{
    MAX_NAME_CHARS, PROTOCOL_VERSION, PlayerView, Profile, SEND_RATE_HZ, ServerMsg, state_frame,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Out {
    Text(Arc<str>),
    Binary(Bytes),
    Ping,
    Close(u16, &'static str),
}

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub max_players: usize,
    pub room_size: usize,
    pub max_rooms: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            max_players: 128,
            room_size: 16,
            max_rooms: 64,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JoinError {
    ServerFull,
    RoomFull,
    TooManyRooms,
}

impl JoinError {
    pub fn code(self) -> &'static str {
        match self {
            JoinError::ServerFull => "server_full",
            JoinError::RoomFull => "room_full",
            JoinError::TooManyRooms => "too_many_rooms",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            JoinError::ServerFull => "сервер заполнен",
            JoinError::RoomFull => "в комнате нет мест",
            JoinError::TooManyRooms => "на сервере слишком много комнат",
        }
    }
}

struct Member {
    profile: Profile,
    tx: mpsc::Sender<Out>,
}

impl Member {
    fn view(&self, id: u16) -> PlayerView {
        PlayerView {
            id,
            name: self.profile.name.clone(),
            map: self.profile.map.clone(),
            hero: self.profile.hero.clone(),
            vehicle: self.profile.vehicle.clone(),
            skin: self.profile.skin.clone(),
        }
    }
}

#[derive(Default)]
struct Room {
    members: BTreeMap<u16, Member>,
}

pub struct Lobby {
    limits: Limits,
    rooms: HashMap<String, Room>,
    room_of: HashMap<u16, String>,
    next_id: u16,
}

pub struct Joined {
    pub id: u16,
    pub name: String,
}

impl Lobby {
    pub fn new(limits: Limits) -> Self {
        Lobby {
            limits,
            rooms: HashMap::new(),
            room_of: HashMap::new(),
            next_id: 1,
        }
    }

    pub fn players(&self) -> usize {
        self.room_of.len()
    }

    pub fn rooms(&self) -> usize {
        self.rooms.len()
    }

    pub fn contains(&self, id: u16) -> bool {
        self.room_of.contains_key(&id)
    }

    pub fn limits(&self) -> Limits {
        self.limits
    }

    fn alloc_id(&mut self) -> u16 {
        loop {
            let id = self.next_id;
            self.next_id = self.next_id.checked_add(1).unwrap_or(1);
            if id != 0 && !self.room_of.contains_key(&id) {
                return id;
            }
        }
    }

    pub fn join(
        &mut self,
        room: &str,
        mut profile: Profile,
        tx: mpsc::Sender<Out>,
    ) -> Result<Joined, JoinError> {
        if self.players() >= self.limits.max_players {
            return Err(JoinError::ServerFull);
        }
        match self.rooms.get(room) {
            Some(r) if r.members.len() >= self.limits.room_size => return Err(JoinError::RoomFull),
            None if self.rooms.len() >= self.limits.max_rooms => {
                return Err(JoinError::TooManyRooms);
            }
            _ => {}
        }
        let id = self.alloc_id();
        let r = self.rooms.entry(room.to_string()).or_default();
        profile.name = unique_name(r, id, &profile.name);
        let member = Member { profile, tx };
        let players: Vec<PlayerView> = r.members.iter().map(|(pid, m)| m.view(*pid)).collect();
        let welcome = ServerMsg::Welcome {
            v: PROTOCOL_VERSION,
            id,
            room,
            rate: SEND_RATE_HZ,
            players,
        }
        .to_json();
        let _ = member.tx.try_send(Out::Text(welcome.into()));
        let join = ServerMsg::Join {
            player: member.view(id),
        }
        .to_json();
        let name = member.profile.name.clone();
        r.members.insert(id, member);
        self.room_of.insert(id, room.to_string());
        let slow = self.broadcast(room, &join, Some(id));
        self.evict(slow);
        Ok(Joined { id, name })
    }

    pub fn update(&mut self, id: u16, mut profile: Profile) -> Option<String> {
        let room = self.room_of.get(&id)?.clone();
        let r = self.rooms.get_mut(&room)?;
        profile.name = unique_name(r, id, &profile.name);
        let m = r.members.get_mut(&id)?;
        if m.profile == profile {
            return Some(profile.name);
        }
        m.profile = profile;
        let name = m.profile.name.clone();
        let msg = ServerMsg::Info { player: m.view(id) }.to_json();
        let slow = self.broadcast(&room, &msg, None);
        self.evict(slow);
        Some(name)
    }

    pub fn leave(&mut self, id: u16) -> bool {
        let mut queue = vec![id];
        let mut any = false;
        while let Some(id) = queue.pop() {
            let Some(room) = self.room_of.remove(&id) else {
                continue;
            };
            any = true;
            let Some(r) = self.rooms.get_mut(&room) else {
                continue;
            };
            r.members.remove(&id);
            if r.members.is_empty() {
                self.rooms.remove(&room);
                continue;
            }
            let msg = ServerMsg::Leave { id }.to_json();
            queue.extend(self.broadcast(&room, &msg, None));
        }
        any
    }

    pub fn relay(&self, id: u16, payload: &[u8]) -> usize {
        let Some(room) = self.room_of.get(&id) else {
            return 0;
        };
        let Some(r) = self.rooms.get(room) else {
            return 0;
        };
        let Some(sender) = r.members.get(&id) else {
            return 0;
        };
        let frame = Bytes::from(state_frame(id, payload));
        let mut sent = 0;
        for (pid, m) in &r.members {
            if *pid == id || m.profile.map != sender.profile.map {
                continue;
            }
            if m.tx.try_send(Out::Binary(frame.clone())).is_ok() {
                sent += 1;
            }
        }
        sent
    }

    fn broadcast(&self, room: &str, json: &str, except: Option<u16>) -> Vec<u16> {
        let Some(r) = self.rooms.get(room) else {
            return Vec::new();
        };
        let text: Arc<str> = json.into();
        let mut slow = Vec::new();
        for (pid, m) in &r.members {
            if Some(*pid) == except {
                continue;
            }
            match m.tx.try_send(Out::Text(text.clone())) {
                Ok(()) => {}
                Err(TrySendError::Full(_)) | Err(TrySendError::Closed(_)) => slow.push(*pid),
            }
        }
        slow
    }

    fn evict(&mut self, ids: Vec<u16>) {
        for id in ids {
            self.leave(id);
        }
    }
}

fn unique_name(room: &Room, id: u16, wanted: &str) -> String {
    let base = if wanted.is_empty() {
        format!("Игрок {id}")
    } else {
        wanted.to_string()
    };
    let taken = |name: &str| {
        room.members
            .iter()
            .any(|(pid, m)| *pid != id && m.profile.name.to_lowercase() == name.to_lowercase())
    };
    if !taken(&base) {
        return base;
    }
    for n in 2.. {
        let suffix = format!(" {n}");
        let keep = MAX_NAME_CHARS.saturating_sub(suffix.chars().count());
        let stem: String = base.chars().take(keep).collect();
        let candidate = format!("{}{suffix}", stem.trim_end());
        if !taken(&candidate) {
            return candidate;
        }
    }
    unreachable!()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{MSG_STATE, Skin};

    fn profile(name: &str, map: &str) -> Profile {
        Profile {
            name: name.into(),
            map: map.into(),
            hero: "odm".into(),
            vehicle: None,
            skin: Skin {
                id: "pilot".into(),
                helmet: "visor".into(),
                suit: "plain".into(),
                colors: vec!["#ffffff".into()],
            },
        }
    }

    fn drain(rx: &mut mpsc::Receiver<Out>) -> Vec<Out> {
        let mut out = Vec::new();
        while let Ok(m) = rx.try_recv() {
            out.push(m);
        }
        out
    }

    fn texts(rx: &mut mpsc::Receiver<Out>) -> Vec<serde_json::Value> {
        drain(rx)
            .into_iter()
            .filter_map(|m| match m {
                Out::Text(t) => Some(serde_json::from_str(&t).unwrap()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn join_sends_welcome_first_and_notifies_others() {
        let mut lobby = Lobby::new(Limits::default());
        let (tx1, mut rx1) = mpsc::channel(16);
        let (tx2, mut rx2) = mpsc::channel(16);
        let a = lobby.join("r", profile("Аня", "test"), tx1).unwrap();
        let b = lobby.join("r", profile("Боря", "test"), tx2).unwrap();
        let m1 = texts(&mut rx1);
        assert_eq!(m1[0]["t"], "welcome");
        assert_eq!(m1[0]["players"].as_array().unwrap().len(), 0);
        assert_eq!(m1[1]["t"], "join");
        assert_eq!(m1[1]["player"]["id"], b.id);
        let m2 = texts(&mut rx2);
        assert_eq!(m2.len(), 1);
        assert_eq!(m2[0]["players"][0]["id"], a.id);
        assert_eq!(m2[0]["players"][0]["skin"]["helmet"], "visor");
    }

    #[test]
    fn duplicate_names_get_suffix() {
        let mut lobby = Lobby::new(Limits::default());
        let (tx, _rx) = mpsc::channel(16);
        assert_eq!(
            lobby
                .join("r", profile("Аня", "test"), tx.clone())
                .unwrap()
                .name,
            "Аня"
        );
        assert_eq!(
            lobby
                .join("r", profile("аня", "test"), tx.clone())
                .unwrap()
                .name,
            "аня 2"
        );
        assert_eq!(
            lobby
                .join("r", profile("Аня", "test"), tx.clone())
                .unwrap()
                .name,
            "Аня 3"
        );
        assert_eq!(
            lobby
                .join("other", profile("Аня", "test"), tx.clone())
                .unwrap()
                .name,
            "Аня"
        );
        let empty = lobby.join("r", profile("", "test"), tx.clone()).unwrap();
        assert_eq!(empty.name, format!("Игрок {}", empty.id));
        let long = lobby
            .join("r", profile("абвгдеёжзийклмнопрст", "test"), tx.clone())
            .unwrap();
        let long2 = lobby
            .join("r", profile("абвгдеёжзийклмнопрст", "test"), tx)
            .unwrap();
        assert_eq!(long.name.chars().count(), 20);
        assert_eq!(long2.name, "абвгдеёжзийклмнопр 2");
    }

    #[test]
    fn relay_only_same_room_and_map() {
        let mut lobby = Lobby::new(Limits::default());
        let (tx1, mut rx1) = mpsc::channel(16);
        let (tx2, mut rx2) = mpsc::channel(16);
        let (tx3, mut rx3) = mpsc::channel(16);
        let (tx4, mut rx4) = mpsc::channel(16);
        let a = lobby.join("r", profile("a", "test"), tx1).unwrap();
        lobby.join("r", profile("b", "test"), tx2).unwrap();
        lobby.join("r", profile("c", "gorod"), tx3).unwrap();
        lobby.join("x", profile("d", "test"), tx4).unwrap();
        for rx in [&mut rx1, &mut rx2, &mut rx3, &mut rx4] {
            drain(rx);
        }
        assert_eq!(lobby.relay(a.id, &[7, 7]), 1);
        let got = drain(&mut rx2);
        let id = a.id.to_le_bytes();
        assert_eq!(
            got,
            vec![Out::Binary(Bytes::from(vec![
                MSG_STATE, id[0], id[1], 7, 7
            ]))]
        );
        assert!(drain(&mut rx1).is_empty());
        assert!(drain(&mut rx3).is_empty());
        assert!(drain(&mut rx4).is_empty());
    }

    #[test]
    fn map_change_moves_relay_target() {
        let mut lobby = Lobby::new(Limits::default());
        let (tx1, _rx1) = mpsc::channel(16);
        let (tx2, mut rx2) = mpsc::channel(16);
        let a = lobby.join("r", profile("a", "test"), tx1).unwrap();
        let b = lobby.join("r", profile("b", "gorod"), tx2).unwrap();
        assert_eq!(lobby.relay(a.id, &[1]), 0);
        drain(&mut rx2);
        assert_eq!(lobby.update(b.id, profile("b", "test")).unwrap(), "b");
        let info = texts(&mut rx2);
        assert_eq!(info[0]["t"], "info");
        assert_eq!(info[0]["player"]["map"], "test");
        assert_eq!(lobby.relay(a.id, &[1]), 1);
    }

    #[test]
    fn update_without_changes_is_silent_but_rename_is_not() {
        let mut lobby = Lobby::new(Limits::default());
        let (tx1, mut rx1) = mpsc::channel(16);
        let a = lobby.join("r", profile("a", "test"), tx1).unwrap();
        drain(&mut rx1);
        lobby.update(a.id, profile("a", "test"));
        assert!(drain(&mut rx1).is_empty());
        lobby.update(a.id, profile("A", "test"));
        assert_eq!(texts(&mut rx1)[0]["player"]["name"], "A");
    }

    #[test]
    fn rename_to_taken_name_gets_suffix() {
        let mut lobby = Lobby::new(Limits::default());
        let (tx, _rx) = mpsc::channel(16);
        lobby.join("r", profile("Аня", "test"), tx.clone()).unwrap();
        let b = lobby.join("r", profile("Боря", "test"), tx).unwrap();
        assert_eq!(lobby.update(b.id, profile("Аня", "test")).unwrap(), "Аня 2");
    }

    #[test]
    fn leave_notifies_and_removes_empty_rooms() {
        let mut lobby = Lobby::new(Limits::default());
        let (tx1, mut rx1) = mpsc::channel(16);
        let (tx2, _rx2) = mpsc::channel(16);
        lobby.join("r", profile("a", "test"), tx1).unwrap();
        let b = lobby.join("r", profile("b", "test"), tx2).unwrap();
        drain(&mut rx1);
        assert!(lobby.leave(b.id));
        assert!(!lobby.leave(b.id));
        let m = texts(&mut rx1);
        assert_eq!(m[0]["t"], "leave");
        assert_eq!(m[0]["id"], b.id);
        assert_eq!(lobby.rooms(), 1);
        assert_eq!(lobby.players(), 1);
    }

    #[test]
    fn limits_are_enforced() {
        let mut lobby = Lobby::new(Limits {
            max_players: 3,
            room_size: 2,
            max_rooms: 2,
        });
        let (tx, _rx) = mpsc::channel(64);
        lobby.join("a", profile("1", "test"), tx.clone()).unwrap();
        lobby.join("a", profile("2", "test"), tx.clone()).unwrap();
        assert_eq!(
            lobby.join("a", profile("3", "test"), tx.clone()).err(),
            Some(JoinError::RoomFull)
        );
        lobby.join("b", profile("3", "test"), tx.clone()).unwrap();
        assert_eq!(
            lobby.join("c", profile("4", "test"), tx.clone()).err(),
            Some(JoinError::ServerFull)
        );
        let mut lobby = Lobby::new(Limits {
            max_players: 10,
            room_size: 2,
            max_rooms: 1,
        });
        lobby.join("a", profile("1", "test"), tx.clone()).unwrap();
        assert_eq!(
            lobby.join("b", profile("2", "test"), tx).err(),
            Some(JoinError::TooManyRooms)
        );
    }

    #[test]
    fn slow_clients_are_evicted_on_control_messages() {
        let mut lobby = Lobby::new(Limits::default());
        let (tx1, mut rx1) = mpsc::channel(64);
        let (tx2, _rx2) = mpsc::channel(1);
        lobby.join("r", profile("a", "test"), tx1).unwrap();
        let slow = lobby.join("r", profile("b", "test"), tx2).unwrap();
        drain(&mut rx1);
        let (tx3, _rx3) = mpsc::channel(16);
        lobby.join("r", profile("c", "test"), tx3).unwrap();
        assert_eq!(lobby.players(), 2);
        let m = texts(&mut rx1);
        assert!(m.iter().any(|v| v["t"] == "leave" && v["id"] == slow.id));
    }

    #[test]
    fn ids_skip_zero_and_taken() {
        let mut lobby = Lobby::new(Limits::default());
        lobby.next_id = u16::MAX;
        let (tx, _rx) = mpsc::channel(16);
        assert_eq!(
            lobby
                .join("r", profile("a", "test"), tx.clone())
                .unwrap()
                .id,
            u16::MAX
        );
        assert_eq!(lobby.join("r", profile("b", "test"), tx).unwrap().id, 1);
    }
}
