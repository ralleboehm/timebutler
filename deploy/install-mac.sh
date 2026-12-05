#!/bin/bash
# Richtet den Monatsbericht auf einem Mac als LaunchDaemon ein (stündliche Prüfung, Versand einmal pro Monat).
# Aufruf im Projektordner:  ./deploy/install-mac.sh          (deinstallieren: ./deploy/install-mac.sh --remove)
set -euo pipefail

LABEL=de.vonnebrink.timebutler-bericht
PLIST=/Library/LaunchDaemons/$LABEL.plist
DIR="$(cd "$(dirname "$0")/.." && pwd)"

if [ "${1:-}" = "--remove" ]; then
  sudo launchctl bootout system "$PLIST" 2>/dev/null || true
  sudo rm -f "$PLIST"
  echo "Entfernt. Projektordner und Archiv in $DIR bleiben erhalten."
  exit 0
fi

case "$DIR" in
  "$HOME/Documents"*|"$HOME/Desktop"*|"$HOME/Downloads"*)
    echo "Bitte nicht unter Dokumente/Schreibtisch/Downloads ablegen (macOS sperrt dort Hintergrunddienste)."
    echo "Empfohlen: $HOME/timebutler"
    exit 1 ;;
esac

NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then
  echo "Node.js nicht gefunden. Bitte zuerst die LTS-Version von https://nodejs.org installieren."
  exit 1
fi
if [ ! -f "$DIR/.env" ]; then
  echo ".env fehlt: cp .env.example .env und ausfüllen."
  exit 1
fi

chmod 600 "$DIR/.env"
mkdir -p "$DIR/archive"
chmod 700 "$DIR/archive"

sed -e "s#__USER__#$(id -un)#g" -e "s#__DIR__#$DIR#g" -e "s#__NODE__#$NODE#g" \
  "$DIR/deploy/$LABEL.plist" | sudo tee "$PLIST" > /dev/null
sudo chown root:wheel "$PLIST"
sudo chmod 644 "$PLIST"
sudo launchctl bootout system "$PLIST" 2>/dev/null || true
sudo launchctl bootstrap system "$PLIST"

echo "Installiert: $PLIST"
echo "Läuft als Benutzer $(id -un) mit $NODE"
echo "Log: $DIR/archive/run.log"
sudo launchctl print "system/$LABEL" | grep -E "state|last exit code" || true
