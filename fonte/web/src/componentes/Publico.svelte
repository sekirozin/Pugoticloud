<script lang="ts">
  import { untrack } from 'svelte';
  import { Api, ErroApi, urlPublicoConteudo, type No, type Publico } from '../api.ts';
  import { navegar } from '../estado.svelte.ts';
  import { urlRota } from '../rotas.ts';
  import { avisarErro, mensagemErro } from '../avisos.svelte.ts';
  import { baixarUrl } from '../acoes.ts';
  import { bytes, genero } from '../formato.ts';
  import { ui } from '../ui.svelte.ts';
  import ListaItens from './ListaItens.svelte';
  import Previa from './Previa.svelte';
  import Menu from './Menu.svelte';
  import Icone from '../Icone.svelte';

  let { token, pasta }: { token: string; pasta: string | null } = $props();

  let dados = $state<Publico | null>(null);
  let erro = $state<string | null>(null);
  let carregando = $state(true);
  let maisCarregando = $state(false);
  /** senha aceita pelo servidor (só em memória; nunca vai para a URL) */
  let senha = $state<string | null>(null);
  let pedirSenha = $state(false);
  let digitada = $state('');
  let erroSenha = $state<string | null>(null);
  let sel = $state<string[]>([]);

  async function carregar(tentativa: string | null = senha) {
    carregando = true;
    try {
      dados = await Api.publico(token, { pasta, senha: tentativa });
      senha = tentativa;
      pedirSenha = false;
      erro = null;
      erroSenha = null;
      digitada = '';
    } catch (e) {
      if (e instanceof ErroApi && e.status === 401) {
        pedirSenha = true;
        erroSenha = tentativa ? 'Senha incorreta.' : null;
      } else if (e instanceof ErroApi && e.status === 429) {
        if (pedirSenha) erroSenha = 'Muitas tentativas. Aguarde um minuto e tente de novo.';
        else erro = 'Muitas tentativas. Aguarde um minuto e recarregue a página.';
      } else if (e instanceof ErroApi && (e.status === 404 || e.status === 410 || e.status === 403)) {
        erro = 'Este link não existe, expirou ou foi revogado.';
      } else erro = mensagemErro(e);
    } finally {
      carregando = false;
    }
  }

  $effect(() => {
    void pasta;
    untrack(() => { sel = []; void carregar(); });
  });
  $effect(() => {
    document.title = dados ? `${dados.raiz.nome} – Pugoticloud` : 'Pugoticloud';
  });

  function entrar(e: Event) {
    e.preventDefault();
    if (digitada) void carregar(digitada);
  }

  async function carregarMais() {
    if (!dados?.proximo || maisCarregando) return;
    maisCarregando = true;
    try {
      const p = await Api.publico(token, { pasta, cursor: dados.proximo, senha });
      dados.itens = [...(dados.itens ?? []), ...(p.itens ?? [])];
      dados.proximo = p.proximo ?? null;
    } catch (e) { avisarErro(e); } finally { maisCarregando = false; }
  }

  // Com senha, o conteúdo precisa do cabeçalho x-senha-link: busca por fetch e entrega um Blob.
  async function blob(n: No): Promise<Blob> {
    const r = await fetch(urlPublicoConteudo(token, n.id, true), {
      headers: senha ? { 'x-senha-link': encodeURIComponent(senha) } : {},
      credentials: 'omit',
    });
    if (r.status === 429) throw new Error('Muitas tentativas; aguarde um minuto.');
    if (!r.ok) throw new Error('Não foi possível baixar (erro ' + r.status + ').');
    return r.blob();
  }
  async function baixar(n: No) {
    if (!senha) { baixarUrl(urlPublicoConteudo(token, n.id), n.nome); return; }
    try {
      const u = URL.createObjectURL(await blob(n));
      baixarUrl(u, n.nome);
      setTimeout(() => URL.revokeObjectURL(u), 60_000);
    } catch (e) { avisarErro(e); }
  }
  function previa(lista: No[], n: No) {
    const itens = lista.filter((i) => i.tipo === 'arquivo');
    const i = itens.findIndex((x) => x.id === n.id);
    if (i < 0) return;
    ui.previa = { itens, i, url: (x, inline) => urlPublicoConteudo(token, x.id, inline), blob: senha ? blob : undefined };
  }
  function abrir(n: No) {
    if (n.tipo === 'pasta') navegar({ tela: 'publico', token, pasta: n.id });
    else previa(dados?.itens ?? [], n);
  }
  const menu = (n: No) =>
    n.tipo === 'pasta'
      ? [{ rotulo: 'Abrir', icone: 'pasta' as const, acao: () => abrir(n) }]
      : [
          { rotulo: 'Visualizar', icone: 'info' as const, acao: () => abrir(n) },
          { rotulo: 'Baixar', icone: 'baixar' as const, acao: () => baixar(n) },
        ];
  const selecionados = $derived((dados?.itens ?? []).filter((i) => sel.includes(i.id) && i.tipo === 'arquivo'));
  const urlPasta = (id: string) => urlRota({ tela: 'publico', token, pasta: id === dados?.raiz.id ? null : id });
