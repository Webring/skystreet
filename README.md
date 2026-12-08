<img src="docs/img/glide.jpg" alt="Night Guardian glides on a cape between skyscrapers" width="100%">

# Skystreet

**English** · [Русский](README.ru.md)

Fly, swing and glide over a city in VR, even over your own street. Skystreet runs in the Quest 3 browser, so there's nothing to install. No headset? Play on a PC with a mouse and keyboard.

**[Play →](https://webring.github.io/skystreet/)**

The interface is in Russian for now.

## Heroes

- **Scout** · *Freedom beyond the wall*<br>Two grappling hooks, gas jets and blades.
- **Wall-Crawler** · *Friendly neighbor*<br>Webs to swing on and walls to climb.
- **Scarlet Cape** · *Is it a bird? Is it a plane?*<br>Free flight wherever your hand points.
- **Night Guardian** · *A signal on the clouds*<br>A grapnel gun and a cape to glide on.

## Vehicles

A car, a stick-shift car, a flying car, a helicopter, a plane and a UFO. Call one from the menu and drive it with your hands: grab the wheel, the yoke or the levers.

<p>
<img src="docs/img/scout.jpg" alt="Scout hangs on two cables between towers" width="49%"> <img src="docs/img/flycar.jpg" alt="Flying car over a street" width="49%">
<img src="docs/img/cockpit.jpg" alt="Plane cockpit with instruments" width="49%"> <img src="docs/img/menu.jpg" alt="Start page" width="49%">
</p>

## Maps

The test city is built in. Any real place can be added as a `.flymap` file with buildings, roads, terrain and satellite imagery inside. Add a map on the start page from a file or a link, and it stays in the headset.

You can build a map of any place right in the browser with the [map maker](https://webring.github.io/skystreet/mapmaker/): pick the place, and the map shows up in the game. The command line works too: [how to make a map](docs/flymap.md).

You can also share collections of maps and mods (`.flymod`) via a GitHub repository right on the start page: [how to publish a repository](docs/repos.md).

## Together

Fly with friends: everyone in a room sees each other's avatars, hero gear and vehicles. Pick a nickname and a skin: one of 8 ready ones, or your own helmet, suit and colors. Send a link, and friends land in your room. The multiplayer server is a small program you run yourself: [how to start a server](docs/multiplayer.md).

## Run it yourself

You need [Bun](https://bun.sh) 1.4 or newer.

```bash
bun install
bun run dev
```

Open `https://<your computer's IP>:5173` in the Quest browser on the same Wi-Fi. The certificate is self-signed, so the browser warns you: choose "Advanced", then "Proceed".

## License

Skystreet is free for noncommercial use: play it, share it, change it. It's licensed under [PolyForm Noncommercial 1.0.0](LICENSE.md). For commercial use, ask the author.

Other parts keep their own licenses: Three.js and three-mesh-bvh (MIT), Leaflet (BSD-2-Clause), the Roboto Flex font (OFL 1.1) and Material Symbols icons (Apache 2.0, [details](src/fonts/LICENSES.md)). The multiplayer server is built from Rust crates under MIT, Apache 2.0, ISC and BSD licenses (listed in `server/Cargo.lock`). Map data © OpenStreetMap contributors (ODbL). Satellite imagery belongs to its providers.
