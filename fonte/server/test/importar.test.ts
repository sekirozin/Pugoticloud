// Importação de pasta do disco: estrutura, conteúdo, nomes inválidos e reexecução sem duplicar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Armazem } from '../src/blocos.ts';
import { abrirDb } from '../src/db.ts';
import { carregarChaves, novaChaveMestraHex } from '../src/crypto.ts';
import { Nuvem, BLOCO_PADRAO } from '../src/nuvem.ts';
import { importarPasta, nomeSeguro } from '../src/importar.ts';

test('importa árvore, sanitiza nomes e pode rodar de novo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pugoticloud-import-'));
  const origem = join(dir, 'origem');
  mkdirSync(join(origem, 'Fotos', 'Viagem'), { recursive: true });
  const grande = randomBytes(BLOCO_PADRAO + 1234);
  writeFileSync(join(origem, 'Fotos', 'Viagem', 'grande.bin'), grande);
  writeFileSync(join(origem, 'vazio.txt'), '');
  writeFileSync(join(origem, 'a:b.txt'), 'oi');
  const db = abrirDb(join(dir, 'db.sqlite'));
  const nuvem = new Nuvem(db, new Armazem(join(dir, 'blocos')), carregarChaves({ hex: novaChaveMestraHex() }));
  const u = nuvem.garantirUsuario('sekiro', 'Sekiro');
  const outro = nuvem.garantirUsuario('outro', 'Outro');
  const raiz = nuvem.raiz(u.id).id;
  try {
    const r1 = await importarPasta(nuvem, u.id, origem, raiz);
    assert.deepEqual([r1.pastas, r1.arquivos, r1.pulados, r1.erros.length], [2, 3, 0, 0]);
    const nomes = nuvem.listar(u.id, raiz, {}).itens.map((n) => n.nome).sort();
    assert.deepEqual(nomes, ['a_b.txt', 'Fotos', 'vazio.txt'].sort());
    const fotos = nuvem.listar(u.id, raiz, {}).itens.find((n) => n.nome === 'Fotos')!;
    const viagem = nuvem.listar(u.id, fotos.id, {}).itens[0];
    const arq = nuvem.listar(u.id, viagem.id, {}).itens[0];
    assert.equal(arq.tamanho, grande.length);
    assert.equal(nuvem.listar(outro.id, nuvem.raiz(outro.id).id, {}).itens.length, 0);
    const r2 = await importarPasta(nuvem, u.id, origem, raiz);
    assert.deepEqual([r2.pastas, r2.arquivos, r2.pulados, r2.erros.length], [0, 0, 3, 0]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('nomeSeguro', () => {
  assert.equal(nomeSeguro('x?y.'), 'x_y_');
  assert.equal(nomeSeguro('  '), 'sem nome');
});
