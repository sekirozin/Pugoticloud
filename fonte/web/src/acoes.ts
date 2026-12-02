// Ações compartilhadas entre a barra lateral e as telas.
import { Api, urlConteudo, type No } from './api.ts';
import { limparPastas } from './pastas-cache.ts';
import { app, navegar } from './estado.svelte.ts';
import { avisar, avisarErro, confirmar, perguntar } from './avisos.svelte.ts';
import { nomeInvalido, plural } from './formato.ts';
import { ui, type Aba, type ItemMenu } from './ui.svelte.ts';
import { editavel, salvarTexto } from './texto.ts';
import { tipoDocumento } from './documentos.ts';
import { tipoEscritorio, type TipoEscritorio } from './escritorio.ts';
import { salvarDados } from './texto.ts';

/** Depois de uma ação local: não se sabe quais pastas mudaram, então o cache de pastas é descartado. */
export function recarregar() { limparPastas(); app.ultimas = null; app.versao++; }

export async function novaPasta(paiId: string): Promise<No | null> {
  const nome = await perguntar('Nova pasta', { valor: 'Nova pasta', rotulo: 'Nome', validar: nomeInvalido }, 'Criar');
  if (nome === null) return null;
  try {
    const no = await Api.criarPasta(paiId, nome);
    avisar(`Pasta “${no.nome}” criada.`);
    recarregar();
    return no;
  } catch (e) { avisarErro(e); return null; }
}

/** Baixa um arquivo pela URL (o navegador decide pelo Content-Disposition). */
export function baixarUrl(url: string, nome = '') {
  const a = document.createElement('a');
  a.href = url; a.download = nome; a.rel = 'noopener';
  document.body.append(a); a.click(); a.remove();
}

export async function renomear(no: No): Promise<boolean> {
  const nome = await perguntar('Renomear', { valor: no.nome, rotulo: 'Novo nome', validar: nomeInvalido }, 'Renomear');
  if (nome === null || nome === no.nome) return false;
  try {
    await Api.renomear(no.id, nome);
    recarregar();
    return true;
  } catch (e) { avisarErro(e); return false; }
}

/** Manda itens para a lixeira, com confirmação. */
export async function excluir(itens: No[]): Promise<boolean> {
  if (!itens.length) return false;
  const alvo = itens.length === 1 ? `“${itens[0].nome}”` : plural(itens.length, 'item', 'itens');
  if (!(await confirmar(`Excluir ${alvo}?`, 'Os itens vão para a lixeira e podem ser restaurados depois.', 'Excluir', true))) return false;
  try {
    await Api.excluir(itens.map((i) => i.id));
    avisar(itens.length === 1 ? 'Item movido para a lixeira.' : `${plural(itens.length, 'item', 'itens')} movidos para a lixeira.`);
    recarregar();
    return true;
  } catch (e) { avisarErro(e); return false; }
}

export async function moverPara(ids: string[], destino: string): Promise<boolean> {
  if (!ids.length || ids.includes(destino)) return false;
  try {
    await Api.mover(ids, destino);
    avisar(ids.length === 1 ? 'Item movido.' : `${plural(ids.length, 'item', 'itens')} movidos.`);
    recarregar();
    return true;
  } catch (e) { avisarErro(e); return false; }
}

export const baixar = (no: No) => baixarUrl(urlConteudo(no.id), no.nome);

/** Abre a prévia dos arquivos de uma lista, começando em `no`. */
export function abrirPrevia(lista: No[], no: No) {
  const itens = lista.filter((i) => i.tipo === 'arquivo');
  const i = itens.findIndex((x) => x.id === no.id);
  if (i < 0) return;
  ui.previa = { itens, i, url: (n, inline) => urlConteudo(n.id, { inline }) };
}

// ---------- Pugotitext ----------

export function abrirEditor(no: No, escrita: boolean) {
  ui.editor = { no, somenteLeitura: !escrita };
}

/** Abre um arquivo: texto no Pugotitext; .docx e planilhas nos editores; PDF no leitor; o resto na prévia. */
export function abrirArquivo(lista: No[], no: No, escrita: boolean) {
  const escritorio = tipoEscritorio(no);
  const tipo = tipoDocumento(no);
  if (editavel(no)) abrirEditor(no, escrita);
  else if (escritorio) ui.escritorio = { no, tipo: escritorio, somenteLeitura: !escrita };
  else if (tipo) ui.documento = { no, tipo };
  else abrirPrevia(lista, no);
}

