// Documento do editor (JSON do ProseMirror/TipTap) → .docx, com a biblioteca docx (MIT).
// Títulos, alinhamento, negrito/itálico/sublinhado/tachado, cor, marca-texto, fonte e tamanho, sobrescrito/
// subscrito, links, listas (com e sem número, aninhadas, recomeçando a contagem a cada lista), checklist,
// tabelas com mesclagem, imagens, citação, bloco de código, linha horizontal e quebra de página.
import {
  AlignmentType, BorderStyle, Document, ExternalHyperlink, HeadingLevel, ImageRun, LevelFormat, Packer,
  PageBreak, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType,
  type ILevelsOptions, type IRunOptions, type ParagraphChild,
} from 'docx';
import { PAGINA_A4, type NoPM, type Pagina } from './docx-importar.ts';

export interface OpcoesExportar { pagina?: Pagina; fontePadrao?: string; tamanhoPadrao?: number }

const pxTwips = (px: number) => Math.round(px * 15);
const ALINHAR: Record<string, (typeof AlignmentType)[keyof typeof AlignmentType]> = {
  left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED,
};
const TITULOS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
const hex = (c: unknown) => (typeof c === 'string' && /^#?[0-9a-f]{6}$/i.test(c) ? c.replace('#', '').toUpperCase() : undefined);
const MARCADORES = ['●', '○', '■'];
const FORMATOS = [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN];

/** Largura × altura de PNG, JPEG ou GIF lidas do cabeçalho do arquivo. */
export function dimensoesImagem(b: Uint8Array): { largura: number; altura: number } | null {
  const u32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  if (b[0] === 0x89 && b[1] === 0x50) return { largura: u32(16), altura: u32(20) };
  if (b[0] === 0x47 && b[1] === 0x49) return { largura: b[6] | (b[7] << 8), altura: b[8] | (b[9] << 8) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i < b.length - 9;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { altura: (b[i + 5] << 8) | b[i + 6], largura: (b[i + 7] << 8) | b[i + 8] };
      i += 2 + ((b[i + 2] << 8) | b[i + 3]);
    }
  }
  return null;
}

