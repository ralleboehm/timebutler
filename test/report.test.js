process.env.TZ = 'Europe/Berlin';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeExport, parseCsv, parseDeDate, parseNumber } from '../src/csv.js';
import { buildReport, reportPeriod, previewPeriod } from '../src/report.js';
import { renderReportPdf } from '../src/report-pdf.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const read = (f) => decodeExport(fs.readFileSync(path.join(dir, f)));
const fixtures = () => ({
  absencesCsv: read('timebutler-abwesenheiten.csv'),
  urlaubBisCsv: read('timebutler-urlaub-bis-stichtag.csv'),
  urlaubNachCsv: read('timebutler-urlaub-nach-stichtag.csv'),
  vacAllCsv: read('timebutler-urlaubskonten.csv'),
  usersCsv: read('timebutler-mitarbeiterdaten.csv'),
});
const base = { stichtagDay: 20, reportTypes: ['Urlaub', 'Überstundenabbau'], excludeFromAccounts: ['Böhm, Ralf'] };

test('CSV: Anführungszeichen, Semikolon, Umlaute aus ISO-8859-1', () => {
  assert.deepEqual(parseCsv('a;"b;c";"d ""e"""\r\nä;;x'), [['a', 'b;c', 'd "e"'], ['ä', '', 'x']]);
  assert.match(read('timebutler-mitarbeiterdaten.csv'), /Größe;Änne/);
  assert.equal(parseNumber('40,0 h'), 40);
  assert.equal(parseNumber('-'), 0);
  assert.equal(parseDeDate('3.11.2026, 9:17 Uhr').getHours(), 9);
  assert.equal(parseDeDate('-'), null);
});

test('Berichtszeitraum: immer der letzte abgeschlossene Zeitraum', () => {
  const d = (y, m, t) => new Date(y, m - 1, t, 10).toDateString();
  let p = reportPeriod(new Date(2026, 11, 21, 9), 20);   // 21.12. -> Stichtag 20.12.
  assert.equal(p.stichtag.toDateString(), d(2026, 12, 20));
  assert.equal(p.from.toDateString(), d(2026, 11, 21));
  p = reportPeriod(new Date(2026, 11, 20, 23), 20);      // am 20. selbst: noch der Vormonat
  assert.equal(p.stichtag.toDateString(), d(2026, 11, 20));
  p = reportPeriod(new Date(2027, 0, 5), 20);            // Anfang Januar -> Stichtag 20.12. Vorjahr
  assert.equal(p.stichtag.toDateString(), d(2026, 12, 20));
  p = reportPeriod(new Date(2027, 0, 21), 20);           // über den Jahreswechsel
  assert.equal(p.from.toDateString(), d(2026, 12, 21));
});

test('Vorschau: laufender Zeitraum bis heute', () => {
  const d = (y, m, t) => new Date(y, m - 1, t).toDateString();
  let p = previewPeriod(new Date(2026, 11, 5, 14), 20);
  assert.equal(p.from.toDateString(), d(2026, 11, 21));
  assert.equal(p.stichtag.toDateString(), d(2026, 12, 5));
  p = previewPeriod(new Date(2026, 11, 20, 14), 20);     // am Stichtag selbst
  assert.equal(p.from.toDateString(), d(2026, 11, 21));
  p = previewPeriod(new Date(2026, 11, 21, 9), 20);      // erster Tag des neuen Zeitraums
  assert.equal(p.from.toDateString(), d(2026, 12, 21));
  const r = buildReport({ ...fixtures(), ...base, runDate: new Date(2026, 11, 5), period: previewPeriod(new Date(2026, 11, 5), 20) });
  assert.equal(r.preview, true);
  assert.ok(r.antraege.every((a) => a.eingabe <= r.toEnd || a.genehmigung <= r.toEnd));
});

