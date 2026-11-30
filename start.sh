#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# @file start.sh — Module start.sh for the W5CDN Amateur Radio Desktop Suite.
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
cd "$(dirname "$0")"
if [ ! -d "node_modules" ]; then
  echo "Installing W5CDN Net Logger dependencies..."
  npm install
fi
exec npm start
