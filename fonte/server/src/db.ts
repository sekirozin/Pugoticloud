// Metadados em SQLite (node:sqlite, sem dependência nativa). WAL para leitura concorrente;
// synchronous=FULL para que um envio confirmado ao cliente sobreviva a queda de energia.
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

const MIGRACOES: string[] = [
  `
  CREATE TABLE usuarios (
    id TEXT PRIMARY KEY,
    login TEXT NOT NULL UNIQUE,
    nome TEXT NOT NULL,
    dek BLOB NOT NULL,
    cota_bytes INTEGER,
    criado_em INTEGER NOT NULL
  );

  CREATE TABLE sessoes (
    hash TEXT PRIMARY KEY,
    usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    criada_em INTEGER NOT NULL,
    expira_em INTEGER NOT NULL,
    visto_em INTEGER NOT NULL,
    agente TEXT
  );

  -- Árvore de arquivos. Ids opacos; nunca há caminho real do disco.
  CREATE TABLE nos (
    id TEXT PRIMARY KEY,
    dono_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    pai_id TEXT REFERENCES nos(id),
    nome TEXT NOT NULL,
    chave_nome TEXT NOT NULL,          -- minúsculas + NFC: unicidade igual no Windows/macOS
    tipo TEXT NOT NULL CHECK (tipo IN ('pasta', 'arquivo')),
    tamanho INTEGER NOT NULL DEFAULT 0,
    mime TEXT,
    versao_id TEXT,
    criado_em INTEGER NOT NULL,
    modificado_em INTEGER NOT NULL,
    excluido_em INTEGER,               -- na lixeira desde
    excluido_raiz INTEGER NOT NULL DEFAULT 0  -- 1 = item que o usuário mandou para a lixeira
  );
  CREATE UNIQUE INDEX nos_nome_unico ON nos(pai_id, chave_nome) WHERE excluido_em IS NULL;
  CREATE INDEX nos_listagem ON nos(pai_id, excluido_em, tipo, chave_nome);
  CREATE INDEX nos_lixeira ON nos(dono_id, excluido_raiz, excluido_em);
  CREATE UNIQUE INDEX nos_raiz ON nos(dono_id) WHERE pai_id IS NULL;

  CREATE TABLE versoes (
    id TEXT PRIMARY KEY,
    no_id TEXT NOT NULL REFERENCES nos(id) ON DELETE CASCADE,
    tamanho INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    criada_em INTEGER NOT NULL,
    aparelho TEXT
  );
  CREATE INDEX versoes_no ON versoes(no_id, criada_em);

  CREATE TABLE blocos (
    id TEXT PRIMARY KEY,               -- HMAC(nomes, usuário ‖ sha256)
    dono_id TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    tamanho INTEGER NOT NULL,
    refs INTEGER NOT NULL DEFAULT 0,
    criado_em INTEGER NOT NULL
  );
  CREATE INDEX blocos_orfaos ON blocos(refs) WHERE refs = 0;

  CREATE TABLE versao_blocos (
    versao_id TEXT NOT NULL REFERENCES versoes(id) ON DELETE CASCADE,
    ordem INTEGER NOT NULL,
    bloco_id TEXT NOT NULL REFERENCES blocos(id),
    deslocamento INTEGER NOT NULL,
    PRIMARY KEY (versao_id, ordem)
  );

  CREATE TABLE envios (
    id TEXT PRIMARY KEY,
    dono_id TEXT NOT NULL,
    pai_id TEXT NOT NULL,
    nome TEXT NOT NULL,
    tamanho INTEGER NOT NULL,
    blocos TEXT NOT NULL,              -- JSON [{sha256, tamanho}]
    versao_base TEXT,                  -- detecção de conflito
    criado_em INTEGER NOT NULL,
    expira_em INTEGER NOT NULL
  );
  CREATE TABLE envio_blocos (
    envio_id TEXT NOT NULL REFERENCES envios(id) ON DELETE CASCADE,
    ordem INTEGER NOT NULL,
    bloco_id TEXT NOT NULL,
    PRIMARY KEY (envio_id, ordem)
  );

  -- Diário de mudanças para sincronização incremental (GET /api/changes?since=seq).
  CREATE TABLE mudancas (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    dono_id TEXT NOT NULL,
    no_id TEXT NOT NULL,
    op TEXT NOT NULL,
    em INTEGER NOT NULL
  );
  CREATE INDEX mudancas_dono ON mudancas(dono_id, seq);

  CREATE TABLE links (
    id TEXT PRIMARY KEY,
    dono_id TEXT NOT NULL,
    no_id TEXT NOT NULL REFERENCES nos(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    senha_hash TEXT,
    expira_em INTEGER,
    pode_enviar INTEGER NOT NULL DEFAULT 0,
    criado_em INTEGER NOT NULL,
    revogado_em INTEGER
  );

  CREATE TABLE auditoria (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    em INTEGER NOT NULL,
    usuario_id TEXT,
    acao TEXT NOT NULL,
    detalhe TEXT,
    ip TEXT
  );

  CREATE VIRTUAL TABLE nos_busca USING fts5(nome, content='nos', content_rowid='rowid', tokenize='trigram');
  CREATE TRIGGER nos_busca_ins AFTER INSERT ON nos BEGIN
    INSERT INTO nos_busca(rowid, nome) VALUES (new.rowid, new.nome);
  END;
  CREATE TRIGGER nos_busca_del AFTER DELETE ON nos BEGIN
    INSERT INTO nos_busca(nos_busca, rowid, nome) VALUES ('delete', old.rowid, old.nome);
  END;
  CREATE TRIGGER nos_busca_upd AFTER UPDATE OF nome ON nos BEGIN
    INSERT INTO nos_busca(nos_busca, rowid, nome) VALUES ('delete', old.rowid, old.nome);
    INSERT INTO nos_busca(rowid, nome) VALUES (new.rowid, new.nome);
  END;
  `,
  // 2: conclusão idempotente. A sessão concluída fica guardada até expirar, para que um cliente que
  // perdeu a resposta possa repetir o "concluir" e receber o mesmo arquivo em vez de 404.
  `
  ALTER TABLE envios ADD COLUMN concluido_no TEXT;
  ALTER TABLE envios ADD COLUMN concluido_conflito INTEGER;
  `,
  // 3: autorização do desktop e credenciais revogáveis por dispositivo.
  `
  CREATE TABLE dispositivos (
    id TEXT PRIMARY KEY,
    usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    nome TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    criado_em INTEGER NOT NULL,
    expira_em INTEGER NOT NULL,
    revogado_em INTEGER
  );
  CREATE TABLE autorizacoes_desktop (
    id TEXT PRIMARY KEY,
    segredo_hash TEXT NOT NULL UNIQUE,
    token_hash TEXT NOT NULL,
    nome TEXT NOT NULL,
    codigo TEXT NOT NULL,
    expira_em INTEGER NOT NULL,
    estado TEXT NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente', 'autorizado', 'negado')),
    dispositivo_id TEXT REFERENCES dispositivos(id) ON DELETE CASCADE
  );
  CREATE INDEX autorizacoes_desktop_expira ON autorizacoes_desktop(expira_em);
  `,
  // 4: perfil mínimo da conta para clientes autenticados por dispositivo.
  `
  ALTER TABLE usuarios ADD COLUMN avatar TEXT NOT NULL DEFAULT '';
  `,
  // 5: compartilhamento explícito entre usuários. Sem linha ativa aqui, ninguém enxerga nó alheio.
  `
  CREATE TABLE compartilhamentos (
    id TEXT PRIMARY KEY,
    dono_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    no_id TEXT NOT NULL REFERENCES nos(id) ON DELETE CASCADE,
    destinatario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    permissao TEXT NOT NULL CHECK (permissao IN ('leitura', 'escrita')),
    criado_em INTEGER NOT NULL,
    revogado_em INTEGER
  );
  CREATE INDEX compartilhamentos_dest ON compartilhamentos(destinatario_id) WHERE revogado_em IS NULL;
  CREATE INDEX compartilhamentos_no ON compartilhamentos(no_id);
  `,
  // 6: resultado imutável para retomada do cliente desktop.
  `ALTER TABLE envios ADD COLUMN resultado TEXT;`,
  // 7: inventário do desktop paginado por id sem ordenar todos os nós do usuário a cada página.
  `CREATE INDEX nos_inventario ON nos(dono_id, id) WHERE excluido_em IS NULL;`,
];

export function abrirDb(caminho: string): Db {
  const db = new DatabaseSync(caminho);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA cache_size = -32000; -- 32 MB: as páginas quentes (listagens, caminhos) não voltam ao disco
  `);
  const { user_version: atual } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let i = atual; i < MIGRACOES.length; i++) {
    transacao(db, () => {
      db.exec(MIGRACOES[i]);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    });
  }
  return db;
}

let profundidade = 0;

/** Transação aninhável (savepoints). */
export function transacao<T>(db: Db, fn: () => T): T {
  const nome = `sp${profundidade++}`;
  db.exec(`SAVEPOINT ${nome}`);
  try {
    const r = fn();
    db.exec(`RELEASE ${nome}`);
    return r;
  } catch (e) {
    db.exec(`ROLLBACK TO ${nome}`);
    db.exec(`RELEASE ${nome}`);
    throw e;
  } finally {
    profundidade--;
  }
}

export function agora(): number {
  return Date.now();
}
