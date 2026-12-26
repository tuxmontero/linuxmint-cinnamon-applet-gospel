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

Click the cross to open the panel. The first time, pick a rite (and a language
when the rite has more than one) — nothing is downloaded until you do.

| Input             | Action                       |
| ----------------- | ---------------------------- |
| Click the cross   | Open or close                |
| Middle-click      | Refresh                      |
| Rite chip         | Change rite                  |
| Language chip     | Change language              |
| `‹` `›`           | Previous or next day         |
| Today             | Jump back to today           |
| Refresh button    | Fetch again, skip the cache  |
| `1` `2` `3`       | Readings, Gospel, Commentary |
| `j` / `k`         | Scroll down / up             |
| `[` `]`           | Previous or next day         |
| `t`               | Today                        |
| `u`               | Refresh                      |
| `c`               | Copy the open tab            |
| `r`               | Rite list                    |
| `l`               | Language list                |
| `Esc`             | Close                        |

Right-click the cross for **Refresh**, **Copy this page**, and a link to
Evangelizo.org.

## Rites and languages

- Roman Ordinary Form: Español, English (US), Français, Italiano, Deutsch,
  Português, العربية, Polski, Nederlands, Ελληνικά, Malagasy
- Roman 1962 Missal: English (US), Español, Français, Deutsch
- Armenian Rite: Հայերեն
- Byzantine, Coptic, Maronite and Syriac Rites: العربية

Arabic and the Eastern-rite Arabic texts are laid out right to left. Switching
rite keeps the language when the new rite offers it; rites with a single
language skip the language picker. Only today and the previous 30 days can be
opened.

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
├── model.js                rites, languages, payload and copy formatting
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

It contacts only `feed.evangelizo.org`, fetches the day as a single XML
document and prints the normalized day as JSON. Exit codes: 0 ok, 2 usage,
3 network, 4 parse. On a network failure a valid cached day is returned with
`stale: true`.

## Tests

```bash
python3 tests/test_evangelizo.py
node tests/model-test.js
```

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
