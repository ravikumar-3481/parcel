#!/usr/bin/env sh
# Parcel launcher for macOS and Linux.
# Runs from its own folder, so you can start Parcel from anywhere:
#   sh /path/to/parcel/start.sh
set -eu

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20 or newer is required to run Parcel. Install it from https://nodejs.org/ and run start.sh again." >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Node.js 20 or newer is required to run Parcel. You have $(node -v). Update it from https://nodejs.org/ and run start.sh again." >&2
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "First run - installing dependencies. This only happens once..."
  npm install
fi

exec node server.js "$@"