function dataUrlParaBytes(src: string): { tipo: 'png' | 'jpg' | 'gif' | 'bmp'; bytes: Uint8Array } | null {
  const m = /^data:image\/(png|jpe?g|gif|bmp);base64,(.+)$/i.exec(src);
  if (!m) return null;
  const bin = atob(m[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const t = m[1].toLowerCase();
  return { tipo: t === 'jpeg' ? 'jpg' : (t as 'png' | 'jpg' | 'gif' | 'bmp'), bytes };
}

export async function exportarDocx(doc: NoPM, o: OpcoesExportar = {}): Promise<ArrayBuffer> {
  const pagina = o.pagina ?? PAGINA_A4;
  const larguraUtil = pagina.largura - pagina.margens.esquerda - pagina.margens.direita;
  let instancia = 0;

  function trechos(nos: NoPM[] | undefined, extra: Partial<IRunOptions> = {}): ParagraphChild[] {
    const saida: ParagraphChild[] = [];
    for (const n of nos ?? []) {
      if (n.type === 'hardBreak') { saida.push(new TextRun({ break: 1 })); continue; }
      if (n.type === 'image') { const img = imagem(n); if (img) saida.push(img); continue; }
      if (n.type !== 'text' || !n.text) continue;
      const r: Record<string, unknown> = { ...extra, text: n.text };
      let link: string | undefined;
      for (const m of n.marks ?? []) {
        const a = m.attrs ?? {};
        switch (m.type) {
          case 'bold': r.bold = true; break;
          case 'italic': r.italics = true; break;
          case 'underline': r.underline = {}; break;
          case 'strike': r.strike = true; break;
          case 'code': r.font = 'Consolas'; r.shading = { type: ShadingType.CLEAR, fill: 'F1F3F4', color: 'auto' }; break;
          case 'superscript': r.superScript = true; break;
          case 'subscript': r.subScript = true; break;
          case 'highlight': { const c = hex(a.color) ?? 'FFFF00'; r.shading = { type: ShadingType.CLEAR, fill: c, color: 'auto' }; break; }
          case 'textStyle': {
            const c = hex(a.color); if (c) r.color = c;
            const t = /^([\d.]+)pt$/.exec(String(a.fontSize ?? '')) ?? /^([\d.]+)px$/.exec(String(a.fontSize ?? ''));
            if (t) r.size = Math.round((String(a.fontSize).endsWith('px') ? Number(t[1]) * 0.75 : Number(t[1])) * 2);
            if (a.fontFamily) r.font = String(a.fontFamily).split(',')[0].replace(/['"]/g, '').trim();
            break;
          }
          case 'link': link = String(a.href ?? ''); break;
        }
      }
      if (link && /^(https?:|mailto:)/i.test(link)) {
        saida.push(new ExternalHyperlink({ link, children: [new TextRun({ ...(r as IRunOptions), style: 'Hyperlink' })] }));
      } else saida.push(new TextRun(r as IRunOptions));
    }
    return saida;
  }

  function imagem(n: NoPM): ImageRun | null {
    const d = dataUrlParaBytes(String(n.attrs?.src ?? ''));
    if (!d) return null;
    const nat = dimensoesImagem(d.bytes) ?? { largura: 400, altura: 300 };
    let largura = Number(n.attrs?.width) || nat.largura;
    largura = Math.min(largura, larguraUtil);
    const altura = Math.round(largura * (nat.altura / nat.largura));
    return new ImageRun({ type: d.tipo, data: d.bytes, transformation: { width: largura, height: altura }, altText: { name: 'imagem', description: String(n.attrs?.alt ?? ''), title: '' } } as ConstructorParameters<typeof ImageRun>[0]);
  }

  const alinhamento = (n: NoPM) => ALINHAR[String(n.attrs?.textAlign ?? '')];

  function blocos(nos: NoPM[] | undefined, ctx: { lista?: { ref: string; nivel: number; instancia: number }; citacao?: boolean } = {}): Array<Paragraph | Table> {
    const saida: Array<Paragraph | Table> = [];
    for (const n of nos ?? []) {
      switch (n.type) {
        case 'paragraph':
          saida.push(new Paragraph({
            children: trechos(n.content, ctx.citacao ? { italics: true } : {}),
            alignment: alinhamento(n),
            numbering: ctx.lista ? { reference: ctx.lista.ref, level: ctx.lista.nivel, instance: ctx.lista.instancia } : undefined,
            indent: ctx.citacao ? { left: 720 } : undefined,
            border: ctx.citacao ? { left: { style: BorderStyle.SINGLE, size: 12, color: 'BDC1C6', space: 8 } } : undefined,
          }));
          break;
        case 'heading':
          saida.push(new Paragraph({ children: trechos(n.content), heading: TITULOS[Math.min(Number(n.attrs?.level ?? 1), 6) - 1], alignment: alinhamento(n) }));
          break;
        case 'bulletList': case 'orderedList': {
          const ordenada = n.type === 'orderedList';
          const nivel = ctx.lista ? ctx.lista.nivel + 1 : 0;
          const inst = ordenada && !ctx.lista ? ++instancia : ctx.lista?.instancia ?? ++instancia;
          for (const item of n.content ?? []) saida.push(...blocos(item.content, { lista: { ref: ordenada ? 'numeros' : 'marcadores', nivel: Math.min(nivel, 8), instancia: inst } }));
          break;
        }
        case 'taskList':
          for (const item of n.content ?? []) {
            const feito = !!item.attrs?.checked;
            const [primeiro, ...resto] = item.content ?? [];
            saida.push(new Paragraph({ children: [new TextRun({ text: feito ? '☒ ' : '☐ ' }), ...trechos(primeiro?.content)] }));
            saida.push(...blocos(resto));
          }
          break;
        case 'blockquote': saida.push(...blocos(n.content, { ...ctx, citacao: true })); break;
        case 'codeBlock':
          for (const linha of (n.content?.map((t) => t.text ?? '').join('') ?? '').split('\n')) {
            saida.push(new Paragraph({ children: [new TextRun({ text: linha, font: 'Consolas', size: 19 })], shading: { type: ShadingType.CLEAR, fill: 'F1F3F4', color: 'auto' } }));
          }
          break;
        case 'horizontalRule':
          saida.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'BDC1C6', space: 1 } } }));
          break;
        case 'quebraPagina': saida.push(new Paragraph({ children: [new PageBreak()] })); break;
        case 'image': { const img = imagem(n); if (img) saida.push(new Paragraph({ children: [img], alignment: alinhamento(n) })); break; }
        case 'table': saida.push(tabela(n)); break;
      }
    }
    return saida;
  }

  function tabela(n: NoPM): Table {
    const linhas = (n.content ?? []).map((tr) => new TableRow({
      children: (tr.content ?? []).map((tc) => {
        const conteudo = blocos(tc.content).filter((b): b is Paragraph => b instanceof Paragraph);
        return new TableCell({
          children: conteudo.length ? conteudo : [new Paragraph({})],
          columnSpan: Number(tc.attrs?.colspan ?? 1) > 1 ? Number(tc.attrs?.colspan) : undefined,
          rowSpan: Number(tc.attrs?.rowspan ?? 1) > 1 ? Number(tc.attrs?.rowspan) : undefined,
          shading: tc.type === 'tableHeader' ? { type: ShadingType.CLEAR, fill: 'F1F3F4', color: 'auto' } : undefined,
        });
      }),
    }));
    return new Table({ rows: linhas, width: { size: 100, type: WidthType.PERCENTAGE } });
  }

  const niveis = (ordenada: boolean): ILevelsOptions[] => Array.from({ length: 9 }, (_, nivel) => ({
    level: nivel,
    format: ordenada ? FORMATOS[nivel % 3] : LevelFormat.BULLET,
    text: ordenada ? `%${nivel + 1}.` : MARCADORES[nivel % 3],
    alignment: AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 720 * (nivel + 1), hanging: 360 } } },
  }));

  const documento = new Document({
    creator: 'Pugoticloud',
    styles: {
      default: { document: { run: { font: o.fontePadrao ?? 'Arial', size: Math.round((o.tamanhoPadrao ?? 11) * 2) } } },
      characterStyles: [{ id: 'Hyperlink', name: 'Hyperlink', basedOn: 'DefaultParagraphFont', run: { color: '1155CC', underline: {} } }],
    },
    numbering: { config: [{ reference: 'marcadores', levels: niveis(false) }, { reference: 'numeros', levels: niveis(true) }] },
    sections: [{
      properties: {
        page: {
          size: { width: pxTwips(pagina.largura), height: pxTwips(pagina.altura) },
          margin: { top: pxTwips(pagina.margens.topo), bottom: pxTwips(pagina.margens.baixo), left: pxTwips(pagina.margens.esquerda), right: pxTwips(pagina.margens.direita) },
        },
      },
      children: blocos(doc.content),
    }],
  });
  return Packer.toArrayBuffer(documento);
}

/** .docx em branco, para "Novo documento". */
export function docxVazio(): Promise<ArrayBuffer> {
  return exportarDocx({ type: 'doc', content: [{ type: 'paragraph' }] });
}
