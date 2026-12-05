# Timebutler-Monatsbericht

Erstellt jeden Monat zum Stichtag (20.) automatisch einen Urlaubsbericht aus Timebutler und schickt ihn vom Postfach von Mio Film (IONOS) an die Steuerberatung. Ohne externe Pakete, nur Node.js. Läuft auf dem MacBook im Büro.

**Inhalt des Berichts (PDF + CSV-Anlagen)**

1. **Anträge im Berichtszeitraum** (21. des Vormonats bis 20.): jeder Antrag, der in diesem Zeitraum eingegeben oder genehmigt wurde, mit Eingabedatum und Datum der Genehmigung aus Timebutler.
2. **Urlaubskonten zum Stichtag**: Gesamtguthaben, genommen, *noch vorhanden*, *davon bereits verplant* (genehmigter Urlaub nach dem Stichtag), *noch frei* und offene Anträge.
3. **Benutzer und Berechtigungen**: alle Timebutler-Konten mit Nutzertyp (Administrator:in / Vorgesetzte:r / Mitarbeitende:r), gesperrt ja/nein.

Krankmeldungen werden nie exportiert, versendet oder archiviert.

## So funktioniert es

Der Mac muss am 20. nicht eingeschaltet sein. Das Tool prüft **stündlich** (und nach jedem Hochfahren/Aufwachen), ob der Bericht für den letzten abgeschlossenen Zeitraum schon verschickt wurde. Wenn nicht, erstellt und verschickt es ihn. Danach beendet es sich bei jedem weiteren Lauf sofort, bis zum nächsten 21.

Die Urlaubskonten werden dabei **auf den Stichtag zurückgerechnet**, das Ergebnis ist also dasselbe, egal ob der Bericht am 21. oder erst am 28. entsteht:

- *genommen* = Urlaubstage vom 1.1. bis zum Stichtag, *verplant* = Urlaubstage nach dem Stichtag bis 31.12. Timebutler liefert dafür die anteiligen Arbeitstage je Zeitraum (Feiertage und Arbeitstage sind schon berücksichtigt).
- Es zählen nur Anträge, die bis zum Stichtag 23:59 genehmigt waren. Später genehmigte Anträge erscheinen als „offen“.
- Gegenprobe: Die Summe aller genehmigten Tage muss mit dem Urlaubskonto in Timebutler übereinstimmen, sonst steht ein Hinweis im Bericht.

Die Timebutler-API liefert keine Zeitstempel für Eingabe und Genehmigung. Das Tool meldet sich deshalb mit dem Admin-Konto von Vonnebrink an der Timebutler-Weboberfläche an und lädt dieselben CSV-Exporte, die man unter *Berichte → Downloadcenter* bekommt.

Jeder Bericht wird unter `archive/JJJJ-MM/` abgelegt: Rohdaten aus Timebutler, PDF, CSV-Anlagen, `sha256sums.txt` mit Prüfsummen und `VERSENDET.txt` mit Zeitpunkt und Empfängern. Das ist der Nachweis für ein späteres Audit.

## Einrichtung auf dem MacBook

Alle Schritte im Terminal, angemeldet mit dem Benutzer, unter dem das Tool laufen soll.

### 1. Voraussetzungen

```bash
xcode-select --install     # installiert git (falls noch nicht vorhanden)
node --version             # muss 18.17 oder neuer sein
```

Fehlt Node.js: die LTS-Version von https://nodejs.org installieren.

FileVault sollte eingeschaltet sein, weil in der `.env` Passwörter stehen:

```bash
fdesetup status
```

### 2. Timebutler-Konto

Das Tool meldet sich mit dem Admin-Konto `rbohm@vonnebrink.com` an. Voraussetzungen:

- Das Konto hat ein Passwort (Login mit E-Mail + Passwort, nicht nur über Google/Apple).
- Keine Zwei-Faktor-Anmeldung.
- Nach einer Passwortänderung muss das neue Passwort in die `.env`, sonst schlägt der nächste Lauf fehl (es kommt eine Fehler-Mail).

`EXCLUDE_FROM_ACCOUNTS=Böhm, Ralf` sorgt dafür, dass dieses Konto nicht in den Urlaubskonten erscheint.

