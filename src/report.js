// Baut aus den Timebutler-Exporten die drei Berichtsteile.
import { csvToObjects, colByPrefix, parseNumber, parseDeDate } from './csv.js';

const pad = (n) => String(n).padStart(2, '0');
export const fmtDate = (d) => (d ? `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}` : '');
export const fmtDateTime = (d) => (d ? `${fmtDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}` : '');
export const fmtNum = (n) => n.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * Berichtszeitraum: vom (Stichtag-Tag + 1) des Vormonats bis zum Stichtag dieses Monats.
 * Beispiel Stichtag 20.: 21.11.2026 00:00 bis 20.12.2026 23:59.
 */
export function reportPeriod(runDate, stichtagDay) {
  const stichtag = new Date(runDate.getFullYear(), runDate.getMonth(), stichtagDay);
  const from = new Date(runDate.getFullYear(), runDate.getMonth() - 1, stichtagDay + 1);
  const toEnd = new Date(stichtag.getFullYear(), stichtag.getMonth(), stichtag.getDate(), 23, 59, 59, 999);
  return { stichtag, from, toEnd };
}

const nameOf = (r) => [r.Name || r.Nachname, r.Vorname].filter(Boolean).join(', ');
const keyOf = (r) => `${(r.Name || r.Nachname || '').toLowerCase()}|${(r.Vorname || '').toLowerCase()}|${r.Personalnummer || ''}`;
const isKrank = (typ) => /krank/i.test(typ || '');

export function buildReport({ absencesCsv, vacTodayCsv, vacAllCsv, usersCsv, runDate, stichtagDay, reportTypes, excludeFromAccounts = [] }) {
  const { stichtag, from, toEnd } = reportPeriod(runDate, stichtagDay);
  const warnings = [];
  if (!sameDay(runDate, stichtag)) {
    warnings.push(`Der Bericht wurde am ${fmtDate(runDate)} statt am Stichtag ${fmtDate(stichtag)} erstellt. Die Urlaubskonten zeigen den Stand vom ${fmtDate(runDate)}.`);
  }

  // --- Teil 1: Anträge, die im Zeitraum eingegangen oder entschieden wurden ---
  const types = new Set(reportTypes);
  const absences = csvToObjects(absencesCsv)
    .filter((r) => !isKrank(r.Typ) && types.has(r.Typ))
    .map((r) => {
      const halber = /^ja$/i.test(r['Halber Tag'] || '');
      const stunden = parseNumber(r.Stunden);
      const tage = parseNumber(r.Arbeitstage);
      return {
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
        eingabe: parseDeDate(r.Eingabedatum),
        genehmigung: parseDeDate(r['Datum der Genehmigung']),
        bemerkung: r.Bemerkungen || '',
        anteilig: parseNumber(colByPrefix(r, 'Anteilige Arbeitstage')),
      };
    });

  const inPeriod = (d) => d && d >= from && d <= toEnd;
  const antraege = absences
    .filter((a) => inPeriod(a.eingabe) || inPeriod(a.genehmigung))
    .sort((a, b) => (a.eingabe?.getTime() ?? 0) - (b.eingabe?.getTime() ?? 0) || a.mitarbeiter.localeCompare(b.mitarbeiter, 'de'));
  const offen = absences.filter((a) => /beantragt|in bearbeitung/i.test(a.status));

  // --- Teil 2: Urlaubskonten zum Stichtag ---
  const exclude = new Set(excludeFromAccounts.map((s) => s.toLowerCase()));
  const allByKey = new Map(csvToObjects(vacAllCsv).map((r) => [keyOf(r), r]));
  const konten = [];
  for (const t of csvToObjects(vacTodayCsv)) {
    const name = nameOf(t);
    if (exclude.has(name.toLowerCase())) continue;
    const a = allByKey.get(keyOf(t));
    if (!a) { warnings.push(`Urlaubskonto von ${name} fehlt im Gesamt-Export.`); continue; }
    const gesamt = parseNumber(t.Gesamtguthaben);
    const genommen = parseNumber(t['Genehmigter Urlaub']);
    const vorhanden = parseNumber(t['Verbleibender Urlaub']);
    const genehmigtGesamt = parseNumber(a['Genehmigter Urlaub']);
    const verplant = Math.round((genehmigtGesamt - genommen) * 10) / 10;
    const frei = parseNumber(a['Verbleibender Urlaub']);
    const beantragt = parseNumber(a['Geplanter Urlaub (In Bearbeitung / Beantragt)']);
    const gesperrt = /^ja$/i.test(t['Nutzerkonto gesperrt'] || '');
    if (gesperrt && gesamt === 0 && genehmigtGesamt === 0) continue;
    if (Math.abs(vorhanden - verplant - frei) > 0.05) {
      warnings.push(`Urlaubskonto ${name}: noch vorhanden (${fmtNum(vorhanden)}) − verplant (${fmtNum(verplant)}) ≠ frei (${fmtNum(frei)}). Bitte in Timebutler prüfen.`);
    }
    konten.push({
      mitarbeiter: name, personalnummer: t.Personalnummer || '', gesperrt,
      anspruch: parseNumber(t.Urlaubsanspruch), resturlaubVorjahr: parseNumber(t.Resturlaub),
      gesamt, genommen, vorhanden, verplant, frei, beantragt,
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

  return { runDate, stichtag, from, toEnd, antraege, offen, konten, benutzer, warnings, reportTypes };
}

/** Zeilen für die CSV-Anlagen. */
export function reportCsvTables(r) {
  return {
    antraege: {
      header: ['Mitarbeiter:in', 'Personalnummer', 'Typ', 'Von', 'Bis', 'Halber Tag', 'Arbeitstage', 'Stunden', 'Status', 'Eingabedatum', 'Datum der Genehmigung', 'Bemerkung'],
      rows: r.antraege.map((a) => [a.mitarbeiter, a.personalnummer, a.typ, fmtDate(a.von), fmtDate(a.bis), a.halberTag, fmtNum(a.tage), fmtNum(a.stunden), a.status, fmtDateTime(a.eingabe), fmtDateTime(a.genehmigung), a.bemerkung]),
    },
    urlaubskonten: {
      header: ['Mitarbeiter:in', 'Personalnummer', 'Urlaubsanspruch', 'Resturlaub Vorjahr', 'Gesamtguthaben', `Genommen bis ${fmtDate(r.runDate)}`, 'Noch vorhanden', 'davon bereits verplant', 'Noch frei verplanbar', 'Offene Anträge'],
      rows: r.konten.map((k) => [k.mitarbeiter, k.personalnummer, fmtNum(k.anspruch), fmtNum(k.resturlaubVorjahr), fmtNum(k.gesamt), fmtNum(k.genommen), fmtNum(k.vorhanden), fmtNum(k.verplant), fmtNum(k.frei), fmtNum(k.beantragt)]),
    },
    benutzer: {
      header: ['Mitarbeiter:in', 'Personalnummer', 'E-Mail', 'Nutzertyp', 'Gesperrt', 'Abteilung', 'Eintrittsdatum', 'Austrittsdatum'],
      rows: r.benutzer.map((u) => [u.mitarbeiter, u.personalnummer, u.email, u.nutzertyp, u.gesperrt ? 'ja' : 'nein', u.abteilung, u.eintritt, u.austritt]),
    },
  };
}
