#!/bin/sh
# Fun-Racer – Einrichtung auf dem Server (Gibeon OS / Fedora, auch Debian/Ubuntu)
# Aufruf:  curl -fsSL https://raw.githubusercontent.com/markuspinkall-ux/funracer/main/install.sh | sudo sh
# oder im entpackten Spielpaket:  sudo sh install.sh
# Danach nur noch Port 3000 im Router (eero) auf diesen Rechner weiterleiten.
set -e
PORT="${PORT:-3000}"
BENUTZER="${SUDO_USER:-$(id -un)}"
HEIM="$(getent passwd "$BENUTZER" | cut -d: -f6)"
ZIEL="${ZIEL:-$HEIM/funracer}"
REPO="https://raw.githubusercontent.com/markuspinkall-ux/funracer/main"

if [ "$(id -u)" -ne 0 ]; then echo "Bitte mit sudo starten:  sudo sh install.sh"; exit 1; fi
echo "== Fun-Racer wird eingerichtet: Ordner $ZIEL, Benutzer $BENUTZER, Port $PORT"

# 1. Node.js (Version 18 oder neuer)
NODE_OK=0
if command -v node >/dev/null 2>&1; then
  [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 18 ] && NODE_OK=1
fi
if [ "$NODE_OK" -ne 1 ]; then
  echo "== Installiere Node.js …"
  if command -v dnf >/dev/null 2>&1; then dnf install -y nodejs
  elif command -v apt-get >/dev/null 2>&1; then apt-get update && apt-get install -y nodejs
  else echo "Node.js 18+ bitte von Hand installieren."; exit 1; fi
fi
NODE="$(command -v node)"

# 2. Spieldateien: aus dem entpackten Spielpaket (falls von dort gestartet), sonst von GitHub
mkdir -p "$ZIEL"
HIER="$(cd "$(dirname "$0")" 2>/dev/null && pwd || echo .)"
if [ -f "$HIER/server.js" ] && [ -f "$HIER/index.html" ] && [ "$HIER" != "$ZIEL" ]; then
  echo "== Kopiere Spielpaket aus $HIER …"
  cp -r "$HIER"/. "$ZIEL"/
else
  echo "== Lade Spiel von GitHub …"
  for f in index.html server.js start.sh install.sh; do curl -fsSL "$REPO/$f" -o "$ZIEL/$f"; done
  mkdir -p "$ZIEL/standard" && curl -fsSL "$REPO/standard/yebisu.glb" -o "$ZIEL/standard/yebisu.glb" || true
  curl -fsSL "$REPO/standard/troll.glb" -o "$ZIEL/standard/troll.glb" || true
  curl -fsSL "$REPO/standard/maki.glb" -o "$ZIEL/standard/maki.glb" || true
  curl -fsSL "$REPO/standard/metti.glb" -o "$ZIEL/standard/metti.glb" || true
  curl -fsSL "$REPO/standard/chris.glb" -o "$ZIEL/standard/chris.glb" || true
  curl -fsSL "$REPO/standard/ungoll.glb" -o "$ZIEL/standard/ungoll.glb" || true
  curl -fsSL "$REPO/standard/skybuero.glb" -o "$ZIEL/standard/skybuero.glb" || true
  curl -fsSL "$REPO/standard/mustang.glb" -o "$ZIEL/standard/mustang.glb" || true
  curl -fsSL "$REPO/standard/bafti.glb" -o "$ZIEL/standard/bafti.glb" || true
fi
mkdir -p "$ZIEL/data" "$ZIEL/assets"
chown -R "$BENUTZER": "$ZIEL"

# 3. Dienst: läuft immer, startet nach Updates und nach einem Neustart von selbst
cat > /etc/systemd/system/funracer.service <<DIENST
[Unit]
Description=Fun-Racer Spieleserver
After=network-online.target
Wants=network-online.target

[Service]
User=$BENUTZER
WorkingDirectory=$ZIEL
Environment=PORT=$PORT
ExecStart=$NODE server.js
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
DIENST
systemctl daemon-reload
systemctl enable funracer >/dev/null 2>&1
systemctl restart funracer

# 4. Firewall des Servers öffnen
if command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld; then
  firewall-cmd --permanent --add-port="$PORT/tcp" >/dev/null && firewall-cmd --reload >/dev/null
  echo "== Firewall: Port $PORT geöffnet"
elif command -v ufw >/dev/null 2>&1; then ufw allow "$PORT/tcp" >/dev/null || true
fi

sleep 2
IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
if systemctl is-active --quiet funracer; then
  echo ""
  echo "Fertig! Der Spieleserver läuft."
  echo "  Im Heimnetz:          http://$IP:$PORT"
  echo "  Von außen (nach Portfreigabe im eero): http://creaos.duckdns.org:$PORT"
  echo ""
  echo "Jetzt die Seite öffnen und dich als Erster registrieren – dieses Konto ist der Admin."
  echo "Diese Server-IP für die Portfreigabe im eero: $IP  (Port $PORT, TCP)"
else
  echo "Der Dienst läuft nicht. Fehler ansehen mit:  journalctl -u funracer -n 50"; exit 1
fi
