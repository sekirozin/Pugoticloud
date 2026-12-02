// Editores de escritório (documento .docx e planilha .xlsx), estilo Google Docs/Planilhas, no navegador.
// Contrato entre a janela (Escritorio.svelte) e cada editor, e qual arquivo abre em qual editor.
import { type No } from './api.ts';
import { LIMITE_OFFICE } from './documentos.ts';

export interface ApiEditor {
  /** Representação estável do conteúdo, para saber se mudou desde a última gravação. */
  assinatura(): string;
  /** Bytes do arquivo no formato de destino (.docx/.xlsx). */
  gerar(): Promise<Uint8Array<ArrayBuffer>>;
}

export type TipoEscritorio = 'documento' | 'planilha';

const ext = (nome: string) => { const p = nome.lastIndexOf('.'); return p > 0 ? nome.slice(p + 1).toLowerCase() : ''; };

/** Qual editor abre o arquivo (ou null). .xls/.ods abrem na planilha e são salvos como .xlsx. */
export function tipoEscritorio(no: Pick<No, 'tipo' | 'nome' | 'mime' | 'tamanho'>): TipoEscritorio | null {
  if (no.tipo !== 'arquivo' || no.tamanho > LIMITE_OFFICE) return null;
  const e = ext(no.nome);
  if (['docx', 'docm', 'dotx'].includes(e)) return 'documento';
  if (['xlsx', 'xlsm', 'xls', 'ods', 'fods', 'xlsb'].includes(e)) return 'planilha';
  return null;
}

/** Formatos que o editor sabe gravar de volta no mesmo arquivo. Os outros viram um arquivo novo. */
export function gravaNoMesmoArquivo(nome: string): boolean {
  return ['docx', 'xlsx'].includes(ext(nome));
}

/** Nome do arquivo convertido: "Planilha.ods" → "Planilha.xlsx". */
export function nomeConvertido(nome: string, tipo: TipoEscritorio): string {
  const base = nome.includes('.') ? nome.slice(0, nome.lastIndexOf('.')) : nome;
  return `${base}.${tipo === 'documento' ? 'docx' : 'xlsx'}`;
}
