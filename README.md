# Fun-Racer

Browser-Rennspiel mit Lobby, Fahrerauswahl und Strecken-Editor. Dieses Repository enthält nur den **Spielcode** – Grafiken, Fahrer, Strecken (`assets/`, `config.json`) und Konten (`data/`) liegen auf dem Spieleserver.

## Einrichtung (einmalig)

Auf dem Server im Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/markuspinkall-ux/funracer/main/install.sh | sudo sh
```

Das Skript installiert bei Bedarf Node.js, holt das Spiel nach `~/funracer`, richtet den Dienst `funracer` ein (läuft immer, startet nach Updates und Neustarts von selbst) und öffnet Port 3000 in der Firewall. Danach nur noch Port 3000 im Router weiterleiten.

Ohne Dienst geht es auch von Hand: `sh start.sh` (bzw. `PORT=8080 sh start.sh`).

Braucht Node.js ab Version 18. Das erste registrierte Konto ist Admin (oder `ADMINS=Name`).

## Updates

Im Spiel als Admin anmelden → Einstellungen → **Update von GitHub** → „Jetzt aktualisieren“.
Der Server holt `index.html`, `server.js` und `start.sh` aus diesem Repository; `data/`, `assets/` und `config.json` bleiben unangetastet.
