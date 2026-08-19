# Gospel of the Day — Cinnamon applet

A Latin cross on the Linux Mint panel. Click it for the day's Mass readings,
Gospel and commentary.

Texts come from **Evangelizo.org** (Evangelio del día / Daily Gospel) through
the official Reader Evangelizo feed. Scripture and commentary remain the
property of their authors and of Evangelizo. This applet bundles no Bible and
no commentary database.

This is a Cinnamon port of the Omarchy bar plugin
[tuxmontero/omarchy-gospel-of-the-day](https://github.com/tuxmontero/omarchy-gospel-of-the-day),
rebuilt against the Cinnamon applet API.

## Requirements

- Linux Mint with Cinnamon 4.8 or newer
- `python3` (present on every Mint install)

Nothing else. The backend uses only the Python standard library.

## Install

```bash
bash install.sh
```

Then restart Cinnamon with `Ctrl+Alt+Esc`, right-click the panel →
**Applets** → **Gospel of the Day** → add it to the panel.

To install by hand instead, copy the whole `gospel-of-the-day@jonathan`
folder into `~/.local/share/cinnamon/applets/` and restart Cinnamon.

## Use

Click the cross to open the panel. The first time, pick a language — nothing is
downloaded until you do.

| Input             | Action                       |
| ----------------- | ---------------------------- |
| Click the cross   | Open or close                |
| Middle-click      | Refresh                      |
| Language chip     | Change language              |
| `‹` `›`           | Previous or next day         |
| Today             | Jump back to today           |
| Refresh button    | Fetch again, skip the cache  |
| `1` `2` `3`       | Readings, Gospel, Commentary |
| `j` / `k`         | Scroll down / up             |
| `[` `]`           | Previous or next day         |
| `t`               | Today                        |
| `r`               | Refresh                      |
| `l`               | Language list                |
| `Esc`             | Close                        |

Right-click the cross for **Refresh**, **Copy this page**, and a link to
Evangelizo.org.

## Languages

Roman Ordinary Calendar: Español, English (US), Français, Italiano, Deutsch,
Português, العربية, Polski, Nederlands, Ελληνικά, Malagasy. Arabic is laid out
right to left.

## Settings

`cinnamon-settings applets gospel-of-the-day@jonathan`, or the gear icon in the
Applets window.

- **Language and liturgical calendar**
- **Open the panel on** — Readings, Gospel or Commentary
- **Cross style** — panel-coloured symbolic cross, or the violet badge
- **Show the day's title next to the cross**
- **Colours** — the plum reading theme, or follow your desktop theme
- **Panel width**, **Text area height**, **Reading text size**

## Cache

Each day is stored as JSON at:

```
~/.cache/gospel-of-the-day/<LANG>/<YYYY-MM-DD>.json
```

Opening the panel uses the cache when it exists; Refresh bypasses it. If the
network is down, the saved copy is shown with an "Offline" note. Files older
than 45 days are cleaned up automatically.

## Layout

```
gospel-of-the-day@jonathan/
├── metadata.json           applet identity, version, Cinnamon compatibility
├── applet.js               panel button, popup, rendering, keyboard handling
├── settings-schema.json    generates the settings window
├── stylesheet.css          plum palette and type
├── icons/
│   ├── gospel-cross-symbolic.svg   panel cross, recoloured by the theme
│   └── gospel-cross-badge.svg      violet badge shown in the popup header
├── scripts/
│   └── evangelizo.py       feed client, HTML-to-text, cache
└── install.sh
```

## Backend

`scripts/evangelizo.py` is usable on its own and prints JSON:

```bash
python3 scripts/evangelizo.py --lang SP --date 2026-08-19
python3 scripts/evangelizo.py --lang AM --date 2026-08-19 --refresh
python3 scripts/evangelizo.py --languages
python3 scripts/evangelizo.py --prune
```

It contacts only `feed.evangelizo.org`. It always exits 0 and always prints a
JSON object — check the `ok` and `stale` fields rather than the exit status.

## Troubleshooting

Errors appear in Looking Glass: press `Alt+F2`, type `lg`, press Enter, and open
the **Errors** tab. Applet messages are prefixed `gospel-of-the-day@jonathan:`.

If the panel stays empty, run the backend by hand to see what the feed said:

```bash
python3 ~/.local/share/cinnamon/applets/gospel-of-the-day@jonathan/scripts/evangelizo.py --lang SP
```

The feed refuses dates more than 30 days from today, so day navigation stops
there.

## Licence

Applet code is MIT.

Liturgical texts and commentaries are provided by Evangelizo.org and are not
covered by that licence. Please don't redistribute the cached texts as though
they were part of this project.
