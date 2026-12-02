// Carregador do Pugoti Editor (API 1, pacote 0.2.0-beta), o mesmo módulo CodeMirror 6 do Pugotitasks/Read.
// O arquivo fica em public/vendor/ (copiado de Pugotitasks public/vendor, SHA-256 conferido pelo manifesto) e só é
// baixado quando um arquivo de texto é aberto. Atualizar: copiar de novo e trocar VERSAO pelo início do novo sha256.

export interface EditorNota {
  obter(): string;
  definir(texto: string): void;
  linguagem(): string;
  definirLinguagem(id: string): void;
  definirAssistencia(ativa: boolean, modelos?: boolean): void;
  definirCorretor(ativo: boolean): void;
  definirPlugins(ids: string[]): void;
  focar(): void;
  destruir(): void;
}

export interface OpcoesEditor {
  texto: string;
  linguagem: string;
  somenteLeitura?: boolean;
  assistencia?: boolean;
  modelos?: boolean;
  corretor?: boolean;
  plugins?: string[];
  placeholder?: string;
  aoMudar?: (texto: string) => void;
  aoSalvar?: () => void;
  aoCursor?: (c: { linha: number; coluna: number; selecionados: number }) => void;
  aoAlternarVisualizacao?: () => void;
}

export interface ModuloEditor {
  VERSAO_EDITOR: string;
  API_EDITOR: number;
  LINGUAGENS: Array<{ id: string; nome: string }>;
  normalizarLinguagem(valor: string): string;
  criarEditorNota(elemento: HTMLElement, opcoes: OpcoesEditor): EditorNota;
  realcarCodigo(codigo: string, linguagem: string): string;
}

const VERSAO = 'bb8d9a5c';
let carga: Promise<ModuloEditor> | null = null;

export function carregarEditor(): Promise<ModuloEditor> {
  carga ??= (import(/* @vite-ignore */ `/vendor/editor-notas.js?v=${VERSAO}`) as Promise<ModuloEditor>).then((m) => {
    if (m.API_EDITOR !== 1) throw new Error(`Pugoti Editor com API ${m.API_EDITOR}; esperada 1`);
    return m;
  }).catch((e) => { carga = null; throw e; });
  return carga;
}

/**
 * Monta o editor dentro de um Shadow DOM: assim o CodeMirror usa folhas de estilo construídas
 * (adoptedStyleSheets), que a CSP permite, em vez de injetar <style> (bloqueado por style-src 'self').
 * As variáveis CSS do tema atravessam a fronteira normalmente.
 */
export function montarNoShadow(host: HTMLElement, m: ModuloEditor, opcoes: OpcoesEditor): EditorNota {
  const raiz = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  raiz.replaceChildren();
  const alvo = document.createElement('div');
  alvo.className = 'alvo';
  raiz.append(alvo);
  // A altura cheia precisa valer dentro do shadow (o CSS da página não entra lá).
  if (!folhaBase) {
    folhaBase = new CSSStyleSheet();
    folhaBase.replaceSync(':host{display:block;height:100%;min-height:0}.alvo{height:100%}.cm-editor{height:100%}');
  }
  if (!raiz.adoptedStyleSheets.includes(folhaBase)) raiz.adoptedStyleSheets = [...raiz.adoptedStyleSheets, folhaBase];
  return m.criarEditorNota(alvo, opcoes);
}
let folhaBase: CSSStyleSheet | null = null;