/** "Novo documento"/"Nova planilha": cria o arquivo vazio na pasta e abre no editor. */
export async function novoEscritorio(paiId: string, nomesNaPasta: string[], tipo: TipoEscritorio): Promise<No | null> {
  const nomes = new Set(nomesNaPasta.map((n) => n.toLowerCase()));
  const ext = tipo === 'documento' ? '.docx' : '.xlsx';
  const base = tipo === 'documento' ? 'Documento sem título' : 'Planilha sem título';
  let sugestao = base + ext;
  for (let i = 2; nomes.has(sugestao.toLowerCase()); i++) sugestao = `${base} (${i})${ext}`;
  const nome = await perguntar(tipo === 'documento' ? 'Novo documento' : 'Nova planilha', {
    valor: sugestao, rotulo: 'Nome',
    validar: (v) => nomeInvalido(v) ?? (nomes.has(v.trim().toLowerCase()) || nomes.has((v.trim() + ext).toLowerCase()) ? 'Já existe um item com esse nome nesta pasta' : null),
  }, 'Criar');
  if (nome === null) return null;
  const final = nome.toLowerCase().endsWith(ext) ? nome : nome + ext;
  try {
    const bytes = tipo === 'documento' ? await (await import('./docx-exportar.ts')).docxVazio() : await (await import('./planilha-xlsx.ts')).xlsxVazio();
    const { no } = await salvarDados({ paiId, nome: final, dados: new Uint8Array(bytes), exclusivo: true, aparelho: 'Pugoticloud Office' });
    recarregar();
    ui.escritorio = { no, tipo, somenteLeitura: false };
    return no;
  } catch (e) { avisarErro(e); return null; }
}

/** Itens do menu "Novo" do cabeçalho da pasta. */
export function menuNovo(paiId: string, nomesNaPasta: () => string[]): ItemMenu[] {
  return [
    { rotulo: 'Documento', icone: 'documento', acao: () => novoEscritorio(paiId, nomesNaPasta(), 'documento') },
    { rotulo: 'Planilha', icone: 'planilha', acao: () => novoEscritorio(paiId, nomesNaPasta(), 'planilha') },
    { rotulo: 'Texto ou código (.txt, .md, .py…)', icone: 'texto', acao: () => novoArquivo(paiId, nomesNaPasta()), sep: true },
  ];
}

export function abrirLeitor(no: No): boolean {
  const tipo = tipoDocumento(no);
  if (tipo) ui.documento = { no, tipo };
  return !!tipo;
}

const sugestaoNome = (nomes: Set<string>) => {
  for (let i = 1; ; i++) {
    const n = i === 1 ? 'Novo documento.txt' : `Novo documento (${i}).txt`;
    if (!nomes.has(n.toLowerCase())) return n;
  }
};

/** Cria um arquivo de texto vazio (o nome define o tipo: .txt, .md, .py…) e abre no Pugotitext. */
export async function novoArquivo(paiId: string, nomesNaPasta: string[]): Promise<No | null> {
  const nomes = new Set(nomesNaPasta.map((n) => n.toLowerCase()));
  const nome = await perguntar('Novo arquivo', {
    valor: sugestaoNome(nomes),
    rotulo: 'Nome com extensão (.txt, .md, .py, .json…)',
    validar: (v) => nomeInvalido(v) ?? (nomes.has(v.trim().toLowerCase()) ? 'Já existe um item com esse nome nesta pasta' : null),
  }, 'Criar');
  if (nome === null) return null;
  try {
    const { no, conflito } = await salvarTexto({ paiId, nome, texto: '', exclusivo: true });
    if (conflito) avisar(`Outro item com esse nome apareceu agora; o arquivo foi criado como “${no.nome}”.`, 'erro', 8000);
    recarregar();
    abrirEditor(no, true);
    return no;
  } catch (e) { avisarErro(e); return null; }
}

export function abrirDetalhes(no: No, aba: Aba = 'info', dono = true) {
  ui.detalhes = { no, aba, dono };
}

// ---------- copiar, recortar e colar ----------

const qtd = (n: number) => plural(n, 'item', 'itens');

export function copiar(itens: No[], origem: string | null) {
  if (!itens.length) return;
  ui.transferencia = { ids: itens.map((i) => i.id), modo: 'copiar', origem };
  avisar(itens.length === 1 ? `“${itens[0].nome}” copiado. Use Ctrl+V para colar.` : `${qtd(itens.length)} copiados. Use Ctrl+V para colar.`);
}

