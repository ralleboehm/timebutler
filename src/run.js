#!/usr/bin/env node
// Monatsbericht: Timebutler-Exporte laden -> archivieren -> PDF + CSV erzeugen -> per Mail versenden.
//
//   node src/run.js                 normaler Lauf (für cron am Stichtag)
//   node src/run.js --no-mail       nur erzeugen und archivieren, nichts versenden
//   node src/run.js --to a@b.de     Testversand an eine andere Adresse (ohne CC/BCC)
//   node src/run.js --from-dir DIR  vorhandene Exporte aus DIR statt Timebutler verwenden (Test)
//   node src/run.js --date 2026-12-20  Laufdatum vorgeben (nur zusammen mit --from-dir)
process.env.TZ = process.env.TZ || 'Europe/Berlin';

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadConfig } from './config.js';
import { TimebutlerClient } from './timebutler.js';
import { decodeExport, toCsv } from './csv.js';
import { buildReport, reportCsvTables, reportPeriod, fmtDate } from './report.js';
import { renderReportPdf } from './report-pdf.js';
import { sendMail } from './mail.js';

const RAW_FILES = {
  absences: 'timebutler-abwesenheiten.csv',
  vacToday: 'timebutler-urlaubskonten-bis-stichtag.csv',
  vacAll: 'timebutler-urlaubskonten-gesamtjahr.csv',
  users: 'timebutler-mitarbeiterdaten.csv',
};

function parseArgs(argv) {
  const args = { mail: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-mail') args.mail = false;
    else if (a === '--from-dir') args.fromDir = argv[++i];
    else if (a === '--date') args.date = argv[++i];
    else if (a === '--to') args.to = argv[++i];
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`Unbekannte Option: ${a}`);
  }
  return args;
}

