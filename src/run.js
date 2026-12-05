#!/usr/bin/env node
// Monatsbericht: Timebutler-Exporte laden -> archivieren -> PDF + CSV erzeugen -> per Mail versenden.
//
//   node src/run.js                 versendet den Bericht des letzten abgeschlossenen Zeitraums,
//                                   falls noch nicht geschehen (darf beliebig oft laufen, z. B. stündlich)
//   node src/run.js --no-mail       nur erzeugen und archivieren, nichts versenden
//   node src/run.js --vorschau      aktueller Stand bis heute ansehen (laufender Zeitraum), nie versendet
//   node src/run.js --to a@b.de     Testversand an eine Adresse (ohne CC/BCC, zählt nicht als versendet)
//   node src/run.js --force         erneut versenden, auch wenn schon versendet
//   node src/run.js --from-dir DIR --date 2026-12-21   vorhandene Exporte aus DIR verwenden (Test)
process.env.TZ = process.env.TZ || 'Europe/Berlin';

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { loadConfig } from './config.js';
import { TimebutlerClient } from './timebutler.js';
import { decodeExport, toCsv } from './csv.js';
import { buildReport, reportCsvTables, reportPeriod, previewPeriod, fmtDate, fmtDateTime } from './report.js';
import { renderReportPdf } from './report-pdf.js';
import { sendMail } from './mail.js';

const RAW_FILES = {
  absences: 'timebutler-abwesenheiten.csv',
  urlaubBis: 'timebutler-urlaub-bis-stichtag.csv',
  urlaubNach: 'timebutler-urlaub-nach-stichtag.csv',
  vacAll: 'timebutler-urlaubskonten.csv',
  users: 'timebutler-mitarbeiterdaten.csv',
};
const SENT_MARKER = 'VERSENDET.txt';

