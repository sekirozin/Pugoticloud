// Rotas do app por pathname (o servidor devolve index.html para qualquer GET sem extensão fora de /api e /assets).

export type Rota =
  | { tela: 'pasta'; id: string | null }      // null = raiz do usuário
  | { tela: 'compartilhados' }
  | { tela: 'lixeira' }
  | { tela: 'busca'; q: string }
  | { tela: 'dispositivos' }
  | { tela: 'configuracoes' }
  | { tela: 'publico'; token: string; pasta: string | null };

const d = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const e = encodeURIComponent;

export function lerRota(pathname: string, search = ''): Rota {
  const p = pathname.replace(/\/+$/, '').split('/').filter(Boolean);
  const qs = new URLSearchParams(search);
  switch (p[0]) {
    case 'pasta': return { tela: 'pasta', id: p[1] ? d(p[1]) : null };
    case 'compartilhados': return { tela: 'compartilhados' };
    case 'lixeira': return { tela: 'lixeira' };
    case 'busca': return { tela: 'busca', q: qs.get('q') ?? '' };
    case 'dispositivos': return { tela: 'dispositivos' };
    case 'configuracoes': return { tela: p[1] === 'dispositivos' ? 'dispositivos' : 'configuracoes' };
    case 'l': if (p[1]) return { tela: 'publico', token: d(p[1]), pasta: p[2] ? d(p[2]) : null }; break;
  }
  return { tela: 'pasta', id: null };
}

export function urlRota(r: Rota): string {
  switch (r.tela) {
    case 'pasta': return r.id ? `/pasta/${e(r.id)}` : '/';
    case 'compartilhados': return '/compartilhados';
    case 'lixeira': return '/lixeira';
    case 'busca': return r.q ? `/busca?q=${e(r.q)}` : '/busca';
    case 'dispositivos': return '/configuracoes/dispositivos';
    case 'configuracoes': return '/configuracoes';
    case 'publico': return `/l/${e(r.token)}` + (r.pasta ? `/${e(r.pasta)}` : '');
  }
}

/** URL absoluta de um link público, para copiar. */
export const urlLinkPublico = (origem: string, token: string) => origem + urlRota({ tela: 'publico', token, pasta: null });
