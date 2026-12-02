import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tipoDocumento, nomeColuna, normalizarBusca, LIMITE_OFFICE } from '../src/documentos.ts';
import { genero } from '../src/formato.ts';
import { tipoEscritorio, gravaNoMesmoArquivo, nomeConvertido } from '../src/escritorio.ts';

const arq = (nome: string, mime: string | null = null, tamanho = 1000) => ({ tipo: 'arquivo' as const, nome, mime, tamanho });

test('qual leitor/editor abre cada arquivo', () => {
  assert.equal(tipoDocumento(arq('a.pdf')), 'pdf');
  assert.equal(tipoDocumento(arq('x', 'application/pdf')), 'pdf');
  assert.equal(tipoDocumento(arq('a.docx')), null, 'docx vai para o editor');
  assert.equal(tipoDocumento(arq('enorme.pdf', null, LIMITE_OFFICE * 10)), 'pdf', 'PDF é lido por partes');
  assert.equal(tipoEscritorio(arq('Vendas.XLSX')), 'planilha');
  assert.equal(tipoEscritorio(arq('a.ods')), 'planilha');
  assert.equal(tipoEscritorio(arq('a.xls')), 'planilha');
  assert.equal(tipoEscritorio(arq('ata.docx')), 'documento');
  assert.equal(tipoEscritorio(arq('antigo.doc')), null, '.doc binário não tem editor');
  assert.equal(tipoEscritorio(arq('enorme.xlsx', null, LIMITE_OFFICE + 1)), null);
  assert.equal(tipoEscritorio({ tipo: 'pasta', nome: 'a.docx', mime: null, tamanho: 0 }), null);
  assert.equal(gravaNoMesmoArquivo('a.xlsx'), true);
  assert.equal(gravaNoMesmoArquivo('a.ods'), false);
  assert.equal(nomeConvertido('Contas 2026.ods', 'planilha'), 'Contas 2026.xlsx');
  assert.equal(nomeConvertido('ata.docm', 'documento'), 'ata.docx');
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
