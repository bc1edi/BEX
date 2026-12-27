import { createHash } from 'node:crypto';
import net from 'node:net';

export interface ElectrsBalance {
  confirmed: number;
  unconfirmed: number;
}

export interface ElectrsUtxo {
  height: number;
  tx_hash: string;
  tx_pos: number;
  value: number;
}

export interface ElectrsHistoryItem {
  tx_hash: string;
  height: number;
  fee?: number;
}

export interface ElectrsClientInterface {
  ping(): Promise<string[]>;
  getBalance(scripthash: string): Promise<ElectrsBalance>;
  listUnspent(scripthash: string): Promise<ElectrsUtxo[]>;
  getHistory(scripthash: string): Promise<ElectrsHistoryItem[]>;
}

export function scriptPubKeyToScripthash(scriptPubKeyHex: string): string {
  const clean = scriptPubKeyHex.trim();
  if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error('Invalid scriptPubKey hex');
  }
  const digest = createHash('sha256').update(Buffer.from(clean, 'hex')).digest();
  return Buffer.from(digest).reverse().toString('hex');
}

export class ElectrsClient implements ElectrsClientInterface {
  private readonly host: string;
  private readonly port: number;
  private readonly timeoutMs: number;

  constructor(opts: { host?: string; port?: number; timeoutMs?: number } = {}) {
    this.host = opts.host ?? '127.0.0.1';
    this.port = opts.port ?? 50001;
    this.timeoutMs = opts.timeoutMs ?? 8_000;
  }

  private call<T>(method: string, params: unknown[] = []): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const socket = net.connect(this.port, this.host);
      let settled = false;
      let buffer = '';
      const id = 1;

      const finish = (err?: Error, result?: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (err) reject(err);
        else resolve(result as T);
      };

      const timer = setTimeout(() => {
        finish(new Error(`Electrs TCP timeout (${this.timeoutMs}ms) on ${method}`));
      }, this.timeoutMs);

      socket.on('connect', () => {
        const req = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
        socket.write(req);
      });

      socket.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        const nl = buffer.indexOf('\n');
        if (nl === -1) return;
        const line = buffer.slice(0, nl).trim();
        try {
          const parsed = JSON.parse(line) as {
            result?: T;
            error?: { code?: number; message?: string } | string;
          };
          if (parsed.error) {
            const msg =
              typeof parsed.error === 'string'
                ? parsed.error
                : parsed.error.message ?? JSON.stringify(parsed.error);
            finish(new Error(`Electrs ${method} error: ${msg}`));
            return;
          }
          finish(undefined, parsed.result as T);
        } catch (err) {
          finish(
            new Error(
              `Invalid Electrs JSON response on ${method}: ${err instanceof Error ? err.message : 'parse error'}`,
            ),
          );
        }
      });

      socket.on('error', (err) => {
        finish(new Error(`Electrs connection error (${this.host}:${this.port}): ${err.message}`));
      });

      socket.on('close', () => {
        if (!settled) {
          finish(new Error(`Electrs closed connection before replying to ${method}`));
        }
      });
    });
  }

  ping(): Promise<string[]> {
    return this.call<string[]>('server.version', ['btc-l402-mcp', '1.4']);
  }

  getBalance(scripthash: string): Promise<ElectrsBalance> {
    return this.call<ElectrsBalance>('blockchain.scripthash.get_balance', [scripthash]);
  }

  listUnspent(scripthash: string): Promise<ElectrsUtxo[]> {
    return this.call<ElectrsUtxo[]>('blockchain.scripthash.listunspent', [scripthash]);
  }

  getHistory(scripthash: string): Promise<ElectrsHistoryItem[]> {
    return this.call<ElectrsHistoryItem[]>('blockchain.scripthash.get_history', [scripthash]);
  }
}
