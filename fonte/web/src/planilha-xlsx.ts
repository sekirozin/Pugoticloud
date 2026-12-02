// Conversão entre .xlsx (ExcelJS) e o modelo do Univer (IWorkbookData), para o editor de planilhas.
// Preserva: valores, fórmulas (inclusive compartilhadas), estilos de célula (fonte, cores, preenchimento,
// bordas, alinhamento, quebra), formato de número, mesclagens, larguras/alturas, painéis congelados e
// abas ocultas. O que o editor não mantém (gráficos, imagens, tabelas dinâmicas, formatação condicional,
// validação, comentários, macros) é detectado e vira aviso antes de salvar.
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

// Tipos mínimos do modelo do Univer (evita importar o pacote inteiro só pelos tipos).
export interface Cor { rgb?: string | null }
export interface Borda { s: number; cl?: Cor }
export interface Estilo {
  ff?: string | null; fs?: number; it?: 0 | 1; bl?: 0 | 1;
  ul?: { s: 0 | 1 }; st?: { s: 0 | 1 };
  cl?: Cor | null; bg?: Cor | null;
  bd?: { t?: Borda; b?: Borda; l?: Borda; r?: Borda } | null;
  ht?: number | null; vt?: number | null; tb?: number | null;
  n?: { pattern: string } | null;
}
export interface Celula { v?: string | number | boolean | null; f?: string | null; si?: string | null; t?: number | null; s?: string | Estilo | null }
export interface Aba {
  id: string; name: string; hidden?: 0 | 1; rowCount: number; columnCount: number;
  freeze?: { xSplit: number; ySplit: number; startRow: number; startColumn: number };
  mergeData?: Array<{ startRow: number; endRow: number; startColumn: number; endColumn: number }>;
  cellData: Record<number, Record<number, Celula>>;
  rowData?: Record<number, { h?: number; hd?: 0 | 1 }>;
  columnData?: Record<number, { w?: number; hd?: 0 | 1 }>;
}
export interface Livro { id: string; name: string; appVersion: string; locale: string; styles: Record<string, Estilo>; sheetOrder: string[]; sheets: Record<string, Partial<Aba>> }

const HA = { left: 1, center: 2, right: 3, justify: 4, distributed: 6 } as const;
const VA = { top: 1, middle: 2, bottom: 3 } as const;
const BORDAS: Record<string, number> = { thin: 1, hair: 2, dotted: 3, dashed: 4, dashDot: 5, dashDotDot: 6, double: 7, medium: 8, mediumDashed: 9, mediumDashDot: 10, mediumDashDotDot: 11, slantDashDot: 12, thick: 13 };
const BORDAS_INV = Object.fromEntries(Object.entries(BORDAS).map(([k, v]) => [v, k])) as Record<number, string>;
const BOOLEANO = 3;
// Paleta do tema padrão do Office (2013+), para cores "do tema" do arquivo.
const TEMA = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47'];
const EPOCA_EXCEL = Date.UTC(1899, 11, 30);

export const linhasMinimas = 100;
export const colunasMinimas = 26;

// ---------- utilidades ----------

