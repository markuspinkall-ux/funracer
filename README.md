# Fun-Racer

Browser-Rennspiel mit Lobby, Fahrerauswahl und Strecken-Editor. Dieses Repository enthält nur den **Spielcode** – Grafiken, Fahrer, Strecken (`assets/`, `config.json`) und Konten (`data/`) liegen auf dem Spieleserver.

## Server starten

```sh
sh start.sh          # startet node server.js und nach Updates automatisch neu
PORT=8080 sh start.sh
```

Braucht Node.js ab Version 18. Das erste registrierte Konto ist Admin (oder `ADMINS=Name`).

## Updates

Im Spiel als Admin anmelden → Einstellungen → **Update von GitHub** → „Jetzt aktualisieren“.
Der Server holt `index.html`, `server.js` und `start.sh` aus diesem Repository; `data/`, `assets/` und `config.json` bleiben unangetastet.
