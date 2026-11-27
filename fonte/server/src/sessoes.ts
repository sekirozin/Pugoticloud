// Sessões: token de 256 bits no cookie, banco guarda só o SHA-256; expiração deslizante e revogável.
import type { Db } from './db.ts';
import { agora } from './db.ts';
import { hashToken, novoToken } from './crypto.ts';

export const COOKIE = '__Host-pcl';
const VALIDADE = 30 * 86400_000;
const TOQUE = 5 * 60_000;

export class Sessoes {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  criar(usuarioId: string, agente?: string): { token: string; expira: number } {
    const { token, hash } = novoToken();
    const t = agora();
    this.db
      .prepare('INSERT INTO sessoes (hash, usuario_id, criada_em, expira_em, visto_em, agente) VALUES (?, ?, ?, ?, ?, ?)')
      .run(hash, usuarioId, t, t + VALIDADE, t, (agente ?? '').slice(0, 200));
    return { token, expira: t + VALIDADE };
  }

  validar(token: string | undefined): string | null {
    if (!token || token.length > 100) return null;
    const hash = hashToken(token);
    const s = this.db.prepare('SELECT usuario_id, expira_em, visto_em FROM sessoes WHERE hash = ?').get(hash) as
      | { usuario_id: string; expira_em: number; visto_em: number }
      | undefined;
    const t = agora();
    if (!s || s.expira_em < t) return null;
    if (t - s.visto_em > TOQUE) {
      this.db.prepare('UPDATE sessoes SET visto_em = ?, expira_em = ? WHERE hash = ?').run(t, t + VALIDADE, hash);
    }
    return s.usuario_id;
  }

  encerrar(token: string | undefined): void {
    if (token) this.db.prepare('DELETE FROM sessoes WHERE hash = ?').run(hashToken(token));
  }

  limparExpiradas(): void {
    this.db.prepare('DELETE FROM sessoes WHERE expira_em < ?').run(agora());
  }
}

/** Limite simples por chave (IP/rota) em memória: janela deslizante. */
export class Limitador {
  private janelas = new Map<string, number[]>();
  private max: number;
  private janela: number;
  constructor(max: number, janelaMs: number) {
    this.max = max;
    this.janela = janelaMs;
  }
  permitir(chave: string): boolean {
    const t = Date.now();
    const lista = (this.janelas.get(chave) ?? []).filter((x) => t - x < this.janela);
    if (lista.length >= this.max) {
      this.janelas.set(chave, lista);
      return false;
    }
    lista.push(t);
    this.janelas.set(chave, lista);
    if (this.janelas.size > 10_000) this.janelas.clear();
    return true;
  }
}
