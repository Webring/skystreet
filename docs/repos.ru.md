# Репозитории карт и модов

[English](repos.md) · **Русский**

В Skystreet можно подключать свои каталоги карт (`.flymap`) и модов (`.flymod`), размещённые на GitHub. Игрок вводит `username/repo` на стартовой странице и ставит пакеты в один клик, без ручной пересылки файлов в шлем.

## Как устроен репозиторий

В основной ветке репозитория лежат исходники или уже собранные файлы:

```text
my-skystreet-pack/
├── repo.config.json          # необязательный файл с названием и описанием
├── maps/
│   ├── my-city/              # папка с исходниками карты (manifest.json, world.bin, …)
│   └── harbor.flymap         # или готовый файл .flymap
├── mods/
│   ├── jetpack/              # папка с исходниками мода (manifest.json, mod.js, …)
│   └── neon-trails.flymod    # или готовый файл .flymod
└── .github/
    └── workflows/
        └── skystreet-repo.yml
```

- **Папки внутри `maps/` и `mods/`** автоматически упаковываются в `.flymap` и `.flymod` по `id` из их `manifest.json`.
- **Готовые файлы `.flymap` и `.flymod`** проверяются и включаются в каталог без перепаковки.
- **Опциональный `repo.config.json`:**
  ```json
  {
  	"title": "Мой каталог Skystreet",
  	"description": "Карты и моды"
  }
  ```
- **Ветка публикации:** готовый каталог (`repo.json` и собранные пакеты) всегда публикуется в фиксированную orphan-ветку **`skystreet-repo`**. Игра читает индекс напрямую по адресу `https://raw.githubusercontent.com/<owner>/<repo>/skystreet-repo/repo.json`, без запросов к GitHub API.
- **Ограничение GitHub:** один файл в обычном Git-репозитории не должен превышать **100 МБ** (учитывайте это для карт со встроенными тайлами).

## Автопубликация через GitHub Actions

Добавь в свой репозиторий файл `.github/workflows/skystreet-repo.yml`:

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
      title: 'Мой каталог' # необязательно, если задано в repo.config.json
```

При каждом пуше в `main` GitHub Actions соберёт пакеты, проверит манифесты, лимит 100 МБ и контрольные суммы SHA-256 и перезапишет ветку `skystreet-repo` одним свежим коммитом (история не раздувается). Фильтр `paths` в workflow писать не обязательно: если состав и содержимое каталога не изменились (например, обновился только `README.md`), перепубликация в `skystreet-repo` пропускается автоматически. Для проверки PR можно добавить `pull_request:` — на PR ветка не перезаписывается.

## Как подключить в игре

1. Открой стартовую страницу Skystreet, раздел **Репозитории**.
2. Введи `username/repo` или ссылку `https://github.com/username/repo` и нажми **Добавить**.
3. Либо поделись прямой ссылкой вида:
   `https://webring.github.io/skystreet/?repo=username/repo`
   Игра сама добавит каталог в список и прокрутит к нему (карты и моды автоматически не устанавливаются — игрок ставит нужное вручную).

При каждой установке из каталога игра проверяет SHA-256 скачанного файла. Когда автор обновляет пакет в каталоге, у ранее установленного элемента появляется кнопка **Обновить**.

## Локальная сборка и проверка

В корне репозитория `skystreet` доступны команды CLI:

```bash
bun run repo build [srcDir] [-o outDir] [--title "..."] [--description "..."]
bun run repo check [dir-or-repo.json]
```

По умолчанию `srcDir = .`, `outDir = dist-repo`. Команда `check` проверяет `repo.json`, наличие каждого файла, точное совпадение `size` и `sha256`, а также валидирует внутренности каждого `.flymap` и `.flymod`.

## Формат `repo.json`

```json
{
	"format": "skystreet-repo",
	"version": 1,
	"title": "Мой каталог",
	"description": "Карты и моды",
	"generated": "2026-01-01T00:00:00.000Z",
	"items": [
		{
			"type": "map",
			"id": "my-city",
			"title": "Мой город",
			"description": "Центр города",
			"formatVersion": 2,
			"size": 1234567,
			"sha256": "0123456789abcdef...",
			"file": "maps/my-city.flymap"
		},
		{
			"type": "mod",
			"id": "jetpack",
			"title": "Джетпак",
			"description": "Реактивный ранец",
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
