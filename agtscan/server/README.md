# AGTScan-Proxy (Remote-Speicherung über PostgreSQL)

Die AGTScan-PWA läuft im Browser und kann sich **nicht direkt** mit einem
PostgreSQL-Server verbinden (Postgres spricht ein eigenes TCP-Protokoll, Browser
können nur HTTP/HTTPS). Dieser kleine Proxy sitzt dazwischen: die App schickt ihm
die Postgres-Zugangsdaten, er führt die Abfragen aus.

## Starten

```bash
cd agtscan/server
npm install
npm start          # lauscht auf Port 8787 (PORT=… zum Ändern)
```

## In der App eintragen

Einstellungen → **Speicherung** → „Geräte“ bzw. „Personen“ auf **Remote** stellen.
Dann unter **Remote-Verbindung**:

- **Server-URL (Proxy):** die öffentliche Adresse dieses Proxys, z. B.
  `https://mein-proxy.example.com`
- **Postgres-URL:** z. B. `postgresql://host:5432/agtscan`
  (für verwaltete DBs ggf. `...?sslmode=require`)
- **Benutzername / Passwort:** die Postgres-Zugangsdaten

Mit **Verbindung testen** prüfen, dann **Speichern & verbinden**.

## Wie die Daten liegen

Pro Sammlung eine Tabelle. Die App ruft beim Verbinden automatisch den
Schema-Aufbau auf, und jeder Zugriff legt fehlende Tabellen/Spalten selbst an
(`CREATE TABLE IF NOT EXISTS` + `ADD COLUMN IF NOT EXISTS`). Eine leere,
frische PostgreSQL-Datenbank genügt also — alles Nötige entsteht von allein:

```sql
CREATE TABLE agtscan_devices   (id TEXT PRIMARY KEY, ord DOUBLE PRECISION, data JSONB NOT NULL);
CREATE TABLE agtscan_locations (id TEXT PRIMARY KEY, ord DOUBLE PRECISION, data JSONB NOT NULL);
CREATE TABLE agtscan_persons   (id TEXT PRIMARY KEY, ord DOUBLE PRECISION, data JSONB NOT NULL);
CREATE TABLE agtscan_events    (id TEXT PRIMARY KEY, ord DOUBLE PRECISION, data JSONB NOT NULL);
```

- Bereich **Geräte** = `devices` + `locations`
- Bereich **Personen** = `persons` + `events`

Der Datensatz selbst steht als JSON in `data`, `ord` dient der Sortierung.

## REST-Schnittstelle

Verbindung je Request über Header: `X-DB-Url`, `X-DB-User`, `X-DB-Password`.

- `GET  /api/health` → prüft die DB-Verbindung **und legt das komplette Schema an**
- `POST /api/init` → baut das komplette Schema (idempotent); wird beim Verbinden aufgerufen
- `GET  /api/<collection>` → Array aller Datensätze (legt die Tabelle bei Bedarf an)
- `PUT  /api/<collection>` → ersetzt die Sammlung (Body = Array)

`<collection>` ∈ `devices | locations | persons | events`.

## ⚠️ Sicherheit

Dieser Proxy verbindet sich mit **genau den Zugangsdaten, die die App sendet**.
Betreibe ihn daher nur in einem vertrauenswürdigen Netz bzw. hinter einer eigenen
Authentifizierung/Allow-List und **über HTTPS**. Stelle ihn nicht ungeschützt
offen ins Internet. Die in der App eingegebenen Zugangsdaten liegen im Browser
(`localStorage`) — nutze einen DB-Benutzer mit minimalen Rechten.
