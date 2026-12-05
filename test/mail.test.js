// Versand gegen einen lokalen Test-SMTP-Server mit STARTTLS und selbstsigniertem Zertifikat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { sendMail } from '../src/mail.js';
import { makeCert, startServer } from './helpers/smtp-mock.js';

test('SMTP mit STARTTLS, AUTH, Anhang, Umlaute im Betreff', async () => {
  const cert = makeCert();
  const { server, received, port } = await startServer(cert);
  try {
    await sendMail(
      { host: 'localhost', port, secure: false, user: 'u', pass: 'p', tlsOptions: { ca: cert.cert } },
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
