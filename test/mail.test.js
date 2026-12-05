// Versand gegen einen lokalen Test-SMTP-Server mit STARTTLS und selbstsigniertem Zertifikat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sendMail } from '../src/mail.js';

function makeCert() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smtp-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
  return { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) };
}

function startServer({ key, cert }) {
  const received = { commands: [], data: '' };
  const server = net.createServer((raw) => {
    let sock = raw;
    let buf = '';
    let inData = false;
    const send = (s) => sock.write(s + '\r\n');
    const onData = (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; send('250 OK queued'); } else received.data += line + '\r\n';
          continue;
        }
        received.commands.push(line);
        if (/^EHLO/.test(line)) send(sock === raw ? '250-test\r\n250 STARTTLS' : '250-test\r\n250 AUTH PLAIN LOGIN');
        else if (line === 'STARTTLS') {
          send('220 go');
          raw.removeListener('data', onData);
          sock = new tls.TLSSocket(raw, { isServer: true, key, cert });
          sock.on('data', onData);
        } else if (/^AUTH PLAIN/.test(line)) send('235 ok');
        else if (/^(MAIL|RCPT)/.test(line)) send('250 ok');
        else if (line === 'DATA') { inData = true; send('354 go'); }
        else if (line === 'QUIT') { send('221 bye'); sock.end(); }
        else send('500 ?');
      }
    };
    raw.on('data', onData);
    send('220 test ESMTP');
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, received, port: server.address().port })));
}

test('SMTP mit STARTTLS, AUTH, Anhang, Umlaute im Betreff', async () => {
  const cert = makeCert();
  const { server, received, port } = await startServer(cert);
  try {
    await sendMail(
      { host: '127.0.0.1', port, secure: false, user: 'u', pass: 'p', tlsOptions: { ca: cert.cert, servername: 'localhost' } },
      {
        from: 'Vonnebrink IT Operations <rbohm@vonnebrink.com>', to: ['stb@example.com'], bcc: ['rbohm@vonnebrink.com'],
        subject: 'Mio Film: Urlaubsbericht zum 20.12.2026 – Prüfung', text: 'Grüße\n.\nZeile mit Punkt',
        attachments: [{ filename: 'bericht.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-test') }],
      },
    );
  } finally { server.close(); }
  assert.ok(received.commands.includes('STARTTLS'));
  assert.ok(received.commands.some((c) => c === 'RCPT TO:<rbohm@vonnebrink.com>'), 'BCC als Empfänger');
  assert.ok(!/^Bcc:/mi.test(received.data), 'BCC nicht im Header');
  assert.match(received.data, /Subject: =\?UTF-8\?B\?/);
  assert.match(received.data, /filename="bericht.pdf"/);
  assert.match(received.data, new RegExp(Buffer.from('%PDF-test').toString('base64')));
});

test('ohne STARTTLS wird nicht unverschlüsselt gesendet', async () => {
  const server = net.createServer((s) => {
    s.write('220 x\r\n');
    s.on('data', (d) => { if (/^EHLO/.test(d.toString())) s.write('250 x\r\n'); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(
      sendMail({ host: '127.0.0.1', port: server.address().port, secure: false }, { from: 'a@b.de', to: ['c@d.de'], subject: 's', text: 't' }),
      /STARTTLS/,
    );
  } finally { server.close(); }
});
