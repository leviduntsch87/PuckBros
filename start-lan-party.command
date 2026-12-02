#!/bin/bash
# Double-click on a Mac (or run in a terminal on Linux) to start a local party server.
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Get it free from https://nodejs.org then run this again."
  read -r -p "Press Enter to close."
  exit 1
fi
node lan-server.js
