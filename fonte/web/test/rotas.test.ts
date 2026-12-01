import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lerRota, urlRota, type Rota } from '../src/rotas.ts';

test('lerRota', () => {
  assert.deepEqual(lerRota('/'), { tela: 'pasta', id: null });
  assert.deepEqual(lerRota('/pasta/abc'), { tela: 'pasta', id: 'abc' });
  assert.deepEqual(lerRota('/lixeira/'), { tela: 'lixeira' });
  assert.deepEqual(lerRota('/busca', '?q=f%C3%A9rias'), { tela: 'busca', q: 'férias' });
  assert.deepEqual(lerRota('/l/tok_-1'), { tela: 'publico', token: 'tok_-1', pasta: null });
  assert.deepEqual(lerRota('/l/tok/p2'), { tela: 'publico', token: 'tok', pasta: 'p2' });
  assert.deepEqual(lerRota('/qualquer'), { tela: 'pasta', id: null });
  assert.deepEqual(lerRota('/pasta/%E0'), { tela: 'pasta', id: '%E0' });
});

test('ida e volta', () => {
  const rotas: Rota[] = [
    { tela: 'pasta', id: null }, { tela: 'pasta', id: 'a b' }, { tela: 'compartilhados' }, { tela: 'lixeira' },
    { tela: 'busca', q: 'x&y' }, { tela: 'dispositivos' }, { tela: 'publico', token: 't', pasta: 'p' },
  ];
  for (const r of rotas) {
    const u = new URL(urlRota(r), 'http://x');
    assert.deepEqual(lerRota(u.pathname, u.search), r);
  }
});
