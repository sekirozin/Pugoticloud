import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tipoDocumento, nomeColuna, normalizarBusca, LIMITE_OFFICE } from '../src/documentos.ts';
import { genero } from '../src/formato.ts';

const arq = (nome: string, mime: string | null = null, tamanho = 1000) => ({ tipo: 'arquivo' as const, nome, mime, tamanho });

test('qual leitor abre cada arquivo', () => {
  assert.equal(tipoDocumento(arq('a.pdf')), 'pdf');
  assert.equal(tipoDocumento(arq('x', 'application/pdf')), 'pdf');
  assert.equal(tipoDocumento(arq('Vendas.XLSX')), 'planilha');
  assert.equal(tipoDocumento(arq('a.ods')), 'planilha');
  assert.equal(tipoDocumento(arq('a.xls')), 'planilha');
  assert.equal(tipoDocumento(arq('ata.docx')), 'word');
  assert.equal(tipoDocumento(arq('antigo.doc')), null, '.doc binário não tem leitor');
  assert.equal(tipoDocumento(arq('foto.png', 'image/png')), null);
  assert.equal(tipoDocumento(arq('enorme.xlsx', null, LIMITE_OFFICE + 1)), null);
  assert.equal(tipoDocumento(arq('enorme.pdf', null, LIMITE_OFFICE * 10)), 'pdf', 'PDF é lido por partes');
  assert.equal(tipoDocumento({ tipo: 'pasta', nome: 'a.pdf', mime: null, tamanho: 0 }), null);
});

test('ícone por tipo', () => {
  assert.equal(genero(arq('a.xlsx')), 'planilha');
  assert.equal(genero(arq('a.docx')), 'documento');
  assert.equal(genero(arq('a.pdf')), 'pdf');
});

test('colunas como no Excel e busca sem acento', () => {
  assert.deepEqual([0, 1, 25, 26, 27, 701, 702].map(nomeColuna), ['A', 'B', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
  assert.equal(normalizarBusca('Relatório AÇÃO'), 'relatorio acao');
});
