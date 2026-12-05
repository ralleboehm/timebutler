// Ende-zu-Ende: run.js mit Beispiel-Exporten gegen den Test-SMTP-Server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeCert, startServer } from './helpers/smtp-mock.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = promisify(execFile);

test('versendet einmal pro Zeitraum, weitere Läufe beenden sich still', async () => {
  const cert = makeCert();
  const { server, received, port } = await startServer(cert);
  const archive = fs.mkdtempSync(path.join(os.tmpdir(), 'archiv-'));
  const env = {
    ...process.env, ENV_FILE: '/dev/null', ARCHIVE_DIR: archive, NODE_EXTRA_CA_CERTS: cert.certFile,
    SMTP_HOST: 'localhost', SMTP_PORT: String(port), SMTP_SECURE: 'false', SMTP_USER: 'u', SMTP_PASS: 'p',
    MAIL_FROM: 'Mio Film <buero@example.com>', MAIL_TO: 'stb@example.com', MAIL_BCC: '', ADMIN_EMAIL: '',
    EXCLUDE_FROM_ACCOUNTS: 'Böhm, Ralf',
  };
  const args = ['src/run.js', '--from-dir', 'test/fixtures', '--date', '2026-12-22'];
  try {
    const first = await run(process.execPath, args, { cwd: root, env });
    assert.match(first.stdout, /Versendet an: stb@example.com/);
    assert.ok(fs.existsSync(path.join(archive, '2026-12', 'VERSENDET.txt')));
    const mails = received.commands.filter((c) => c === 'DATA').length;
    const second = await run(process.execPath, args, { cwd: root, env });
    assert.equal(second.stdout, '');
    assert.equal(received.commands.filter((c) => c === 'DATA').length, mails, 'kein zweiter Versand');
    assert.match(received.data, /Mio-Film-Urlaubsbericht-2026-12-20\.pdf/);

    // Vorschau: eigener Ordner, kein Versand, kein Versand-Vermerk
    const before = received.commands.filter((c) => c === 'DATA').length;
    const prev = await run(process.execPath, ['src/run.js', '--vorschau', '--from-dir', 'test/fixtures', '--date', '2026-12-05'], { cwd: root, env });
    assert.match(prev.stdout, /VORSCHAU, Stand 05\.12\.2026/);
    assert.ok(fs.existsSync(path.join(archive, 'vorschau', '2026-12-05', 'VORSCHAU-Mio-Film-Urlaubsbericht-2026-12-05.pdf')));
    assert.ok(!fs.existsSync(path.join(archive, 'vorschau', '2026-12-05', 'VERSENDET.txt')));
    assert.equal(received.commands.filter((c) => c === 'DATA').length, before, 'Vorschau versendet nichts');
  } finally { server.close(); }
});
