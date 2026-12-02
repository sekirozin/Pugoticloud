// Cliente da API do Pugoticloud. Todas as chamadas mandam x-pugoti: 1 (proteção CSRF do servidor).

export type Permissao = 'dono' | 'leitura' | 'escrita';

export interface No {
  id: string;
  paiId: string | null;
  nome: string;
  tipo: 'pasta' | 'arquivo';
  tamanho: number;
  mime: string | null;
  versaoId: string | null;
  criadoEm: number;
  modificadoEm: number;
  excluidoEm: number | null;
}

export interface Config { loginPugotilab: boolean; loginDev: boolean; urlLogin: string | null; urlSair: string | null }
export interface Eu { id: string; login: string; nome: string; raizId: string; avatar: string | null; loginDev?: boolean; administrador?: boolean }
export interface Caminho { id: string; nome: string }
export interface NoDetalhe { no: No; caminho: Caminho[]; permissao: Permissao }
export interface Pagina { itens: No[]; proximo: string | null }
export interface Versao { id: string; tamanho: number; criada_em: number; aparelho: string | null; atual: boolean }
export interface Link { id: string; expira_em: number | null; pode_enviar: number; tem_senha: number; criado_em: number }
export interface Compartilhamento { id: string; nome: string; login: string; permissao: 'leitura' | 'escrita'; criado_em: number }
export type Compartilhado = No & { donoLogin: string; donoNome: string; permissao: 'leitura' | 'escrita' };
export interface Dispositivo { id: string; nome: string; criadoEm: number; expiraEm: number | null; revogadoEm: number | null }
export interface Mudanca { seq: number; op: string; id: string; no: No | null }
export interface Bloco { sha256: string; tamanho: number }
export interface Publico { raiz: No; podeEnviar: boolean; pasta?: string; caminho?: Caminho[]; itens?: No[]; proximo?: string | null }

export class ErroApi extends Error {
  status: number;
  constructor(mensagem: string, status: number) { super(mensagem); this.status = status; }
}

export async function api<T>(metodo: string, url: string, corpo?: unknown, extra?: Record<string, string>): Promise<T> {
  const h: Record<string, string> = { 'x-pugoti': '1', ...extra };
  let body: BodyInit | undefined;
  if (corpo instanceof Blob || corpo instanceof ArrayBuffer || corpo instanceof Uint8Array) {
    h['content-type'] = 'application/octet-stream';
    body = corpo as BodyInit;
  } else if (corpo !== undefined) {
    h['content-type'] = 'application/json';
    body = JSON.stringify(corpo);
  }
  const r = await fetch(url, { method: metodo, headers: h, credentials: 'same-origin', body });
  let j: any = null;
  try { j = await r.json(); } catch { /* sem corpo */ }
  if (!r.ok) throw new ErroApi((j && j.mensagem) || 'Erro ' + r.status, r.status);
  return j as T;
}

const e = encodeURIComponent;
const q = (p: Record<string, string | number | null | undefined>) => {
  const s = new URLSearchParams();
  for (const k in p) if (p[k] !== null && p[k] !== undefined && p[k] !== '') s.set(k, String(p[k]));
  const t = s.toString();
  return t ? '?' + t : '';
};

export const urlConteudo = (id: string, o: { versao?: string; inline?: boolean } = {}) =>
  `/api/nos/${e(id)}/conteudo` + q({ versao: o.versao, inline: o.inline ? 1 : undefined });
export const urlPublicoConteudo = (token: string, id: string, inline = false) =>
  `/api/publico/${e(token)}/conteudo/${e(id)}` + q({ inline: inline ? 1 : undefined });

