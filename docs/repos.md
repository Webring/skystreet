# Map and Mod Repositories

**English** · [Русский](repos.ru.md)

Skystreet supports custom catalogs of maps (`.flymap`) and mods (`.flymod`) hosted on GitHub. Players enter `username/repo` on the start page and install packages in one click without copying files to the headset manually.

## Repository Layout

Keep source folders or pre-built packages in your default branch:

```text
my-skystreet-pack/
├── repo.config.json          # optional catalog title and description
├── maps/
│   ├── my-city/              # map source directory (manifest.json, world.bin, …)
│   └── harbor.flymap         # or a pre-built .flymap file
├── mods/
│   ├── jetpack/              # mod source directory (manifest.json, mod.js, …)
│   └── neon-trails.flymod    # or a pre-built .flymod file
└── .github/
    └── workflows/
        └── skystreet-repo.yml
```

- **Folders inside `maps/` and `mods/`** are automatically packed into `.flymap` and `.flymod` named by the `id` in their `manifest.json`.
- **Pre-built `.flymap` and `.flymod` files** are validated and copied into the catalog as-is.
- **Optional `repo.config.json`:**
  ```json
  {
  	"title": "My Skystreet Catalog",
  	"description": "Custom maps and mods"
  }
  ```
- **Publishing branch:** the generated `repo.json` and packages always live in a fixed orphan branch named **`skystreet-repo`**. The game fetches `https://raw.githubusercontent.com/<owner>/<repo>/skystreet-repo/repo.json` directly with no GitHub API calls.
- **GitHub file limit:** individual files in a Git repository must stay under **100 MB** (keep this in mind for maps with bundled satellite tiles).

## Auto-publishing with GitHub Actions

Add `.github/workflows/skystreet-repo.yml` to your repository:

```yaml
name: Skystreet Repo

on:
  push:
    branches: [ main ]
  workflow_dispatch:

permissions:
  contents: write

jobs:
  publish:
    uses: Webring/skystreet/.github/workflows/publish-repo.yml@main
    with:
      title: 'My Catalog' # optional if set in repo.config.json
```

On every push to `main`, GitHub Actions builds and validates all packages, checks the 100 MB file limit and SHA-256 hashes, and force-pushes a fresh orphan commit to the `skystreet-repo` branch so git history stays tiny. You don't need a `paths` filter in your workflow: if the catalog contents haven't changed (for example, after editing `README.md`), pushing to `skystreet-repo` is skipped automatically. You can also add `pull_request:` to validate PRs without publishing.

## Connecting in the Game

1. Open the Skystreet start page and scroll to **Репозитории** (Repositories).
2. Enter `username/repo` or `https://github.com/username/repo` and click **Добавить** (Add).
3. Or share a direct link:
   `https://webring.github.io/skystreet/?repo=username/repo`
   The game adds the catalog to the list and scrolls to it (maps and mods are never installed automatically — the player chooses what to install).

Every download verifies the file's SHA-256 checksum in the browser. When an author updates a package in the catalog, the game shows an **Обновить** (Update) button on installed items.

## Local Build & Check CLI

From the `skystreet` repository root:

```bash
bun run repo build [srcDir] [-o outDir] [--title "..."] [--description "..."]
bun run repo check [dir-or-repo.json]
```

By default, `srcDir = .` and `outDir = dist-repo`. `check` validates `repo.json`, verifies every file exists and matches its declared `size` and `sha256`, and checks the inner contents of every `.flymap` and `.flymod` archive.

## `repo.json` Format

```json
{
	"format": "skystreet-repo",
	"version": 1,
	"title": "My Catalog",
	"description": "Custom maps and mods",
	"generated": "2026-01-01T00:00:00.000Z",
	"items": [
		{
			"type": "map",
			"id": "my-city",
			"title": "My City",
			"description": "City center",
			"formatVersion": 2,
			"size": 1234567,
			"sha256": "0123456789abcdef...",
			"file": "maps/my-city.flymap"
		},
		{
			"type": "mod",
			"id": "jetpack",
			"title": "Jetpack",
			"description": "Jetpack mod",
			"author": "Author",
			"modVersion": "1.0.0",
			"formatVersion": 2,
			"size": 12345,
			"sha256": "fedcba9876543210...",
			"file": "mods/jetpack.flymod"
		}
	]
}
```