function aplicarTint(hex: string, tint = 0): string {
  if (!tint) return hex;
  const c = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const f = (v: number) => Math.round(tint < 0 ? v * (1 + tint) : v + (255 - v) * tint);
  return c.map((v) => f(v).toString(16).padStart(2, '0')).join('').toUpperCase();
}
function corExcel(c: Partial<ExcelJS.Color> & { tint?: number } | undefined): Cor | null {
  if (!c) return null;
  if (c.argb && /^[0-9a-f]{8}$/i.test(c.argb)) return { rgb: '#' + c.argb.slice(2).toUpperCase() };
  if (typeof c.theme === 'number' && TEMA[c.theme]) return { rgb: '#' + aplicarTint(TEMA[c.theme], c.tint ?? 0) };
  return null;
}
const argb = (c?: Cor | null) => (c?.rgb && /^#?[0-9a-f]{6}$/i.test(c.rgb) ? { argb: 'FF' + c.rgb.replace('#', '').toUpperCase() } : undefined);

/** Coluna "AB" → 27 (0 = A). */
export function indiceColuna(letras: string): number {
  let n = 0;
  for (const ch of letras.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
export function letrasColuna(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** Desloca referências relativas (A1, B$2, A1:C3) de uma fórmula; partes com $ e textos entre aspas ficam. */
export function deslocarFormula(formula: string, dLinha: number, dColuna: number): string {
  if (!dLinha && !dColuna) return formula;
  return formula.split(/("(?:[^"]|"")*")/).map((parte, i) => i % 2 ? parte :
    parte.replace(/(^|[^A-Za-z0-9_.$'])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])/g, (m, antes, dc, col, dl, lin) => {
      const c = dc ? col : letrasColuna(Math.max(0, indiceColuna(col) + dColuna));
      const l = dl ? lin : String(Math.max(1, Number(lin) + dLinha));
      return `${antes}${dc}${c}${dl}${l}`;
    })).join('');
}

const serialExcel = (d: Date) => (d.getTime() - EPOCA_EXCEL) / 86_400_000;
const pxColuna = (larguraCaracteres: number) => Math.round(larguraCaracteres * 7 + 5);
const caracteresColuna = (px: number) => Math.max(1, Math.round(((px - 5) / 7) * 100) / 100);
const pxLinha = (pontos: number) => Math.round((pontos * 96) / 72);
const pontosLinha = (px: number) => Math.round(((px * 72) / 96) * 100) / 100;

function estiloDeExcel(cel: ExcelJS.Cell): Estilo | null {
  const e: Estilo = {};
  const f = cel.font;
  if (f) {
    if (f.name) e.ff = f.name;
    if (f.size) e.fs = f.size;
    if (f.bold) e.bl = 1;
    if (f.italic) e.it = 1;
    if (f.underline) e.ul = { s: 1 };
    if (f.strike) e.st = { s: 1 };
    const c = corExcel(f.color);
    if (c && c.rgb !== '#000000') e.cl = c;
  }
  const p = cel.fill;
  if (p && p.type === 'pattern' && p.pattern === 'solid') { const c = corExcel(p.fgColor); if (c) e.bg = c; }
  const a = cel.alignment;
  if (a) {
    if (a.horizontal && a.horizontal in HA) e.ht = HA[a.horizontal as keyof typeof HA];
    if (a.vertical && a.vertical in VA) e.vt = VA[a.vertical as keyof typeof VA];
    if (a.wrapText) e.tb = 3;
  }
  const b = cel.border;
  if (b) {
    const borda = (x?: Partial<ExcelJS.Border>) => (x?.style ? { s: BORDAS[x.style] ?? 1, cl: corExcel(x.color) ?? { rgb: '#000000' } } : undefined);
    const bd = { t: borda(b.top), b: borda(b.bottom), l: borda(b.left), r: borda(b.right) };
    if (bd.t || bd.b || bd.l || bd.r) e.bd = bd;
  }
  if (cel.numFmt && cel.numFmt !== 'General') e.n = { pattern: cel.numFmt };
  return Object.keys(e).length ? e : null;
}

// ---------- .xlsx → Univer ----------

/** Lê o .xlsx e devolve o modelo do Univer e a lista do que não será preservado ao salvar. */
export async function xlsxParaUniver(dados: ArrayBuffer, nome: string): Promise<{ livro: Livro; avisos: string[] }> {
  const avisos = new Set<string>(await recursosNaoSuportados(dados));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(dados);
  const estilos: Record<string, Estilo> = {};
  const porChave = new Map<string, string>();
  const idEstilo = (e: Estilo) => {
    const k = JSON.stringify(e);
    let id = porChave.get(k);
    if (!id) { id = 's' + porChave.size; porChave.set(k, id); estilos[id] = e; }
    return id;
  };
  const livro: Livro = { id: 'livro', name: nome, appVersion: '1', locale: 'ptBR', styles: estilos, sheetOrder: [], sheets: {} };
  wb.eachSheet((ws, n) => {
    const id = `aba${n}`;
    const cellData: Aba['cellData'] = {};
    const rowData: NonNullable<Aba['rowData']> = {};
    const columnData: NonNullable<Aba['columnData']> = {};
    let maxL = 0, maxC = 0;
    ws.eachRow({ includeEmpty: false }, (row, r) => {
      if (row.height) rowData[r - 1] = { ...rowData[r - 1], h: pxLinha(row.height) };
      if (row.hidden) rowData[r - 1] = { ...rowData[r - 1], hd: 1 };
      row.eachCell({ includeEmpty: true }, (cel, c) => {
        const celula: Celula = {};
        const v = cel.value as ExcelJS.CellValue;
        if (v !== null && v !== undefined) {
          if (typeof v === 'object' && !(v instanceof Date)) {
            if ('formula' in v || 'sharedFormula' in v) {
              let f = (v as ExcelJS.CellFormulaValue).formula;
              const fs = (v as ExcelJS.CellSharedFormulaValue).sharedFormula;
              if (!f && fs) {
                const mestre = ws.getCell(fs);
                const fm = (mestre.value as ExcelJS.CellFormulaValue | null)?.formula;
                if (fm) f = deslocarFormula(fm, r - Number(mestre.row), c - Number(mestre.col));
              }
              if (f) celula.f = '=' + f;
              const res = (v as ExcelJS.CellFormulaValue).result;
              if (res !== undefined && res !== null && typeof res !== 'object') celula.v = res as string | number | boolean;
              else if (res instanceof Date) celula.v = serialExcel(res);
            } else if ('richText' in v) {
              celula.v = (v as ExcelJS.CellRichTextValue).richText.map((t) => t.text).join('');
              avisos.add('Texto com formatação mista dentro da mesma célula vira formatação única');
            } else if ('hyperlink' in v) {
              celula.v = String((v as ExcelJS.CellHyperlinkValue).text ?? '');
              avisos.add('Links nas células (o texto fica, o link não)');
            } else if ('error' in v) {
              celula.v = String((v as ExcelJS.CellErrorValue).error);
            }
          } else if (v instanceof Date) {
            celula.v = serialExcel(v);
          } else if (typeof v === 'boolean') {
            celula.v = v; celula.t = BOOLEANO;
          } else celula.v = v as string | number;
        }
        const e = estiloDeExcel(cel);
        if (e) celula.s = idEstilo(e);
        if (v instanceof Date && !(e?.n)) celula.s = idEstilo({ ...(e ?? {}), n: { pattern: 'dd/mm/yyyy' } });
        if (Object.keys(celula).length) {
          (cellData[r - 1] ??= {})[c - 1] = celula;
          maxL = Math.max(maxL, r); maxC = Math.max(maxC, c);
        }
      });
    });
    (ws.columns ?? []).forEach((col, i) => {
      if (col?.width) columnData[i] = { ...columnData[i], w: pxColuna(col.width) };
      if (col?.hidden) columnData[i] = { ...columnData[i], hd: 1 };
    });
    const mergeData = (((ws as unknown as { model: { merges?: string[] } }).model.merges) ?? []).map((m) => {
      const [a, b = a] = m.split(':');
      const pa = a.match(/([A-Z]+)(\d+)/)!, pb = b.match(/([A-Z]+)(\d+)/)!;
      return { startRow: Number(pa[2]) - 1, endRow: Number(pb[2]) - 1, startColumn: indiceColuna(pa[1]), endColumn: indiceColuna(pb[1]) };
    });
    const vista = ws.views?.[0] as Partial<ExcelJS.WorksheetViewFrozen> | undefined;
    const aba: Partial<Aba> = {
      id, name: ws.name, hidden: ws.state && ws.state !== 'visible' ? 1 : 0,
      rowCount: Math.max(linhasMinimas, maxL + 50), columnCount: Math.max(colunasMinimas, maxC + 5),
      cellData, rowData, columnData, mergeData,
    };
    if (vista?.state === 'frozen' && ((vista.xSplit ?? 0) > 0 || (vista.ySplit ?? 0) > 0)) {
      aba.freeze = { xSplit: vista.xSplit ?? 0, ySplit: vista.ySplit ?? 0, startRow: vista.ySplit ?? 0, startColumn: vista.xSplit ?? 0 };
    }
    if (ws.getImages().length) avisos.add('Imagens');
    if (((ws as unknown as { conditionalFormattings?: unknown[] }).conditionalFormattings ?? []).length) avisos.add('Formatação condicional');
    if (Object.keys((ws as unknown as { dataValidations?: { model?: object } }).dataValidations?.model ?? {}).length) avisos.add('Validação de dados (listas suspensas)');
    livro.sheetOrder.push(id);
    livro.sheets[id] = aba;
  });
  if (!livro.sheetOrder.length) Object.assign(livro, livroVazio(nome));
  return { livro, avisos: [...avisos] };
}

/** Partes do arquivo que o ExcelJS/Univer descartam (olhando o zip). */
export async function recursosNaoSuportados(dados: ArrayBuffer): Promise<string[]> {
  try {
    const zip = await JSZip.loadAsync(dados);
    const nomes = Object.keys(zip.files);
    const tem = (re: RegExp) => nomes.some((n) => re.test(n));
    const avisos: string[] = [];
    if (tem(/^xl\/charts\//)) avisos.push('Gráficos');
    if (tem(/^xl\/pivotTables\//)) avisos.push('Tabelas dinâmicas');
    if (tem(/^xl\/(comments|threadedComments)/)) avisos.push('Comentários');
    if (tem(/^xl\/vbaProject\.bin$/)) avisos.push('Macros (VBA)');
    if (tem(/^xl\/tables\//)) avisos.push('Tabelas formatadas (o conteúdo fica, o objeto "tabela" não)');
    if (tem(/^xl\/(drawings|media)\//) && !tem(/^xl\/charts\//)) avisos.push('Desenhos ou imagens');
    return avisos;
  } catch { return []; }
}

export function livroVazio(nome: string): Livro {
  return {
    id: 'livro', name: nome, appVersion: '1', locale: 'ptBR', styles: {}, sheetOrder: ['aba1'],
    sheets: { aba1: { id: 'aba1', name: 'Planilha1', rowCount: 1000, columnCount: 26, cellData: {} } },
  };
}

// ---------- Univer → .xlsx ----------

function aplicarEstilo(cel: ExcelJS.Cell, e: Estilo) {
  const font: Partial<ExcelJS.Font> = {};
  if (e.ff) font.name = e.ff;
  if (e.fs) font.size = e.fs;
  if (e.bl) font.bold = true;
  if (e.it) font.italic = true;
  if (e.ul?.s) font.underline = true;
  if (e.st?.s) font.strike = true;
  const cor = argb(e.cl);
  if (cor) font.color = cor;
  if (Object.keys(font).length) cel.font = font;
  const fundo = argb(e.bg);
  if (fundo) cel.fill = { type: 'pattern', pattern: 'solid', fgColor: fundo };
  const al: Partial<ExcelJS.Alignment> = {};
  const h = Object.entries(HA).find(([, v]) => v === e.ht)?.[0];
  const v = Object.entries(VA).find(([, x]) => x === e.vt)?.[0];
  if (h) al.horizontal = h as ExcelJS.Alignment['horizontal'];
  if (v) al.vertical = v as ExcelJS.Alignment['vertical'];
  if (e.tb === 3) al.wrapText = true;
  if (Object.keys(al).length) cel.alignment = al;
  if (e.bd) {
    const b = (x?: Borda) => (x && x.s ? { style: (BORDAS_INV[x.s] ?? 'thin') as ExcelJS.BorderStyle, color: argb(x.cl) } : undefined);
    cel.border = { top: b(e.bd.t), bottom: b(e.bd.b), left: b(e.bd.l), right: b(e.bd.r) };
  }
  if (e.n?.pattern) cel.numFmt = e.n.pattern;
}

/** Gera o .xlsx a partir do modelo salvo pelo Univer (fWorkbook.save()). */
export async function univerParaXlsx(livro: Livro): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Pugoticloud';
  for (const id of livro.sheetOrder) {
    const aba = livro.sheets[id];
    if (!aba) continue;
    const fr = aba.freeze;
    const ws = wb.addWorksheet((aba.name || id).slice(0, 31), {
      state: aba.hidden ? 'hidden' : 'visible',
      views: fr && (fr.xSplit || fr.ySplit) ? [{ state: 'frozen', xSplit: fr.xSplit, ySplit: fr.ySplit }] : undefined,
    });
    for (const [c, col] of Object.entries(aba.columnData ?? {})) {
      const coluna = ws.getColumn(Number(c) + 1);
      if (col?.w) coluna.width = caracteresColuna(col.w);
      if (col?.hd) coluna.hidden = true;
    }
    for (const [r, lin] of Object.entries(aba.rowData ?? {})) {
      const linha = ws.getRow(Number(r) + 1);
      if (lin?.h) linha.height = pontosLinha(lin.h);
      if (lin?.hd) linha.hidden = true;
    }
    // Fórmulas compartilhadas do Univer: a célula "dona" tem f e si; as outras só si.
    const origemSi = new Map<string, { f: string; r: number; c: number }>();
    for (const [r, linha] of Object.entries(aba.cellData ?? {})) for (const [c, cel] of Object.entries(linha ?? {})) {
      if (cel?.si && cel.f) origemSi.set(cel.si, { f: cel.f, r: Number(r), c: Number(c) });
    }
    for (const [r, linha] of Object.entries(aba.cellData ?? {})) {
      for (const [c, cel] of Object.entries(linha ?? {})) {
        if (!cel) continue;
        const x = ws.getCell(Number(r) + 1, Number(c) + 1);
        let f = cel.f ?? null;
        if (!f && cel.si) { const o = origemSi.get(cel.si); if (o) f = deslocarFormula(o.f, Number(r) - o.r, Number(c) - o.c); }
        if (f) x.value = { formula: f.replace(/^=/, ''), result: (cel.v ?? undefined) as ExcelJS.CellFormulaValue['result'] };
        else if (cel.v !== null && cel.v !== undefined && cel.v !== '') x.value = cel.t === BOOLEANO ? Boolean(cel.v) : cel.v;
        const e = typeof cel.s === 'string' ? livro.styles[cel.s] : cel.s;
        if (e) aplicarEstilo(x, e);
      }
    }
    for (const m of aba.mergeData ?? []) {
      if (m.endRow > m.startRow || m.endColumn > m.startColumn) ws.mergeCells(m.startRow + 1, m.startColumn + 1, m.endRow + 1, m.endColumn + 1);
    }
  }
  if (!wb.worksheets.length) wb.addWorksheet('Planilha1');
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

/** .xlsx vazio, para "Nova planilha". */
export async function xlsxVazio(): Promise<ArrayBuffer> {
  return univerParaXlsx(livroVazio('Planilha'));
}

/** .xls, .ods e outros formatos que o SheetJS lê: valores, fórmulas e formato de número (sem estilos).
 *  Ao salvar, vira .xlsx (não há como gravar de volta nesses formatos). */
export async function outroFormatoParaUniver(dados: ArrayBuffer, nome: string): Promise<{ livro: Livro; avisos: string[] }> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(new Uint8Array(dados), { type: 'array', cellFormula: true, cellNF: true, dense: true });
  const livro = livroVazio(nome);
  livro.sheetOrder = [];
  livro.sheets = {};
  const estilos: Record<string, Estilo> = {};
  wb.SheetNames.forEach((nomeAba, i) => {
    const ws = wb.Sheets[nomeAba];
    const id = `aba${i + 1}`;
    const cellData: Aba['cellData'] = {};
    const denso = (ws as { '!data'?: Array<Array<{ v?: unknown; f?: string; t?: string; z?: string } | undefined> | undefined> })['!data'] ?? [];
    let maxL = 0, maxC = 0;
    denso.forEach((linha, r) => linha?.forEach((cel, c) => {
      if (!cel) return;
      const x: Celula = {};
      if (cel.f) x.f = '=' + cel.f;
      if (cel.v !== undefined && cel.v !== null) x.v = cel.t === 'b' ? Boolean(cel.v) : (cel.v as string | number);
      if (cel.t === 'b') x.t = BOOLEANO;
      if (cel.z && cel.z !== 'General') { const sid = 'n' + Object.keys(estilos).length; estilos[sid] = { n: { pattern: String(cel.z) } }; x.s = sid; }
      (cellData[r] ??= {})[c] = x;
      maxL = Math.max(maxL, r + 1); maxC = Math.max(maxC, c + 1);
    }));
    livro.sheetOrder.push(id);
    livro.sheets[id] = { id, name: nomeAba, rowCount: Math.max(linhasMinimas, maxL + 50), columnCount: Math.max(colunasMinimas, maxC + 5), cellData };
  });
  livro.styles = estilos;
  if (!livro.sheetOrder.length) Object.assign(livro, livroVazio(nome));
  return { livro, avisos: ['Formatação de células (este formato é lido só com valores, fórmulas e formato de número)', 'O arquivo será salvo como .xlsx'] };
}
