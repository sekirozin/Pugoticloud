// Ações compartilhadas entre a barra lateral e as telas.
import { Api, type No } from './api.ts';
import { app } from './estado.svelte.ts';
import { avisar, avisarErro, perguntar } from './avisos.svelte.ts';
import { nomeInvalido } from './formato.ts';

/** Pasta onde "Novo" e "Enviar" agem: a pasta aberta ou a raiz do usuário. */
export function pastaAlvo(): string | null {
  if (app.rota.tela === 'pasta') return app.rota.id ?? app.eu?.raizId ?? null;
  return app.eu?.raizId ?? null;
}

export function recarregar() { app.versao++; }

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
