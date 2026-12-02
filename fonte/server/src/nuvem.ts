// Núcleo do Pugoticloud: árvore de arquivos, lixeira, versões, envio com dedup e leitura por intervalo.
import { EventEmitter } from 'node:events';
import { randomUUID, scrypt as scryptCb, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { StatementSync } from 'node:sqlite';
import type { Db } from './db.ts';
import { agora, transacao } from './db.ts';
import type { Armazem } from './blocos.ts';
import type { Chaves } from './crypto.ts';
import { abrirDek, cifrarBloco, decifrarBloco, hashToken, idDoBloco, novaDek, novoToken, sha256Hex } from './crypto.ts';
import { mimeDoNome } from './mime.ts';

const scrypt = promisify(scryptCb) as (s: string, sal: Buffer, n: number) => Promise<Buffer>;

export const BLOCO_PADRAO = 4 * 1024 * 1024;
export const BLOCO_MAXIMO = 8 * 1024 * 1024;
const ENVIO_VALIDADE = 24 * 3600_000;
const LIXEIRA_DIAS = 30;

export class ErroNuvem extends Error {
  status: number;
  codigo: string;
  constructor(status: number, codigo: string, mensagem: string) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
  }
}

export interface No {
  id: string;
  dono_id: string;
  pai_id: string | null;
  nome: string;
  tipo: 'pasta' | 'arquivo';
  tamanho: number;
  mime: string | null;
  versao_id: string | null;
  criado_em: number;
  modificado_em: number;
  excluido_em: number | null;
}

export interface BlocoDeclarado {
  sha256: string;
  tamanho: number;
}

/** Máximo de itens (somando o conteúdo das pastas) numa cópia. */
const LIMITE_COPIA = 10_000;
const CAMPOS_NO = 'id, dono_id, pai_id, nome, tipo, tamanho, mime, versao_id, criado_em, modificado_em, excluido_em';

