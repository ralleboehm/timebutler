// CSV-Hilfsfunktionen für die Timebutler-Exporte (Semikolon, ISO-8859-1) und eigene CSV-Anlagen.

export function decodeExport(buffer, contentType = '') {
  if (/utf-8/i.test(contentType)) return buffer.toString('utf8').replace(/^﻿/, '');
  return buffer.toString('latin1');
}

export function parseCsv(text, sep = ';') {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === '') {
      quoted = true;
    } else if (c === sep) {
      row.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
}

/** Liefert Objekte mit den Spaltenüberschriften als Schlüssel. */
export function csvToObjects(text) {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  const keys = header.map((h) => h.replace(/^﻿/, '').trim());
  return rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

/** Wert einer Spalte, deren Name mit prefix beginnt (für Spalten wie "Anteilige Arbeitstage Januar bis Dezember 2026"). */
export function colByPrefix(obj, prefix) {
  const key = Object.keys(obj).find((k) => k.startsWith(prefix));
  return key ? obj[key] : '';
}

/** Eigene CSV-Anlage: UTF-8 mit BOM, Semikolon – öffnet sich in Excel/Euro-Office mit Umlauten korrekt. */
export function toCsv(header, rows) {
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [header, ...rows].map((r) => r.map(esc).join(';'));
  return Buffer.from('﻿' + lines.join('\r\n') + '\r\n', 'utf8');
}

export function parseNumber(s) {
  if (s === undefined || s === null) return 0;
  const t = String(s).trim().replace(/\s|h|Tage?/g, '');
  if (!t || t === '-') return 0;
  const n = Number(t.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

/** "3.11.2026" oder "3.11.2026, 9:17 Uhr" -> Date (lokale Zeit, TZ=Europe/Berlin), sonst null. */
export function parseDeDate(s) {
  const m = /(\d{1,2})\.(\d{1,2})\.(\d{4})(?:,?\s*(\d{1,2}):(\d{2}))?/.exec(s || '');
  if (!m) return null;
  return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4] || 0), Number(m[5] || 0));
}
