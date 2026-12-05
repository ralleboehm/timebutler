// Lokaler Test-SMTP-Server mit STARTTLS und selbstsigniertem Zertifikat (nur für Tests).
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function makeCert() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smtp-'));
  const base = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')];
  try {
    execFileSync('openssl', [...base, '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });
  } catch {
    execFileSync('openssl', base, { stdio: 'ignore' }); // ältere LibreSSL-Versionen (macOS) ohne -addext
  }
  return { key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')), certFile: path.join(dir, 'c.pem') };
}

export function startServer({ key, cert }) {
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
  return new Promise((r) => server.listen(0, 'localhost', () => r({ server, received, port: server.address().port })));
}
