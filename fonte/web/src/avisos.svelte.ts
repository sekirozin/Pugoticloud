// Avisos rápidos (toasts) e diálogos de confirmação/texto baseados em promessa.
import { ErroApi } from './api.ts';

export interface Toast { id: number; texto: string; tipo: 'info' | 'erro' }
export interface Dialogo {
  titulo: string;
  texto?: string;
  ok: string;
  perigo?: boolean;
  /** se definido, o diálogo pede um texto */
  campo?: { valor: string; rotulo: string; tipo?: 'text' | 'password'; validar?: (v: string) => string | null };
  resolver: (v: string | boolean | null) => void;
}

let seq = 0;
export const avisos = $state({ toasts: [] as Toast[], dialogo: null as Dialogo | null });

export function avisar(texto: string, tipo: Toast['tipo'] = 'info', ms = 4000) {
  const id = ++seq;
  avisos.toasts.push({ id, texto, tipo });
  setTimeout(() => fechar(id), ms);
}
export function fechar(id: number) {
  const i = avisos.toasts.findIndex((t) => t.id === id);
  if (i >= 0) avisos.toasts.splice(i, 1);
}

export function mensagemErro(e: unknown): string {
  if (e instanceof ErroApi) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}
export const avisarErro = (e: unknown) => avisar(mensagemErro(e), 'erro', 6000);

function abrir(d: Omit<Dialogo, 'resolver'>): Promise<string | boolean | null> {
  avisos.dialogo?.resolver(null);
  return new Promise((resolver) => {
    avisos.dialogo = { ...d, resolver: (v) => { avisos.dialogo = null; resolver(v); } };
  });
}

export async function confirmar(titulo: string, texto = '', ok = 'Confirmar', perigo = false): Promise<boolean> {
  return (await abrir({ titulo, texto, ok, perigo })) === true;
}

export async function perguntar(titulo: string, campo: NonNullable<Dialogo['campo']>, ok = 'OK', texto = ''): Promise<string | null> {
  const v = await abrir({ titulo, texto, ok, campo });
  return typeof v === 'string' ? v : null;
}
