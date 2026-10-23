#!/bin/bash
# Double-click to start Soundbox, then use it in Chrome. Close this window to stop.
cd "$(dirname "$0")"
PORT=5178

# A double-clicked script doesn't load your shell profile, so find Node ourselves:
# nvm first, then Homebrew.
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

if ! command -v npm >/dev/null 2>&1; then
  echo "Soundbox needs Node.js. Install it from https://nodejs.org, then double-click this again."
  read -r -p "Press Return to close."
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "First run: installing Soundbox's build tools (takes a few seconds)…"
  npm install || { read -r -p "Install failed. Press Return to close."; exit 1; }
fi

(sleep 2; open -a "Google Chrome" "http://localhost:$PORT" 2>/dev/null || open "http://localhost:$PORT") &
echo "Soundbox is running at http://localhost:$PORT. Close this window to stop it."
npm run dev
