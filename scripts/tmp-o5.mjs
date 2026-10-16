import { WebSocket } from 'ws';
import { execFileSync } from 'child_process';
const proto = JSON.parse(execFileSync(process.execPath, ['scripts/print-protocol-handshake.mjs'], { encoding: 'utf8' }));
const url = process.argv[2];
const origin = process.argv[3];
const ws = new WebSocket(url, { headers: { Origin: origin } });
ws.on('message', (raw) => {
  if (raw instanceof ArrayBuffer) return;
  const m = JSON.parse(raw.toString());
  if (m.type === 'ERROR') { console.log('REJECTED:', m.code, '|', m.message); ws.close(); process.exit(0); }
});
ws.on('error', (e) => { console.log('SOCKET ERROR:', e.message); process.exit(0); });
setTimeout(() => { console.log('HELD OPEN — browser origin accepted'); process.exit(0); }, 5000);
