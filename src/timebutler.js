// Timebutler-Webclient: meldet sich mit einem eigenen Admin-Konto an und lädt die CSV-Exporte
// aus dem Downloadcenter (Berichte > Downloadcenter). Die API v2 liefert keine Zeitstempel für
// Eingabe und Genehmigung, die Web-Exporte schon.

const UA = 'Mozilla/5.0 (X11; Linux x86_64) vonnebrink-timebutler-monatsbericht/1.0';

// Abwesenheitstypen laut Downloadcenter. Krankheitsarten werden NIE exportiert (Gesundheitsdaten).
export const ABSENCE_TYPE_CODES = {
  Urlaub: 'VAC',
  'Überstundenabbau': 'AUA',
  Berufsschule: 'BER',
  Elternzeit: 'PAR',
  Homeoffice: 'HOM',
  Messe: 'EXH',
  Dienstreise: 'SVA',
  Weiterbildung: 'OBD',
};

function splitSetCookie(header) {
  if (!header) return [];
  // Trennt an Kommas, die nicht Teil eines Expires-Datums sind
  return header.split(/,(?=\s*[A-Za-z0-9_\-.]+=)/);
}

export class TimebutlerClient {
  constructor({ baseUrl, email, password, timeoutMs = 60000 }) {
    this.baseUrl = baseUrl;
    this.email = email;
    this.password = password;
    this.timeoutMs = timeoutMs;
    this.cookies = new Map();
  }

  storeCookies(res) {
    const list = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : splitSetCookie(res.headers.get('set-cookie'));
    for (const c of list) {
      const pair = c.split(';')[0];
      const i = pair.indexOf('=');
      if (i < 1) continue;
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (!value || /max-age=0\b/i.test(c) || /expires=[^;]*1970/i.test(c)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  async request(path, { method = 'GET', form } = {}) {
    let url = new URL(path, this.baseUrl);
    let body = form ? new URLSearchParams(form).toString() : undefined;
    for (let hop = 0; hop < 10; hop++) {
      const headers = { 'User-Agent': UA, Accept: '*/*' };
      if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
      if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      const res = await fetch(url, { method, body, headers, redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs) });
      this.storeCookies(res);
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.arrayBuffer().catch(() => {});
        url = new URL(loc, url);
        method = 'GET';
        body = undefined;
        continue;
      }
      return { res, url };
    }
    throw new Error(`Zu viele Weiterleitungen bei ${path}`);
  }

  async login() {
    if (!this.email || !this.password) throw new Error('TIMEBUTLER_EMAIL / TIMEBUTLER_PASSWORD fehlen in der .env');
    await (await this.request('/login/')).res.arrayBuffer();
    const { res, url } = await this.request('/do', {
      method: 'POST',
      form: [['ha', 'login'], ['ac', '1'], ['afteroauth', '0'], ['login', this.email], ['passwort', this.password]],
    });
    const html = await res.text();
    const loggedIn = /ha=login&(amp;)?ac=2/.test(html) && !/name="passwort"/.test(html);
    if (!loggedIn) {
      const hint = /code|zwei-faktor|2fa|authenticator/i.test(html) && !/name="passwort"/.test(html)
        ? ' Das Konto verlangt offenbar eine Zwei-Faktor-Bestätigung – für das Konto in TIMEBUTLER_EMAIL bitte 2FA abschalten.'
        : ' E-Mail/Passwort prüfen.';
      throw new Error(`Timebutler-Login fehlgeschlagen (HTTP ${res.status}, ${url.pathname}).${hint}`);
    }
  }

  async logout() {
    try { await (await this.request('/do?ha=login&ac=2')).res.arrayBuffer(); } catch { /* egal */ }
  }

  /** Sendet ein Downloadcenter-Formular ab und liefert die CSV-Rohdaten (Buffer) + Content-Type. */
  async exportCsv(label, oldHa, oldAc, fields) {
    const form = [['ha', 'csvexp'], ['oldHa', oldHa], ['oldAc', String(oldAc)], ...fields, ['ac', '1']];
    const { res } = await this.request('/do', { method: 'POST', form });
    const contentType = res.headers.get('content-type') || '';
    const buffer = Buffer.from(await res.arrayBuffer());
    if (res.status !== 200 || !/text\/csv/i.test(contentType)) {
      throw new Error(`Export "${label}" lieferte kein CSV (HTTP ${res.status}, ${contentType}). Sitzung abgelaufen oder Timebutler-Formular geändert?`);
    }
    return { buffer, contentType, filename: (res.headers.get('content-disposition') || '').replace(/^.*filename=/, '') };
  }

  /** Abwesenheiten von..bis (inkl. Eingabedatum und Datum der Genehmigung), nur die angegebenen Typen. */
  exportAbsences({ from, to, types }) {
    const codes = types.map((t) => {
      const code = ABSENCE_TYPE_CODES[t];
      if (!code) throw new Error(`Unbekannter Abwesenheitstyp in REPORT_TYPES: ${t}`);
      return code;
    });
    const fields = [
      ['onlyMgrUsr', '1'],
      ['dayofmonth', String(from.getDate())], ['month', String(from.getMonth())], ['year', String(from.getFullYear())],
      ['todayofmonth', String(to.getDate())], ['tomonth', String(to.getMonth())], ['toyear', String(to.getFullYear())],
      ...codes.map((c) => ['filterType', c]),
      ['filterState', ''], ['filterattest', ''], ['userId', ''], ['filterteamonly', '0'], ['unit', ''], ['noLockedUsers', '0'],
    ];
    return this.exportCsv('Abwesenheiten', 'vac', 13, fields);
  }

  /** Urlaubskonten. filterMaxDate: "-2" = taggenau bis heute, "0" = alle Anträge des Jahres. */
  exportVacationAccounts({ year, filterMaxDate }) {
    const fields = [['year', String(year)], ['filterMaxDate', String(filterMaxDate)], ['filterteamonly', '0'], ['unit', ''], ['showdeacuser', '1']];
    return this.exportCsv(`Urlaubskonten (${filterMaxDate})`, 'user', 14, fields);
  }

  /** Mitarbeiterdaten inkl. Nutzertyp (Mitarbeitende:r / Vorgesetzte:r / Administrator:in). */
  exportUsers() {
    const fields = [['filterteamonly', '0'], ['unit', ''], ['usertype', ''], ['noLockedUsers', '0']];
    return this.exportCsv('Mitarbeiterdaten', 'user', 10, fields);
  }
}