function parseArgs(argv) {
  const args = { mail: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-mail') args.mail = false;
    else if (a === '--vorschau' || a === '--preview') { args.preview = true; args.mail = false; }
    else if (a === '--force') args.force = true;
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
const log = (msg) => console.log(`[${fmtDateTime(new Date())}] ${msg}`);

async function loadExports(cfg, args, stichtag) {
  if (args.fromDir) {
    const raw = {};
    for (const [k, f] of Object.entries(RAW_FILES)) raw[k] = { buffer: fs.readFileSync(path.join(args.fromDir, f)), contentType: 'text/csv;charset=ISO-8859-1' };
    return raw;
  }
  const tb = new TimebutlerClient(cfg.timebutler);
  await tb.login();
  try {
    const y = stichtag.getFullYear();
    const dayAfter = new Date(y, stichtag.getMonth(), stichtag.getDate() + 1);
    return {
      // Vorjahr bis Folgejahr, damit Anträge für später im Jahr und über den Jahreswechsel enthalten sind
      absences: await tb.exportAbsences({ from: new Date(y - 1, 0, 1), to: new Date(y + 1, 11, 31), types: cfg.reportTypes }),
      // Urlaub anteilig bis zum Stichtag und danach (Timebutler rechnet Arbeitstage und Feiertage)
      urlaubBis: await tb.exportAbsences({ from: new Date(y, 0, 1), to: stichtag, types: ['Urlaub'] }),
      urlaubNach: dayAfter.getFullYear() === y
        ? await tb.exportAbsences({ from: dayAfter, to: new Date(y, 11, 31), types: ['Urlaub'] })
        : { buffer: Buffer.from('Von;Bis\r\n'), contentType: 'text/csv' },
      vacAll: await tb.exportVacationAccounts({ year: y, filterMaxDate: '0' }),
      users: await tb.exportUsers(),
    };
  } finally {
    await tb.logout();
  }
}

async function main(cfg, args) {
  if (args.date && !args.fromDir) throw new Error('--date ist nur zusammen mit --from-dir erlaubt.');
  const runDate = args.date ? new Date(`${args.date}T12:00:00`) : new Date();
  if (args.preview && (args.to || args.force)) throw new Error('--vorschau versendet nie; --to/--force sind damit nicht möglich.');
  const period = args.preview ? previewPeriod(runDate, cfg.stichtagDay) : reportPeriod(runDate, cfg.stichtagDay);
  const { stichtag } = period;
  const label = `${stichtag.getFullYear()}-${pad(stichtag.getMonth() + 1)}`;
  // Vorschauen landen getrennt vom Audit-Archiv
  const archive = args.preview ? path.join(cfg.archiveDir, 'vorschau', isoDay(stichtag)) : path.join(cfg.archiveDir, label);
  const marker = path.join(archive, SENT_MARKER);

  const realSend = args.mail && !args.to;
  if (realSend && !args.force && fs.existsSync(marker)) return; // schon erledigt, still beenden

  fs.mkdirSync(archive, { recursive: true, mode: 0o750 });
  log(args.preview ? `VORSCHAU, Stand ${fmtDate(stichtag)} (wird nicht versendet)` : `Monatsbericht ${label}, Stichtag ${fmtDate(stichtag)}`);
  const raw = await loadExports(cfg, args, stichtag);

  // Rohdaten unverändert archivieren (Nachweis für Audits); enthalten keine Krankmeldungen
  const sums = [];
  for (const [k, f] of Object.entries(RAW_FILES)) {
    if (!args.fromDir) fs.writeFileSync(path.join(archive, f), raw[k].buffer, { mode: 0o640 });
    sums.push(`${sha256(raw[k].buffer)}  ${f}`);
  }

  const dec = (k) => decodeExport(raw[k].buffer, raw[k].contentType);
  const report = buildReport({
    absencesCsv: dec('absences'), urlaubBisCsv: dec('urlaubBis'), urlaubNachCsv: dec('urlaubNach'),
    vacAllCsv: dec('vacAll'), usersCsv: dec('users'),
    runDate, stichtagDay: cfg.stichtagDay, reportTypes: cfg.reportTypes, excludeFromAccounts: cfg.excludeFromAccounts, period,
  });

  const slug = (args.preview ? 'VORSCHAU-' : '') + cfg.companyName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const files = [{
    filename: `${slug}-Urlaubsbericht-${isoDay(stichtag)}.pdf`,
    contentType: 'application/pdf',
    content: renderReportPdf(report, { companyName: cfg.companyName, preparedBy: cfg.companyName }),
  }];
  for (const [k, t] of Object.entries(reportCsvTables(report))) {
    files.push({ filename: `${slug}-${k}-${isoDay(stichtag)}.csv`, contentType: 'text/csv', content: toCsv(t.header, t.rows) });
  }
  for (const f of files) {
    fs.writeFileSync(path.join(archive, f.filename), f.content, { mode: 0o640 });
    sums.push(`${sha256(f.content)}  ${f.filename}`);
  }
  fs.writeFileSync(path.join(archive, 'sha256sums.txt'), sums.join('\n') + '\n', { mode: 0o640 });
  log(`Archiv: ${archive} (${report.antraege.length} Anträge, ${report.konten.length} Urlaubskonten, ${report.benutzer.length} Benutzer)`);
  for (const w of report.warnings) log(`Hinweis: ${w}`);

  if (!args.mail) {
    log(`Kein Versand. PDF: ${path.join(archive, files[0].filename)}`);
    // Am Mac im Terminal: PDF gleich öffnen
    if (process.platform === 'darwin' && process.stdout.isTTY) spawn('open', [path.join(archive, files[0].filename)], { stdio: 'ignore', detached: true }).unref();
    return;
  }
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
    cfg.companyName,
  ].join('\n');
  await sendMail(cfg.smtp, {
    from: cfg.mail.from, to, cc: args.to ? [] : cfg.mail.cc, bcc: args.to ? [] : cfg.mail.bcc,
    subject: `${cfg.companyName}: Urlaubsbericht zum ${fmtDate(stichtag)}`,
    text,
    attachments: files,
  });
  log(`Versendet an: ${[...to, ...(args.to ? [] : cfg.mail.cc)].join(', ')}`);
  if (realSend) fs.writeFileSync(marker, `Versendet am ${fmtDateTime(new Date())} an ${[...to, ...cfg.mail.cc, ...cfg.mail.bcc].join(', ')}\n`, { mode: 0o640 });
}

let cfg;
try {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 10).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(0);
  }
  cfg = loadConfig();
  await main(cfg, args);
} catch (err) {
  log(`FEHLER: ${err.message}`);
  // Fehler-Mail höchstens einmal pro Tag, damit stündliche Läufe nicht das Postfach füllen
  try {
    const flag = cfg && path.join(cfg.archiveDir, `.fehler-gemeldet-${isoDay(new Date())}`);
    if (cfg && cfg.mail.admin.length && cfg.smtp.host && !fs.existsSync(flag)) {
      await sendMail(cfg.smtp, {
        from: cfg.mail.from, to: cfg.mail.admin,
        subject: `FEHLER: ${cfg.companyName} Urlaubsbericht`,
        text: `Der automatische Urlaubsbericht ist fehlgeschlagen. Er wird stündlich erneut versucht; diese Meldung kommt höchstens einmal am Tag.\n\n${err.stack || err.message}\n\nZeit: ${new Date().toISOString()}`,
      });
      fs.mkdirSync(cfg.archiveDir, { recursive: true });
      fs.writeFileSync(flag, '');
    }
  } catch (e) {
    log(`Fehler-Mail konnte nicht gesendet werden: ${e.message}`);
  }
  process.exitCode = 1;
}
