# Maps

**English** · [Русский](flymap.ru.md)

Skystreet has one built-in map, the test city. Any other place is a `.flymap` file: buildings, roads, terrain, a start point and satellite imagery, all in one file. Below: how to make a map of your own place, and what's inside the file.

## Make a map of your place

The easiest way is the [map maker](https://webring.github.io/skystreet/mapmaker/) right in the browser, on a computer or in the headset. Find the place, move the map under the square, mark a start point if you like, and press "Собрать карту" (Build map). The map shows up in the game in the same browser right away, and you can download the `.flymap` file to share it. In the headset, keep maps under 4 km.

Below: the same from the command line, with more options.

The map is built from [OpenStreetMap](https://www.openstreetmap.org) and covers a square around the point you pick: 2.8 km on a side at latitude 55°, larger closer to the equator. You need a computer with [Bun](https://bun.sh) 1.4 or newer and an internet connection.

1. **Get the project.** Download it from GitHub (Code → Download ZIP) and run this in its folder:
   ```bash
   bun install
   ```
2. **Find the coordinates** of the center. On [openstreetmap.org](https://www.openstreetmap.org), right-click the spot and choose "Show address": the latitude and longitude appear on the left. In Google Maps, right-click the spot and click the numbers to copy them.
3. **Build the map:**
   ```bash
   bun run map --name myplace --title "My place" --lat <latitude> --lon <longitude>
   ```
   In a few minutes you get `maps/myplace.flymap`. For `--name` use Latin letters, digits, `-` and `_`. The `--title` is what the game shows. The script prints its progress in Russian.
4. **Add it to the game.** On the start page, open "Добавить карту" (Add map):
   - **File:** copy the file to the headset (for example, download it in the Quest browser from a cloud drive), then tap "Файл .flymap" and choose it.
   - **Link:** paste an https link to the file and tap "Скачать". The server has to allow downloads from other sites (CORS). GitHub Pages and raw.githubusercontent.com do.
   - **From your computer:** run `bun run dev`, then open `https://<computer IP>:5173/?map=maps/myplace.flymap` in the headset. The map downloads, installs and opens.

   The map stays in the headset's browser and shows up in the in-game menu.

### Options

- **Start on a roof:** `--spawn-osm way/123456`. To find the number, click "Query features" (the arrow with a question mark on the right) on openstreetmap.org, click the building and open it: the page address ends with `way/123456`.
- **Bigger or smaller square:** `--tiles 16` is the default. `--tiles 24` makes the side 1.5 times longer, and the map heavier for the headset.
- **Start at a point:** `--spawn <latitude>,<longitude>`. If a building stands there, you start on its roof, otherwise on the ground.
- **Rectangular area:** `--bbox <south>,<west>,<north>,<east>` instead of `--lat` and `--lon`. Buildings, roads and trees come only from inside the rectangle, and the map square is sized to cover it. The rest of the square keeps terrain and imagery. Large areas (bigger than `--tiles 16`) are downloaded from the Overpass API in 2 km pieces. A bigger map is heavier for the headset, and terrain and imagery far from you get coarser.

### Better satellite imagery

By default the map loads Esri World Imagery over the internet while you play. Near you it shows the most detailed level Esri has for that place, usually 30–50 cm per pixel in cities.

You can also put your own imagery inside the file. Then the map doesn't need the internet.

1. Cut the imagery into XYZ tiles (`z/x/y.jpg`) that cover the map square. `bun run flymap info maps/myplace.flymap` prints the square's bounds.
   - SAS.Planet: export as tiles with the `z/x/y` structure.
   - QGIS: Processing → Generate XYZ tiles (Directory).
   - A GeoTIFF: `gdal2tiles.py --xyz -z 15-19 image.tif tiles/`.
2. Add them to the map:
   ```bash
   bun run flymap add-imagery maps/myplace.flymap tiles/ --attribution "Imagery: …"
   ```

Include every level, from the overview (z17, where the whole map fits in 4096 px) to the most detailed one. For a 2.8 km square, z15–z19 is about 110 MB.

**Where to get imagery:**

- **Free:** national orthophotos, 10–25 cm per pixel, in many countries: the Netherlands, Estonia, Finland, Poland, France, Spain, Switzerland, the USA and others. Drone imagery under CC BY is on [OpenAerialMap](https://openaerialmap.org).
- **Paid:** satellite archives at 30–50 cm from Vantor (formerly Maxar), Airbus (Pléiades Neo) and others, sold through resellers such as SkyWatch and UP42, usually as GeoTIFF.
- **Your own drone:** [WebODM](https://www.opendronemap.org/webodm/) turns drone photos into a 2–5 cm orthophoto. Flying over a city usually needs a permit.

Only put imagery into a map file if its license allows you to share it. Esri, Google, Bing and Yandex imagery can't be shared this way. That's why Esri is loaded by link.

Another service by link (with your key):

```bash
bun run flymap set-remote maps/myplace.flymap --url "https://api.maptiler.com/tiles/satellite-v2/{z}/{x}/{y}.jpg?key=KEY" --attribution "© MapTiler"
```

The key ends up inside the file, so don't share that file.

### Credits

OpenStreetMap data is under the ODbL. A map built from it must credit "© OpenStreetMap contributors". The builder adds this credit, and the game shows it.

## The `.flymap` format, versions 1 and 2

A `.flymap` file is a ZIP archive. Any archiver opens it, and you can build one from a folder by hand. The game supports both **version 1** (`world.json` + `terrain.f32`) and the compact **version 2** (`world.bin` + `terrain.q16`).

To convert an existing v1 map to compact v2 without re-downloading source data:

```bash
bun run flymap optimize maps/myplace.flymap [--out maps/myplace-v2.flymap]
```

```
myplace.flymap
├── manifest.json        required: what the map is and where its parts are
├── world.bin            v2: buildings, roads, lawns, fences, trees (or world.json in v1)
├── terrain.q16          v2: terrain height grid (or terrain.f32 in v1; optional)
└── imagery/             satellite XYZ tiles (optional)
    ├── 17/54613/41457.jpg
    └── …
```

- **Compression:** images are stored uncompressed (they are already compressed, and the game reads them straight from the file). JSON and terrain use deflate.
- **Limits:** no encryption and no ZIP64, so up to 4 GB and 65,534 files.
- **Paths** use `/`, with no leading `/` and no `..`. Names are UTF-8. File order doesn't matter.
- The game skips fields and files it doesn't know.

### `manifest.json`

```json
{
	"format": "flymap",
	"version": 2,
	"id": "myplace",
	"title": "My place",
	"description": "OpenStreetMap + terrain, 2.8 × 2.8 km",
	"origin": { "lat": 55.0, "lon": -30.0, "elevation": 0 },
	"frame": "mercator-local",
	"bounds": { "minX": -1400.0, "minZ": -1400.0, "size": 2805.0 },
	"spawn": { "x": -120.0, "z": -80.0, "building": 204, "yaw": 0, "name": "Main building" },
	"world": { "path": "world.bin", "encoding": "bin" },
	"terrain": { "path": "terrain.q16", "res": 129, "encoding": "q16d" },
	"imagery": [
		{ "type": "tiles", "path": "imagery/{z}/{x}/{y}.jpg", "minzoom": 15, "maxzoom": 19, "attribution": "Imagery: …" },
		{ "type": "remote", "url": "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", "zoom": 17, "maxzoom": 19, "attribution": "Imagery: Esri, Maxar, Earthstar Geographics" }
	],
	"attribution": "© OpenStreetMap contributors (ODbL) · Terrain: Terrain Tiles"
}
```

| Field | Required | Meaning |
|---|---|---|
| `format` | yes | Always `"flymap"`. |
| `version` | yes | Format version, now `2` (`1` and `2` are supported). The game refuses maps newer than it understands. |
| `id` | yes | Map key: lowercase Latin letters, digits, `-` and `_`, up to 40 characters. Installing a map with the same `id` replaces the old one. `test` is taken. |
| `title` | yes | Name in the lists and the VR menu. |
| `description` | no | Line under the name. |
| `origin` | yes | Map center: `lat`, `lon` (WGS84 degrees) and `elevation` (meters above sea level, 0 by default). All coordinates count from here. |
| `frame` | no | Coordinate system. Only `"mercator-local"`, the default. |
| `bounds` | yes | The map square in local meters: northwest corner `minX`, `minZ` and side `size`. Terrain and imagery cover it, and the player can't leave it. |
| `spawn` | no | Start point. `x`, `z` in meters. `building` is an index in `world.buildings` to start on its roof (`-1` or none: on the ground). `yaw` is the view direction in radians, 0 is north, π/2 is west. `name` is a label. |
| `world` | yes | `{ "path": "world.bin", "encoding": "bin" }` (or `{ "path": "world.json" }` / `"encoding": "json"` in v1). |
| `terrain` | no | `{ "path", "res", "encoding": "q16d" }` (or `"f32le"` in v1). |
| `imagery` | no | Imagery sources in order of preference (below). |
| `attribution` | no | Data credits, shown in the game together with the imagery credit. |
| `licenses`, `created`, `generator` | no | For people and tools. |

### Coordinates: `mercator-local`

Meters. **x points east**, **z points south** (north is −z), **y points up**. The origin is `origin`, and y = 0 is `origin.elevation`.

The projection is Web Mercator (EPSG:3857), scaled to true meters at the center's latitude:

```
x = (X − X0) · cos φ0
z = −(Y − Y0) · cos φ0
```

X and Y are EPSG:3857 coordinates of a point, X0 and Y0 those of `origin`, φ0 is the latitude of `origin`. Both axes share one scale, so every web map tile is an exact square on the map, and imagery lies on the terrain without reprojection. Over 3 km the length error stays below 0.05%.

### `world.json`

An object whose fields are layers. A missing layer is empty. Coordinates are `mercator-local` meters. Lines and outlines are flat arrays `[x0, z0, x1, z1, …]`. Building heights count from the ground under the building.

| Layer | Contents |
|---|---|
| `buildings` | Array of buildings. `o` outer outline, `h` holes (array of outlines), `t` roof height above ground in m, `b` bottom height (for canopies and bridges), `l` floors, `s` facade style (0 panel, 1 brick, 2 plaster, 3 glass, 4 industrial, 5 house), `c` wall color as a `0xRRGGBB` number, `n` name. |
| `roads` | Array of roads. `p` center line, `w` width in m, `k` kind (0 highway, 1 street, 2 service road, 3 footway, 4 tram tracks), `m` markings (0 none, 1 dashed center, 2 double solid, 3 one-way lanes), `l` lanes. |
| `junctions` | `[x, z, …]`: intersections (no markings there). |
| `crossings` | `[x, z, angle, width, …]`: pedestrian crossings, angle of the road in radians. |
| `barriers` | Array of fences. `p` line, `t` kind (0 fence, 1 wall, 2 hedge, 3 guard rail, 4 retaining wall), `h` height in m, `g` gates as `[vertex index, opening width, …]`. |
| `areas` | Array of areas. `o` outline, `h` holes, `k` kind (0 lawn, 1 sports pitch, 2 parking, 3 playground, 4 forest, 5 water, 6 park/garden, 7 scrub), `s: 1` red track surface. |
| `trees` | `[x, z, scale, …]`: single trees. In v2 with `proceduralTrees`, forest (`k = 4`), scrub (`k = 7`) and park (`k = 6`) trees are scattered procedurally when loading the map. |

### `world.bin` (v2, `encoding: "bin"`)

Binary column-oriented (SoA) world representation: `FLYW` header (6 bytes: magic, version `1`, flags `proceduralTrees` and `computedJunctions`), color palette, rectangles and polygons after Douglas-Peucker simplification (`eps = 0.12` m), roads (`eps = 0.25` m with pinned T-junctions and merged adjacent segments), crossings, barriers with gates (`eps = 0.20` m), areas (`eps = 0.25` m), and explicit trees. Coordinates are sorted along a Morton Z-order curve and stored as quantized ZigZag Varint deltas. When `computedJunctions` is set, road junctions are reconstructed on the client and take 0 bytes in the archive.

### `terrain.q16` (v2, `encoding: "q16d"`) and `terrain.f32` (v1, `encoding: "f32le"`)

- `terrain.q16` (`8 + res · res · 2` bytes): 8-byte header (`f32le min`, `f32le scale` ≥ 0.01 m) followed by `int16le` quantized deltas predicted from `left + up − diag`. Accuracy is ≤ 1 cm for elevation spans up to ~655 m.
- `terrain.f32` (`res · res · 4` bytes): `res × res` grid of little-endian `float32` heights with no header. Rows go north to south (from `minZ` to `minZ + size`), each row west to east. Grid step is `size / (res − 1)`. Heights are meters above `origin.elevation`.

### Imagery

**`type: "tiles"`, inside the file.** A standard XYZ web map pyramid (EPSG:3857): at zoom z the world is 2^z × 2^z tiles, y grows from north to south.

| Field | Meaning |
|---|---|
| `path` | Template with `{z}`, `{x}`, `{y}`. JPEG, PNG or WebP, one format per pyramid. |
| `minzoom`, `maxzoom` | Levels present. |
| `scheme` | `"xyz"` (default) or `"tms"` (y from the bottom, as gdal2tiles without `--xyz`). |
| `tileSize` | Tile side in pixels, 256 by default. |
| `attribution` | Imagery credit. |

Only tiles that touch `bounds` are needed. If a tile is missing, the game stretches part of the tile one level up.

**`type: "remote"`, by link.** Tiles load from the internet during play and never get into the file. Use this for services whose terms don't allow storing imagery.

| Field | Meaning |
|---|---|
| `url` | https template with `{z}`, `{x}`, `{y}`. The server must allow CORS. |
| `zoom` | Level for the whole-map texture. |
| `maxzoom` | Detailed level near the player (equals `zoom` by default). Don't set it above what the server has: Esri, for example, returns a gray placeholder on empty levels. |
| `tileSize` | 256 (default) or 512. |
| `attribution` | Imagery credit, required for any service. |

**How the game shows imagery.** The whole map gets one texture up to 4096 px, taken from the most detailed level that fits (z17 for a default map). Near the player, terrain is split into pieces, and the 16 closest pieces within 900 m load the most detailed level of the first source that has one. If the file has both `tiles` and `remote`, the link is a fallback.
