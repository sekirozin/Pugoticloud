import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, alternarCaixaMarkdown, progressoCaixas } from '../src/markdown.ts';
import { editavel, linguagemDoNome, blocosDe } from '../src/texto.ts';

test('markdown escapa HTML e só gera tags fixas', () => {
  const h = renderMarkdown('<script>alert(1)</script> **forte** [x](javascript:alert(1)) [ok](https://a.b)');
  assert.ok(!h.includes('<script>'));
  assert.ok(h.includes('&lt;script&gt;'));
  assert.ok(h.includes('<strong>forte</strong>'));
  assert.ok(!h.includes('href="javascript'), 'link javascript: não vira link');
  assert.ok(h.includes('href="https://a.b"'));
});

test('cores viram classe, sem style inline (CSP)', () => {
  const h = renderMarkdown('{vermelho|alerta}');
  assert.ok(h.includes('class="md-cor md-cor-vermelho"'));
  assert.ok(!h.includes('style='));
});

test('caixas: render interativo, alternar e progresso', () => {
  const md = '# Lista\r\n- [ ] um\r\n- [x] dois\r\n```\n- [ ] código\n```';
  const h = renderMarkdown(md, { interativo: true });
  assert.equal((h.match(/type="checkbox"/g) || []).length, 2);
  assert.ok(h.includes('data-md-linha="1"'));
  assert.ok(!renderMarkdown(md).includes('data-md-linha="1" checked') && renderMarkdown(md).includes('disabled'));
  const novo = alternarCaixaMarkdown(md, 1, true)!;
  assert.equal(novo, md.replace('- [ ] um', '- [x] um'), 'preserva \\r\\n');
  assert.equal(alternarCaixaMarkdown(md, 5, true), null, 'caixa dentro de código não muda');
  assert.deepEqual(progressoCaixas(md), { feitas: 1, total: 2 });
});

test('blocos de código têm botão copiar e linguagem', () => {
  const h = renderMarkdown('```py\nprint(1)\n```');
  assert.ok(h.includes('data-linguagem="py"'));
  assert.ok(h.includes('data-md-copiar'));
});

test('texto: linguagem pelo nome e o que é editável', () => {
  assert.equal(linguagemDoNome('notas.md'), 'markdown');
  assert.equal(linguagemDoNome('a.txt'), 'texto');
  assert.equal(linguagemDoNome('script.PY'), 'python');
  assert.equal(linguagemDoNome('Dockerfile'), 'dockerfile');
  assert.equal(linguagemDoNome('sem-extensao'), 'texto');
  const arq = (nome: string, mime: string | null = null, tamanho = 10) => ({ tipo: 'arquivo' as const, nome, mime, tamanho });
  assert.ok(editavel(arq('a.txt')));
  assert.ok(editavel(arq('x.bin', 'text/plain')));
  assert.ok(!editavel(arq('foto.png', 'image/png')));
  assert.ok(!editavel(arq('grande.log', null, 6 * 1024 * 1024)));
  assert.ok(!editavel({ tipo: 'pasta', nome: 'a.txt', mime: null, tamanho: 0 }));
});

test('blocosDe: 4 MiB com SHA-256; vazio não tem blocos', async () => {
  assert.deepEqual(await blocosDe(new Uint8Array()), []);
  const b = await blocosDe(new TextEncoder().encode('abc'));
  assert.equal(b.length, 1);
  assert.equal(b[0].sha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const grande = await blocosDe(new Uint8Array(4 * 1024 * 1024 + 5));
  assert.deepEqual(grande.map((x) => x.tamanho), [4 * 1024 * 1024, 5]);
});
