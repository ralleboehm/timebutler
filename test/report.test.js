process.env.TZ = 'Europe/Berlin';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeExport, parseCsv, parseDeDate, parseNumber } from '../src/csv.js';
import { buildReport, reportPeriod } from '../src/report.js';
import { renderReportPdf } from '../src/report-pdf.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = (f) => decodeExport(fs.readFileSync(path.join(dir, f)));
const fixtures = () => ({
  absencesCsv: read('timebutler-abwesenheiten.csv'),
  vacTodayCsv: read('timebutler-urlaubskonten-bis-stichtag.csv'),
  vacAllCsv: read('timebutler-urlaubskonten-gesamtjahr.csv'),
  usersCsv: read('timebutler-mitarbeiterdaten.csv'),
});

test('CSV: Anführungszeichen, Semikolon, Umlaute aus ISO-8859-1', () => {
  assert.deepEqual(parseCsv('a;"b;c";"d ""e"""\r\nä;;x'), [['a', 'b;c', 'd "e"'], ['ä', '', 'x']]);
  assert.match(read('timebutler-mitarbeiterdaten.csv'), /Größe;Änne/);
  assert.equal(parseNumber('40,0 h'), 40);
  assert.equal(parseNumber('-'), 0);
  assert.equal(parseDeDate('3.11.2026, 9:17 Uhr').getHours(), 9);
  assert.equal(parseDeDate('-'), null);
});

test('Berichtszeitraum: 21. Vormonat bis 20., auch über den Jahreswechsel', () => {
  const p = reportPeriod(new Date(2027, 0, 20, 23, 30), 20);
  assert.equal(p.from.toDateString(), new Date(2026, 11, 21).toDateString());
  assert.equal(p.stichtag.toDateString(), new Date(2027, 0, 20).toDateString());
});

test('Bericht: Zeitraum-Filter, verplante Tage, Ausschluss', () => {
  const r = buildReport({ ...fixtures(), runDate: new Date(2026, 11, 20, 23, 30), stichtagDay: 20, reportTypes: ['Urlaub', 'Überstundenabbau'], excludeFromAccounts: ['Admin, Vonnebrink'] });
  // Antrag vom 17.11. liegt vor dem Zeitraum, der vom 24.6. ebenfalls
  assert.equal(r.antraege.length, 3);
  assert.ok(r.antraege.every((a) => a.eingabe >= r.from));
  const max = r.konten.find((k) => k.mitarbeiter === 'Muster, Max');
  assert.deepEqual([max.vorhanden, max.verplant, max.frei], [12, 7, 5]);
  assert.ok(!r.konten.some((k) => k.mitarbeiter.startsWith('Admin')));
  assert.equal(r.benutzer.length, 4); // Benutzerliste bleibt vollständig
  assert.deepEqual(r.warnings, []);
});

test('Bericht: Warnung, wenn nicht am Stichtag gelaufen', () => {
  const r = buildReport({ ...fixtures(), runDate: new Date(2026, 11, 22), stichtagDay: 20, reportTypes: ['Urlaub'] });
  assert.ok(r.warnings.some((w) => w.includes('statt am Stichtag')));
});

test('Krankmeldungen werden nie übernommen, auch wenn sie im Export stehen', () => {
  const f = fixtures();
  f.absencesCsv += '1.12.2026;1.12.2026;nein;-;Muster;Max;101;nein;;Krankheit;nein;Bearbeitet;1,0;0;1,0;1,0;1,0;ja;;1.12.2026, 8:00 Uhr;-\r\n';
  const r = buildReport({ ...f, runDate: new Date(2026, 11, 20), stichtagDay: 20, reportTypes: ['Urlaub', 'Krankheit'] });
  assert.ok(!r.antraege.some((a) => /krank/i.test(a.typ)));
});

test('PDF: gültige Struktur und Seitenumbruch bei vielen Zeilen', () => {
  const f = fixtures();
  for (let i = 0; i < 120; i++) f.absencesCsv += `${(i % 28) + 1}.12.2026;${(i % 28) + 1}.12.2026;nein;-;Test;Person ${i};${i};nein;;Urlaub;nein;Genehmigt;1,0;0;1,0;1,0;1,0;-;;1.12.2026, 8:00 Uhr;1.12.2026, 9:00 Uhr\r\n`;
  const r = buildReport({ ...f, runDate: new Date(2026, 11, 20), stichtagDay: 20, reportTypes: ['Urlaub'] });
  const pdf = renderReportPdf(r, { companyName: 'Mio Film', preparedBy: 'Test' }).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4'));
  assert.ok(pdf.trimEnd().endsWith('%%EOF'));
  const count = Number(/\/Count (\d+)/.exec(pdf)[1]);
  assert.ok(count >= 3, `erwartet mehrere Seiten, war ${count}`);
  // xref-Offsets zeigen auf die Objekte
  const xref = Number(/startxref\n(\d+)/.exec(pdf)[1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref');
  const first = /\n0000000000 65535 f \n(\d{10})/.exec(pdf.slice(xref))[1];
  assert.equal(pdf.slice(Number(first), Number(first) + 7), '1 0 obj');
});
