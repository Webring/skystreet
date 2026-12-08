# Multiplayer

**English** · [Русский](multiplayer.ru.md)

Players in the same room see each other: an avatar with a nickname and a skin, hands with hero gear, cables, a cape and the vehicle they are sitting in. The server is a small Rust program in `server/`. It keeps rooms and relays poses between players. There are no accounts and nothing is stored.

## Play on one Wi-Fi

You need [Bun](https://bun.sh) and [Rust](https://rustup.rs) 1.88 or newer.

```bash
bun install
bun run server     # terminal 1: multiplayer server on port 7777
bun run dev        # terminal 2: the game on https://<your IP>:5173
```

Everyone opens `https://<your computer's IP>:5173` (in the headset too), goes to the "Мультиплеер" section on the start page and presses "Подключиться". Leave the server field empty: the dev server forwards `/ws` to the Rust server, so the headset only has to accept one certificate.

- **Room:** players see only those in the same room. The default room is "общая".
- **Invite:** the "Ссылка для друзей" button copies a link with the room, the map and the server. Opening it connects right away.
- **In VR:** the menu has "Мультиплеер" (connect, the list of players, "К игроку" to jump next to someone) and "Скин".
- **Different maps:** players on other maps stay in the list. "На его карту" switches to their map if it is installed.

## Play from the published game

The published page is served over https, so the browser only connects to `wss://` servers.

**Local network, no domain.** Start the server with a self-signed certificate:

```bash
bun run server -- --self-signed
```

It prints the address, for example `wss://192.168.1.20:7777/ws`. In every browser (including the headset) open `https://192.168.1.20:7777` once and accept the certificate warning. Then enter the address in the server field. The certificate is kept in `~/.config/skystreet-server/` and is regenerated only when the computer's IP changes. Add more names with `--host my-pc.local`.

**Internet.** Run the server on a machine with a domain and a real certificate:

```bash
bun run server -- --tls-cert fullchain.pem --tls-key privkey.pem --allow-origin https://webring.github.io
```

Or keep it on plain `ws://127.0.0.1:7777` behind a reverse proxy that handles TLS. For example, with Caddy:

```text
mp.example.com {
	reverse_proxy 127.0.0.1:7777
}
```

Players then enter `mp.example.com` in the server field. The field accepts `wss://host/ws`, `https://host` (turned into `wss://host/ws`) or just `host:port` (the scheme follows the page).

To run the server from a built binary instead of `cargo run`:

```bash
cargo build --release --manifest-path server/Cargo.toml
./server/target/release/skystreet-server --help
```

## Server options

| Option | Default | What it does |
|---|---|---|
| `--listen` | `0.0.0.0:7777` | Address and port |
| `--tls-cert`, `--tls-key` | | Your own certificate (PEM) for `wss://` |
| `--self-signed` | off | Make and use a self-signed certificate |
| `--host` | | Extra name or IP for the self-signed certificate, can repeat |
| `--cert-dir` | `~/.config/skystreet-server` | Where the self-signed certificate lives |
| `--max-players` | 128 | Players on the whole server |
| `--room-size` | 16 | Players in one room |
| `--max-rooms` | 64 | Rooms on the server |
| `--allow-origin` | any | Accept only connections from this page, can repeat |

`RUST_LOG=debug` turns on detailed logs. `GET /` shows a status page and `GET /status` returns JSON with the player and room counts.

## Nickname and skin

The "Персонаж" section on the start page has the nickname (up to 20 characters), 8 ready skins and a live preview. Any skin can be changed: 6 helmets, 5 suit patterns and 3 colors (suit, accent, visor). In VR the same is on the "Скин" menu page.

A skin is a set of parameters, not a model: the network carries the helmet, the suit pattern and the colors. So everyone sees your skin, even players who don't have the mod it came from.

### Skins in mods

A mod with `"version": 2` in `manifest.json` can add ready skins:

```js
export function activate( api ) {

	api.registerSkin( {
		id: 'zebra',
		name: 'Зебра',
		icon: 'pets',
		helmet: 'crest',
		suit: 'stripe',
		colors: [ '#ffffff', '#111111', '#ff3355' ],
	} );

}
```

- `helmet`: `dome`, `visor`, `crest`, `mask`, `hood` or `cap`.
- `suit`: `plain`, `stripe`, `chevron`, `split` or `belt`.
- `colors`: 1 to 3 colors as `#rrggbb` for the suit, the accent and the visor. A missing accent takes the suit color.
- `icon`: an optional [Material Symbols](https://fonts.google.com/icons) name.

An unknown helmet or suit is drawn as the first one in the list, so a skin made for a newer version still shows up in an older one.

## Protocol

Version 1, over one WebSocket at `/ws`.

**Text frames** are JSON objects with a `t` field:

| From | `t` | Fields |
|---|---|---|
| client | `hello` | `v`, `room`, `name`, `map`, `hero`, `vehicle`, `skin` |
| client | `info` | `profile`: the same fields without `v` and `room` |
| client | `ping` | `c`: any number, echoed back |
| server | `welcome` | `v`, `id`, `room`, `rate` (poses per second), `players` |
| server | `join`, `info` | `player`: `id`, `name`, `map`, `hero`, `vehicle`, `skin` |
| server | `leave` | `id` |
| server | `pong` | `c` |
| server | `error` | `code`, `message` |

The first message must be `hello` within 10 seconds. The server cleans the nickname, adds " 2" if it is taken in the room and sends the result back in `welcome`.

**Binary frames** carry poses. The client sends `[1][pose]`, the server relays `[1][player id, u16 LE][pose]` to players in the same room on the same map. The pose (up to 240 bytes, about 130 today) is opaque to the server: format byte, timestamp, flags, head, velocity, hands, vehicle and cables. See `src/net/protocol.ts`.

**Close codes:** 4000 bad message, 4001 server or room is full, 4002 too many messages, 4003 timeout, 4004 wrong protocol version.

**Limits per player:** 30 poses per second (bursts up to 40), 5 text messages per second, 4 KB per message. A player who is silent for 20 seconds is disconnected.

## Not in the first version

- No voice or text chat.
- Players pass through each other and can't push each other.
- Parked vehicles are visible only to their owner: others see a vehicle only while someone sits in it.
- The server trusts the poses it gets, so play with people you know.

## Checks

```bash
bun run server:test    # server unit and integration tests
bun run mp:smoke       # two headless browsers meet in one room
```

`mp:smoke` needs Chrome or Chromium. Set `CHROME=/path/to/chrome` if it is not found.
