// .docx → documento do editor (JSON do ProseMirror/TipTap). Lê o XML do Word direto (JSZip + DOMParser):
// estilos herdados (padrão → estilo do parágrafo → estilo do trecho → formatação direta), títulos, listas
// (numbering.xml), tabelas com mesclagem, imagens embutidas, links, quebras e configuração da página.
// O que não é suportado entra na lista de avisos (perde-se ao salvar).
import JSZip from 'jszip';

export interface NoPM { type: string; attrs?: Record<string, unknown>; content?: NoPM[]; text?: string; marks?: Array<{ type: string; attrs?: Record<string, unknown> }> }
export interface Pagina { largura: number; altura: number; margens: { topo: number; baixo: number; esquerda: number; direita: number } }
export interface DocumentoImportado { doc: NoPM; pagina: Pagina; fontePadrao: string; tamanhoPadrao: number; avisos: string[] }

export const PAGINA_A4: Pagina = { largura: 794, altura: 1123, margens: { topo: 96, baixo: 96, esquerda: 96, direita: 96 } };
const twipsPx = (t: number) => Math.round(t / 15);
const emuPx = (e: number) => Math.round(e / 9525);

const CORES_MARCA: Record<string, string> = {
  yellow: '#FFFF00', green: '#00FF00', cyan: '#00FFFF', magenta: '#FF00FF', blue: '#0000FF', red: '#FF0000',
  darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000',
  darkYellow: '#808000', darkGray: '#808080', lightGray: '#C0C0C0', black: '#000000', white: '#FFFFFF',
};

interface PropsTrecho { b?: boolean; i?: boolean; u?: boolean; s?: boolean; cor?: string; marca?: string; tam?: number; fonte?: string; va?: 'sup' | 'sub' }
interface Estilo { nome: string; base?: string; tipo: string; rPr?: Element; pPr?: Element }

// ---------- XML ----------
const filhos = (el: Element | null | undefined, nome?: string) =>
  el ? (Array.from(el.childNodes).filter((n) => n.nodeType === 1 && (!nome || (n as Element).localName === nome)) as Element[]) : [];
const filho = (el: Element | null | undefined, nome: string) => filhos(el, nome)[0] ?? null;
const attr = (el: Element | null | undefined, nome: string) => {
  if (!el) return null;
  for (const a of Array.from(el.attributes)) if (a.localName === nome) return a.value;
  return null;
};
function todos(el: Element, nome: string): Element[] {
  const saida: Element[] = [];
  const pilha = [el];
  while (pilha.length) {
    const x = pilha.pop()!;
    for (const f of filhos(x)) { if (f.localName === nome) saida.push(f); pilha.push(f); }
  }
  return saida;
}
const ligado = (el: Element | null) => !!el && !['0', 'false', 'none'].includes(attr(el, 'val') ?? 'true');

function lerProps(rPr: Element | null | undefined, p: PropsTrecho = {}): PropsTrecho {
  if (!rPr) return p;
  const r = { ...p };
  const b = filho(rPr, 'b'); if (b) r.b = ligado(b);
  const i = filho(rPr, 'i'); if (i) r.i = ligado(i);
  const u = filho(rPr, 'u'); if (u) r.u = ligado(u);
  const s = filho(rPr, 'strike') ?? filho(rPr, 'dstrike'); if (s) r.s = ligado(s);
  const cor = attr(filho(rPr, 'color'), 'val'); if (cor && /^[0-9a-f]{6}$/i.test(cor)) r.cor = '#' + cor.toUpperCase(); else if (cor === 'auto') delete r.cor;
  const hl = attr(filho(rPr, 'highlight'), 'val'); if (hl && CORES_MARCA[hl]) r.marca = CORES_MARCA[hl]; else if (hl === 'none') delete r.marca;
  const shd = attr(filho(rPr, 'shd'), 'fill'); if (shd && /^[0-9a-f]{6}$/i.test(shd) && !r.marca) r.marca = '#' + shd.toUpperCase();
  const sz = attr(filho(rPr, 'sz'), 'val'); if (sz && !isNaN(Number(sz))) r.tam = Number(sz) / 2;
  const fontes = filho(rPr, 'rFonts'); const fonte = attr(fontes, 'ascii') ?? attr(fontes, 'hAnsi'); if (fonte) r.fonte = fonte;
  const va = attr(filho(rPr, 'vertAlign'), 'val'); if (va === 'superscript') r.va = 'sup'; else if (va === 'subscript') r.va = 'sub'; else if (va === 'baseline') delete r.va;
  return r;
}

