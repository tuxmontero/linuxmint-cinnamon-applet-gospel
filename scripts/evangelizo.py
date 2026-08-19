#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Backend for the "Gospel of the Day" Cinnamon applet.

Fetches the daily liturgical texts from the official Reader Evangelizo feed
(https://feed.evangelizo.org/v2/reader.php) and prints a single JSON object on
stdout for applet.js to consume.

Standard library only. The only host contacted is feed.evangelizo.org.

Usage:
    evangelizo.py --lang SP --date 2026-08-19
    evangelizo.py --lang AM --date 2026-08-19 --refresh
    evangelizo.py --prune

Exit status is 0 whenever a JSON document was produced, including the case
where the network failed but a cached copy was served. Check the "ok" and
"stale" fields rather than the exit status.
"""

import argparse
import datetime
import html
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser

FEED = "https://feed.evangelizo.org/v2/reader.php"
USER_AGENT = "gospel-of-the-day-cinnamon-applet/1.0 (+https://www.evangelizo.org)"
TIMEOUT = 12
CACHE_ROOT = os.path.join(
    os.environ.get("XDG_CACHE_HOME", os.path.expanduser("~/.cache")),
    "gospel-of-the-day",
)
CACHE_KEEP_DAYS = 45

# Roman Ordinary Calendar languages, as accepted by the feed's "lang" parameter.
LANGS = {
    "SP": "Español",
    "AM": "English (US)",
    "FR": "Français",
    "IT": "Italiano",
    "DE": "Deutsch",
    "PT": "Português",
    "AR": "العربية",
    "PL": "Polski",
    "NL": "Nederlands",
    "GR": "Ελληνικά",
    "MG": "Malagasy",
}

RTL_LANGS = {"AR"}

# Roman Ordinary Calendar reading slots, in the order they are proclaimed.
CONTENTS = ["FR", "PS", "SR", "GSP"]

CONTENT_LABELS = {
    "FR": "first_reading",
    "PS": "psalm",
    "SR": "second_reading",
    "GSP": "gospel",
}


class _TextExtractor(HTMLParser):
    """Turns the feed's HTML fragments into readable plain text."""

    BLOCK = {
        "p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6",
        "blockquote", "table", "section", "article",
    }
    LINEBREAK = {"br"}
    SKIP = {"script", "style", "head"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self._parts = []
        self._skipping = 0

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self._skipping += 1
        elif tag in self.LINEBREAK:
            self._parts.append("\n")
        elif tag in self.BLOCK:
            self._parts.append("\n\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self._skipping = max(0, self._skipping - 1)
        elif tag in self.BLOCK:
            self._parts.append("\n\n")

    def handle_startendtag(self, tag, attrs):
        # <br/> must not count as both an open and a close tag.
        self.handle_starttag(tag, attrs)
        if tag not in self.LINEBREAK:
            self.handle_endtag(tag)

    def handle_data(self, data):
        if not self._skipping:
            self._parts.append(data)

    def text(self):
        raw = "".join(self._parts)
        raw = raw.replace("\u00a0", " ")
        # Collapse runs of spaces/tabs, but keep paragraph structure.
        raw = re.sub(r"[ \t\r\f\v]+", " ", raw)
        raw = re.sub(r" *\n *", "\n", raw)
        raw = re.sub(r"\n{3,}", "\n\n", raw)
        return raw.strip()


def to_text(fragment):
    if not fragment:
        return ""
    parser = _TextExtractor()
    try:
        parser.feed(fragment)
        parser.close()
    except Exception:
        # Malformed markup: fall back to a blunt tag strip.
        return html.unescape(re.sub(r"<[^>]+>", " ", fragment)).strip()
    return parser.text()


def looks_empty(text):
    """The feed answers missing content with blanks, dashes or short notices."""
    if not text:
        return True
    stripped = text.strip().strip("-–—.· ")
    if len(stripped) < 2:
        return True
    if stripped.lower() in {"n/a", "none", "null", "error", "no data"}:
        return True
    return False


def fetch(date_compact, kind, lang, content=None):
    params = {"date": date_compact, "type": kind, "lang": lang}
    if content:
        params["content"] = content
    url = FEED + "?" + urllib.parse.urlencode(params)
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
        raw = response.read()
    charset = "utf-8"
    try:
        declared = response.headers.get_content_charset()
        if declared:
            charset = declared
    except Exception:
        pass
    return raw.decode(charset, errors="replace")


def build(date_iso, lang):
    """Fetch every piece of the day in parallel and assemble the document."""
    date_compact = date_iso.replace("-", "")

    jobs = {
        "liturgic_title": ("liturgic_t", None),
        "saint": ("saint", None),
        "feast": ("feast", None),
        "commentary_title": ("comment_t", None),
        "commentary_author": ("comment_a", None),
        "commentary_source": ("comment_s", None),
        "commentary_text": ("comment", None),
    }
    for content in CONTENTS:
        jobs["%s.long_title" % content] = ("reading_lt", content)
        jobs["%s.short_title" % content] = ("reading_st", content)
        jobs["%s.text" % content] = ("reading", content)

    results = {}
    errors = []

    def run(item):
        name, (kind, content) = item
        try:
            return name, to_text(fetch(date_compact, kind, lang, content))
        except Exception as exc:
            errors.append("%s: %s" % (name, exc))
            return name, ""

    with ThreadPoolExecutor(max_workers=6) as pool:
        for name, value in pool.map(run, jobs.items()):
            results[name] = value

    # A total failure to reach the feed should not masquerade as an empty day.
    if len(errors) >= len(jobs):
        raise IOError("; ".join(errors[:3]) or "feed unreachable")

    readings = []
    for content in CONTENTS:
        body = results.get("%s.text" % content, "")
        if looks_empty(body):
            continue
        readings.append({
            "slot": content,
            "role": CONTENT_LABELS[content],
            "long_title": clean(results.get("%s.long_title" % content, "")),
            "short_title": clean(results.get("%s.short_title" % content, "")),
            "text": body,
        })

    commentary = {
        "title": clean(results.get("commentary_title", "")),
        "author": clean(results.get("commentary_author", "")),
        "source": clean(results.get("commentary_source", "")),
        "text": results.get("commentary_text", ""),
    }
    if looks_empty(commentary["text"]):
        commentary["text"] = ""

    return {
        "ok": True,
        "stale": False,
        "date": date_iso,
        "lang": lang,
        "lang_name": LANGS.get(lang, lang),
        "rtl": lang in RTL_LANGS,
        "liturgic_title": clean(results.get("liturgic_title", "")),
        "saint": clean(results.get("saint", "")),
        "feast": clean(results.get("feast", "")),
        "readings": readings,
        "commentary": commentary,
        "source": "Evangelizo.org",
        "fetched_at": datetime.datetime.now().isoformat(timespec="seconds"),
    }


def clean(text):
    return "" if looks_empty(text) else " ".join(text.split())


def cache_path(lang, date_iso):
    return os.path.join(CACHE_ROOT, lang, "%s.json" % date_iso)


def read_cache(lang, date_iso):
    try:
        with open(cache_path(lang, date_iso), "r", encoding="utf-8") as handle:
            return json.load(handle)
    except Exception:
        return None


def write_cache(lang, date_iso, document):
    path = cache_path(lang, date_iso)
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        temporary = path + ".tmp"
        with open(temporary, "w", encoding="utf-8") as handle:
            json.dump(document, handle, ensure_ascii=False)
        os.replace(temporary, path)
    except Exception:
        pass  # A cache that cannot be written is not a reason to fail.


def prune(keep_days=CACHE_KEEP_DAYS):
    cutoff = datetime.date.today() - datetime.timedelta(days=keep_days)
    removed = 0
    for root, _dirs, files in os.walk(CACHE_ROOT):
        for name in files:
            if not name.endswith(".json"):
                continue
            try:
                stamp = datetime.date.fromisoformat(name[:-5])
            except ValueError:
                continue
            if stamp < cutoff:
                try:
                    os.remove(os.path.join(root, name))
                    removed += 1
                except OSError:
                    pass
    return removed


def main():
    parser = argparse.ArgumentParser(add_help=True)
    parser.add_argument("--lang", default="SP", choices=sorted(LANGS))
    parser.add_argument("--date", default=datetime.date.today().isoformat())
    parser.add_argument("--refresh", action="store_true",
                        help="ignore the cache and fetch again")
    parser.add_argument("--prune", action="store_true",
                        help="delete cached days older than %d days" % CACHE_KEEP_DAYS)
    parser.add_argument("--languages", action="store_true",
                        help="print the supported language codes and exit")
    args = parser.parse_args()

    if args.languages:
        print(json.dumps(LANGS, ensure_ascii=False))
        return 0

    if args.prune:
        print(json.dumps({"ok": True, "removed": prune()}))
        return 0

    try:
        date_iso = datetime.date.fromisoformat(args.date).isoformat()
    except ValueError:
        print(json.dumps({"ok": False, "error": "Date must look like YYYY-MM-DD."}))
        return 0

    if not args.refresh:
        cached = read_cache(args.lang, date_iso)
        if cached:
            cached["stale"] = False
            cached["from_cache"] = True
            print(json.dumps(cached, ensure_ascii=False))
            return 0

    try:
        document = build(date_iso, args.lang)
        document["from_cache"] = False
        write_cache(args.lang, date_iso, document)
        print(json.dumps(document, ensure_ascii=False))
        return 0
    except Exception as exc:
        fallback = read_cache(args.lang, date_iso)
        if fallback:
            fallback["stale"] = True
            fallback["from_cache"] = True
            fallback["error"] = str(exc)
            print(json.dumps(fallback, ensure_ascii=False))
            return 0
        print(json.dumps({
            "ok": False,
            "date": date_iso,
            "lang": args.lang,
            "error": str(exc),
        }, ensure_ascii=False))
        return 0


if __name__ == "__main__":
    sys.exit(main())
