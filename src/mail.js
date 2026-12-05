// Schlanker SMTP-Client ohne Fremdpakete: SMTPS (465) oder STARTTLS (587), AUTH PLAIN/LOGIN,
// Text + Anhänge als multipart/mixed.
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import crypto from 'node:crypto';

class SmtpConnection {
  constructor(timeoutMs) {
    this.timeoutMs = timeoutMs;
    this.buffer = '';
    this.lines = [];
    this.waiter = null;
    this.error = null;
  }

  attach(socket) {
    this.socket = socket;
    socket.setTimeout(this.timeoutMs, () => socket.destroy(new Error('SMTP-Zeitüberschreitung')));
    socket.on('data', (d) => this.onData(d));
    socket.on('error', (e) => this.fail(e));
    socket.on('close', () => this.fail(new Error('SMTP-Verbindung geschlossen')));
  }

  detach() {
    this.socket.removeAllListeners('data');
    this.socket.removeAllListeners('error');
    this.socket.removeAllListeners('close');
    this.socket.setTimeout(0);
  }

  fail(err) {
    this.error = this.error || err;
    if (this.waiter) { const w = this.waiter; this.waiter = null; w.reject(err); }
  }

  onData(d) {
    this.buffer += d.toString('utf8');
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      this.lines.push(line);
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        const lines = this.lines; this.lines = [];
        const resp = { code: Number(line.slice(0, 3)), text: lines.join('\n') };
        if (this.waiter) { const w = this.waiter; this.waiter = null; w.resolve(resp); } else this.pending = resp;
      }
    }
  }

  read() {
    if (this.pending) { const p = this.pending; this.pending = null; return Promise.resolve(p); }
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => { this.waiter = { resolve, reject }; });
  }

  async cmd(line, expect, logLine = line) {
    if (line !== null) this.socket.write(line + '\r\n');
    const resp = await this.read();
    const ok = Array.isArray(expect) ? expect.includes(resp.code) : resp.code === expect;
    if (!ok) throw new Error(`SMTP-Fehler bei "${logLine}": ${resp.text}`);
    return resp;
  }
}

function connect(opts) {
  return new Promise((resolve, reject) => {
    const s = opts.secure
      ? tls.connect({ host: opts.host, port: opts.port, servername: opts.host, ...opts.tlsOptions }, () => resolve(s))
      : net.connect({ host: opts.host, port: opts.port }, () => resolve(s));
    s.once('error', reject);
  });
}

function upgrade(socket, host, tlsOptions) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ socket, servername: host, ...tlsOptions }, () => resolve(s));
    s.once('error', reject);
  });
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const wrap76 = (s) => s.replace(/.{1,76}/g, '$&\r\n');
const addrOnly = (a) => { const m = /<([^>]+)>/.exec(a); return (m ? m[1] : a).trim(); };
function encodeAddress(a) {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(a);
  return m && m[1] ? `${encodeHeader(m[1].replace(/^"|"$/g, ''))} <${m[2]}>` : a.trim();
}

export function buildMessage({ from, to, cc = [], subject, text, attachments = [] }) {
  const boundary = `----=_tb_${crypto.randomBytes(12).toString('hex')}`;
  const domain = addrOnly(from).split('@')[1] || os.hostname();
  const headers = [
    `From: ${encodeAddress(from)}`,
    `To: ${to.map(encodeAddress).join(', ')}`,
    ...(cc.length ? [`Cc: ${cc.map(encodeAddress).join(', ')}`] : []),
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];
  const parts = [
    `--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(text))}`,
    ...attachments.map((a) => `--${boundary}\r\nContent-Type: ${a.contentType}; name="${a.filename}"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${a.filename}"\r\n\r\n${wrap76(a.content.toString('base64'))}`),
  ];
  return `${headers.join('\r\n')}\r\n\r\n${parts.join('')}--${boundary}--\r\n`;
}

export async function sendMail(smtp, { from, to, cc = [], bcc = [], subject, text, attachments = [], timeoutMs = 30000 }) {
  if (!smtp.host) throw new Error('SMTP_HOST fehlt in der .env');
  if (!to.length) throw new Error('Keine Empfänger (MAIL_TO) angegeben');
  const conn = new SmtpConnection(timeoutMs);
  let socket = await connect(smtp);
  conn.attach(socket);
  try {
    await conn.cmd(null, 220, 'Begrüßung');
    const helo = os.hostname() || 'localhost';
    let ehlo = await conn.cmd(`EHLO ${helo}`, 250);
    if (!smtp.secure) {
      if (!/STARTTLS/i.test(ehlo.text)) throw new Error('SMTP-Server bietet kein STARTTLS an – unverschlüsselt wird nicht gesendet.');
      await conn.cmd('STARTTLS', 220);
      conn.detach();
      socket = await upgrade(socket, smtp.host, smtp.tlsOptions);
      conn.attach(socket);
      ehlo = await conn.cmd(`EHLO ${helo}`, 250);
    }
    if (smtp.user) {
      if (/AUTH[ =][^\n]*PLAIN/i.test(ehlo.text)) {
        await conn.cmd(`AUTH PLAIN ${Buffer.from(`\0${smtp.user}\0${smtp.pass}`, 'utf8').toString('base64')}`, 235, 'AUTH PLAIN ***');
      } else {
        await conn.cmd('AUTH LOGIN', 334);
        await conn.cmd(b64(smtp.user), 334, 'AUTH LOGIN (Benutzer)');
        await conn.cmd(b64(smtp.pass), 235, 'AUTH LOGIN (Passwort)');
      }
    }
    await conn.cmd(`MAIL FROM:<${addrOnly(from)}>`, 250);
    for (const rcpt of [...to, ...cc, ...bcc]) await conn.cmd(`RCPT TO:<${addrOnly(rcpt)}>`, [250, 251]);
    await conn.cmd('DATA', 354);
    const msg = buildMessage({ from, to, cc, subject, text, attachments }).replace(/\r\n\./g, '\r\n..');
    socket.write(msg);
    await conn.cmd('.', 250, 'Nachrichtenende');
    await conn.cmd('QUIT', 221).catch(() => {});
  } finally {
    socket.end();
  }
}