### 3. Repo holen und konfigurieren

Wichtig: nicht unter Dokumente, Schreibtisch oder Downloads ablegen, dort blockiert macOS Hintergrunddienste.

```bash
git clone https://github.com/ralleboehm/timebutler.git ~/timebutler
cd ~/timebutler
cp .env.example .env
chmod 600 .env
nano .env
```

### 4. Testen

```bash
cd ~/timebutler
npm test                                  # Selbsttest mit Beispieldaten, ohne Timebutler und ohne Mail
node src/run.js --vorschau                # aktueller Stand bis heute, PDF öffnet sich, nichts wird versendet
node src/run.js --to rbohm@vonnebrink.com # Testversand nur an dich (zählt nicht als versendet)
```

### 5. Automatik einschalten

```bash
cd ~/timebutler
./deploy/install-mac.sh
```

Das Skript fragt nach dem Admin-Passwort des Macs und richtet einen LaunchDaemon ein. Er läuft auch, wenn niemand am Mac angemeldet ist.

Achtung: Direkt nach der Installation läuft das Tool zum ersten Mal und versendet den Bericht für den letzten abgeschlossenen Zeitraum (z. B. bei Installation am 5.12. den Bericht zum 20.11.). Soll das nicht passieren, vorher den Zeitraum als erledigt markieren:

```bash
mkdir -p archive/2026-11 && echo "manuell als erledigt markiert" > archive/2026-11/VERSENDET.txt
```

Status und Log:

```bash
sudo launchctl print system/de.vonnebrink.timebutler-bericht | grep -E "state|last exit code"
tail -n 50 ~/timebutler/archive/run.log
```

Automatik wieder entfernen:

```bash
./deploy/install-mac.sh --remove
```

### Aktualisieren

```bash
cd ~/timebutler && git pull
```

Ein Neustart des Dienstes ist nicht nötig, der nächste stündliche Lauf nutzt den neuen Stand.

## Optionen

```
node src/run.js                    Bericht des letzten Zeitraums versenden, falls noch nicht geschehen
node src/run.js --vorschau         Vorschau: laufender Zeitraum mit heute als Stichtag, wird nie versendet
node src/run.js --no-mail          Bericht des letzten abgeschlossenen Zeitraums erzeugen, nicht versenden
node src/run.js --to a@b.de        Testversand an eine Adresse (ohne CC/BCC)
node src/run.js --force            erneut versenden, auch wenn schon versendet
node src/run.js --from-dir DIR --date 2026-12-21   vorhandene Exporte aus DIR verwenden (Test)
```

## Vorschau

Mit `node src/run.js --vorschau` lässt sich jederzeit nachsehen, wie der Bericht gerade aussehen würde: Zeitraum vom letzten 21. bis heute, Urlaubskonten zum heutigen Tag. Die Vorschau holt frische Daten aus Timebutler, öffnet das PDF direkt (am Mac) und legt alles unter `archive/vorschau/JJJJ-MM-TT/` ab, getrennt vom Audit-Archiv. Sie wird nie versendet und hat keinen Einfluss auf den automatischen Versand. Alte Vorschauen können jederzeit gelöscht werden.

## Wenn etwas schiefgeht

Bei einem Fehler geht eine Mail an `ADMIN_EMAIL`, höchstens einmal am Tag. Das Tool versucht es stündlich weiter, bis der Versand klappt. Der Fehler steht auch in `archive/run.log`. Häufige Ursachen:

- **Login fehlgeschlagen**: Passwort von `rbohm@vonnebrink.com` in Timebutler geändert, oder 2FA wurde aktiviert.
- **Export lieferte kein CSV**: Timebutler hat das Downloadcenter geändert. Dann muss `src/timebutler.js` angepasst werden.
- **SMTP-Fehler**: Passwort des Mio-Film-Postfachs geändert.

## Alternative: Linux-Server

Unter `deploy/` liegen auch eine systemd-Service- und Timer-Datei (stündlich). Installation unter `/opt/timebutler` mit einem Systembenutzer `timebutler`:

```bash
sudo cp deploy/timebutler-bericht.service deploy/timebutler-bericht.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now timebutler-bericht.timer
```
