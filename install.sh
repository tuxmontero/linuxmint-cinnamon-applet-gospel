#!/usr/bin/env bash
#
# Installs the "Gospel of the Day" applet for the current user.
# Run it from inside the gospel-of-the-day@jonathan folder:
#
#     bash install.sh
#
set -euo pipefail

UUID="gospel-of-the-day@jonathan"
SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET="$HOME/.local/share/cinnamon/applets/$UUID"

if [ ! -f "$SOURCE/metadata.json" ]; then
    echo "Run this from inside the $UUID folder." >&2
    exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
    echo "python3 is required and was not found." >&2
    exit 1
fi

echo "Installing to $TARGET"
mkdir -p "$TARGET"
cp -r "$SOURCE"/. "$TARGET"/
chmod +x "$TARGET/scripts/evangelizo.py"

echo
echo "Installed. To finish:"
echo "  1. Restart Cinnamon:  Ctrl+Alt+Esc   (or Alt+F2, type r, press Enter)"
echo "  2. Right-click the panel > Applets > Gospel of the Day > add to panel"
echo "  3. Click the cross and choose a language"
echo
echo "Settings:  cinnamon-settings applets $UUID"
