# Ich bin Lost

## Autoren

- Muhammad Bin Sajjad
- Hassan Daoud
- Gode Rammo
- Yasin zumrüt
- Omeed Sohrab

## Installation und Betrieb

Voraussetzung ist Node.js 24 oder 26 LTS. Für den lokalen Start `.env.example` nach `.env` kopieren, ein eigenes Lehrenden-Passwort setzen und `npm ci` sowie `npm start` ausführen. Die App ist standardmäßig unter `http://localhost:3000` erreichbar. Der Integrationstest läuft mit `npm test`.

Für den Server `NODE_ENV=production`, `LECTURER_PASSWORD` (mindestens 12 Zeichen), `PUBLIC_ORIGIN` (die öffentliche HTTPS-Adresse ohne Pfad) und `DATA_DIR` (ein dauerhaftes, beschreibbares Verzeichnis für SQLite) setzen. Pro Datenbank eine Node-Instanz betreiben. Der Reverse Proxy muss HTTP und WebSocket unter derselben Adresse weiterleiten. Der Healthcheck liegt unter `/healthz`.

Ein vorhandenes Archiv im alten JSON-Format kann mit `LEGACY_HISTORY_FILE` importiert werden. Dabei werden nur fehlende Einträge übernommen. Die produktive SQLite-Datei und ihre Sicherungen gehören außerhalb des Repositories.
