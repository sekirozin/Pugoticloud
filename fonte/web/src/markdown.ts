// Markdown do Pugotitext (portado de Pugotitasks public/markdown.js, PQA-492/493).
// Tudo que vem do texto é escapado; só as tags fixas abaixo são geradas. Cores viram classes
// (.md-cor-*) em vez de style="" para respeitar a CSP. Imagens do Tasks (pugoti-image:) não existem
// aqui e ficam como texto. Links só http(s) e mailto.

const escapar = (valor = '') =>
  String(valor).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#039;');

export const CORES = ['vermelho', 'laranja', 'amarelo', 'verde', 'azul', 'roxo', 'rosa', 'cinza'] as const;

function inline(texto: string): string {
  const protegidos: string[] = [];
  const guardar = (html: string) => `\u0000${protegidos.push(html) - 1}\u0000`;
  let r = String(texto).replace(/`([^`\n]+)`/g, (_, codigo: string) => guardar(`<code>${escapar(codigo)}</code>`));
  r = r.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (original, rotulo: string, endereco: string) => {
    if (!/^(https?:\/\/|mailto:)/i.test(endereco)) return original;
    return guardar(`<a href="${escapar(endereco)}" target="_blank" rel="noopener noreferrer">${escapar(rotulo)}</a>`);
  });
  r = escapar(r)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>')
    .replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, '<em>$1</em>')
    .replace(/\$(.*?)\$/g, '<span class="md-maiusculas">$1</span>')
    .replace(/~([^~\n]+)~/g, '<span class="md-minusculas">$1</span>')
    .replace(new RegExp(`\\{(${CORES.join('|')})\\|([^{}]+)\\}`, 'g'), '<span class="md-cor md-cor-$1">$2</span>');
  return r.replace(/\u0000(\d+)\u0000/g, (_, i: string) => protegidos[Number(i)] || '');
}

// Item de caixa de tarefa ("- [ ] texto", "1. [x] texto").
const CAIXA_TAREFA = /^(\s*(?:[-*+] |\d+\. )\[)([ xX])(\]\s)/;

/** Marca ou desmarca a caixa da linha `indice` (0 = primeira) e devolve o Markdown novo, preservando as quebras
 *  originais. Devolve null se a linha não é uma caixa (o texto mudou desde o desenho) ou está num bloco ```. */
export function alternarCaixaMarkdown(markdown: string, indice: number, marcar: boolean): string | null {
  const partes = String(markdown ?? '').split(/(\r\n?|\n)/);
  if (!Number.isInteger(indice) || indice < 0 || indice * 2 >= partes.length) return null;
  let emCodigo = false;
  for (let i = 0; i < indice; i += 1) {
    const anterior = partes[i * 2];
    if (emCodigo) { if (/^```/.test(anterior)) emCodigo = false; }
    else if (/^```([^\s`]*)\s*$/.test(anterior)) emCodigo = true;
  }
  if (emCodigo) return null;
  const linha = partes[indice * 2];
  const caixa = linha.match(CAIXA_TAREFA);
  if (!caixa) return null;
  partes[indice * 2] = caixa[1] + (marcar ? 'x' : ' ') + caixa[3] + linha.slice(caixa[0].length);
  return partes.join('');
}

/** Caixas de tarefa da nota (as de blocos ``` não contam). */
export function progressoCaixas(markdown = ''): { feitas: number; total: number } {
  let feitas = 0, total = 0, emCodigo = false;
  for (const linha of String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    if (emCodigo) { if (/^```/.test(linha)) emCodigo = false; continue; }
    if (/^```([^\s`]*)\s*$/.test(linha)) { emCodigo = true; continue; }
    const caixa = linha.match(CAIXA_TAREFA);
    if (!caixa) continue;
    total += 1;
    if (caixa[2] !== ' ') feitas += 1;
  }
  return { feitas, total };
}

/** HTML do Markdown. interativo: caixas clicáveis (modo Interagir); cada caixa leva data-md-linha.
 *  Blocos de código levam data-linguagem e um botão "Copiar" (data-md-copiar). */
export function renderMarkdown(markdown = '', opcoes: { interativo?: boolean } = {}): string {
  const interativo = Boolean(opcoes.interativo);
  const linhas = String(markdown).replace(/\r\n?/g, '\n').split('\n');
  const partes: string[] = [];
  let paragrafo: string[] = [];
  let lista = null as { tipo: 'ul' | 'ol'; itens: string[] } | null;
  let codigo = null as { linhas: string[]; linguagem: string } | null;
  const bloco = (c: { linhas: string[]; linguagem: string }) =>
    `<pre data-linguagem="${escapar(c.linguagem)}"><code>${escapar(c.linhas.join('\n'))}</code><button type="button" class="md-copiar" data-md-copiar title="Copiar código">Copiar</button></pre>`;
  const fecharParagrafo = () => {
    if (paragrafo.length) partes.push(`<p>${paragrafo.map(inline).join('<br>')}</p>`);
    paragrafo = [];
  };
  const fecharLista = () => {
    if (lista) partes.push(`<${lista.tipo}>${lista.itens.join('')}</${lista.tipo}>`);
    lista = null;
  };
  for (const [indice, linha] of linhas.entries()) {
    if (codigo) {
      if (/^```/.test(linha)) { partes.push(bloco(codigo)); codigo = null; }
      else codigo.linhas.push(linha);
      continue;
    }
    const abreCodigo = linha.match(/^```([^\s`]*)\s*$/);
    if (abreCodigo) { fecharParagrafo(); fecharLista(); codigo = { linhas: [], linguagem: abreCodigo[1] || '' }; continue; }
    if (!linha.trim()) { fecharParagrafo(); fecharLista(); continue; }
    const titulo = linha.match(/^(#{1,3})\s+(.+)$/);
    if (titulo) { fecharParagrafo(); fecharLista(); const n = titulo[1].length; partes.push(`<h${n}>${inline(titulo[2])}</h${n}>`); continue; }
    if (/^\s*(---|___|\*\*\*)\s*$/.test(linha)) { fecharParagrafo(); fecharLista(); partes.push('<hr>'); continue; }
    const citacao = linha.match(/^>\s?(.*)$/);
    if (citacao) { fecharParagrafo(); fecharLista(); partes.push(`<blockquote>${inline(citacao[1])}</blockquote>`); continue; }
    const item = linha.match(/^\s*([-*+] |\d+\. )(.*)$/);
    if (item) {
      fecharParagrafo();
      const tipo = /\d/.test(item[1][0]) ? 'ol' : 'ul';
      if (lista?.tipo !== tipo) { fecharLista(); lista = { tipo, itens: [] }; }
      const tarefa = item[2].match(/^\[([ xX])\]\s+(.*)$/);
      lista!.itens.push(tarefa
        ? `<li class="md-tarefa"><input type="checkbox" data-md-linha="${indice}"${interativo ? '' : ' disabled'}${tarefa[1].toLowerCase() === 'x' ? ' checked' : ''}><span>${inline(tarefa[2])}</span></li>`
        : `<li>${inline(item[2])}</li>`);
      continue;
    }
    fecharLista();
    paragrafo.push(linha);
  }
  if (codigo) partes.push(bloco(codigo));
  fecharParagrafo();
  fecharLista();
  return partes.join('');
}
