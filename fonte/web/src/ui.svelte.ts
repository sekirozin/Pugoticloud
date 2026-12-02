// Estado das camadas sobrepostas (prévia, painel de detalhes, mover e menu de contexto).
import { type No } from './api.ts';
import { type NomeIcone } from './Icone.svelte';
import { type TipoDocumento } from './documentos.ts';

export type Aba = 'info' | 'versoes' | 'links' | 'compartilhar';

export interface ItemMenu {
  rotulo: string;
  icone: NomeIcone;
  acao: () => void;
  perigo?: boolean;
  /** linha separadora antes do item */
  sep?: boolean;
}

/** Tipo do dataTransfer usado ao arrastar itens da própria nuvem (mover). */
export const TIPO_IDS = 'application/x-pugoti-ids';

export type Visao = 'lista' | 'grade';
function visaoSalva(): Visao {
  try { return localStorage.getItem('pcl-visao') === 'grade' ? 'grade' : 'lista'; } catch { return 'lista'; }
}

export const ui = $state({
  /** lista ou grade; mesma chave da versão anterior em produção */
  visao: visaoSalva(),
  /** prévia em tela cheia; url monta o endereço do conteúdo (privado ou de link público).
   *  blob, quando existe, busca o conteúdo por fetch (links com senha mandam cabeçalho). */
  previa: null as { itens: No[]; i: number; url: (n: No, inline: boolean) => string; blob?: (n: No) => Promise<Blob> } | null,
  detalhes: null as { no: No; aba: Aba; dono: boolean } | null,
  mover: null as { ids: string[]; origem: string | null } | null,
  menu: null as { x: number; y: number; itens: ItemMenu[] } | null,
  /** editor de documento (.docx) ou planilha (.xlsx), estilo Google Docs/Planilhas */
  escritorio: null as { no: No; tipo: 'documento' | 'planilha'; somenteLeitura: boolean } | null,
  /** leitor de PDF, planilha ou Word (somente leitura) */
  documento: null as { no: No; tipo: TipoDocumento } | null,
  /** arquivo de texto aberto no Pugotitext */
  editor: null as { no: No; somenteLeitura: boolean } | null,
  /** área de transferência interna (Ctrl+C / Ctrl+X → Ctrl+V) */
  transferencia: null as { ids: string[]; modo: 'copiar' | 'recortar'; origem: string | null } | null,
});

export function abrirMenu(e: MouseEvent | { x: number; y: number }, itens: ItemMenu[]) {
  const x = 'clientX' in e ? e.clientX : e.x;
  const y = 'clientY' in e ? e.clientY : e.y;
  ui.menu = { x, y, itens };
}

/** Abre o menu logo abaixo de um botão (o "⋮" de cada linha). */
export function menuDoBotao(e: MouseEvent, itens: ItemMenu[]) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  ui.menu = { x: r.right, y: r.bottom + 4, itens };
}

export function alternarVisao() {
  ui.visao = ui.visao === 'lista' ? 'grade' : 'lista';
  try { localStorage.setItem('pcl-visao', ui.visao); } catch { /* modo privado */ }
}