const pad = (v) => String(v).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function loadExports(cfg, args, runDate) {
  if (args.fromDir) {
    const raw = {};
    for (const [k, f] of Object.entries(RAW_FILES)) raw[k] = { buffer: fs.readFileSync(path.join(args.fromDir, f)), contentType: 'text/csv;charset=ISO-8859-1' };
    return raw;
  }
  const tb = new TimebutlerClient(cfg.timebutler);
  await tb.login();
  try {
    const y = runDate.getFullYear();
    // Vorjahr bis Folgejahr, damit Anträge für später im Jahr und über den Jahreswechsel enthalten sind
    const absences = await tb.exportAbsences({ from: new Date(y - 1, 0, 1), to: new Date(y + 1, 11, 31), types: cfg.reportTypes });
    const vacToday = await tb.exportVacationAccounts({ year: y, filterMaxDate: '-2' });
    const vacAll = await tb.exportVacationAccounts({ year: y, filterMaxDate: '0' });
    const users = await tb.exportUsers();
    return { absences, vacToday, vacAll, users };
  } finally {
    await tb.logout();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 9).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    return;
  }
  if (args.date && !args.fromDir) throw new Error('--date ist nur zusammen mit --from-dir erlaubt (Timebutler rechnet immer mit dem heutigen Tag).');
  const cfg = loadConfig();
  const runDate = args.date ? new Date(`${args.date}T12:00:00`) : new Date();
  const { stichtag } = reportPeriod(runDate, cfg.stichtagDay);
  const label = `${stichtag.getFullYear()}-${pad(stichtag.getMonth() + 1)}`;
  const archive = path.join(cfg.archiveDir, label);
  fs.mkdirSync(archive, { recursive: true, mode: 0o750 });

  console.log(`[${new Date().toISOString()}] Monatsbericht ${label}, Stichtag ${fmtDate(stichtag)}`);
  const raw = await loadExports(cfg, args, runDate);

  // Rohdaten unverändert archivieren (Nachweis für Audits); enthalten keine Krankmeldungen
  const sums = [];
  for (const [k, f] of Object.entries(RAW_FILES)) {
    if (!args.fromDir) fs.writeFileSync(path.join(archive, f), raw[k].buffer, { mode: 0o640 });
    sums.push(`${sha256(raw[k].buffer)}  ${f}`);
  }

  const report = buildReport({
    absencesCsv: decodeExport(raw.absences.buffer, raw.absences.contentType),
    vacTodayCsv: decodeExport(raw.vacToday.buffer, raw.vacToday.contentType),
    vacAllCsv: decodeExport(raw.vacAll.buffer, raw.vacAll.contentType),
    usersCsv: decodeExport(raw.users.buffer, raw.users.contentType),
    runDate,
    stichtagDay: cfg.stichtagDay,
    reportTypes: cfg.reportTypes,
    excludeFromAccounts: cfg.excludeFromAccounts,
  });

  const slug = cfg.companyName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const files = [];
  const pdfName = `${slug}-Urlaubsbericht-${isoDay(stichtag)}.pdf`;
  files.push({ filename: pdfName, contentType: 'application/pdf', content: renderReportPdf(report, { companyName: cfg.companyName, preparedBy: 'Vonnebrink IT Operations' }) });
  const tables = reportCsvTables(report);
  for (const [k, t] of Object.entries(tables)) {
    files.push({ filename: `${slug}-${k}-${isoDay(stichtag)}.csv`, contentType: 'text/csv', content: toCsv(t.header, t.rows) });
  }
  for (const f of files) {
    fs.writeFileSync(path.join(archive, f.filename), f.content, { mode: 0o640 });
    sums.push(`${sha256(f.content)}  ${f.filename}`);
  }
  fs.writeFileSync(path.join(archive, 'sha256sums.txt'), sums.join('\n') + '\n', { mode: 0o640 });
  console.log(`Archiv: ${archive} (${report.antraege.length} Anträge, ${report.konten.length} Urlaubskonten, ${report.benutzer.length} Benutzer)`);
  for (const w of report.warnings) console.warn(`Hinweis: ${w}`);

  if (!args.mail) { console.log('--no-mail: kein Versand.'); return; }
  const to = args.to ? [args.to] : cfg.mail.to;
  const text = [
    'Guten Tag,',
    '',
    `anbei der Urlaubsbericht von ${cfg.companyName} zum Stichtag ${fmtDate(stichtag)} (Berichtszeitraum ${fmtDate(report.from)} bis ${fmtDate(stichtag)}).`,
    '',
    'Inhalt:',
    `1. Anträge im Berichtszeitraum mit Eingabe- und Genehmigungszeitpunkt (${report.antraege.length})`,
    '2. Urlaubskonten zum Stichtag: noch vorhandener Urlaub und davon bereits verplante Tage',
    `3. Benutzer und Berechtigungen in Timebutler (${report.benutzer.length})`,
    '',
    'Die Tabellen liegen zusätzlich als CSV-Dateien bei.',
    ...(report.warnings.length ? ['', 'Hinweise:', ...report.warnings.map((w) => `- ${w}`)] : []),
    '',
    'Diese E-Mail wurde automatisch erstellt.',
    '',
    'Mit freundlichen Grüßen',
    'Vonnebrink IT Operations',
    'im Auftrag von ' + cfg.companyName,
  ].join('\n');
  await sendMail(cfg.smtp, {
    from: cfg.mail.from, to, cc: args.to ? [] : cfg.mail.cc, bcc: args.to ? [] : cfg.mail.bcc,
    subject: `${cfg.companyName}: Urlaubsbericht zum ${fmtDate(stichtag)}`,
    text,
    attachments: files,
  });
  console.log(`Versendet an: ${to.join(', ')}`);
}

main().catch(async (err) => {
  console.error(`FEHLER: ${err.message}`);
  try {
    const cfg = loadConfig();
    if (cfg.mail.admin.length && cfg.smtp.host) {
      await sendMail(cfg.smtp, {
        from: cfg.mail.from, to: cfg.mail.admin,
        subject: `FEHLER: ${cfg.companyName} Urlaubsbericht`,
        text: `Der automatische Urlaubsbericht ist fehlgeschlagen:\n\n${err.stack || err.message}\n\nServer: ${process.env.HOSTNAME || ''}\nZeit: ${new Date().toISOString()}`,
      });
    }
  } catch (e) {
    console.error(`Fehler-Mail konnte nicht gesendet werden: ${e.message}`);
  }
  process.exit(1);
});
