// Bedrock RCON クライアント (UDP)。プロトコル: [len:u32][id:u32][type:u32][payload][0][0]
// type: 3=login, 2=command, 0=response, 4=send, 5=single
import dgram from 'node:dgram';

export const RCON_TIMEOUT_MS = 5000;

function encodePacket(id, type, payload) {
  const p = Buffer.from(payload, 'utf8');
  const head = Buffer.alloc(12);
  head.writeUInt32LE(p.length + 4, 0); // payload + type + 2 nulls... 実際は payload+4+2
  head.writeUInt32LE(id, 4);
  head.writeUInt32LE(type, 8);
  const tail = Buffer.alloc(2);
  return Buffer.concat([head, p, tail]);
}

function decodePacket(buf) {
  if (buf.length < 12) return null;
  const len = buf.readUInt32LE(0);
  const id = buf.readInt32LE(4); // -1 = auth failure
  const type = buf.readUInt32LE(8);
  const payload = buf.subarray(12, Math.min(buf.length - 2, 12 + len - 4)).toString('utf8');
  return { id, type, payload };
}

export class RconClient {
  constructor({ host, port, password, timeoutMs = RCON_TIMEOUT_MS }) {
    this.host = host; this.port = port; this.password = password; this.timeoutMs = timeoutMs;
    this.sock = null; this.connected = false; this.reqId = 0;
  }

  async connect() {
    this.sock = dgram.createSocket('udp4');
    const id = ++this.reqId;
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); this.close(); reject(new Error('rcon timeout')); }, this.timeoutMs);
      const onMsg = (msg) => {
        const pkt = decodePacket(msg);
        if (!pkt) return;
        if (pkt.id === -1) { cleanup(); this.close(); reject(new Error('rcon auth failed')); return; }
        if (pkt.id === id) { cleanup(); resolve(pkt); }
      };
      const cleanup = () => { clearTimeout(timer); this.sock.removeListener('message', onMsg); };
      this.sock.on('message', onMsg);
      this.sock.on('error', (e) => { cleanup(); reject(e); });
      this.sock.send(encodePacket(id, 3, this.password), this.port, this.host);
    });
    this.connected = true;
    return result.payload;
  }

  async command(cmd) {
    if (!this.connected || !this.sock) throw new Error('not connected');
    const id = ++this.reqId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); this.close(); reject(new Error('rcon timeout')); }, this.timeoutMs);
      const onMsg = (msg) => {
        const pkt = decodePacket(msg);
        if (!pkt || pkt.id !== id) return;
        cleanup(); resolve(pkt.payload);
      };
      const cleanup = () => { clearTimeout(timer); this.sock.removeListener('message', onMsg); };
      this.sock.on('message', onMsg);
      this.sock.send(encodePacket(id, 2, cmd), this.port, this.host);
    });
  }

  close() {
    this.connected = false;
    try { this.sock?.close(); } catch (_) {}
    this.sock = null;
  }
}

// "list" 出力からプレイヤー名を抽出。BDS 形式:
// "There are 2 of a max of 10 players online: Steve, Alex"
export function parsePlayerList(output) {
  if (!output) return { count: 0, max: 0, players: [] };
  const m = output.match(/There are (\d+) of a max of (\d+) players online:\s*(.*)/i);
  if (!m) return { count: 0, max: 0, players: [], raw: output };
  const players = m[3].split(',').map(s => s.trim()).filter(Boolean);
  return { count: parseInt(m[1], 10), max: parseInt(m[2], 10), players };
}
