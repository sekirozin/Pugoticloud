import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
(globalThis as { DOMParser?: unknown }).DOMParser ??= DOMParser;
const { importarDocx } = await import('../src/docx-importar.ts');
const { exportarDocx, dimensoesImagem } = await import('../src/docx-exportar.ts');

// PNG 2×3 vermelho
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEklEQVR4nGP4z8DAwMDAxMDAAAAoAAMB8ATIAgAAAABJRU5ErkJggg==';

const doc = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1, textAlign: 'center' }, content: [{ type: 'text', text: 'Relatório' }] },
    { type: 'paragraph', content: [
      { type: 'text', text: 'normal ' },
      { type: 'text', text: 'negrito', marks: [{ type: 'bold' }] },
      { type: 'text', text: ' vermelho 18', marks: [{ type: 'textStyle', attrs: { color: '#FF0000', fontSize: '18pt', fontFamily: 'Georgia' } }] },
      { type: 'text', text: ' marcado', marks: [{ type: 'highlight', attrs: { color: '#FFFF00' } }] },
      { type: 'text', text: ' link', marks: [{ type: 'link', attrs: { href: 'https://pugotilab.com/' } }] },
    ] },
    { type: 'bulletList', content: [
      { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item A' }] },
        { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'sub 1' }] }] }] }] },
      { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item B' }] }] },
    ] },
    { type: 'table', content: [
      { type: 'tableRow', content: [{ type: 'tableCell', attrs: { colspan: 2, rowspan: 1 }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'larga' }] }] }] },
      { type: 'tableRow', content: [
        { type: 'tableCell', attrs: { colspan: 1, rowspan: 2 }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'alta' }] }] },
        { type: 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'b' }] }] }] },
      { type: 'tableRow', content: [{ type: 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'c' }] }] }] },
    ] },
    { type: 'image', attrs: { src: PNG, width: 40 } },
    { type: 'quebraPagina' },
    { type: 'paragraph', attrs: { textAlign: 'right' }, content: [{ type: 'text', text: 'fim' }] },
  ],
};

test('dimensões de PNG pelo cabeçalho', () => {
  const b = Uint8Array.from(atob(PNG.split(',')[1]), (c) => c.charCodeAt(0));
  assert.deepEqual(dimensoesImagem(b), { largura: 2, altura: 3 });
});

test('ida e volta documento → .docx → documento', async () => {
  const bytes = await exportarDocx(doc, { fontePadrao: 'Arial', tamanhoPadrao: 11 });
  const zip = await JSZip.loadAsync(bytes);
  assert.ok(zip.file('word/document.xml'), 'é um .docx válido');
  const r = await importarDocx(bytes);
  assert.deepEqual(r.avisos, []);
  const c = r.doc.content!;
  const tipos = c.map((n) => n.type);
  assert.deepEqual(tipos, ['heading', 'paragraph', 'bulletList', 'table', 'paragraph', 'quebraPagina', 'paragraph']);
  assert.equal(c[0].attrs!.level, 1); assert.equal(c[0].attrs!.textAlign, 'center');
  const p = c[1].content!;
  const marca = (t: string) => p.find((x) => x.text?.includes(t))?.marks ?? [];
  assert.ok(marca('negrito').some((m) => m.type === 'bold'));
  const ts = marca('vermelho').find((m) => m.type === 'textStyle')!.attrs!;
  assert.equal(ts.color, '#FF0000'); assert.equal(ts.fontSize, '18pt'); assert.equal(ts.fontFamily, 'Georgia');
  assert.equal(marca('marcado').find((m) => m.type === 'highlight')?.attrs?.color, '#FFFF00');
  assert.equal(marca('link').find((m) => m.type === 'link')?.attrs?.href, 'https://pugotilab.com/');
  const lista = c[2];
  assert.equal(lista.content!.length, 2, 'dois itens no nível de cima');
  assert.equal(lista.content![0].content![1].type, 'orderedList', 'sublista numerada aninhada');
  const tab = c[3];
  assert.equal(tab.content![0].content![0].attrs!.colspan, 2);
  assert.equal(tab.content![1].content![0].attrs!.rowspan, 2);
  assert.equal(tab.content![2].content!.length, 1, 'célula mesclada não se repete');
  const img = c[4].content!.find((n) => n.type === 'image')!;
  assert.match(String(img.attrs!.src), /^data:image\/png;base64,/);
  assert.equal(img.attrs!.width, 40);
  assert.equal(c[6].attrs!.textAlign, 'right');
  assert.equal(r.fontePadrao, 'Arial'); assert.equal(r.tamanhoPadrao, 11);
});
