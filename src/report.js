// Baut aus den Timebutler-Exporten die drei Berichtsteile.
//
// Die Urlaubskonten werden auf den Stichtag zurückgerechnet, damit der Lauf auch Tage später
// stattfinden darf (z. B. wenn der Rechner am 20. aus war):
//   genommen  = anteilige Urlaubstage 1.1. bis Stichtag   (Timebutler rechnet anteilig je Zeitraum)
//   verplant  = anteilige Urlaubstage Stichtag+1 bis 31.12.
//   jeweils nur Anträge, die bis Stichtag 23:59 genehmigt waren.
import { csvToObjects, colByPrefix, parseNumber, parseDeDate } from './csv.js';

const pad = (n) => String(n).padStart(2, '0');
export const fmtDate = (d) => (d ? `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}` : '');
export const fmtDateTime = (d) => (d ? `${fmtDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}` : '');
export const fmtNum = (n) => n.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Letzter abgeschlossener Berichtszeitraum zum Laufdatum.
 * Stichtag 20.: Lauf am 21.12. bis 20.01. -> Zeitraum 21.11. bis 20.12.
 * Ein Lauf am Stichtag selbst gehört noch zum Vormonat (der Tag ist noch nicht vorbei).
 */
export function reportPeriod(runDate, stichtagDay) {
  const offset = runDate.getDate() > stichtagDay ? 0 : -1;
  const stichtag = new Date(runDate.getFullYear(), runDate.getMonth() + offset, stichtagDay);
  const from = new Date(stichtag.getFullYear(), stichtag.getMonth() - 1, stichtagDay + 1);
  const toEnd = new Date(stichtag.getFullYear(), stichtag.getMonth(), stichtag.getDate(), 23, 59, 59, 999);
  return { stichtag, from, toEnd };
}

/**
 * Vorschau: laufender, noch nicht abgeschlossener Zeitraum mit "heute" als Stichtag.
 * Beispiel Stichtag 20., heute 5.12.: 21.11. bis 05.12.
 */
export function previewPeriod(runDate, stichtagDay) {
  const stichtag = new Date(runDate.getFullYear(), runDate.getMonth(), runDate.getDate());
  const last = reportPeriod(runDate, stichtagDay).stichtag;
  const from = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1);
  const toEnd = new Date(stichtag.getFullYear(), stichtag.getMonth(), stichtag.getDate(), 23, 59, 59, 999);
  return { stichtag, from, toEnd, preview: true };
}

const nameOf = (r) => [r.Name || r.Nachname, r.Vorname].filter(Boolean).join(', ');
const keyOf = (r) => `${(r.Name || r.Nachname || '').toLowerCase()}|${(r.Vorname || '').toLowerCase()}|${r.Personalnummer || ''}`;
const isKrank = (typ) => /krank/i.test(typ || '');
const isGenehmigt = (r) => /^genehmigt$/i.test(r.Status || '');
const isOffen = (r) => /^(beantragt|in bearbeitung)$/i.test(r.Status || '');

function mapAbsence(r) {
  const halber = /^ja$/i.test(r['Halber Tag'] || '');
  const stunden = parseNumber(r.Stunden);
  const tage = parseNumber(r.Arbeitstage);
  return {
    key: keyOf(r),
    mitarbeiter: nameOf(r),
    personalnummer: r.Personalnummer || '',
    typ: r.Typ,
    von: parseDeDate(r.Von),
    bis: parseDeDate(r.Bis),
    halberTag: halber ? (/^ja$/i.test(r.Vormittag || '') ? 'vormittags' : 'nachmittags') : '',
    umfang: stunden > 0 && tage === 0 ? `${fmtNum(stunden)} h` : `${fmtNum(tage)} T`,
    tage,
    stunden,
    status: r.Status,
    genehmigt: isGenehmigt(r),
    offen: isOffen(r),
    eingabe: parseDeDate(r.Eingabedatum),
    genehmigung: parseDeDate(r['Datum der Genehmigung']),
    bemerkung: r.Bemerkungen || '',
    anteilig: parseNumber(colByPrefix(r, 'Anteilige Arbeitstage')),
  };
}

