#!/bin/bash
# Double-click to start Soundbox, then use it in Chrome. Close this window to stop.
cd "$(dirname "$0")"
PORT=5178

# A double-clicked script doesn't load your shell profile, so find Node ourselves:
# nvm first, then Homebrew.
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

if ! command -v node >/dev/null 2>&1; then
  echo "Soundbox needs Node.js. Install it from https://nodejs.org, then double-click this again."
  read -r -p "Press Return to close."
  exit 1
fi

if [ ! -d node_modules ]; then
  if ! command -v npm >/dev/null 2>&1; then
    echo "Node.js is installed but npm is missing or broken, so Soundbox can't install its build tools."
    echo "Reinstall Node.js, then double-click this again."
    read -r -p "Press Return to close."
    exit 1
  fi
  echo "First run: installing Soundbox's build tools (takes a few seconds)…"
  npm install || { read -r -p "Install failed. Press Return to close."; exit 1; }
fi

(sleep 2; open -a "Google Chrome" "http://localhost:$PORT" 2>/dev/null || open "http://localhost:$PORT") &
echo "Soundbox is running at http://localhost:$PORT. Close this window to stop it."
# Start Vite with node directly, so a broken npm can't stop Soundbox from running.
node node_modules/vite/bin/vite.js --port "$PORT" --strictPort