/** Normaliza e valida nomes; rejeita o que quebraria clientes de sync no Windows. */
export function validarNome(bruto: unknown): { nome: string; chave: string } {
  if (typeof bruto !== 'string') throw new ErroNuvem(400, 'nome_invalido', 'Nome inválido');
  const nome = bruto.normalize('NFC').trim();
  if (!nome || nome === '.' || nome === '..') throw new ErroNuvem(400, 'nome_invalido', 'Nome vazio');
  if (Buffer.byteLength(nome) > 255) throw new ErroNuvem(400, 'nome_invalido', 'Nome muito longo');
  if (/[\\/:*?"<>|\x00-\x1f]/.test(nome)) {
    throw new ErroNuvem(400, 'nome_invalido', 'O nome não pode ter \\ / : * ? " < > |');
  }
  if (/[. ]$/.test(nome)) throw new ErroNuvem(400, 'nome_invalido', 'O nome não pode terminar com ponto ou espaço');
  return { nome, chave: nome.toLocaleLowerCase('pt-BR') };
}

export class Nuvem extends EventEmitter {
  readonly db: Db;
  readonly armazem: Armazem;
  private chaves: Chaves;
  private deks = new Map<string, Buffer>();
  private stmts = new Map<string, StatementSync>();

  constructor(db: Db, armazem: Armazem, chaves: Chaves) {
    super();
    this.db = db;
    this.armazem = armazem;
    this.chaves = chaves;
  }

  private q(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  // ---------- usuários ----------

  garantirUsuario(login: string, nome: string, avatar = ''): { id: string; login: string; nome: string; avatar: string } {
    const existente = this.q('SELECT id, login, nome, avatar FROM usuarios WHERE login = ?').get(login) as
      | { id: string; login: string; nome: string; avatar: string }
      | undefined;
    if (existente) {
      if (existente.nome !== nome || (avatar && existente.avatar !== avatar)) {
        this.q('UPDATE usuarios SET nome = ?, avatar = CASE WHEN ? <> \'\' THEN ? ELSE avatar END WHERE id = ?')
          .run(nome, avatar, avatar, existente.id);
        return { ...existente, nome, avatar: avatar || existente.avatar };
      }
      return existente;
    }
    const id = randomUUID();
    const { cifrada } = novaDek(this.chaves, id);
    const t = agora();
    transacao(this.db, () => {
      this.q('INSERT INTO usuarios (id, login, nome, avatar, dek, criado_em) VALUES (?, ?, ?, ?, ?, ?)').run(id, login, nome, avatar, cifrada, t);
      this.q(
        "INSERT INTO nos (id, dono_id, pai_id, nome, chave_nome, tipo, criado_em, modificado_em) VALUES (?, ?, NULL, '', '', 'pasta', ?, ?)",
      ).run(randomUUID(), id, t, t);
    });
    this.auditar(id, 'usuario_criado', login);
    return { id, login, nome, avatar };
  }

  usuario(id: string): { id: string; login: string; nome: string; avatar: string } | undefined {
    return this.q('SELECT id, login, nome, avatar FROM usuarios WHERE id = ?').get(id) as { id: string; login: string; nome: string; avatar: string } | undefined;
  }

  private dek(usuarioId: string): Buffer {
    let d = this.deks.get(usuarioId);
    if (!d) {
      const row = this.q('SELECT dek FROM usuarios WHERE id = ?').get(usuarioId) as { dek: Uint8Array } | undefined;
      if (!row) throw new ErroNuvem(404, 'usuario', 'Usuário inexistente');
      d = abrirDek(this.chaves, usuarioId, Buffer.from(row.dek));
      this.deks.set(usuarioId, d);
    }
    return d;
  }

  auditar(usuarioId: string | null, acao: string, detalhe?: string, ip?: string): void {
    this.q('INSERT INTO auditoria (em, usuario_id, acao, detalhe, ip) VALUES (?, ?, ?, ?, ?)').run(
      agora(),
      usuarioId,
      acao,
      detalhe ?? null,
      ip ?? null,
    );
  }

  // ---------- árvore ----------

  raiz(usuarioId: string): No {
    return this.q(`SELECT ${CAMPOS_NO} FROM nos WHERE dono_id = ? AND pai_id IS NULL`).get(usuarioId) as unknown as No;
  }

  /** Busca um nó do usuário; outro dono responde 404 (não revela existência). */
  no(usuarioId: string, id: string, incluirLixeira = false): No {
    const n = this.q(`SELECT ${CAMPOS_NO} FROM nos WHERE id = ?`).get(id) as unknown as No | undefined;
    if (!n || n.dono_id !== usuarioId || (!incluirLixeira && n.excluido_em !== null)) {
      throw new ErroNuvem(404, 'nao_encontrado', 'Item não encontrado');
    }
    return n;
  }

  private pasta(usuarioId: string, id: string): No {
    const n = this.no(usuarioId, id);
    if (n.tipo !== 'pasta') throw new ErroNuvem(400, 'nao_e_pasta', 'O destino não é uma pasta');
    return n;
  }

  /** Lista uma pasta por cursor: pastas primeiro, depois por nome. */
  listar(usuarioId: string, pastaId: string, opts: { cursor?: string; limite?: number } = {}): { itens: No[]; proximo: string | null } {
    this.pasta(usuarioId, pastaId);
    const limite = Math.min(Math.max(opts.limite ?? 200, 1), 1000);
    let itens: No[];
    if (opts.cursor) {
      const [tipo, chave, id] = JSON.parse(Buffer.from(opts.cursor, 'base64url').toString()) as [string, string, string];
      itens = this.q(
        `SELECT ${CAMPOS_NO}, chave_nome FROM nos WHERE pai_id = ? AND excluido_em IS NULL
         AND (tipo < ? OR (tipo = ? AND (chave_nome > ? OR (chave_nome = ? AND id > ?))))
         ORDER BY tipo DESC, chave_nome, id LIMIT ?`,
      ).all(pastaId, tipo, tipo, chave, chave, id, limite + 1) as unknown as No[];
    } else {
      itens = this.q(
        `SELECT ${CAMPOS_NO}, chave_nome FROM nos WHERE pai_id = ? AND excluido_em IS NULL
         ORDER BY tipo DESC, chave_nome, id LIMIT ?`,
      ).all(pastaId, limite + 1) as unknown as No[];
    }
    let proximo: string | null = null;
    if (itens.length > limite) {
      itens.length = limite;
      const u = itens[itens.length - 1] as No & { chave_nome: string };
      proximo = Buffer.from(JSON.stringify([u.tipo, u.chave_nome, u.id])).toString('base64url');
    }
    for (const i of itens) delete (i as Partial<No & { chave_nome: string }>).chave_nome;
    return { itens, proximo };
  }

  /** Caminho da raiz até o nó (migalhas do explorador). */
  caminho(usuarioId: string, id: string): Array<{ id: string; nome: string }> {
    this.no(usuarioId, id, true);
    const linhas = this.q(
      `WITH RECURSIVE c(id, pai_id, nome, n) AS (
         SELECT id, pai_id, nome, 0 FROM nos WHERE id = ?
         UNION ALL SELECT nos.id, nos.pai_id, nos.nome, c.n + 1 FROM nos JOIN c ON nos.id = c.pai_id
       ) SELECT id, nome FROM c ORDER BY n DESC`,
    ).all(id) as Array<{ id: string; nome: string }>;
    return linhas;
  }

  private registrar(donoId: string, noId: string, op: string): void {
    const r = this.q('INSERT INTO mudancas (dono_id, no_id, op, em) VALUES (?, ?, ?, ?)').run(donoId, noId, op, agora());
    this.emit('mudanca', donoId, Number(r.lastInsertRowid));
  }

  private conflitoDeNome(paiId: string, chave: string, ignorar?: string): No | undefined {
    const n = this.q(`SELECT ${CAMPOS_NO} FROM nos WHERE pai_id = ? AND chave_nome = ? AND excluido_em IS NULL`).get(paiId, chave) as
      | No
      | undefined;
    return n && n.id !== ignorar ? n : undefined;
  }

  criarPasta(usuarioId: string, paiId: string, nomeBruto: string): No {
    const { nome, chave } = validarNome(nomeBruto);
    return transacao(this.db, () => {
      this.pasta(usuarioId, paiId);
      if (this.conflitoDeNome(paiId, chave)) throw new ErroNuvem(409, 'nome_em_uso', `Já existe "${nome}" nesta pasta`);
      const id = randomUUID();
      const t = agora();
      this.q(
        "INSERT INTO nos (id, dono_id, pai_id, nome, chave_nome, tipo, criado_em, modificado_em) VALUES (?, ?, ?, ?, ?, 'pasta', ?, ?)",
      ).run(id, usuarioId, paiId, nome, chave, t, t);
      this.tocarPasta(paiId, t);
      this.registrar(usuarioId, id, 'criado');
      return this.no(usuarioId, id);
    });
  }

  private tocarPasta(id: string, t: number): void {
    this.q('UPDATE nos SET modificado_em = ? WHERE id = ?').run(t, id);
  }

  renomear(usuarioId: string, id: string, nomeBruto: string): No {
    const { nome, chave } = validarNome(nomeBruto);
    return transacao(this.db, () => {
      const n = this.no(usuarioId, id);
      if (n.pai_id === null) throw new ErroNuvem(400, 'raiz', 'A pasta raiz não pode ser renomeada');
      if (this.conflitoDeNome(n.pai_id, chave, id)) throw new ErroNuvem(409, 'nome_em_uso', `Já existe "${nome}" nesta pasta`);
      const mime = n.tipo === 'arquivo' ? mimeDoNome(nome) : null;
      this.q('UPDATE nos SET nome = ?, chave_nome = ?, mime = ?, modificado_em = ? WHERE id = ?').run(nome, chave, mime, agora(), id);
      this.registrar(usuarioId, id, 'renomeado');
      return this.no(usuarioId, id);
    });
  }

  private ehDescendente(possivelFilho: string, ancestral: string): boolean {
    const r = this.q(
      `WITH RECURSIVE c(id, pai_id) AS (
         SELECT id, pai_id FROM nos WHERE id = ?
         UNION ALL SELECT nos.id, nos.pai_id FROM nos JOIN c ON nos.id = c.pai_id
       ) SELECT 1 AS sim FROM c WHERE id = ? LIMIT 1`,
    ).get(possivelFilho, ancestral);
    return r !== undefined;
  }

  /** Move vários itens numa transação; tudo ou nada. */
  mover(usuarioId: string, ids: string[], destinoId: string): No[] {
    return transacao(this.db, () => {
      this.pasta(usuarioId, destinoId);
      const t = agora();
      const movidos: No[] = [];
      for (const id of ids) {
        const n = this.no(usuarioId, id);
        if (n.pai_id === null) throw new ErroNuvem(400, 'raiz', 'A pasta raiz não pode ser movida');
        if (n.pai_id === destinoId) continue;
        if (n.tipo === 'pasta' && this.ehDescendente(destinoId, id)) {
          throw new ErroNuvem(400, 'ciclo', `"${n.nome}" não pode ir para dentro dela mesma`);
        }
        const { chave } = validarNome(n.nome);
        if (this.conflitoDeNome(destinoId, chave)) throw new ErroNuvem(409, 'nome_em_uso', `Já existe "${n.nome}" no destino`);
        this.q('UPDATE nos SET pai_id = ?, modificado_em = ? WHERE id = ?').run(destinoId, t, id);
        this.tocarPasta(n.pai_id, t);
        this.registrar(usuarioId, id, 'movido');
        movidos.push(this.no(usuarioId, id));
      }
      this.tocarPasta(destinoId, t);
      return movidos;
    });
  }

  /**
   * Copia itens (pastas com tudo o que têm dentro) para o destino numa transação; tudo ou nada.
   * Arquivos reaproveitam os blocos da versão atual: só a contagem de referências sobe, nada é regravado.
   * Nome repetido no destino vira "nome (2)", como na restauração da lixeira.
   */
  copiar(usuarioId: string, ids: string[], destinoId: string): No[] {
    return transacao(this.db, () => {
      this.pasta(usuarioId, destinoId);
      const t = agora();
      let total = 0;
      const filhosDe = this.q(`SELECT ${CAMPOS_NO} FROM nos WHERE pai_id = ? AND excluido_em IS NULL`);
      const versao = this.q('SELECT tamanho, sha256 FROM versoes WHERE id = ?');
      const blocosDa = this.q('SELECT bloco_id, deslocamento FROM versao_blocos WHERE versao_id = ? ORDER BY ordem');
      const inserir = this.q(
        'INSERT INTO nos (id, dono_id, pai_id, nome, chave_nome, tipo, mime, criado_em, modificado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      const copiarNo = (n: No, paiId: string, nomeBruto: string): string => {
        if (++total > LIMITE_COPIA) throw new ErroNuvem(413, 'copia_grande', `Copie no máximo ${LIMITE_COPIA} itens por vez`);
        const id = randomUUID();
        const { nome, chave } = validarNome(nomeBruto);
        inserir.run(id, usuarioId, paiId, nome, chave, n.tipo, n.mime, t, t);
        if (n.tipo === 'arquivo' && n.versao_id) {
          const v = versao.get(n.versao_id) as { tamanho: number; sha256: string };
          const bl = blocosDa.all(n.versao_id) as Array<{ bloco_id: string; deslocamento: number }>;
          this.novaVersao(id, v.tamanho, v.sha256, bl.map((b) => b.bloco_id), bl.map((b) => b.deslocamento), 'cópia');
        } else if (n.tipo === 'pasta') {
          for (const f of filhosDe.all(n.id) as unknown as No[]) copiarNo(f, id, f.nome);
        }
        this.registrar(usuarioId, id, 'criado');
        return id;
      };
      const copiados: No[] = [];
      for (const id of ids) {
        const n = this.no(usuarioId, id);
        if (n.pai_id === null) throw new ErroNuvem(400, 'raiz', 'A pasta raiz não pode ser copiada');
        if (n.tipo === 'pasta' && this.ehDescendente(destinoId, id)) {
          throw new ErroNuvem(400, 'ciclo', `"${n.nome}" não pode ser copiada para dentro dela mesma`);
        }
        copiados.push(this.no(usuarioId, copiarNo(n, destinoId, this.nomeLivre(destinoId, n.nome))));
      }
      this.tocarPasta(destinoId, t);
      return copiados;
    });
  }

  private subarvore(id: string, soAtivos: boolean): string[] {
    const filtro = soAtivos ? 'AND nos.excluido_em IS NULL' : '';
    return (
      this.q(
        `WITH RECURSIVE s(id) AS (SELECT ?
           UNION ALL SELECT nos.id FROM nos JOIN s ON nos.pai_id = s.id ${filtro}
         ) SELECT id FROM s`,
      ).all(id) as Array<{ id: string }>
    ).map((r) => r.id);
  }

  /** Manda para a lixeira (reversível). */
  excluir(usuarioId: string, ids: string[]): void {
    transacao(this.db, () => {
      const t = agora();
      for (const id of ids) {
        const n = this.no(usuarioId, id);
        if (n.pai_id === null) throw new ErroNuvem(400, 'raiz', 'A pasta raiz não pode ser excluída');
        for (const sub of this.subarvore(id, true)) {
          this.q('UPDATE nos SET excluido_em = ?, excluido_raiz = ? WHERE id = ?').run(t, sub === id ? 1 : 0, sub);
        }
        this.tocarPasta(n.pai_id, t);
        this.registrar(usuarioId, id, 'lixeira');
      }
    });
  }

  lixeira(usuarioId: string): No[] {
    return this.q(
      `SELECT ${CAMPOS_NO} FROM nos WHERE dono_id = ? AND excluido_raiz = 1 AND excluido_em IS NOT NULL ORDER BY excluido_em DESC LIMIT 1000`,
    ).all(usuarioId) as unknown as No[];
  }

  /** Restaura da lixeira. Se a pasta de origem sumiu, volta para a raiz; se o nome já existe, ganha sufixo. */
  restaurar(usuarioId: string, ids: string[]): No[] {
    return transacao(this.db, () => {
      const saida: No[] = [];
      for (const id of ids) {
        const n = this.no(usuarioId, id, true);
        if (n.excluido_em === null) continue;
        let pai = n.pai_id!;
        const p = this.q('SELECT excluido_em FROM nos WHERE id = ?').get(pai) as { excluido_em: number | null } | undefined;
        if (!p || p.excluido_em !== null) pai = this.raiz(usuarioId).id;
        const nome = this.nomeLivre(pai, n.nome);
        const quando = n.excluido_em;
        // Nome e pasta novos antes de reativar, senão o índice único acusa o nome antigo.
        this.q('UPDATE nos SET pai_id = ?, nome = ?, chave_nome = ? WHERE id = ?').run(pai, nome, validarNome(nome).chave, id);
        for (const sub of this.subarvore(id, false)) {
          this.q('UPDATE nos SET excluido_em = NULL, excluido_raiz = 0 WHERE id = ? AND excluido_em = ?').run(sub, quando);
        }
        this.registrar(usuarioId, id, 'restaurado');
        saida.push(this.no(usuarioId, id));
      }
      return saida;
    });
  }

  private nomeLivre(paiId: string, nome: string): string {
    if (!this.conflitoDeNome(paiId, validarNome(nome).chave)) return nome;
    const ponto = nome.lastIndexOf('.');
    const base = ponto > 0 ? nome.slice(0, ponto) : nome;
    const ext = ponto > 0 ? nome.slice(ponto) : '';
    for (let i = 2; ; i++) {
      const tentativa = `${base} (${i})${ext}`;
      if (!this.conflitoDeNome(paiId, validarNome(tentativa).chave)) return tentativa;
    }
  }

  /** Exclusão definitiva de itens que estão na lixeira. Libera os blocos sem uso. */
  excluirDefinitivo(usuarioId: string, ids: string[]): void {
    transacao(this.db, () => {
      for (const id of ids) {
        const n = this.no(usuarioId, id, true);
        if (n.excluido_em === null) throw new ErroNuvem(400, 'fora_da_lixeira', 'Só itens da lixeira podem ser apagados de vez');
        const sub = this.subarvore(id, false).reverse(); // filhos antes dos pais
        for (const s of sub) {
          this.q(
            `UPDATE blocos SET refs = refs - (SELECT COUNT(*) FROM versao_blocos vb JOIN versoes v ON v.id = vb.versao_id
               WHERE v.no_id = ? AND vb.bloco_id = blocos.id)
             WHERE id IN (SELECT vb.bloco_id FROM versao_blocos vb JOIN versoes v ON v.id = vb.versao_id WHERE v.no_id = ?)`,
          ).run(s, s);
          this.q('DELETE FROM nos WHERE id = ?').run(s);
        }
        this.registrar(usuarioId, id, 'apagado');
        this.auditar(usuarioId, 'exclusao_definitiva', n.nome);
      }
    });
  }

  buscar(usuarioId: string, termo: string, limite = 100): No[] {
    const t = termo.normalize('NFC').trim();
    if (!t) return [];
    if ([...t].length >= 3) {
      const fts = '"' + t.replaceAll('"', '""') + '"';
      return this.q(
        `SELECT ${CAMPOS_NO.split(', ').map((c) => 'n.' + c).join(', ')} FROM nos_busca b JOIN nos n ON n.rowid = b.rowid
         WHERE nos_busca MATCH ? AND n.dono_id = ? AND n.excluido_em IS NULL AND n.pai_id IS NOT NULL ORDER BY rank LIMIT ?`,
      ).all(fts, usuarioId, limite) as unknown as No[];
    }
    const like = '%' + t.toLocaleLowerCase('pt-BR').replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    return this.q(
      `SELECT ${CAMPOS_NO} FROM nos WHERE dono_id = ? AND excluido_em IS NULL AND pai_id IS NOT NULL AND chave_nome LIKE ? ESCAPE '\\' LIMIT ?`,
    ).all(usuarioId, like, limite) as unknown as No[];
  }

  // ---------- versões ----------

  versoes(usuarioId: string, noId: string): Array<{ id: string; tamanho: number; criada_em: number; aparelho: string | null; atual: boolean }> {
    const n = this.no(usuarioId, noId);
    return (
      this.q('SELECT id, tamanho, criada_em, aparelho FROM versoes WHERE no_id = ? ORDER BY criada_em DESC').all(noId) as Array<{
        id: string;
        tamanho: number;
        criada_em: number;
        aparelho: string | null;
      }>
    ).map((v) => ({ ...v, atual: v.id === n.versao_id }));
  }

  /** Torna uma versão antiga a atual criando uma versão nova com os mesmos blocos (o histórico não se perde). */
  restaurarVersao(usuarioId: string, noId: string, versaoId: string): No {
    return transacao(this.db, () => {
      const n = this.no(usuarioId, noId);
      const v = this.q('SELECT id, tamanho, sha256 FROM versoes WHERE id = ? AND no_id = ?').get(versaoId, noId) as
        | { id: string; tamanho: number; sha256: string }
        | undefined;
      if (!v) throw new ErroNuvem(404, 'nao_encontrado', 'Versão não encontrada');
      const blocos = this.q('SELECT bloco_id, ordem, deslocamento FROM versao_blocos WHERE versao_id = ? ORDER BY ordem').all(v.id) as Array<{
        bloco_id: string;
        ordem: number;
        deslocamento: number;
      }>;
      this.novaVersao(n.id, v.tamanho, v.sha256, blocos.map((b) => b.bloco_id), blocos.map((b) => b.deslocamento), 'restauração');
      this.registrar(usuarioId, n.id, 'modificado');
      return this.no(usuarioId, n.id);
    });
  }

  private novaVersao(noId: string, tamanho: number, sha256: string, blocos: string[], deslocamentos: number[], aparelho: string | null): string {
    const id = randomUUID();
    const t = agora();
    this.q('INSERT INTO versoes (id, no_id, tamanho, sha256, criada_em, aparelho) VALUES (?, ?, ?, ?, ?, ?)').run(id, noId, tamanho, sha256, t, aparelho);
    const ins = this.q('INSERT INTO versao_blocos (versao_id, ordem, bloco_id, deslocamento) VALUES (?, ?, ?, ?)');
    const ref = this.q('UPDATE blocos SET refs = refs + 1 WHERE id = ?');
    blocos.forEach((b, i) => {
      ins.run(id, i, b, deslocamentos[i]);
      ref.run(b);
    });
    this.q('UPDATE nos SET versao_id = ?, tamanho = ?, modificado_em = ? WHERE id = ?').run(id, tamanho, t, noId);
    return id;
  }

  // ---------- envio retomável com dedup ----------

  async iniciarEnvio(
    usuarioId: string,
    dados: { paiId: string; nome: string; tamanho: number; blocos: BlocoDeclarado[]; versaoBase?: string | null; exclusivo?: boolean },
  ): Promise<{ envioId: string; faltam: number[] }> {
    const { nome } = validarNome(dados.nome);
    this.pasta(usuarioId, dados.paiId);
    if (!Array.isArray(dados.blocos) || dados.blocos.length > 100_000) throw new ErroNuvem(400, 'blocos', 'Lista de blocos inválida');
    let soma = 0;
    for (const b of dados.blocos) {
      if (!/^[0-9a-f]{64}$/.test(b.sha256) || !Number.isInteger(b.tamanho) || b.tamanho < 1 || b.tamanho > BLOCO_MAXIMO) {
        throw new ErroNuvem(400, 'blocos', 'Bloco declarado inválido');
      }
      soma += b.tamanho;
    }
    if (soma !== dados.tamanho) throw new ErroNuvem(400, 'tamanho', 'A soma dos blocos não bate com o tamanho do arquivo');
    // Dedup só vale se o bloco existe no banco E no disco; arquivo sumido é reenviado pelo cliente.
    const ids = dados.blocos.map((b) => idDoBloco(this.chaves, usuarioId, b.sha256));
    const existeNoBanco = this.q('SELECT 1 AS sim FROM blocos WHERE id = ?');
    const noDisco = new Set<string>();
    for (const id of new Set(ids)) {
      if (existeNoBanco.get(id) && (await this.armazem.existe(id))) noDisco.add(id);
    }
    const envioId = randomUUID();
    const t = agora();
    const faltam: number[] = [];
    transacao(this.db, () => {
      this.q('INSERT INTO envios (id, dono_id, pai_id, nome, tamanho, blocos, versao_base, criado_em, expira_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        envioId,
        usuarioId,
        dados.paiId,
        nome,
        dados.tamanho,
        JSON.stringify(dados.blocos),
        dados.exclusivo ? '__novo__' : dados.versaoBase ?? null,
        t,
        t + ENVIO_VALIDADE,
      );
      const marcar = this.q('INSERT INTO envio_blocos (envio_id, ordem, bloco_id) VALUES (?, ?, ?)');
      ids.forEach((id, i) => {
        // Reconfere o banco dentro da transação: a coleta apaga linha e arquivo juntos, então se a linha
        // continua aqui o arquivo visto acima também continua.
        if (noDisco.has(id) && existeNoBanco.get(id)) marcar.run(envioId, i, id);
        else faltam.push(i);
      });
    });
    return { envioId, faltam };
  }

  private envio(
    usuarioId: string,
    envioId: string,
    aceitarConcluido = false,
  ): {
    pai_id: string;
    nome: string;
    tamanho: number;
    blocos: BlocoDeclarado[];
    versao_base: string | null;
    concluido_no: string | null;
    concluido_conflito: number | null;
  } {
    const e = this.q(
      'SELECT dono_id, pai_id, nome, tamanho, blocos, versao_base, expira_em, concluido_no, concluido_conflito FROM envios WHERE id = ?',
    ).get(envioId) as
      | {
          dono_id: string;
          pai_id: string;
          nome: string;
          tamanho: number;
          blocos: string;
          versao_base: string | null;
          expira_em: number;
          concluido_no: string | null;
          concluido_conflito: number | null;
        }
      | undefined;
    if (!e || e.dono_id !== usuarioId || e.expira_em < agora()) throw new ErroNuvem(404, 'envio', 'Envio inexistente ou expirado');
    if (e.concluido_no && !aceitarConcluido) throw new ErroNuvem(409, 'envio_concluido', 'Este envio já foi concluído');
    return { ...e, blocos: JSON.parse(e.blocos) as BlocoDeclarado[] };
  }

  /** Recebe um bloco; idempotente (pode repetir após queda de rede). */
  async enviarBloco(usuarioId: string, envioId: string, ordem: number, dado: Buffer): Promise<void> {
    const e = this.envio(usuarioId, envioId);
    const decl = e.blocos[ordem];
    if (!decl) throw new ErroNuvem(400, 'ordem', 'Bloco fora do envio');
    if (dado.length !== decl.tamanho || sha256Hex(dado) !== decl.sha256) {
      throw new ErroNuvem(422, 'bloco_corrompido', 'O bloco chegou diferente do declarado; envie de novo');
    }
    const id = idDoBloco(this.chaves, usuarioId, decl.sha256);
    const naLinha = this.q('SELECT 1 AS sim FROM blocos WHERE id = ?');
    // Linha no banco sem arquivo no disco (disco trocado, restauração parcial...) → grava de novo.
    if (!(naLinha.get(id) && (await this.armazem.existe(id)))) {
      await this.armazem.gravar(id, cifrarBloco(this.dek(usuarioId), id, dado));
    }
    // Daqui até o fim é síncrono: a coleta não roda entre recriar a linha e prender o bloco ao envio.
    this.envio(usuarioId, envioId);
    this.q('INSERT OR IGNORE INTO blocos (id, dono_id, sha256, tamanho, refs, criado_em) VALUES (?, ?, ?, ?, 0, ?)').run(
      id,
      usuarioId,
      decl.sha256,
      decl.tamanho,
      agora(),
    );
    this.q('INSERT OR IGNORE INTO envio_blocos (envio_id, ordem, bloco_id) VALUES (?, ?, ?)').run(envioId, ordem, id);
  }

  /**
   * Conclui o envio de forma atômica. Se já existe arquivo com o nome: sem versão-base vira versão nova;
   * com versão-base diferente da atual vira cópia de conflito (nada se perde).
   */
  concluirEnvio(usuarioId: string, envioId: string, aparelho?: string): { no: No; conflito: boolean } {
    return transacao(this.db, () => {
      const e = this.envio(usuarioId, envioId, true);
      // Repetição de um "concluir" cuja resposta se perdeu: devolve o mesmo resultado.
      const salvo = this.q('SELECT resultado FROM envios WHERE id = ?').get(envioId) as { resultado: string | null };
      if (salvo.resultado) return JSON.parse(salvo.resultado) as { no: No; conflito: boolean };
      if (e.concluido_no) return { no: this.no(usuarioId, e.concluido_no), conflito: e.concluido_conflito === 1 };
      const recebidos = this.q('SELECT ordem, bloco_id FROM envio_blocos WHERE envio_id = ? ORDER BY ordem').all(envioId) as Array<{
        ordem: number;
        bloco_id: string;
      }>;
      if (recebidos.length !== e.blocos.length) {
        const tem = new Set(recebidos.map((r) => r.ordem));
        const faltam = e.blocos.map((_, i) => i).filter((i) => !tem.has(i));
        throw new ErroNuvem(409, 'blocos_faltando', `Faltam ${faltam.length} blocos: ${faltam.slice(0, 20).join(', ')}`);
      }
      this.pasta(usuarioId, e.pai_id);
      const desloc: number[] = [];
      let acc = 0;
      for (const b of e.blocos) {
        desloc.push(acc);
        acc += b.tamanho;
      }
      const sha = sha256Hex(Buffer.from(e.blocos.map((b) => b.sha256).join('')));
      const { chave } = validarNome(e.nome);
      let alvo = this.conflitoDeNome(e.pai_id, chave);
      let conflito = false;
      if (alvo && alvo.tipo === 'pasta') throw new ErroNuvem(409, 'nome_em_uso', `Já existe uma pasta "${e.nome}"`);
      if (alvo && e.versao_base && alvo.versao_id !== e.versao_base) {
        conflito = true;
        const data = new Date().toISOString().slice(0, 10);
        const ponto = e.nome.lastIndexOf('.');
        const base = ponto > 0 ? e.nome.slice(0, ponto) : e.nome;
        const ext = ponto > 0 ? e.nome.slice(ponto) : '';
        alvo = undefined;
        e.nome = this.nomeLivre(e.pai_id, `${base} (conflito ${aparelho ?? 'aparelho'} ${data})${ext}`.slice(0, 200));
      }
      let noId: string;
      if (alvo) {
        noId = alvo.id;
      } else {
        noId = randomUUID();
        const t = agora();
        const n = validarNome(e.nome);
        this.q(
          "INSERT INTO nos (id, dono_id, pai_id, nome, chave_nome, tipo, mime, criado_em, modificado_em) VALUES (?, ?, ?, ?, ?, 'arquivo', ?, ?, ?)",
        ).run(noId, usuarioId, e.pai_id, n.nome, n.chave, mimeDoNome(n.nome), t, t);
      }
      this.novaVersao(noId, e.tamanho, sha, recebidos.map((r) => r.bloco_id), desloc, aparelho ?? null);
      // Não apaga a sessão: marca como concluída (a manutenção expira depois). Os blocos já estão presos
      // à versão, então envio_blocos pode sair.
      this.q('UPDATE envios SET concluido_no = ?, concluido_conflito = ? WHERE id = ?').run(noId, conflito ? 1 : 0, envioId);
      this.q('DELETE FROM envio_blocos WHERE envio_id = ?').run(envioId);
      this.tocarPasta(e.pai_id, agora());
      this.registrar(usuarioId, noId, alvo ? 'modificado' : 'criado');
      const resultado = { no: this.no(usuarioId, noId), conflito };
      this.q('UPDATE envios SET resultado = ? WHERE id = ?').run(JSON.stringify(resultado), envioId);
      return resultado;
    });
  }

  // ---------- leitura ----------

  /** Gera o conteúdo decifrado do intervalo [inicio, fim] (inclusivo), bloco a bloco, sem carregar o arquivo inteiro. */
  async *ler(usuarioId: string, noId: string, inicio: number, fim: number, versaoId?: string): AsyncGenerator<Buffer> {
    const n = this.no(usuarioId, noId);
    const vid = versaoId ?? n.versao_id;
    if (n.tipo !== 'arquivo' || !vid) throw new ErroNuvem(400, 'nao_e_arquivo', 'Não é um arquivo');
    const blocos = this.q(
      `SELECT vb.bloco_id, vb.deslocamento, b.tamanho, b.sha256 FROM versao_blocos vb
       JOIN versoes v ON v.id = vb.versao_id JOIN blocos b ON b.id = vb.bloco_id
       WHERE vb.versao_id = ? AND v.no_id = ? AND vb.deslocamento + b.tamanho > ? AND vb.deslocamento <= ? ORDER BY vb.ordem`,
    ).all(vid, noId, inicio, fim) as Array<{ bloco_id: string; deslocamento: number; tamanho: number; sha256: string }>;
    const dek = this.dek(usuarioId);
    for (const b of blocos) {
      const claro = decifrarBloco(dek, b.bloco_id, await this.armazem.ler(b.bloco_id), b.sha256);
      const de = Math.max(0, inicio - b.deslocamento);
      const ate = Math.min(b.tamanho, fim - b.deslocamento + 1);
      yield claro.subarray(de, ate);
    }
  }

  /** Inventário paginado: aborta se houve mudança entre páginas. O cliente recomeça. */
  inventarioDesktop(uid: string, apos = '', seq?: number) {
    return transacao(this.db, () => {
      const atual = (this.q('SELECT COALESCE(MAX(seq), 0) AS seq FROM mudancas WHERE dono_id = ?').get(uid) as { seq: number }).seq;
      if (seq !== undefined && seq !== atual) throw new ErroNuvem(409, 'inventario_mudou', 'A nuvem mudou durante a leitura; tente novamente');
      // sha256 da versão atual (hash da sequência de hashes dos blocos de 4 MiB): o desktop compara o
      // arquivo local sem pedir o manifesto de cada um.
      const campos = CAMPOS_NO.split(', ').map((c) => `n.${c}`).join(', ');
      const itens = this.q(`SELECT ${campos}, v.sha256 AS conteudo_sha256 FROM nos n LEFT JOIN versoes v ON v.id = n.versao_id
        WHERE n.dono_id = ? AND n.excluido_em IS NULL AND n.id > ? ORDER BY n.id LIMIT 500`).all(uid, apos) as unknown as Array<No & { conteudo_sha256: string | null }>;
      return { seq: atual, itens, proximo: itens.length === 500 ? itens.at(-1)!.id : null };
    });
  }

  manifestoDesktop(uid: string, id: string, versao: string) {
    const n = this.no(uid, id);
    const v = this.q('SELECT id, tamanho FROM versoes WHERE id = ? AND no_id = ?').get(versao, n.id);
    if (!v) throw new ErroNuvem(404, 'versao', 'Versão não encontrada');
    const blocos = this.q(`SELECT b.sha256, b.tamanho FROM versao_blocos vb JOIN blocos b ON b.id = vb.bloco_id WHERE vb.versao_id = ? ORDER BY vb.ordem`).all(versao);
    return { versaoId: versao, tamanho: v.tamanho, blocos };
  }

  /** Excluir só o estado previamente visto; pastas apenas vazias, nunca recursivamente. */
  excluirDesktop(uid: string, id: string, base: { paiId: string; nome: string; versaoId: string | null }) {
    return transacao(this.db, () => {
      const n = this.no(uid, id);
      if (n.pai_id !== base.paiId || n.nome !== base.nome || n.versao_id !== base.versaoId ||
          (n.tipo === 'pasta' && this.q('SELECT 1 FROM nos WHERE pai_id = ? AND excluido_em IS NULL LIMIT 1').get(id))) {
        throw new ErroNuvem(409, 'conflito', 'O item mudou na nuvem; exclusão cancelada');
      }
      this.excluir(uid, [id]);
      return { ok: true };
    });
  }

  // ---------- sincronização ----------

  mudancas(usuarioId: string, desde: number, limite = 1000): { seq: number; mudancas: Array<{ seq: number; no: (No & { conteudo_sha256: string | null }) | null; no_id: string; op: string }> } {
    const linhas = this.q('SELECT seq, no_id, op FROM mudancas WHERE dono_id = ? AND seq > ? ORDER BY seq LIMIT ?').all(
      usuarioId,
      desde,
      limite,
    ) as Array<{ seq: number; no_id: string; op: string }>;
    const ultimo = (this.q('SELECT COALESCE(MAX(seq), 0) AS s FROM mudancas WHERE dono_id = ?').get(usuarioId) as { s: number }).s;
    return {
      seq: linhas.length ? linhas[linhas.length - 1].seq : ultimo,
      mudancas: linhas.map((l) => ({
        ...l,
        no: (this.q(`SELECT ${CAMPOS_NO.split(', ').map((c) => `n.${c}`).join(', ')}, v.sha256 AS conteudo_sha256
          FROM nos n LEFT JOIN versoes v ON v.id = n.versao_id WHERE n.id = ?`).get(l.no_id) as unknown as (No & { conteudo_sha256: string | null }) | undefined) ?? null,
      })),
    };
  }

  // ---------- links públicos ----------

  async criarLink(usuarioId: string, noId: string, opts: { expiraEm?: number | null; senha?: string | null; podeEnviar?: boolean }): Promise<{ id: string; token: string }> {
    const n = this.no(usuarioId, noId);
    if (opts.podeEnviar && n.tipo !== 'pasta') throw new ErroNuvem(400, 'nao_e_pasta', 'Só pastas aceitam envio por link');
    const { token, hash } = novoToken();
    let senhaHash: string | null = null;
    if (opts.senha) {
      const sal = randomBytes(16);
      senhaHash = `${sal.toString('hex')}:${(await scrypt(opts.senha, sal, 32)).toString('hex')}`;
    }
    const id = randomUUID();
    this.q('INSERT INTO links (id, dono_id, no_id, token_hash, senha_hash, expira_em, pode_enviar, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      id,
      usuarioId,
      noId,
      hash,
      senhaHash,
      opts.expiraEm ?? null,
      opts.podeEnviar ? 1 : 0,
      agora(),
    );
    this.auditar(usuarioId, 'link_criado', n.nome);
    return { id, token };
  }

  links(usuarioId: string, noId: string): Array<{ id: string; expira_em: number | null; pode_enviar: number; tem_senha: number; criado_em: number }> {
    this.no(usuarioId, noId);
    return this.q(
      'SELECT id, expira_em, pode_enviar, senha_hash IS NOT NULL AS tem_senha, criado_em FROM links WHERE no_id = ? AND revogado_em IS NULL',
    ).all(noId) as Array<{ id: string; expira_em: number | null; pode_enviar: number; tem_senha: number; criado_em: number }>;
  }

  revogarLink(usuarioId: string, linkId: string): void {
    const r = this.q('UPDATE links SET revogado_em = ? WHERE id = ? AND dono_id = ? AND revogado_em IS NULL').run(agora(), linkId, usuarioId);
    if (r.changes === 0) throw new ErroNuvem(404, 'nao_encontrado', 'Link não encontrado');
  }

  /** Resolve um link público. Responde igual para link inexistente, expirado ou revogado. */
  async resolverLink(token: string, senha?: string): Promise<{ donoId: string; no: No; podeEnviar: boolean }> {
    const l = this.q('SELECT dono_id, no_id, senha_hash, expira_em, pode_enviar, revogado_em FROM links WHERE token_hash = ?').get(hashToken(token)) as
      | { dono_id: string; no_id: string; senha_hash: string | null; expira_em: number | null; pode_enviar: number; revogado_em: number | null }
      | undefined;
    if (!l || l.revogado_em || (l.expira_em && l.expira_em < agora())) throw new ErroNuvem(404, 'link', 'Link inválido ou expirado');
    if (l.senha_hash) {
      if (!senha) throw new ErroNuvem(401, 'senha_necessaria', 'Este link pede senha');
      const [sal, h] = l.senha_hash.split(':');
      const calc = await scrypt(senha, Buffer.from(sal, 'hex'), 32);
      if (!timingSafeEqual(calc, Buffer.from(h, 'hex'))) throw new ErroNuvem(401, 'senha_incorreta', 'Senha incorreta');
    }
    return { donoId: l.dono_id, no: this.no(l.dono_id, l.no_id), podeEnviar: l.pode_enviar === 1 };
  }

  /** Confere se `id` está dentro (ou é) a pasta compartilhada. */
  dentroDe(id: string, raizLink: string): boolean {
    return id === raizLink || this.ehDescendente(id, raizLink);
  }

  // ---------- compartilhamento entre usuários ----------

  /**
   * Decide o que `usuarioId` pode fazer em `noId`. Dono → 'dono'. Outro usuário só passa se houver
   * compartilhamento ativo no próprio nó ou num ancestral (feito pelo dono do nó). Caso contrário, 404
   * idêntico ao de item inexistente, para não revelar que o item existe.
   */
  acesso(usuarioId: string, noId: string): { donoId: string; no: No; permissao: 'dono' | 'leitura' | 'escrita'; raizCompartilhada: string | null } {
    const n = this.q(`SELECT ${CAMPOS_NO} FROM nos WHERE id = ?`).get(noId) as unknown as No | undefined;
    if (!n || n.excluido_em !== null) throw new ErroNuvem(404, 'nao_encontrado', 'Item não encontrado');
    if (n.dono_id === usuarioId) return { donoId: usuarioId, no: n, permissao: 'dono', raizCompartilhada: null };
    const c = this.q(
      `WITH RECURSIVE anc(id, pai_id, dono_id, nivel) AS (
         SELECT id, pai_id, dono_id, 0 FROM nos WHERE id = ?
         UNION ALL
         SELECT n.id, n.pai_id, n.dono_id, anc.nivel + 1 FROM nos n JOIN anc ON n.id = anc.pai_id
       )
       SELECT c.no_id, c.permissao FROM anc
       JOIN compartilhamentos c ON c.no_id = anc.id
       WHERE c.destinatario_id = ? AND c.revogado_em IS NULL AND c.dono_id = anc.dono_id
       ORDER BY (c.permissao = 'escrita') DESC, anc.nivel DESC LIMIT 1`,
    ).get(noId, usuarioId) as { no_id: string; permissao: 'leitura' | 'escrita' } | undefined;
    if (!c) throw new ErroNuvem(404, 'nao_encontrado', 'Item não encontrado');
    // Algum ancestral na lixeira esconde tudo abaixo dele.
    const naLixeira = this.q(
      `WITH RECURSIVE anc(id, pai_id, excluido_em) AS (
         SELECT id, pai_id, excluido_em FROM nos WHERE id = ?
         UNION ALL
         SELECT n.id, n.pai_id, n.excluido_em FROM nos n JOIN anc ON n.id = anc.pai_id WHERE anc.id <> ?
       )
       SELECT 1 FROM anc WHERE excluido_em IS NOT NULL LIMIT 1`,
    ).get(noId, c.no_id);
    if (naLixeira) throw new ErroNuvem(404, 'nao_encontrado', 'Item não encontrado');
    return { donoId: n.dono_id, no: n, permissao: c.permissao, raizCompartilhada: c.no_id };
  }

  /** Exige permissão de escrita (dono ou compartilhamento com escrita). */
  acessoEscrita(usuarioId: string, noId: string): ReturnType<Nuvem['acesso']> {
    const a = this.acesso(usuarioId, noId);
    if (a.permissao === 'leitura') throw new ErroNuvem(403, 'somente_leitura', 'Você só tem permissão de leitura aqui');
    return a;
  }

  /**
   * Dono da sessão de envio, para quem continua um envio numa pasta compartilhada com escrita.
   * Quem não é dono nem tem escrita na pasta de destino recebe o mesmo 404 de envio inexistente.
   */
  donoDoEnvio(usuarioId: string, envioId: string): string {
    const e = this.q('SELECT dono_id, pai_id FROM envios WHERE id = ?').get(envioId) as { dono_id: string; pai_id: string } | undefined;
    if (!e) throw new ErroNuvem(404, 'envio', 'Envio inexistente ou expirado');
    if (e.dono_id === usuarioId) return usuarioId;
    try {
      this.acessoEscrita(usuarioId, e.pai_id);
    } catch {
      throw new ErroNuvem(404, 'envio', 'Envio inexistente ou expirado');
    }
    return e.dono_id;
  }

  compartilhar(usuarioId: string, noId: string, loginDestino: unknown, permissao: unknown): { id: string } {
    const n = this.no(usuarioId, noId);
    if (n.pai_id === null) throw new ErroNuvem(400, 'raiz', 'Não é possível compartilhar a pasta raiz inteira');
    if (permissao !== 'leitura' && permissao !== 'escrita') throw new ErroNuvem(400, 'permissao_invalida', 'Permissão deve ser leitura ou escrita');
    if (typeof loginDestino !== 'string' || !loginDestino.trim()) throw new ErroNuvem(400, 'login_invalido', 'Informe o usuário');
    const dest = this.q('SELECT id FROM usuarios WHERE login = ?').get(loginDestino.trim().toLowerCase()) as { id: string } | undefined;
    if (!dest) throw new ErroNuvem(404, 'usuario_nao_encontrado', 'Usuário não encontrado');
    if (dest.id === usuarioId) throw new ErroNuvem(400, 'proprio_usuario', 'Não dá para compartilhar consigo mesmo');
    return transacao(this.db, () => {
      const ativo = this.q('SELECT id FROM compartilhamentos WHERE no_id = ? AND destinatario_id = ? AND revogado_em IS NULL').get(noId, dest.id) as
        | { id: string }
        | undefined;
      let id: string;
      if (ativo) {
        id = ativo.id;
        this.q('UPDATE compartilhamentos SET permissao = ? WHERE id = ?').run(permissao, id);
      } else {
        id = randomUUID();
        this.q('INSERT INTO compartilhamentos (id, dono_id, no_id, destinatario_id, permissao, criado_em) VALUES (?, ?, ?, ?, ?, ?)').run(
          id,
          usuarioId,
          noId,
          dest.id,
          permissao,
          agora(),
        );
      }
      this.auditar(usuarioId, 'compartilhado', `${n.nome} → ${loginDestino.trim().toLowerCase()} (${permissao})`);
      return { id };
    });
  }

  compartilhamentos(usuarioId: string, noId: string): Array<{ id: string; login: string; nome: string; permissao: string; criado_em: number }> {
    this.no(usuarioId, noId);
    return this.q(
      `SELECT c.id, u.login, u.nome, c.permissao, c.criado_em FROM compartilhamentos c JOIN usuarios u ON u.id = c.destinatario_id
       WHERE c.no_id = ? AND c.dono_id = ? AND c.revogado_em IS NULL ORDER BY u.login`,
    ).all(noId, usuarioId) as Array<{ id: string; login: string; nome: string; permissao: string; criado_em: number }>;
  }

  revogarCompartilhamento(usuarioId: string, id: string): void {
    const r = this.q('UPDATE compartilhamentos SET revogado_em = ? WHERE id = ? AND dono_id = ? AND revogado_em IS NULL').run(agora(), id, usuarioId);
    if (r.changes === 0) throw new ErroNuvem(404, 'nao_encontrado', 'Compartilhamento não encontrado');
    this.auditar(usuarioId, 'compartilhamento_revogado', id);
  }

  /** O que outros usuários compartilharam comigo (só itens fora da lixeira). */
  compartilhadosComigo(usuarioId: string): Array<No & { dono_login: string; dono_nome: string; permissao: string; compartilhamento_id: string }> {
    const campos = CAMPOS_NO.split(', ').map((c) => `n.${c}`).join(', ');
    return this.q(
      `SELECT ${campos}, u.login AS dono_login, u.nome AS dono_nome, c.permissao, c.id AS compartilhamento_id
       FROM compartilhamentos c JOIN nos n ON n.id = c.no_id JOIN usuarios u ON u.id = c.dono_id
       WHERE c.destinatario_id = ? AND c.revogado_em IS NULL AND n.excluido_em IS NULL AND n.dono_id = c.dono_id
       ORDER BY n.tipo DESC, n.chave_nome`,
    ).all(usuarioId) as unknown as Array<No & { dono_login: string; dono_nome: string; permissao: string; compartilhamento_id: string }>;
  }

  // ---------- manutenção ----------

  /** Expira envios, esvazia a lixeira antiga e apaga blocos sem referência. Nunca varre o disco. */
  async manutencao(): Promise<{ envios: number; lixeira: number; blocos: number }> {
    const t = agora();
    const envios = Number(this.q('DELETE FROM envios WHERE expira_em < ?').run(t).changes);
    const antigos = this.q('SELECT id, dono_id FROM nos WHERE excluido_raiz = 1 AND excluido_em < ?').all(t - LIXEIRA_DIAS * 86400_000) as Array<{
      id: string;
      dono_id: string;
    }>;
    for (const a of antigos) this.excluirDefinitivo(a.dono_id, [a.id]);
    const orfaos = this.q(
      `SELECT id FROM blocos WHERE refs <= 0 AND criado_em < ? AND id NOT IN (SELECT bloco_id FROM envio_blocos) LIMIT 5000`,
    ).all(t - 3600_000) as Array<{ id: string }>;
    // Banco e disco no mesmo tique do event loop: nenhum envio consegue reaproveitar o bloco no meio.
    let apagados = 0;
    for (const o of orfaos) {
      const r = this.q('DELETE FROM blocos WHERE id = ? AND refs <= 0 AND id NOT IN (SELECT bloco_id FROM envio_blocos)').run(o.id);
      if (r.changes === 1) {
        this.armazem.apagarAgora(o.id);
        apagados++;
      }
      if (apagados % 200 === 0) await new Promise((ok) => setImmediate(ok)); // não segurar o servidor
    }
    return { envios, lixeira: antigos.length, blocos: apagados };
  }
}
