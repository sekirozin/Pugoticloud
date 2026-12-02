import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { xlsxParaUniver, univerParaXlsx, deslocarFormula, indiceColuna, letrasColuna } from '../src/planilha-xlsx.ts';

test('deslocar fórmula respeita $ e textos', () => {
  assert.equal(deslocarFormula('A1+B$2+$C3+"A1"', 1, 2), 'C2+D$2+$C4+"A1"');
  assert.equal(deslocarFormula('SUM(A1:A3)*Plan2!B1', 2, 0), 'SUM(A3:A5)*Plan2!B3');
  assert.equal(indiceColuna('AB'), 27);
  assert.equal(letrasColuna(27), 'AB');
});

test('ida e volta .xlsx → Univer → .xlsx preserva o essencial', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Vendas', { views: [{ state: 'frozen', xSplit: 1, ySplit: 1 }] });
  ws.getColumn(2).width = 30;
  ws.getRow(1).height = 24;
  ws.getCell('A1').value = 'Título';
  ws.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FFFF0000' }, name: 'Arial' };
  ws.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
  ws.getCell('A1').alignment = { horizontal: 'center', wrapText: true };
  ws.getCell('A1').border = { bottom: { style: 'thick', color: { argb: 'FF0000FF' } } };
  ws.mergeCells('A1:C1');
  ws.getCell('A2').value = 2; ws.getCell('A3').value = 3;
  ws.getCell('B2').value = { formula: 'A2*10', result: 20 };
  ws.getCell('B3').value = { sharedFormula: 'B2', result: 30 } as ExcelJS.CellSharedFormulaValue;
  ws.getCell('C2').value = 1234.5; ws.getCell('C2').numFmt = '#,##0.00';
  ws.getCell('D2').value = new Date(Date.UTC(2026, 11, 2));
  ws.getCell('E2').value = true;
  wb.addWorksheet('Oculta', { state: 'hidden' }).getCell('A1').value = 'x';
  const original = await wb.xlsx.writeBuffer();

  const { livro, avisos } = await xlsxParaUniver(original as ArrayBuffer, 'teste.xlsx');
  assert.deepEqual(avisos, []);
  const aba = livro.sheets[livro.sheetOrder[0]];
  assert.equal(aba.name, 'Vendas');
  assert.equal(aba.cellData![1][1].f, '=A2*10');
  assert.equal(aba.cellData![2][1].f, '=A3*10', 'fórmula compartilhada traduzida');
  assert.deepEqual(aba.freeze, { xSplit: 1, ySplit: 1, startRow: 1, startColumn: 1 });
  assert.equal(aba.mergeData!.length, 1);
  assert.equal(livro.sheets[livro.sheetOrder[1]].hidden, 1);

  const volta = new ExcelJS.Workbook();
  await volta.xlsx.load(await univerParaXlsx(livro));
  const v = volta.getWorksheet('Vendas')!;
  const a1 = v.getCell('A1');
  assert.equal(a1.value, 'Título');
  assert.equal(a1.font.bold, true); assert.equal(a1.font.size, 14); assert.equal(a1.font.name, 'Arial');
  assert.equal(a1.font.color?.argb, 'FFFF0000');
  assert.equal((a1.fill as ExcelJS.FillPattern).fgColor?.argb, 'FFFFFF00');
  assert.equal(a1.alignment.horizontal, 'center'); assert.equal(a1.alignment.wrapText, true);
  assert.equal(a1.border.bottom?.style, 'thick');
  assert.deepEqual((v as unknown as { model: { merges: string[] } }).model.merges, ['A1:C1']);
  assert.equal((v.getCell('B3').value as ExcelJS.CellFormulaValue).formula, 'A3*10');
  assert.equal(v.getCell('C2').numFmt, '#,##0.00');
  assert.equal(v.getCell('D2').value instanceof Date || typeof v.getCell('D2').value === 'number', true);
  assert.equal(v.getCell('E2').value, true);
  assert.ok(Math.abs((v.getColumn(2).width ?? 0) - 30) < 0.5, 'largura ' + v.getColumn(2).width);
  assert.ok(Math.abs((v.getRow(1).height ?? 0) - 24) < 0.5, 'altura ' + v.getRow(1).height);
  assert.equal((v.views[0] as ExcelJS.WorksheetViewFrozen).ySplit, 1);
  assert.equal(volta.getWorksheet('Oculta')!.state, 'hidden');
});