export function recortar(itens: No[], origem: string | null) {
  if (!itens.length) return;
  ui.transferencia = { ids: itens.map((i) => i.id), modo: 'recortar', origem };
  avisar(itens.length === 1 ? `“${itens[0].nome}” recortado. Use Ctrl+V para colar.` : `${qtd(itens.length)} recortados. Use Ctrl+V para colar.`);
}

/** Cola o que está na área de transferência em `destino`. Recortar vira mover (e esvazia a área); copiar pode repetir. */
export async function colar(destino: string): Promise<boolean> {
  const t = ui.transferencia;
  if (!t) return false;
  if (t.modo === 'recortar') {
    if (t.origem === destino) { ui.transferencia = null; return false; }
    const ok = await moverPara(t.ids, destino);
    if (ok) ui.transferencia = null;
    return ok;
  }
  try {
    const r = await Api.copiar(t.ids, destino);
    avisar(r.itens.length === 1 ? `“${r.itens[0].nome}” colado.` : `${qtd(r.itens.length)} colados.`);
    recarregar();
    return true;
  } catch (e) { avisarErro(e); return false; }
}

/** Itens comuns do menu de contexto de um item que o usuário pode alterar.
 *  `grupo` são os itens selecionados quando o clique foi num deles (ações em lote). */
export function menuItem(no: No, lista: No[], o: { escrita: boolean; dono: boolean; origem: string | null; grupo?: No[] }): ItemMenu[] {
  const grupo = o.grupo && o.grupo.some((g) => g.id === no.id) ? o.grupo : [no];
  const m: ItemMenu[] = [];
  if (no.tipo === 'pasta') m.push({ rotulo: 'Abrir', icone: 'pasta', acao: () => navegar({ tela: 'pasta', id: no.id }) });
  else {
    if (editavel(no)) m.push({ rotulo: o.escrita ? 'Editar no Pugotitext' : 'Abrir no Pugotitext', icone: 'texto', acao: () => abrirEditor(no, o.escrita) });
    if (tipoDocumento(no)) m.push({ rotulo: 'Abrir no leitor', icone: 'olho', acao: () => abrirLeitor(no) });
    const esc = tipoEscritorio(no);
    if (esc) m.push({ rotulo: o.escrita ? `Editar ${esc === 'documento' ? 'documento' : 'planilha'}` : 'Abrir', icone: esc, acao: () => (ui.escritorio = { no, tipo: esc, somenteLeitura: !o.escrita }) });
    m.push({ rotulo: 'Visualizar', icone: 'info', acao: () => abrirPrevia(lista, no) });
    m.push({ rotulo: 'Baixar', icone: 'baixar', acao: () => baixar(no) });
  }
  if (o.dono) {
    m.push({ rotulo: 'Compartilhar', icone: 'compartilhar', acao: () => abrirDetalhes(no, 'compartilhar'), sep: true });
    m.push({ rotulo: 'Link público', icone: 'link', acao: () => abrirDetalhes(no, 'links') });
  }
  if (o.dono) {
    m.push({ rotulo: 'Copiar', icone: 'copiar', acao: () => copiar(grupo, o.origem), sep: true });
    m.push({ rotulo: 'Recortar', icone: 'recortar', acao: () => recortar(grupo, o.origem) });
    if (no.tipo === 'pasta' && ui.transferencia) m.push({ rotulo: 'Colar dentro', icone: 'colar', acao: () => colar(no.id) });
  }
  if (o.escrita) {
    if (grupo.length === 1) m.push({ rotulo: 'Renomear', icone: 'renomear', acao: () => renomear(no), sep: true });
    m.push({ rotulo: 'Mover', icone: 'mover', acao: () => (ui.mover = { ids: grupo.map((g) => g.id), origem: o.origem }), sep: grupo.length > 1 });
  }
  if (no.tipo === 'arquivo') m.push({ rotulo: 'Versões', icone: 'versoes', acao: () => abrirDetalhes(no, 'versoes', o.dono) });
  m.push({ rotulo: 'Detalhes', icone: 'info', acao: () => abrirDetalhes(no, 'info', o.dono) });
  if (o.escrita) m.push({ rotulo: 'Excluir', icone: 'lixeira', acao: () => excluir(grupo), perigo: true, sep: true });
  return m;
}