export function buildReport({
  absencesCsv, urlaubBisCsv, urlaubNachCsv, vacAllCsv, usersCsv,
  runDate, stichtagDay, reportTypes, excludeFromAccounts = [], period,
}) {
  const { stichtag, from, toEnd, preview = false } = period || reportPeriod(runDate, stichtagDay);
  const warnings = [];

  // --- Teil 1: Anträge, die im Zeitraum eingegeben oder genehmigt wurden ---
  const types = new Set(reportTypes);
  const absences = csvToObjects(absencesCsv).filter((r) => !isKrank(r.Typ) && types.has(r.Typ)).map(mapAbsence);
  const inPeriod = (d) => d && d >= from && d <= toEnd;
  const antraege = absences
    .filter((a) => inPeriod(a.eingabe) || inPeriod(a.genehmigung))
    .sort((a, b) => (a.eingabe?.getTime() ?? 0) - (b.eingabe?.getTime() ?? 0) || a.mitarbeiter.localeCompare(b.mitarbeiter, 'de'));

  // --- Teil 2: Urlaubskonten zum Stichtag ---
  const urlaub = (csv) => csvToObjects(csv).filter((r) => r.Typ === 'Urlaub').map(mapAbsence);
  const bis = urlaub(urlaubBisCsv);
  const nach = urlaub(urlaubNachCsv);
  // Stand am Stichtag: genehmigt und Genehmigung bis Stichtag (ohne Zeitstempel: Eingabe bis Stichtag)
  const genehmigtZumStichtag = (a) => a.genehmigt && (a.genehmigung ? a.genehmigung <= toEnd : a.eingabe && a.eingabe <= toEnd);
  const offenZumStichtag = (a) => (a.offen || (a.genehmigt && !genehmigtZumStichtag(a))) && a.eingabe && a.eingabe <= toEnd;
  const sum = (list, pred) => {
    const m = new Map();
    for (const a of list) if (pred(a)) m.set(a.key, (m.get(a.key) || 0) + a.anteilig);
    return m;
  };
  const genommenMap = sum(bis, genehmigtZumStichtag);
  const verplantMap = sum(nach, genehmigtZumStichtag);
  const offenMap = sum([...bis, ...nach], offenZumStichtag);
  const alleGenehmigtMap = sum([...bis, ...nach], (a) => a.genehmigt);

  const exclude = new Set(excludeFromAccounts.map((s) => s.toLowerCase()));
  const konten = [];
  for (const k of csvToObjects(vacAllCsv)) {
    const name = nameOf(k);
    if (exclude.has(name.toLowerCase())) continue;
    const key = keyOf(k);
    const gesamt = parseNumber(k.Gesamtguthaben);
    const genommen = round1(genommenMap.get(key) || 0);
    const verplant = round1(verplantMap.get(key) || 0);
    const gesperrt = /^ja$/i.test(k['Nutzerkonto gesperrt'] || '');
    const genehmigtTb = parseNumber(k['Genehmigter Urlaub']);
    if (gesperrt && gesamt === 0 && genehmigtTb === 0) continue;
    // Gegenprobe mit dem Urlaubskonto aus Timebutler (aktueller Stand, ohne Stichtag-Filter)
    if (Math.abs((alleGenehmigtMap.get(key) || 0) - genehmigtTb) > 0.05) {
      warnings.push(`Urlaubskonto ${name}: Timebutler zeigt ${fmtNum(genehmigtTb)} genehmigte Tage, aus den Anträgen ergeben sich ${fmtNum(alleGenehmigtMap.get(key) || 0)}. Bitte in Timebutler prüfen.`);
    }
    const vorhanden = round1(gesamt - genommen);
    konten.push({
      mitarbeiter: name, personalnummer: k.Personalnummer || '', gesperrt,
      anspruch: parseNumber(k.Urlaubsanspruch), resturlaubVorjahr: parseNumber(k.Resturlaub),
      gesamt, genommen, vorhanden, verplant, frei: round1(vorhanden - verplant), beantragt: round1(offenMap.get(key) || 0),
    });
  }
  konten.sort((a, b) => a.mitarbeiter.localeCompare(b.mitarbeiter, 'de'));

  // --- Teil 3: Benutzer und Berechtigungen (nur die für ein Audit nötigen Spalten) ---
  const benutzer = csvToObjects(usersCsv).map((u) => ({
    mitarbeiter: nameOf(u),
    personalnummer: u.Personalnummer || '',
    email: u['E-Mail'] || '',
    nutzertyp: u.Nutzertyp || '',
    gesperrt: /^ja$/i.test(u['Nutzerkonto gesperrt'] || ''),
    abteilung: u.Abteilung || '',
    eintritt: u.Eintrittsdatum || '',
    austritt: u.Austrittsdatum || '',
  })).sort((a, b) => a.mitarbeiter.localeCompare(b.mitarbeiter, 'de'));

  return { runDate, stichtag, from, toEnd, preview, antraege, konten, benutzer, warnings, reportTypes };
}

/** Zeilen für die CSV-Anlagen. */
export function reportCsvTables(r) {
  return {
    antraege: {
      header: ['Mitarbeiter:in', 'Personalnummer', 'Typ', 'Von', 'Bis', 'Halber Tag', 'Arbeitstage', 'Stunden', 'Status', 'Eingabedatum', 'Datum der Genehmigung', 'Bemerkung'],
      rows: r.antraege.map((a) => [a.mitarbeiter, a.personalnummer, a.typ, fmtDate(a.von), fmtDate(a.bis), a.halberTag, fmtNum(a.tage), fmtNum(a.stunden), a.status, fmtDateTime(a.eingabe), fmtDateTime(a.genehmigung), a.bemerkung]),
    },
    urlaubskonten: {
      header: ['Mitarbeiter:in', 'Personalnummer', 'Urlaubsanspruch', 'Resturlaub Vorjahr', 'Gesamtguthaben', `Genommen bis ${fmtDate(r.stichtag)}`, 'Noch vorhanden', 'davon bereits verplant', 'Noch frei verplanbar', 'Offene Anträge'],
      rows: r.konten.map((k) => [k.mitarbeiter, k.personalnummer, fmtNum(k.anspruch), fmtNum(k.resturlaubVorjahr), fmtNum(k.gesamt), fmtNum(k.genommen), fmtNum(k.vorhanden), fmtNum(k.verplant), fmtNum(k.frei), fmtNum(k.beantragt)]),
    },
    benutzer: {
      header: ['Mitarbeiter:in', 'Personalnummer', 'E-Mail', 'Nutzertyp', 'Gesperrt', 'Abteilung', 'Eintrittsdatum', 'Austrittsdatum'],
      rows: r.benutzer.map((u) => [u.mitarbeiter, u.personalnummer, u.email, u.nutzertyp, u.gesperrt ? 'ja' : 'nein', u.abteilung, u.eintritt, u.austritt]),
    },
  };
}
