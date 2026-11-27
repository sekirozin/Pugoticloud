import { randomBytes, randomUUID } from 'node:crypto';
import type { Db } from './db.ts';
import { transacao } from './db.ts';
import { hashToken, novoToken } from './crypto.ts';
import { ErroNuvem } from './nuvem.ts';

const PRAZO_LOGIN = 10 * 60_000;
const PRAZO_TOKEN = 90 * 86400_000;
// Derivação com domínio separado permite repetir a consulta se a resposta se perder.
// O banco nunca guarda o segredo de consulta nem a credencial em texto puro.
const credencial = (segredo: string) => hashToken(`pugoticloud/desktop/v1\0${segredo}`);
type Autorizacao = {
  id: string; nome: string; codigo: string; expira_em: number;
  estado: 'pendente' | 'autorizado' | 'negado'; token_hash: string; dispositivo_id: string | null;
};

export class Dispositivos {
  private db: Db;
  constructor(db: Db) { this.db = db; }

  iniciar(nome: unknown) {
    if (typeof nome !== 'string' || !nome.trim() || nome.length > 80 || /[\x00-\x1f]/.test(nome)) {
      throw new ErroNuvem(400, 'aparelho', 'Informe um nome de computador de até 80 caracteres');
    }
    this.db.prepare('DELETE FROM autorizacoes_desktop WHERE expira_em <= ?').run(Date.now());
    const id = randomUUID();
    const { token: segredo, hash } = novoToken();
    const codigo = randomBytes(4).toString('hex').toUpperCase();
    const expiraEm = Date.now() + PRAZO_LOGIN;
    this.db.prepare(`INSERT INTO autorizacoes_desktop
      (id, segredo_hash, token_hash, nome, codigo, expira_em) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, hash, hashToken(credencial(segredo)), nome.trim(), codigo, expiraEm);
    return { id, segredo, codigo, expiraEm, intervalo: 3 };
  }

  obter(id: string): Autorizacao {
    const a = this.db.prepare('SELECT * FROM autorizacoes_desktop WHERE id = ?').get(id) as Autorizacao | undefined;
    if (!a || a.expira_em <= Date.now()) throw new ErroNuvem(410, 'autorizacao_expirada', 'Esta autorização expirou. Inicie novamente no app.');
    return a;
  }

  decidir(id: string, usuarioId: string, permitir: boolean) {
    return transacao(this.db, () => {
      const a = this.obter(id);
      if (a.estado !== 'pendente') throw new ErroNuvem(409, 'autorizacao_utilizada', 'Esta autorização já foi respondida');
      const dispositivoId = permitir ? randomUUID() : null;
      if (dispositivoId) this.db.prepare(`INSERT INTO dispositivos
        (id, usuario_id, nome, token_hash, criado_em, expira_em) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(dispositivoId, usuarioId, a.nome, a.token_hash, Date.now(), Date.now() + PRAZO_TOKEN);
      this.db.prepare('UPDATE autorizacoes_desktop SET estado = ?, dispositivo_id = ? WHERE id = ?')
        .run(permitir ? 'autorizado' : 'negado', dispositivoId, id);
      return { ok: true };
    });
  }

  consultar(segredo: unknown) {
    if (typeof segredo !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(segredo)) {
      throw new ErroNuvem(400, 'segredo', 'Código de consulta inválido');
    }
    const r = this.db.prepare('SELECT id FROM autorizacoes_desktop WHERE segredo_hash = ?').get(hashToken(segredo)) as { id: string } | undefined;
    const a = this.obter(r?.id ?? '');
    if (a.estado !== 'autorizado') return { estado: a.estado };
    const token = credencial(segredo);
    if (!this.validar(token)) throw new ErroNuvem(410, 'dispositivo_revogado', 'Autorização revogada');
    return { estado: 'autorizado', token, dispositivoId: a.dispositivo_id };
  }

  validar(token: string) {
    if (!/^[a-f0-9]{64}$/.test(token)) return null;
    return (this.db.prepare(`SELECT id, usuario_id FROM dispositivos
      WHERE token_hash = ? AND revogado_em IS NULL AND expira_em > ?`)
      .get(hashToken(token), Date.now()) as { id: string; usuario_id: string } | undefined) ?? null;
  }

  listar(usuarioId: string) {
    return this.db.prepare(`SELECT id, nome, criado_em AS criadoEm, expira_em AS expiraEm,
      revogado_em AS revogadoEm FROM dispositivos WHERE usuario_id = ? ORDER BY criado_em DESC`).all(usuarioId);
  }

  revogar(usuarioId: string, id: string) {
    const r = this.db.prepare('UPDATE dispositivos SET revogado_em = ? WHERE id = ? AND usuario_id = ?')
      .run(Date.now(), id, usuarioId);
    if (!r.changes) throw new ErroNuvem(404, 'dispositivo', 'Dispositivo não encontrado');
  }
}