export const Api = {
  config: () => api<Config>('GET', '/api/config'),
  eu: () => api<Eu>('GET', '/api/eu'),
  entrarDev: (login: string) => api<unknown>('POST', '/api/auth/dev', { login }),
  sair: () => api<unknown>('POST', '/api/auth/sair'),

  no: (id: string) => api<NoDetalhe>('GET', `/api/nos/${e(id)}`),
  itens: (id: string, cursor?: string | null, limite?: number) => api<Pagina>('GET', `/api/nos/${e(id)}/itens` + q({ cursor, limite })),
  criarPasta: (paiId: string, nome: string) => api<No>('POST', `/api/nos/${e(paiId)}/pastas`, { nome }),
  renomear: (id: string, nome: string) => api<No>('PATCH', `/api/nos/${e(id)}`, { nome }),
  mover: (ids: string[], destino: string) => api<{ itens: No[] }>('POST', '/api/mover', { ids, destino }),
  copiar: (ids: string[], destino: string) => api<{ itens: No[] }>('POST', '/api/copiar', { ids, destino }),
  excluir: (ids: string[]) => api<unknown>('POST', '/api/excluir', { ids }),
  lixeira: () => api<{ itens: No[] }>('GET', '/api/lixeira'),
  restaurar: (ids: string[]) => api<{ itens: No[] }>('POST', '/api/lixeira/restaurar', { ids }),
  apagar: (ids: string[]) => api<unknown>('POST', '/api/lixeira/apagar', { ids }),
  busca: (texto: string) => api<{ itens: No[] }>('GET', '/api/busca' + q({ q: texto })),

  versoes: (id: string) => api<{ versoes: Versao[] }>('GET', `/api/nos/${e(id)}/versoes`),
  restaurarVersao: (id: string, vid: string) => api<No>('POST', `/api/nos/${e(id)}/versoes/${e(vid)}/restaurar`),

  iniciarEnvio: (c: { paiId: string; nome: string; tamanho: number; blocos: Bloco[]; versaoBase?: string; exclusivo?: boolean }) =>
    api<{ envioId: string; faltam: number[] }>('POST', '/api/envios', c),
  enviarBloco: (envioId: string, ordem: number, dados: Blob) => api<unknown>('PUT', `/api/envios/${e(envioId)}/blocos/${ordem}`, dados),
  concluirEnvio: (envioId: string, aparelho?: string) =>
    api<{ no: No; conflito: boolean }>('POST', `/api/envios/${e(envioId)}/concluir`, aparelho ? { aparelho } : {}),

  compartilhados: () => api<{ itens: Compartilhado[] }>('GET', '/api/compartilhados'),
  compartilhamentos: (id: string) => api<{ compartilhamentos: Compartilhamento[] }>('GET', `/api/nos/${e(id)}/compartilhamentos`),
  compartilhar: (id: string, login: string, permissao: 'leitura' | 'escrita') =>
    api<{ id: string }>('POST', `/api/nos/${e(id)}/compartilhamentos`, { login, permissao }),
  descompartilhar: (cid: string) => api<unknown>('DELETE', `/api/compartilhamentos/${e(cid)}`),

  mudancas: (desde: number) => api<{ seq: number; mudancas: Mudanca[] }>('GET', '/api/mudancas' + q({ desde })),

  links: (id: string) => api<{ links: Link[] }>('GET', `/api/nos/${e(id)}/links`),
  criarLink: (id: string, o: { expiraEm?: number; senha?: string; podeEnviar?: boolean }) =>
    api<{ id: string; token: string }>('POST', `/api/nos/${e(id)}/links`, o),
  revogarLink: (lid: string) => api<unknown>('DELETE', `/api/links/${e(lid)}`),

  publico: (token: string, o: { pasta?: string | null; cursor?: string | null; senha?: string | null } = {}) =>
    api<Publico>('GET', `/api/publico/${e(token)}` + q({ pasta: o.pasta, cursor: o.cursor }), undefined,
      o.senha ? { 'x-senha-link': encodeURIComponent(o.senha) } : undefined),

  dispositivos: () => api<{ dispositivos: Dispositivo[] }>('GET', '/api/desktop/dispositivos'),
  removerDispositivo: (id: string) => api<unknown>('DELETE', `/api/desktop/dispositivos/${e(id)}`),
};
