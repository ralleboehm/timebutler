// Setzt den Monatsbericht als PDF (A4 quer).
import { PdfDocument, fitText, wrapText } from './pdf.js';
import { fmtDate, fmtDateTime, fmtNum } from './report.js';

const M = 36; // Rand in pt

export function renderReportPdf(r, { companyName, preparedBy }) {
  const title = r.preview
    ? `${companyName} – Urlaubsbericht VORSCHAU, Stand ${fmtDate(r.stichtag)}`
    : `${companyName} – Urlaubsbericht zum Stichtag ${fmtDate(r.stichtag)}`;
  const doc = new PdfDocument({ title, author: preparedBy });
  const W = doc.width - 2 * M;
  const bottom = M + 24;
  let y = 0;

  const newPage = () => {
    doc.addPage();
    doc.text(M, doc.height - M, title, { size: 11, bold: true });
    doc.line(M, doc.height - M - 6, M + W, doc.height - M - 6, { width: 0.7 });
    y = doc.height - M - 24;
  };
  const ensure = (h) => { if (y - h < bottom) newPage(); };

  const heading = (text) => {
    ensure(40);
    y -= 6;
    doc.text(M, y, text, { size: 12, bold: true });
    y -= 16;
  };
  const paragraph = (text, { size = 9, gray = 0, bold = false } = {}) => {
    for (const line of wrapText(text, size, W, bold)) {
      ensure(size + 4);
      doc.text(M, y, line, { size, gray, bold });
      y -= size + 4;
    }
  };

  const table = (cols, rows, { emptyText = 'Keine Einträge.' } = {}) => {
    const size = 8;
    const rowH = 13;
    const total = cols.reduce((s, c) => s + c.w, 0);
    const scale = W / total;
    const widths = cols.map((c) => c.w * scale);
    const drawHeader = () => {
      doc.fillRect(M, y - 4, W, rowH, 0.88);
      let x = M;
      cols.forEach((c, i) => {
        doc.text(x + 3, y, fitText(c.title, size, widths[i] - 6, true), { size, bold: true, align: c.align || 'left', width: widths[i] - 6 });
        x += widths[i];
      });
      y -= rowH;
    };
    ensure(rowH * 2 + 4);
    drawHeader();
    if (!rows.length) {
      doc.text(M + 3, y, emptyText, { size, gray: 0.35 });
      y -= rowH;
    }
    rows.forEach((row, ri) => {
      if (y - rowH < bottom) { newPage(); drawHeader(); }
      if (ri % 2 === 1) doc.fillRect(M, y - 4, W, rowH, 0.965);
      let x = M;
      cols.forEach((c, i) => {
        const val = row[i] ?? '';
        doc.text(x + 3, y, fitText(val, size, widths[i] - 6), { size, align: c.align || 'left', width: widths[i] - 6 });
        x += widths[i];
      });
      y -= rowH;
    });
    doc.line(M, y + rowH - 4, M + W, y + rowH - 4, { width: 0.3, gray: 0.5 });
    y -= 8;
  };

  // ---------- Seite 1: Kopf ----------
  newPage();
  if (r.preview) paragraph('VORSCHAU – nicht versendet. Der Zeitraum ist noch nicht abgeschlossen; als Stichtag gilt der heutige Tag.', { size: 9, bold: true });
  paragraph(`Berichtszeitraum: ${fmtDate(r.from)} bis ${fmtDate(r.stichtag)}   ·   Stichtag: ${fmtDate(r.stichtag)}   ·   Erstellt: ${fmtDateTime(new Date())}`, { size: 9 });
  paragraph(`Quelle: Timebutler (Exporte aus dem Downloadcenter). Berücksichtigte Abwesenheitsarten: ${r.reportTypes.join(', ')}. Krankmeldungen sind nicht enthalten.`, { size: 8, gray: 0.35 });
  if (r.warnings.length) {
    y -= 4;
    paragraph('Hinweise', { size: 9, bold: true });
    for (const w of r.warnings) paragraph(`• ${w}`, { size: 8.5 });
  }
  y -= 6;

  // ---------- Teil 1 ----------
  heading(`1. Anträge im Berichtszeitraum (${r.antraege.length})`);
  paragraph('Alle Anträge, die im Berichtszeitraum eingegeben oder genehmigt wurden, mit den Zeitstempeln aus Timebutler. Wer einen Antrag genehmigt hat, steht in der Bearbeitungshistorie des Antrags in Timebutler.', { size: 8, gray: 0.35 });
  y -= 2;
  table(
    [
      { title: 'Mitarbeiter:in', w: 120 }, { title: 'Typ', w: 85 }, { title: 'Von', w: 58 }, { title: 'Bis', w: 58 },
      { title: 'Umfang', w: 50, align: 'right' }, { title: 'Status', w: 65 }, { title: 'Eingegeben', w: 78 }, { title: 'Genehmigt', w: 78 }, { title: 'Bemerkung', w: 110 },
    ],
    r.antraege.map((a) => [a.mitarbeiter, a.typ, fmtDate(a.von), a.halberTag ? `½ Tag ${a.halberTag}` : fmtDate(a.bis), a.umfang, a.status, fmtDateTime(a.eingabe), fmtDateTime(a.genehmigung) || '–', a.bemerkung]),
    { emptyText: 'Im Berichtszeitraum wurden keine Anträge eingegeben oder genehmigt.' },
  );

  // ---------- Teil 2 ----------
  heading('2. Urlaubskonten zum Stichtag (in Tagen)');
  paragraph(`Stand am Stichtag ${fmtDate(r.stichtag)}, 23:59 Uhr. „Noch vorhanden“ ist der tatsächliche Resturlaub. „davon verplant“ sind Urlaubstage nach dem Stichtag, die bis zum Stichtag genehmigt waren; sie sind noch nicht genommen, aber fest eingeplant. „Noch frei“ = noch vorhanden − verplant. „Offene Anträge“ waren am Stichtag gestellt, aber noch nicht genehmigt.`, { size: 8, gray: 0.35 });
  y -= 2;
  table(
    [
      { title: 'Mitarbeiter:in', w: 140 }, { title: 'Anspruch', w: 60, align: 'right' }, { title: 'Rest Vorjahr', w: 66, align: 'right' },
      { title: 'Gesamtguthaben', w: 80, align: 'right' }, { title: 'Genommen', w: 64, align: 'right' }, { title: 'Noch vorhanden', w: 80, align: 'right' },
      { title: 'davon verplant', w: 80, align: 'right' }, { title: 'Noch frei', w: 64, align: 'right' }, { title: 'Offene Anträge', w: 76, align: 'right' },
    ],
    r.konten.map((k) => [k.mitarbeiter + (k.gesperrt ? ' (gesperrt)' : ''), fmtNum(k.anspruch), fmtNum(k.resturlaubVorjahr), fmtNum(k.gesamt), fmtNum(k.genommen), fmtNum(k.vorhanden), fmtNum(k.verplant), fmtNum(k.frei), fmtNum(k.beantragt)]),
  );

  // ---------- Teil 3 ----------
  heading(`3. Benutzer und Berechtigungen in Timebutler (${r.benutzer.length})`);
  paragraph('Stand zum Erstellungszeitpunkt. Nutzertypen: Administrator:in (volle Rechte), Vorgesetzte:r (genehmigt Anträge der zugeordneten Mitarbeitenden), Mitarbeitende:r (eigene Anträge).', { size: 8, gray: 0.35 });
  y -= 2;
  table(
    [
      { title: 'Mitarbeiter:in', w: 140 }, { title: 'E-Mail', w: 180 }, { title: 'Nutzertyp', w: 95 }, { title: 'Gesperrt', w: 50 },
      { title: 'Abteilung', w: 95 }, { title: 'Eintritt', w: 62 }, { title: 'Austritt', w: 62 },
    ],
    r.benutzer.map((u) => [u.mitarbeiter, u.email, u.nutzertyp, u.gesperrt ? 'ja' : 'nein', u.abteilung, u.eintritt, u.austritt]),
  );

  // Fußzeilen mit Seitenzahlen
  const total = doc.pages.length;
  doc.pages.forEach((ops, i) => {
    doc.ops = ops;
    doc.text(M, M - 8, `Automatisch erstellt aus Timebutler für ${preparedBy}`, { size: 7, gray: 0.45 });
    doc.text(M, M - 8, `Seite ${i + 1} von ${total}`, { size: 7, gray: 0.45, align: 'right', width: W });
  });

  return doc.toBuffer();
}
