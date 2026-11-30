#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# @file scripts/install_linux_desktop.sh — Build, packaging, or maintenance automation script (install_linux_desktop.sh).
# @project W5CDN Net Logger (w5cdn-net-logger)
# @author Eden Blackfoot-Hare (Eden Hare), W5CDN
# @copyright Copyright (C) 2026 Eden Blackfoot-Hare (Eden Hare), W5CDN. All rights reserved.
# @license GPL-3.0-only
#
# This program is free software: you can redistribute it and/or modify
# it under the terms of the GNU General Public License as published by
# the Free Software Foundation, version 3 of the License.
#
# This program is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
# GNU General Public License for more details.
#
# You should have received a copy of the GNU General Public License
# along with this program. If not, see <https://www.gnu.org/licenses/>.
# -----------------------------------------------------------------------------
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
DESKTOP_FILE="$APP_DIR/w5cdn-net-logger.desktop"

chmod +x "$REPO_DIR/start.sh"
mkdir -p "$APP_DIR"

cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=W5CDN Net Logger
Comment=Local Ham Radio Net Control Logger & ARRL Radiogram Cockpit
Exec=$REPO_DIR/start.sh
Path=$REPO_DIR
Icon=$REPO_DIR/src/static/icon.png
Terminal=false
Categories=HamRadio;Utility;Network;
StartupWMClass=w5cdn-net-logger
EOF

chmod 644 "$DESKTOP_FILE"
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi

echo "Installed Linux desktop launcher: $DESKTOP_FILE"
