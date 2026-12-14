#!/bin/sh
# Startet den Spieleserver und startet ihn nach einem Patch (oder Absturz) automatisch neu.
cd "$(dirname "$0")"
while true; do
  node server.js
  echo "Server beendet – Neustart in 2 Sekunden …"
  sleep 2
done
