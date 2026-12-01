import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytes, tempo, plural, genero, nomeInvalido, data } from '../src/formato.ts';

test('bytes', () => {
  assert.equal(bytes(0), '0 B');
  assert.equal(bytes(512), '512 B');
  assert.equal(bytes(1536), '1,5 KB');
  assert.equal(bytes(1024 * 1024), '1 MB');
  assert.equal(bytes(150 * 1024 * 1024), '150 MB');
  assert.equal(bytes(-3), '0 B');
});

test('tempo', () => {
  assert.equal(tempo(0.2), '1 s');
  assert.equal(tempo(59), '59 s');
  assert.equal(tempo(60), '1 min');
  assert.equal(tempo(3599), '60 min'.replace('60 min', '1h00'));
  assert.equal(tempo(3 * 3600 + 5 * 60), '3h05');
});

test('plural e genero', () => {
  assert.equal(plural(1, 'arquivo'), '1 arquivo');
  assert.equal(plural(3, 'arquivo'), '3 arquivos');
  assert.equal(genero({ tipo: 'pasta', nome: 'x', mime: null }), 'pasta');
  assert.equal(genero({ tipo: 'arquivo', nome: 'a.JPG', mime: null }), 'imagem');
  assert.equal(genero({ tipo: 'arquivo', nome: 'a', mime: 'application/pdf' }), 'pdf');
  assert.equal(genero({ tipo: 'arquivo', nome: 'a.bin', mime: null }), 'arquivo');
});

test('nomeInvalido', () => {
  assert.equal(nomeInvalido('ok.txt'), null);
  assert.ok(nomeInvalido('  '));
  assert.ok(nomeInvalido('..'));
  assert.ok(nomeInvalido('a/b'));
});

test('data de hoje mostra hora', () => {
  const agora = new Date(2026, 11, 1, 15, 0).getTime();
  assert.equal(data(new Date(2026, 11, 1, 9, 7).getTime(), agora), '09:07');
  assert.equal(data(new Date(2024, 0, 2).getTime(), agora), '02/01/2024');
});