</script>

<div class="publico">
  <header class="topo-pub">
    <img src="/icone.svg?v=pugoti-solid-20261206" alt="" />
    <strong>Pugoticloud</strong>
    <span class="suave">· arquivo compartilhado por link</span>
  </header>

  {#if pedirSenha}
    <form class="arquivo-unico" onsubmit={entrar}>
      <Icone nome="cadeado" tam="g" />
      <h1>Este link pede senha</h1>
      <label class="campo">
        <span class="sr">Senha</span>
        <input type="password" bind:value={digitada} placeholder="Senha" autocomplete="current-password" />
      </label>
      {#if erroSenha}<p class="erro-texto">{erroSenha}</p>{/if}
      <button class="primario" type="submit" disabled={carregando || !digitada}>Entrar</button>
    </form>
  {:else if erro}
    <div class="arquivo-unico">
      <Icone nome="link" tam="g" />
      <p class="erro-texto">{erro}</p>
    </div>
  {:else if !dados}
    <div class="carregando">Carregando…</div>
  {:else if dados.raiz.tipo === 'arquivo'}
    {@const n = dados.raiz}
    <div class="arquivo-unico">
      <Icone nome={genero(n)} tam="g" />
      <h1 class="cortar">{n.nome}</h1>
      <p class="suave">{bytes(n.tamanho)}</p>
      <div class="linha">
        <button onclick={() => previa([n], n)}><Icone nome="info" tam="p" /> Visualizar</button>
        <button class="primario" onclick={() => baixar(n)}><Icone nome="baixar" tam="p" /> Baixar</button>
      </div>
    </div>
  {:else}
    <div class="cabecalho">
      <nav class="trilha" aria-label="Caminho">
        {#each dados.caminho ?? [] as c, i (c.id)}
          {#if i > 0}<span class="sep" aria-hidden="true">›</span>{/if}
          {#if i === (dados.caminho?.length ?? 0) - 1}<span class="ultimo">{c.nome}</span>
          {:else}<a href={urlPasta(c.id)}>{c.nome}</a>{/if}
        {/each}
      </nav>
      {#if selecionados.length}
        <div class="acoes">
          <button class="primario" onclick={() => selecionados.forEach(baixar)}><Icone nome="baixar" tam="p" /> Baixar {selecionados.length}</button>
        </div>
      {/if}
    </div>
    {#if !dados.itens?.length}
      <div class="vazio"><Icone nome="pasta" tam="g" /><p>Pasta vazia.</p></div>
    {:else}
      <ListaItens itens={dados.itens} bind:sel {abrir} {menu} />
      {#if dados.proximo}
        <button class="mais-itens" disabled={maisCarregando} onclick={carregarMais}>{maisCarregando ? 'Carregando…' : 'Carregar mais'}</button>
      {/if}
    {/if}
  {/if}
</div>

{#if ui.previa}<Previa />{/if}
<Menu />
