# Timebutler-Monatsbericht

Erstellt jeden Monat zum Stichtag (20.) automatisch einen Urlaubsbericht aus Timebutler und schickt ihn vom Postfach von Mio Film (IONOS) an die Steuerberatung. Ohne externe Pakete, nur Node.js.

**Inhalt des Berichts (PDF + CSV-Anlagen)**

1. **Anträge im Berichtszeitraum** (21. des Vormonats bis 20.): jeder Antrag, der in diesem Zeitraum eingegeben oder genehmigt wurde, mit Eingabedatum und Datum der Genehmigung aus Timebutler.
2. **Urlaubskonten zum Stichtag**: Anspruch, genommen, *noch vorhanden* und *davon bereits verplant* (genehmigter Urlaub nach dem Stichtag) sowie *noch frei verplanbar*.
3. **Benutzer und Berechtigungen**: alle Timebutler-Konten mit Nutzertyp (Administrator:in / Vorgesetzte:r / Mitarbeitende:r), gesperrt ja/nein.

Krankmeldungen werden nie exportiert, versendet oder archiviert.

## So funktioniert es

Die Timebutler-API liefert keine Zeitstempel für Eingabe und Genehmigung. Das Tool meldet sich deshalb mit dem Admin-Konto von Vonnebrink an der Timebutler-Weboberfläche an und lädt dieselben CSV-Exporte, die man unter *Berichte → Downloadcenter* herunterladen kann:

| Export | Einstellung |
|---|---|
| Abwesenheiten | Vorjahr bis Folgejahr, nur `REPORT_TYPES` |
| Urlaubskonten | „Anträge taggenau bis heute“ → Stand zum Stichtag |
| Urlaubskonten | „Alle Urlaubsanträge Januar bis Dezember“ → inkl. verplanter Tage |
| Mitarbeiterdaten | alle Nutzertypen |

Weil Timebutler „bis heute“ rechnet, muss der Lauf **am Stichtag selbst** stattfinden (systemd-Timer am 20. um 23:30). Läuft er an einem anderen Tag, steht ein Hinweis im Bericht.

Jeder Lauf legt unter `archive/JJJJ-MM/` ab: die Rohdaten aus Timebutler, das PDF, die CSV-Anlagen und `sha256sums.txt` mit Prüfsummen. Das ist der Nachweis für ein späteres Audit.

## Einrichtung auf dem VPS (Ubuntu)

### 1. Timebutler-Konto für den Export

Das Tool meldet sich mit dem Admin-Konto `rbohm@vonnebrink.com` an. Voraussetzungen:

- Das Konto hat ein Passwort (Login mit E-Mail + Passwort, nicht nur über Google/Apple).
- Keine Zwei-Faktor-Anmeldung.
- Nach einer Passwortänderung muss das neue Passwort in die `.env`, sonst schlägt der nächste Lauf fehl (es kommt eine Fehler-Mail).

`EXCLUDE_FROM_ACCOUNTS=Böhm, Ralf` sorgt dafür, dass dieses Konto nicht in den Urlaubskonten erscheint.

### 2. Node.js prüfen (mindestens 18.17)

```bash
node --version
```

### 3. Eigenen Systembenutzer anlegen, Repo holen und konfigurieren

```bash
sudo useradd --system --home /opt/timebutler --shell /usr/sbin/nologin timebutler
sudo git clone https://github.com/ralleboehm/timebutler.git /opt/timebutler
sudo mkdir -p /opt/timebutler/archive
sudo cp /opt/timebutler/.env.example /opt/timebutler/.env
sudo nano /opt/timebutler/.env
sudo chown -R timebutler:timebutler /opt/timebutler
sudo chmod 600 /opt/timebutler/.env
sudo chmod 750 /opt/timebutler/archive
```

### 4. Testen

```bash
cd /opt/timebutler
sudo -u timebutler npm test                         # Selbsttest mit Beispieldaten, ohne Timebutler und ohne Mail
sudo -u timebutler node src/run.js --no-mail        # echte Daten holen, PDF in archive/ ansehen, nichts versenden
sudo -u timebutler node src/run.js --to rbohm@vonnebrink.com   # Testversand nur an dich
```

### 5. Zeitplan einrichten (20. jeden Monats, 23:30 Uhr deutscher Zeit)

Als systemd-Timer, der die deutsche Zeit unabhängig von der Zeitzone des Servers einhält:

```bash
sudo cp /opt/timebutler/deploy/timebutler-bericht.service /opt/timebutler/deploy/timebutler-bericht.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now timebutler-bericht.timer
systemctl list-timers timebutler-bericht.timer    # zeigt den nächsten Lauf
```

Den Pfad zu Node vorher mit `which node` prüfen; steht er nicht unter `/usr/bin/node`, in der `.service`-Datei anpassen.

Log ansehen:

```bash
journalctl -u timebutler-bericht.service -n 50
```

Lauf von Hand starten (z. B. zum Testen des Timers):

```bash
sudo systemctl start timebutler-bericht.service
```

War der Server am 20. aus, holt der Timer den Lauf beim nächsten Start nach. Der Bericht trägt dann einen Hinweis, dass er nicht am Stichtag erstellt wurde.

### Aktualisieren

```bash
cd /opt/timebutler && sudo -u timebutler git pull
```

## Optionen

```
node src/run.js                    normaler Lauf
node src/run.js --no-mail          nur erzeugen und archivieren
node src/run.js --to a@b.de        Testversand an eine Adresse (ohne CC/BCC)
node src/run.js --from-dir DIR --date 2026-12-20   vorhandene Exporte aus DIR verwenden (Test)
```

## Wenn etwas schiefgeht

Bei einem Fehler geht eine Mail an `ADMIN_EMAIL`, und der Fehler steht im Journal (`journalctl -u timebutler-bericht.service`). Häufige Ursachen:

- **Login fehlgeschlagen**: Passwort von `rbohm@vonnebrink.com` in Timebutler geändert, oder 2FA wurde aktiviert.
- **Export lieferte kein CSV**: Timebutler hat das Downloadcenter geändert. Dann muss `src/timebutler.js` angepasst werden.