export async function importarDocx(dados: ArrayBuffer): Promise<DocumentoImportado> {
  const zip = await JSZip.loadAsync(dados);
  const xml = async (caminho: string) => {
    const f = zip.file(caminho);
    return f ? new DOMParser().parseFromString(await f.async('string'), 'application/xml').documentElement : null;
  };
  const docXml = await xml('word/document.xml');
  if (!docXml) throw new Error('Arquivo .docx sem word/document.xml');
  const [estilosXml, numXml, relsXml] = await Promise.all([xml('word/styles.xml'), xml('word/numbering.xml'), xml('word/_rels/document.xml.rels')]);
  const avisos = new Set<string>();

  // relações (links e imagens)
  const rels = new Map<string, { alvo: string; externo: boolean }>();
  for (const r of filhos(relsXml, 'Relationship')) rels.set(attr(r, 'Id') ?? '', { alvo: attr(r, 'Target') ?? '', externo: attr(r, 'TargetMode') === 'External' });

  // estilos
  const estilos = new Map<string, Estilo>();
  for (const s of filhos(estilosXml, 'style')) {
    estilos.set(attr(s, 'styleId') ?? '', { nome: attr(filho(s, 'name'), 'val') ?? '', base: attr(filho(s, 'basedOn'), 'val') ?? undefined, tipo: attr(s, 'type') ?? '', rPr: filho(s, 'rPr') ?? undefined, pPr: filho(s, 'pPr') ?? undefined });
  }
  const padrao = lerProps(filho(filho(filho(estilosXml, 'docDefaults'), 'rPrDefault'), 'rPr'));
  const estiloNormal = [...estilos.entries()].find(([, e]) => e.tipo === 'paragraph' && /^normal$/i.test(e.nome));
  const base = lerProps(estiloNormal?.[1].rPr, padrao);
  const fontePadrao = base.fonte ?? 'Calibri';
  const tamanhoPadrao = base.tam ?? 11;
  const cadeia = (id: string | null | undefined): Estilo[] => {
    const saida: Estilo[] = [];
    for (let e = id ? estilos.get(id) : undefined, n = 0; e && n < 20; e = e.base ? estilos.get(e.base) : undefined, n++) saida.unshift(e);
    return saida;
  };
  const propsEstilo = (id: string | null | undefined, p: PropsTrecho) => cadeia(id).reduce((acc, e) => lerProps(e.rPr, acc), p);
  const nivelTitulo = (pPr: Element | null): number => {
    const id = attr(filho(pPr, 'pStyle'), 'val');
    for (const e of cadeia(id).reverse()) {
      const m = /^heading (\d)$/i.exec(e.nome);
      if (m) return Math.min(Number(m[1]), 6);
      if (/^title$/i.test(e.nome)) return 1;
      if (/^subtitle$/i.test(e.nome)) return 2;
      const ol = attr(filho(e.pPr, 'outlineLvl'), 'val');
      if (ol !== null && Number(ol) < 6) return Number(ol) + 1;
    }
    const ol = attr(filho(pPr, 'outlineLvl'), 'val');
    return ol !== null && Number(ol) < 6 ? Number(ol) + 1 : 0;
  };
  const alinhamento = (pPr: Element | null): string | null => {
    let jc = attr(filho(pPr, 'jc'), 'val');
    if (!jc) for (const e of cadeia(attr(filho(pPr, 'pStyle'), 'val')).reverse()) { jc = attr(filho(e.pPr, 'jc'), 'val'); if (jc) break; }
    return jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : jc === 'both' || jc === 'distribute' ? 'justify' : null;
  };

  // numeração: numId → abstractNum → formato por nível
  const abstratos = new Map<string, Map<number, string>>();
  for (const a of filhos(numXml, 'abstractNum')) {
    const niveis = new Map<number, string>();
    for (const l of filhos(a, 'lvl')) niveis.set(Number(attr(l, 'ilvl') ?? 0), attr(filho(l, 'numFmt'), 'val') ?? 'decimal');
    abstratos.set(attr(a, 'abstractNumId') ?? '', niveis);
  }
  const nums = new Map<string, Map<number, string>>();
  for (const n of filhos(numXml, 'num')) nums.set(attr(n, 'numId') ?? '', abstratos.get(attr(filho(n, 'abstractNumId'), 'val') ?? '') ?? new Map());
  const numeracao = (pPr: Element | null): { id: string; nivel: number; ordenada: boolean } | null => {
    let np = filho(pPr, 'numPr');
    if (!np) for (const e of cadeia(attr(filho(pPr, 'pStyle'), 'val')).reverse()) { np = filho(e.pPr, 'numPr'); if (np) break; }
    const id = attr(filho(np, 'numId'), 'val');
    if (!np || !id || id === '0') return null;
    const nivel = Number(attr(filho(np, 'ilvl'), 'val') ?? 0);
    const fmt = nums.get(id)?.get(nivel) ?? 'bullet';
    return { id, nivel, ordenada: fmt !== 'bullet' && fmt !== 'none' };
  };

  // imagens embutidas → data: URL
  const imagens = new Map<string, string>();
  const imagem = async (rid: string): Promise<string | null> => {
    if (imagens.has(rid)) return imagens.get(rid)!;
    const rel = rels.get(rid);
    if (!rel || rel.externo) return null;
    // Alvo relativo a word/ ("media/image1.png") ou absoluto no pacote ("/word/media/image1.png").
    let caminho = rel.alvo.startsWith('/') ? rel.alvo.slice(1) : 'word/' + rel.alvo;
    while (/[^/]+\/\.\.\//.test(caminho)) caminho = caminho.replace(/[^/]+\/\.\.\//, '');
    const f = zip.file(caminho);
    if (!f) return null;
    const ext = caminho.split('.').pop()!.toLowerCase();
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'bmp' ? 'image/bmp' : ext === 'webp' ? 'image/webp' : null;
    if (!mime) { avisos.add('Imagens em formatos não suportados (EMF/WMF/SVG)'); return null; }
    const url = `data:${mime};base64,${await f.async('base64')}`;
    imagens.set(rid, url);
    return url;
  };

  const marcasDe = (p: PropsTrecho, link?: string): NoPM['marks'] => {
    const m: NonNullable<NoPM['marks']> = [];
    if (p.b) m.push({ type: 'bold' });
    if (p.i) m.push({ type: 'italic' });
    if (p.u && !link) m.push({ type: 'underline' });
    if (p.s) m.push({ type: 'strike' });
    if (p.va === 'sup') m.push({ type: 'superscript' });
    if (p.va === 'sub') m.push({ type: 'subscript' });
    if (p.marca) m.push({ type: 'highlight', attrs: { color: p.marca } });
    const estilo: Record<string, unknown> = {};
    if (p.cor && p.cor !== '#000000' && !link) estilo.color = p.cor;
    if (p.tam && p.tam !== tamanhoPadrao) estilo.fontSize = `${p.tam}pt`;
    if (p.fonte && p.fonte !== fontePadrao) estilo.fontFamily = p.fonte;
    if (Object.keys(estilo).length) m.push({ type: 'textStyle', attrs: estilo });
    if (link) m.push({ type: 'link', attrs: { href: link } });
    return m.length ? m : undefined;
  };

  // conteúdo inline de um parágrafo
  async function inline(p: Element, propsPar: PropsTrecho): Promise<{ nos: NoPM[]; quebraPagina: boolean }> {
    const nos: NoPM[] = [];
    let quebraPagina = false;
    let emCampo = 0; // dentro de fldChar begin..separate (código do campo, não o resultado)
    const texto = (t: string, p: PropsTrecho, link?: string) => {
      if (!t) return;
      const marks = marcasDe(p, link);
      const ult = nos.at(-1);
      if (ult?.type === 'text' && JSON.stringify(ult.marks) === JSON.stringify(marks)) ult.text += t;
      else nos.push(marks ? { type: 'text', text: t, marks } : { type: 'text', text: t });
    };
    async function trecho(r: Element, link?: string) {
      const props = lerProps(filho(r, 'rPr'), propsEstilo(attr(filho(filho(r, 'rPr'), 'rStyle'), 'val'), propsPar));
      for (const c of filhos(r)) {
        switch (c.localName) {
          case 't': if (!emCampo) texto(c.textContent ?? '', props, link); break;
          case 'tab': if (!emCampo) texto('\t', props, link); break;
          case 'br': if (attr(c, 'type') === 'page') quebraPagina = true; else nos.push({ type: 'hardBreak' }); break;
          case 'cr': nos.push({ type: 'hardBreak' }); break;
          case 'fldChar': { const t = attr(c, 'fldCharType'); if (t === 'begin') emCampo++; else if (t === 'separate' || t === 'end') emCampo = Math.max(0, emCampo - (t === 'separate' ? 1 : 0)); break; }
          case 'instrText': if (/TOC/.test(c.textContent ?? '')) avisos.add('Sumário automático (vira texto comum)'); break;
          case 'drawing': case 'pict': {
            if (todos(c, 'chart').length) { avisos.add('Gráficos'); break; }
            if (todos(c, 'txbxContent').length) { avisos.add('Caixas de texto'); break; }
            const blip = todos(c, 'blip')[0];
            const rid = attr(blip, 'embed') ?? attr(todos(c, 'imagedata')[0], 'id');
            const src = rid ? await imagem(rid) : null;
            if (src) {
              const ext = todos(c, 'extent')[0];
              const largura = ext ? emuPx(Number(attr(ext, 'cx'))) : null;
              nos.push({ type: 'image', attrs: { src, alt: attr(todos(c, 'docPr')[0], 'descr') ?? '', width: largura } });
            }
            break;
          }
          case 'footnoteReference': case 'endnoteReference': avisos.add('Notas de rodapé'); break;
          case 'commentReference': avisos.add('Comentários'); break;
          case 'object': avisos.add('Objetos incorporados'); break;
        }
      }
    }
    async function percorrer(el: Element, link?: string) {
      for (const c of filhos(el)) {
        switch (c.localName) {
          case 'r': await trecho(c, link); break;
          case 'hyperlink': {
            const rel = rels.get(attr(c, 'id') ?? '');
            await percorrer(c, rel?.externo && /^(https?:|mailto:)/i.test(rel.alvo) ? rel.alvo : link);
            break;
          }
          case 'ins': avisos.add('Controle de alterações (as alterações ficam aceitas)'); await percorrer(c, link); break;
          case 'del': avisos.add('Controle de alterações (as alterações ficam aceitas)'); break;
          case 'smartTag': case 'customXml': case 'fldSimple': case 'sdtContent': await percorrer(c, link); break;
          case 'sdt': await percorrer(filho(c, 'sdtContent') ?? c, link); break;
          case 'oMath': case 'oMathPara': avisos.add('Equações'); break;
          case 'commentRangeStart': avisos.add('Comentários'); break;
          case 'AlternateContent': {
            const alt = filho(c, 'Fallback') ?? filho(c, 'Choice');
            if (alt && todos(alt, 'txbxContent').length) avisos.add('Caixas de texto');
            else if (alt) await percorrer(alt, link);
            break;
          }
        }
      }
    }
    await percorrer(p);
    return { nos, quebraPagina };
  }

  async function paragrafo(p: Element): Promise<{ no: NoPM; lista: ReturnType<typeof numeracao>; quebraPagina: boolean }> {
    const pPr = filho(p, 'pPr');
    // O rPr dentro de pPr formata só a marca de parágrafo; os trechos herdam do estilo do parágrafo.
    const propsPar = propsEstilo(attr(filho(pPr, 'pStyle'), 'val'), base);
    const { nos, quebraPagina } = await inline(p, propsPar);
    const nivel = nivelTitulo(pPr);
    const textAlign = alinhamento(pPr);
    const lista = numeracao(pPr);
    const attrs: Record<string, unknown> = {};
    if (textAlign) attrs.textAlign = textAlign;
    // Títulos herdam negrito/tamanho do estilo; tira essas marcas repetidas para o título ficar limpo.
    const conteudo = nivel ? nos.map((n) => n.marks ? { ...n, marks: n.marks.filter((m) => m.type !== 'bold' && m.type !== 'textStyle') } : n).map((n) => (n.marks && !n.marks.length ? { ...n, marks: undefined } : n)) : nos;
    const no: NoPM = nivel && !lista ? { type: 'heading', attrs: { ...attrs, level: nivel }, content: conteudo.length ? conteudo : undefined }
      : { type: 'paragraph', attrs: Object.keys(attrs).length ? attrs : undefined, content: nos.length ? nos : undefined };
    return { no, lista, quebraPagina };
  }

  async function tabela(t: Element): Promise<NoPM> {
    const linhas = filhos(t, 'tr');
    const grade: Array<Array<{ no: NoPM; col: number; continua: boolean }>> = [];
    for (const tr of linhas) {
      const linha: Array<{ no: NoPM; col: number; continua: boolean }> = [];
      let col = 0;
      for (const tc of filhos(tr, 'tc')) {
        const tcPr = filho(tc, 'tcPr');
        const span = Number(attr(filho(tcPr, 'gridSpan'), 'val') ?? 1);
        const vm = filho(tcPr, 'vMerge');
        const continua = !!vm && attr(vm, 'val') !== 'restart';
        const conteudo = await blocos(filhos(tc));
        linha.push({ no: { type: 'tableCell', attrs: { colspan: span, rowspan: 1 }, content: conteudo.length ? conteudo : [{ type: 'paragraph' }] }, col, continua });
        col += span;
      }
      grade.push(linha);
    }
    // Mesclagem vertical: a célula de cima absorve as que "continuam".
    for (let r = 1; r < grade.length; r++) for (const c of grade[r]) if (c.continua) {
      for (let k = r - 1; k >= 0; k--) {
        const acima = grade[k].find((x) => x.col === c.col && !x.continua);
        if (acima) { (acima.no.attrs as Record<string, number>).rowspan++; break; }
        if (!grade[k].some((x) => x.col === c.col)) break;
      }
    }
    return { type: 'table', content: grade.map((linha) => ({ type: 'tableRow', content: linha.filter((c) => !c.continua).map((c) => c.no) })).filter((l) => l.content.length) };
  }

  // Monta listas aninhadas a partir de parágrafos numerados consecutivos.
  async function blocos(els: Element[]): Promise<NoPM[]> {
    const saida: NoPM[] = [];
    let pilha: Array<{ lista: NoPM; nivel: number; ordenada: boolean; id: string }> = [];
    const fecharListas = () => { pilha = []; };
    for (const el of els) {
      if (el.localName === 'p') {
        const { no, lista, quebraPagina } = await paragrafo(el);
        if (lista) {
          const item: NoPM = { type: 'listItem', content: [no.type === 'heading' ? { ...no, type: 'paragraph', attrs: undefined } : no] };
          while (pilha.length && (pilha.at(-1)!.nivel > lista.nivel || (pilha.at(-1)!.nivel === lista.nivel && (pilha.at(-1)!.ordenada !== lista.ordenada || pilha.at(-1)!.id !== lista.id)))) pilha.pop();
          const topo = pilha.at(-1);
          if (topo && topo.nivel === lista.nivel) topo.lista.content!.push(item);
          else {
            const nova: NoPM = { type: lista.ordenada ? 'orderedList' : 'bulletList', content: [item] };
            if (topo) { const pai = topo.lista.content!.at(-1)!; pai.content!.push(nova); }
            else saida.push(nova);
            pilha.push({ lista: nova, nivel: lista.nivel, ordenada: lista.ordenada, id: lista.id });
          }
        } else {
          fecharListas();
          // Parágrafo que só carrega a quebra de página não vira linha vazia.
          if (!(quebraPagina && !no.content?.length)) saida.push(no);
        }
        if (quebraPagina) { fecharListas(); saida.push({ type: 'quebraPagina' }); }
      } else if (el.localName === 'tbl') {
        fecharListas();
        saida.push(await tabela(el));
      } else if (el.localName === 'sdt') {
        fecharListas();
        saida.push(...await blocos(filhos(filho(el, 'sdtContent'))));
      } else if (el.localName === 'sectPr') {
        // configuração da seção (tratada à parte)
      } else if (el.localName === 'customXml' || el.localName === 'ins') {
        saida.push(...await blocos(filhos(el)));
      }
    }
    return saida;
  }

  const corpo = filho(docXml, 'body');
  const conteudo = await blocos(filhos(corpo));

  // página (última seção) e o que não é suportado na estrutura
  const sect = filho(corpo, 'sectPr');
  const pgSz = filho(sect, 'pgSz'), pgMar = filho(sect, 'pgMar');
  const pagina: Pagina = {
    largura: pgSz ? twipsPx(Number(attr(pgSz, 'w'))) : PAGINA_A4.largura,
    altura: pgSz ? twipsPx(Number(attr(pgSz, 'h'))) : PAGINA_A4.altura,
    margens: pgMar ? {
      topo: twipsPx(Number(attr(pgMar, 'top'))), baixo: twipsPx(Number(attr(pgMar, 'bottom'))),
      esquerda: twipsPx(Number(attr(pgMar, 'left'))), direita: twipsPx(Number(attr(pgMar, 'right'))),
    } : PAGINA_A4.margens,
  };
  const secoes = todos(corpo, 'sectPr');
  if (secoes.some((s) => filho(s, 'headerReference') || filho(s, 'footerReference'))) avisos.add('Cabeçalho e rodapé');
  if (secoes.some((s) => Number(attr(filho(s, 'cols'), 'num') ?? 1) > 1)) avisos.add('Texto em colunas');
  if (secoes.length > 1) avisos.add('Várias seções (orientação/margens diferentes por parte)');

  return { doc: { type: 'doc', content: conteudo.length ? conteudo : [{ type: 'paragraph' }] }, pagina, fontePadrao, tamanhoPadrao, avisos: [...avisos] };
}
