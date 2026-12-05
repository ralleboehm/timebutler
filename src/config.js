// Liest die Konfiguration aus .env (ohne dotenv-Paket) und aus Umgebungsvariablen.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      // Kommentar am Zeilenende nur ohne Anführungszeichen entfernen
      const hash = value.indexOf(' #');
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const list = (v, sep = /[;,]/) => (v || '').split(sep).map((s) => s.trim()).filter(Boolean);
const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|ja)$/i.test(v));

export function loadConfig() {
  loadEnvFile(process.env.ENV_FILE || path.join(PROJECT_DIR, '.env'));
  const e = process.env;
  return {
    timebutler: {
      baseUrl: e.TIMEBUTLER_URL || 'https://app.timebutler.com',
      email: e.TIMEBUTLER_EMAIL || '',
      password: e.TIMEBUTLER_PASSWORD || '',
    },
    companyName: e.COMPANY_NAME || 'Mio Film',
    stichtagDay: Number(e.STICHTAG_DAY || 20),
    reportTypes: list(e.REPORT_TYPES || 'Urlaub;Überstundenabbau', ';'),
    excludeFromAccounts: list(e.EXCLUDE_FROM_ACCOUNTS, ';'), // "Nachname, Vorname; Nachname, Vorname"
    archiveDir: path.resolve(PROJECT_DIR, e.ARCHIVE_DIR || 'archive'),
    smtp: {
      host: e.SMTP_HOST || '',
      port: Number(e.SMTP_PORT || 465),
      secure: bool(e.SMTP_SECURE, true),
      user: e.SMTP_USER || '',
      pass: e.SMTP_PASS || '',
    },
    mail: {
      from: e.MAIL_FROM || '',
      to: list(e.MAIL_TO),
      cc: list(e.MAIL_CC),
      bcc: list(e.MAIL_BCC),
      admin: list(e.ADMIN_EMAIL),
    },
  };
}
