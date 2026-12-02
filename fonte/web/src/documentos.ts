// Leitor de PDF (somente leitura, pdf.js 5.4.624, a mesma versão do leitor do Read). Documentos .docx e
// planilhas abrem nos editores (escritorio.ts). Utilidades compartilhadas de busca e colunas.
import { type No } from './api.ts';

export type TipoDocumento = 'pdf';

/** Documentos e planilhas são lidos inteiros na memória do navegador; acima disso, só baixar. */
export const LIMITE_OFFICE = 60 * 1024 * 1024;

const extensao = (nome: string) => {
  const p = nome.lastIndexOf('.');
  return p > 0 ? nome.slice(p + 1).toLowerCase() : '';
};

/** Qual leitor abre o arquivo (ou null). */
export function tipoDocumento(no: Pick<No, 'tipo' | 'nome' | 'mime' | 'tamanho'>): TipoDocumento | null {
  if (no.tipo !== 'arquivo') return null;
  const ext = extensao(no.nome);
  const m = no.mime ?? '';
  if (ext === 'pdf' || m === 'application/pdf') return 'pdf';
  return null;
}

/** Nome da coluna como no Excel: 0 → A, 25 → Z, 26 → AA. */
export function nomeColuna(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** Texto normalizado para busca: minúsculas e sem acentos. */
export const normalizarBusca = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
