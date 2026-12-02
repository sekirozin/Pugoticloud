// Cache de pastas no padrão stale-while-revalidate (como SWR/TanStack Query): a pasta já vista aparece na
// hora e é revalidada em segundo plano. Pré-carregamento ao passar o mouse (como instant.page / <Link> do
// Next.js) deixa a próxima pasta pronta antes do clique. Só memória: some ao recarregar a página.
import { Api, type No, type NoDetalhe } from './api.ts';

export interface Pasta { det: NoDetalhe; itens: No[]; proximo: string | null; em: number }
type Caminho = Array<{ id: string; nome: string }>;

const MAX = 60;
/** Pré-carga dentro deste prazo não busca de novo. */
const FRESCO_MS = 15_000;

const cache = new Map<string, Pasta>();
const voando = new Map<string, Promise<Pasta>>();
const dicas = new Map<string, Caminho>();

export function lerPasta(id: string): Pasta | undefined {
  const p = cache.get(id);
  if (p) { cache.delete(id); cache.set(id, p); } // LRU: mais recente no fim
  return p;
}

export function gravarPasta(id: string, p: Omit<Pasta, 'em'> & { em?: number }) {
  cache.delete(id);
  cache.set(id, { ...p, em: p.em ?? Date.now() });
  while (cache.size > MAX) cache.delete(cache.keys().next().value!);
}

/** Busca a pasta (dados + primeira página), reaproveitando uma busca igual em andamento. */
export function buscarPasta(id: string, limite?: number): Promise<Pasta> {
  const chave = `${id}:${limite ?? ''}`;
  const ja = voando.get(chave);
  if (ja) return ja;
  const p = Promise.all([Api.no(id), Api.itens(id, null, limite)])
    .then(([det, pg]) => {
      const r = { det, itens: pg.itens, proximo: pg.proximo, em: Date.now() };
      gravarPasta(id, r);
      return r;
    })
    .finally(() => voando.delete(chave));
  voando.set(chave, p);
  return p;
}

/** Pré-carrega em segundo plano, sem erro visível. */
export function preCarregar(id: string) {
  const p = cache.get(id);
  if ((p && Date.now() - p.em < FRESCO_MS) || voando.has(`${id}:`)) return;
  buscarPasta(id).catch(() => {});
}

/** Caminho provisório (pasta de origem + nome clicado) para a trilha aparecer antes da resposta. */
export function dicaCaminho(id: string, caminho: Caminho) { dicas.set(id, caminho); }
export function lerDica(id: string): Caminho | undefined { return cache.get(id)?.det.caminho ?? dicas.get(id); }

// Mudanças de outros aparelhos não descartam o cache: a pasta aparece como estava e a revalidação ao abrir
// traz o novo em seguida (stale-while-revalidate). Ações desta aba limpam tudo via recarregar().
export function limparPastas() { cache.clear(); dicas.clear(); }
