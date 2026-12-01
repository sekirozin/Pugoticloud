import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resumir, Medidor, titulo, precisaLoteNovo, type ItemEnvio } from '../src/envios-logica.ts';

const it = (o: Partial<ItemEnvio>): ItemEnvio =>
  ({ fase: 'enviando', lote: 1, tamanho: 100, preparado: 0, enviado: 0, reaproveitado: 0, ...o });

test('resumo pondera preparo e envio e ignora cancelados', () => {
  const r = resumir([
    it({ fase: 'concluido', enviado: 100, preparado: 100 }),
    it({ preparado: 100, enviado: 50 }),
    it({ fase: 'erro' }),
    it({ fase: 'cancelado' }),
    it({ lote: 0, fase: 'concluido' }),
  ], 1);
  assert.equal(r.total, 200);
  assert.equal(r.enviadoLote, 150);
  assert.equal(r.ponderado, 100 + 15 + 42.5);
  assert.equal(r.restantes, 1);
  assert.equal(r.erros, 1);
  assert.equal(resumir([], 1).progresso, 1);
});

test('medidor usa EMA e calcula ETA', () => {
  const m = new Medidor();
  const a = resumir([it({ tamanho: 1000 })], 1);
  m.amostrar(a, 0, true);
  const b = resumir([it({ tamanho: 1000, preparado: 100, enviado: 100 })], 1);
  m.amostrar(b, 1000, true);
  assert.equal(m.vv, 100);
  assert.equal(m.vw, 100);
  assert.equal(m.eta(b), 9);
  const c = resumir([it({ tamanho: 1000, preparado: 300, enviado: 300 })], 1);
  m.amostrar(c, 2000, true);
  assert.ok(Math.abs(m.vv - (0.3 * 200 + 0.7 * 100)) < 1e-9);
  m.amostrar(c, 3000, false);
  assert.equal(m.vv, 0);
  assert.equal(m.eta(c), null);
});

test('reaproveitado não conta como velocidade', () => {
  const m = new Medidor();
  m.amostrar(resumir([it({})], 1), 0, true);
  m.amostrar(resumir([it({ preparado: 100, enviado: 100, reaproveitado: 100 })], 1), 1000, true);
  assert.equal(m.vv, 0);
});

test('titulo', () => {
  const m = new Medidor();
  assert.equal(titulo(resumir([], 1), m), 'Envios concluídos');
  const r = resumir([it({ tamanho: 2048, enviado: 1024, preparado: 2048 })], 1);
  assert.equal(titulo(r, m), '57% · 1 KB de 2 KB · 1 arquivo restante');
  assert.equal(titulo(resumir([it({ fase: 'erro' })], 1), m, 3), '1 com erro · Lendo pasta… 3 arquivos');
});

test('lote novo só sem pendentes', () => {
  assert.equal(precisaLoteNovo([it({ fase: 'concluido' }), it({ fase: 'erro' })]), true);
  assert.equal(precisaLoteNovo([it({ fase: 'na_fila' })]), false);
});
