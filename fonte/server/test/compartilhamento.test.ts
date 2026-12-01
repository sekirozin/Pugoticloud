// Isolamento entre usuários e compartilhamento explícito de pastas/arquivos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Armazem } from '../src/blocos.ts';
import { abrirDb } from '../src/db.ts';
import { carregarChaves, novaChaveMestraHex } from '../src/crypto.ts';
import { Nuvem, ErroNuvem } from '../src/nuvem.ts';

function ambiente() {
  const dir = mkdtempSync(join(tmpdir(), 'pugoticloud-comp-'));
  const db = abrirDb(join(dir, 'banco.sqlite'));
  const nuvem = new Nuvem(db, new Armazem(join(dir, 'blocos')), carregarChaves({ hex: novaChaveMestraHex() }));
  const a = nuvem.garantirUsuario('ana', 'Ana');
  const b = nuvem.garantirUsuario('beto', 'Beto');
  const raizA = nuvem.raiz(a.id).id;
  nuvem.raiz(b.id);
  return { nuvem, a: a.id, b: b.id, raizA, fim: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const status = (n: number) => (e: unknown) => e instanceof ErroNuvem && e.status === n;

async function enviar(nuvem: Nuvem, dono: string, paiId: string, nome: string, dado: Buffer, quem = dono) {
  const sha = createHash('sha256').update(dado).digest('hex');
  const { envioId } = await nuvem.iniciarEnvio(dono, { paiId, nome, tamanho: dado.length, blocos: [{ sha256: sha, tamanho: dado.length }] });
  const d = nuvem.donoDoEnvio(quem, envioId);
  await nuvem.enviarBloco(d, envioId, 0, dado);
  return (await nuvem.concluirEnvio(d, envioId)).no;
}

test('sem compartilhamento, outro usuário recebe 404', () => {
  const t = ambiente();
  try {
    const p = t.nuvem.criarPasta(t.a, t.raizA, 'Privado');
    assert.throws(() => t.nuvem.acesso(t.b, p.id), status(404));
    assert.throws(() => t.nuvem.acesso(t.b, t.raizA), status(404));
    assert.throws(() => t.nuvem.compartilhar(t.b, p.id, 'beto', 'leitura'), status(404));
  } finally { t.fim(); }
});

test('compartilhar pasta libera descendentes, não irmãos; leitura bloqueia escrita; revogar volta a 404', () => {
  const t = ambiente();
  try {
    const comp = t.nuvem.criarPasta(t.a, t.raizA, 'Fotos');
    const filho = t.nuvem.criarPasta(t.a, comp.id, 'Viagem');
    const irmao = t.nuvem.criarPasta(t.a, t.raizA, 'Segredos');
    const { id } = t.nuvem.compartilhar(t.a, comp.id, 'beto', 'leitura');

    const ac = t.nuvem.acesso(t.b, filho.id);
    assert.equal(ac.donoId, t.a);
    assert.equal(ac.permissao, 'leitura');
    assert.equal(ac.raizCompartilhada, comp.id);
    assert.throws(() => t.nuvem.acesso(t.b, irmao.id), status(404));
    assert.throws(() => t.nuvem.acessoEscrita(t.b, filho.id), status(403));
    assert.deepEqual(t.nuvem.compartilhadosComigo(t.b).map((n) => n.id), [comp.id]);
    assert.equal(t.nuvem.compartilhadosComigo(t.a).length, 0);

    assert.throws(() => t.nuvem.revogarCompartilhamento(t.b, id), status(404));
    t.nuvem.revogarCompartilhamento(t.a, id);
    assert.throws(() => t.nuvem.acesso(t.b, filho.id), status(404));
  } finally { t.fim(); }
});

test('com escrita, convidado envia arquivo para a pasta do dono', async () => {
  const t = ambiente();
  try {
    const comp = t.nuvem.criarPasta(t.a, t.raizA, 'Trabalho');
    t.nuvem.compartilhar(t.a, comp.id, 'beto', 'escrita');
    const dono = t.nuvem.acessoEscrita(t.b, comp.id).donoId;
    const no = await enviar(t.nuvem, dono, comp.id, 'nota.txt', Buffer.from('oi'), t.b);
    assert.equal(t.nuvem.no(t.a, no.id).nome, 'nota.txt');
    assert.throws(() => t.nuvem.no(t.b, no.id), status(404));

    // Envio alheio, fora de pasta compartilhada com escrita, não é visível.
    const priv = t.nuvem.criarPasta(t.a, t.raizA, 'Priv');
    const { envioId } = await t.nuvem.iniciarEnvio(t.a, { paiId: priv.id, nome: 'x', tamanho: 1, blocos: [{ sha256: createHash('sha256').update('x').digest('hex'), tamanho: 1 }] });
    assert.throws(() => t.nuvem.donoDoEnvio(t.b, envioId), status(404));
  } finally { t.fim(); }
});

test('não compartilha raiz nem consigo mesmo', () => {
  const t = ambiente();
  try {
    assert.throws(() => t.nuvem.compartilhar(t.a, t.raizA, 'beto', 'leitura'), ErroNuvem);
    const p = t.nuvem.criarPasta(t.a, t.raizA, 'P');
    assert.throws(() => t.nuvem.compartilhar(t.a, p.id, 'ana', 'leitura'), ErroNuvem);
  } finally { t.fim(); }
});
