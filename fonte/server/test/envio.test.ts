// Testes de durabilidade: escrita atômica dos blocos, conclusão idempotente e dedup com arquivo sumido.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { Armazem } from '../src/blocos.ts';
import { abrirDb } from '../src/db.ts';
import { carregarChaves, idDoBloco, novaChaveMestraHex } from '../src/crypto.ts';
import { Nuvem, ErroNuvem } from '../src/nuvem.ts';

function ambiente() {
  const dir = mkdtempSync(join(tmpdir(), 'pugoticloud-teste-'));
  const hex = novaChaveMestraHex();
  const chaves = carregarChaves({ hex });
  const db = abrirDb(join(dir, 'banco.sqlite'));
  const armazem = new Armazem(join(dir, 'blocos'));
  const nuvem = new Nuvem(db, armazem, chaves);
  const u = nuvem.garantirUsuario('teste', 'Teste');
  const raiz = nuvem.raiz(u.id);
  return {
    dir,
    nuvem,
    armazem,
    uid: u.id,
    raizId: raiz.id,
    idBloco: (sha: string) => idDoBloco(carregarChaves({ hex }), u.id, sha),
    fim: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function arquivosEm(pasta: string): string[] {
  return readdirSync(pasta, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => d.name);
}

test('gravar não deixa .tmp e existe() reflete o disco', async () => {
  const a = ambiente();
  try {
    const id = 'ab'.repeat(32);
    assert.equal(await a.armazem.existe(id), false);
    await a.armazem.gravar(id, Buffer.from('conteudo'));
    assert.equal(await a.armazem.existe(id), true);
    await a.armazem.gravar(id, Buffer.from('de novo'));
    const nomes = arquivosEm(a.armazem.raiz);
    assert.deepEqual(nomes, [id]);
    a.armazem.apagarAgora(id);
    assert.equal(await a.armazem.existe(id), false);
  } finally {
    a.fim();
  }
});

async function enviarArquivo(a: ReturnType<typeof ambiente>, nome: string, dado: Buffer) {
  const blocos = [{ sha256: sha(dado), tamanho: dado.length }];
  const { envioId, faltam } = await a.nuvem.iniciarEnvio(a.uid, { paiId: a.raizId, nome, tamanho: dado.length, blocos });
  for (const ordem of faltam) await a.nuvem.enviarBloco(a.uid, envioId, ordem, dado);
  return { envioId, faltam };
}

test('repetir concluir devolve o mesmo nó e bloco tardio é recusado', async () => {
  const a = ambiente();
  try {
    const dado = randomBytes(1000);
    const { envioId } = await enviarArquivo(a, 'a.bin', dado);
    const r1 = a.nuvem.concluirEnvio(a.uid, envioId);
    const r2 = a.nuvem.concluirEnvio(a.uid, envioId);
    assert.equal(r2.no.id, r1.no.id);
    assert.equal(r2.conflito, r1.conflito);
    await assert.rejects(
      () => a.nuvem.enviarBloco(a.uid, envioId, 0, dado),
      (e: unknown) => e instanceof ErroNuvem && e.status === 409 && e.codigo === 'envio_concluido',
    );
  } finally {
    a.fim();
  }
});

test('dedup pede o bloco de novo quando o arquivo físico sumiu', async () => {
  const a = ambiente();
  try {
    const dado = randomBytes(2000);
    const p = await enviarArquivo(a, 'um.bin', dado);
    assert.deepEqual(p.faltam, [0]);
    a.nuvem.concluirEnvio(a.uid, p.envioId);

    // Com o arquivo no disco, o segundo envio do mesmo conteúdo é deduplicado.
    const s = await a.nuvem.iniciarEnvio(a.uid, {
      paiId: a.raizId,
      nome: 'dois.bin',
      tamanho: dado.length,
      blocos: [{ sha256: sha(dado), tamanho: dado.length }],
    });
    assert.deepEqual(s.faltam, []);

    // Some o arquivo físico (disco trocado, restauração parcial): o servidor tem que pedir de novo.
    const id = a.idBloco(sha(dado));
    a.armazem.apagarAgora(id);
    const t = await enviarArquivo(a, 'tres.bin', dado);
    assert.deepEqual(t.faltam, [0]);
    assert.equal(await a.armazem.existe(id), true);
    a.nuvem.concluirEnvio(a.uid, t.envioId);
  } finally {
    a.fim();
  }
});

test('copiar duplica a árvore reaproveitando blocos e não entra em si mesma', async () => {
  const a = ambiente();
  try {
    const dado = randomBytes(1000);
    const pasta = a.nuvem.criarPasta(a.uid, a.raizId, 'Fotos');
    const sub = a.nuvem.criarPasta(a.uid, pasta.id, 'Sub');
    const { envioId } = await enviarArquivo(a, 'foto.bin', dado);
    const arq = a.nuvem.concluirEnvio(a.uid, envioId).no;
    a.nuvem.mover(a.uid, [arq.id], sub.id);
    const blocosAntes = arquivosEm(a.armazem.raiz).length;

    const [copia] = a.nuvem.copiar(a.uid, [pasta.id], a.raizId);
    assert.equal(copia.nome, 'Fotos (2)');
    const subCopia = a.nuvem.listar(a.uid, copia.id).itens;
    assert.deepEqual(subCopia.map((n) => n.nome), ['Sub']);
    const arqCopia = a.nuvem.listar(a.uid, subCopia[0].id).itens[0];
    assert.equal(arqCopia.nome, 'foto.bin');
    assert.notEqual(arqCopia.id, arq.id);
    const partes: Buffer[] = [];
    for await (const p of a.nuvem.ler(a.uid, arqCopia.id, 0, dado.length - 1)) partes.push(p);
    assert.deepEqual(Buffer.concat(partes), dado);
    assert.equal(arquivosEm(a.armazem.raiz).length, blocosAntes, 'nenhum bloco novo no disco');

    // Apagar a original de vez não pode levar os blocos da cópia.
    a.nuvem.excluir(a.uid, [pasta.id]);
    a.nuvem.excluirDefinitivo(a.uid, [pasta.id]);
    const ref = a.nuvem.listar(a.uid, subCopia[0].id).itens[0];
    const partes2: Buffer[] = [];
    for await (const p of a.nuvem.ler(a.uid, ref.id, 0, dado.length - 1)) partes2.push(p);
    assert.deepEqual(Buffer.concat(partes2), dado);

    assert.throws(() => a.nuvem.copiar(a.uid, [copia.id], subCopia[0].id), (e: unknown) => e instanceof ErroNuvem && e.codigo === 'ciclo');
  } finally {
    a.fim();
  }
});

test('inventário do desktop traz o sha256 da versão (hash dos hashes dos blocos)', async () => {
  const a = ambiente();
  try {
    const dado = randomBytes(5000);
    const { envioId } = await enviarArquivo(a, 'x.bin', dado);
    const no = a.nuvem.concluirEnvio(a.uid, envioId).no;
    const pasta = a.nuvem.criarPasta(a.uid, a.raizId, 'P');
    const inv = a.nuvem.inventarioDesktop(a.uid) as { itens: Array<{ id: string; conteudo_sha256: string | null }> };
    const arq = inv.itens.find((i) => i.id === no.id)!;
    assert.equal(arq.conteudo_sha256, createHash('sha256').update(sha(dado)).digest('hex'));
    assert.equal(inv.itens.find((i) => i.id === pasta.id)!.conteudo_sha256, null);
    // O feed de mudanças traz o mesmo sha256.
    const feed = a.nuvem.mudancas(a.uid, 0).mudancas.find((m) => m.no_id === no.id)!;
    assert.equal(feed.no!.conteudo_sha256, arq.conteudo_sha256);
    // A paginação do inventário usa o índice (sem ordenar todos os nós a cada página).
    const plano = (a.nuvem as unknown as { db: { prepare(s: string): { all(...p: unknown[]): Array<{ detail: string }> } } }).db
      .prepare(`EXPLAIN QUERY PLAN SELECT n.id FROM nos n LEFT JOIN versoes v ON v.id = n.versao_id
        WHERE n.dono_id = ? AND n.excluido_em IS NULL AND n.id > ? ORDER BY n.id LIMIT 500`).all(a.uid, '').map((r) => r.detail).join(' | ');
    assert.match(plano, /nos_inventario/);
    assert.doesNotMatch(plano, /TEMP B-TREE/);
  } finally {
    a.fim();
  }
});