for (const runDay of [21, 28]) {
  test(`Urlaubskonten zum Stichtag, Lauf am ${runDay}.12. liefert dasselbe Ergebnis`, () => {
    const r = buildReport({ ...fixtures(), ...base, runDate: new Date(2026, 11, runDay, 10) });
    const k = Object.fromEntries(r.konten.map((x) => [x.mitarbeiter, [x.gesamt, x.genommen, x.vorhanden, x.verplant, x.frei, x.beantragt]]));
    assert.deepEqual(k['Muster, Max'], [32, 20, 12, 7, 5, 0]);
    assert.deepEqual(k['Beispiel, Jörg'], [30, 25, 5, 0, 5, 0]);
    // Antrag am 19.12. gestellt, erst am 21.12. genehmigt: zum Stichtag noch offen, nicht verplant
    assert.deepEqual(k['Größe, Änne'], [28, 10.5, 17.5, 0, 17.5, 2]);
    assert.ok(!k['Böhm, Ralf'], 'ausgeschlossenes Konto');
    assert.deepEqual(r.warnings, []);
  });
}

test('Anträge: nur im Zeitraum eingegeben oder genehmigt', () => {
  const r = buildReport({ ...fixtures(), ...base, runDate: new Date(2026, 11, 21) });
  assert.equal(r.antraege.length, 4);
  assert.ok(r.antraege.every((a) => (a.eingabe >= r.from && a.eingabe <= r.toEnd) || (a.genehmigung >= r.from && a.genehmigung <= r.toEnd)));
  assert.equal(r.benutzer.length, 4); // Benutzerliste bleibt vollständig
});

test('Gegenprobe: Abweichung zum Timebutler-Urlaubskonto wird gemeldet', () => {
  const f = fixtures();
  f.vacAllCsv = f.vacAllCsv.replace('32,0;27,0;5,0', '32,0;29,0;3,0');
  const r = buildReport({ ...f, ...base, runDate: new Date(2026, 11, 21) });
  assert.ok(r.warnings.some((w) => w.startsWith('Urlaubskonto Muster, Max')));
});

test('Krankmeldungen werden nie übernommen, auch wenn sie im Export stehen', () => {
  const f = fixtures();
  f.absencesCsv += '1.12.2026;1.12.2026;nein;-;Muster;Max;101;nein;;Krankheit;nein;Bearbeitet;1,0;0;1,0;1,0;1,0;ja;;1.12.2026, 8:00 Uhr;-\r\n';
  const r = buildReport({ ...f, ...base, reportTypes: ['Urlaub', 'Krankheit'], runDate: new Date(2026, 11, 21) });
  assert.ok(!r.antraege.some((a) => /krank/i.test(a.typ)));
});

test('PDF: gültige Struktur und Seitenumbruch bei vielen Zeilen', () => {
  const f = fixtures();
  for (let i = 0; i < 120; i++) f.absencesCsv += `${(i % 28) + 1}.12.2026;${(i % 28) + 1}.12.2026;nein;-;Test;Person ${i};${i};nein;;Urlaub;nein;Genehmigt;1,0;0;1,0;1,0;1,0;-;;1.12.2026, 8:00 Uhr;1.12.2026, 9:00 Uhr\r\n`;
  const r = buildReport({ ...f, ...base, runDate: new Date(2026, 11, 21) });
  const pdf = renderReportPdf(r, { companyName: 'Mio Film', preparedBy: 'Mio Film' }).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4'));
  assert.ok(pdf.trimEnd().endsWith('%%EOF'));
  const count = Number(/\/Count (\d+)/.exec(pdf)[1]);
  assert.ok(count >= 3, `erwartet mehrere Seiten, war ${count}`);
  const xref = Number(/startxref\n(\d+)/.exec(pdf)[1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref');
  const first = /\n0000000000 65535 f \n(\d{10})/.exec(pdf.slice(xref))[1];
  assert.equal(pdf.slice(Number(first), Number(first) + 7), '1 0 obj');
});
