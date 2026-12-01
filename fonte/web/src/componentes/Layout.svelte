<script lang="ts">
  import { untrack } from 'svelte';
  import { app, navegar, sair } from '../estado.svelte.ts';
  import { temPendentes } from '../envios.svelte.ts';
  import { confirmar } from '../avisos.svelte.ts';
  import Icone from '../Icone.svelte';
  import Explorador from './Explorador.svelte';
  import Compartilhados from './Compartilhados.svelte';
  import Lixeira from './Lixeira.svelte';
  import Busca from './Busca.svelte';
  import Dispositivos from './Dispositivos.svelte';
  import PainelEnvios from './PainelEnvios.svelte';
  import Previa from './Previa.svelte';
  import Detalhes from './Detalhes.svelte';
  import DialogoMover from './DialogoMover.svelte';
  import Menu from './Menu.svelte';
  import { ui, TIPO_IDS } from '../ui.svelte.ts';
  import { moverPara } from '../acoes.ts';

  let menuAberto = $state(false);
  let texto = $state(app.rota.tela === 'busca' ? app.rota.q : '');

  // Trocar de tela fecha menu lateral, menu de contexto e prévia.
  $effect(() => { void app.rota; menuAberto = false; ui.menu = null; ui.previa = null; });
  let campoBusca = $state<HTMLInputElement | null>(null);

  // Mantém o campo em dia quando a rota muda por fora (voltar/avançar, links); não mexe enquanto se digita.
  $effect(() => {
    const r = app.rota;
    untrack(() => {
      if (r.tela !== 'busca') { if (document.activeElement !== campoBusca) texto = ''; }
      else if (texto.trim() !== r.q) texto = r.q;
    });
  });

  // Busca enquanto digita (250 ms), como na versão em produção; vazio volta para Meus arquivos.
  let espera: ReturnType<typeof setTimeout> | undefined;
  function digitou() {
    clearTimeout(espera);
    espera = setTimeout(irBusca, 250);
  }
  function irBusca() {
    const q = texto.trim();
    if (q) navegar({ tela: 'busca', q }, app.rota.tela === 'busca');
    else if (app.rota.tela === 'busca') navegar({ tela: 'pasta', id: null });
  }
  function buscar(e: Event) {
    e.preventDefault();
    clearTimeout(espera);
    irBusca();
  }
  function teclaBusca(e: KeyboardEvent) {
    if (e.key === 'Escape') { e.preventDefault(); campoBusca?.blur(); }
  }
  function atalho(e: KeyboardEvent) {
    if (e.defaultPrevented || (e.target as Element).closest('input, textarea, select, [contenteditable]')) return;
    if (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) { e.preventDefault(); campoBusca?.focus(); }
  }
  async function pedirSair() {
    if (temPendentes() && !(await confirmar('Sair agora?', 'Há envios em andamento que serão interrompidos.', 'Sair', true))) return;
    await sair();
  }
  const antesDeFechar = (e: BeforeUnloadEvent) => { if (temPendentes()) e.preventDefault(); };
  const atual = (t: string) => app.rota.tela === t;

  // Arrastar itens para "Meus arquivos" move para a raiz.
  let alvoRaiz = $state(false);
  function sobreRaiz(e: DragEvent) {
    if (!e.dataTransfer?.types.includes(TIPO_IDS)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    alvoRaiz = true;
  }
  function soltouRaiz(e: DragEvent) {
    alvoRaiz = false;
    const ids = e.dataTransfer?.getData(TIPO_IDS);
    const raiz = app.eu?.raizId;
    if (!ids || !raiz) return;
    e.preventDefault();
    void moverPara(JSON.parse(ids) as string[], raiz);
  }
</script>

<svelte:window onbeforeunload={antesDeFechar} onkeydown={atalho} />

<div class="layout">
  <header class="topo">
    <button class="icone menu-movel" title="Menu" aria-expanded={menuAberto} onclick={() => (menuAberto = !menuAberto)}><Icone nome="menu" /></button>
    <a class="marca-app" href="/"><img src="/icone.svg" alt="" /><span>Pugoticloud</span></a>
    <form class="busca" role="search" onsubmit={buscar}>
      <Icone nome="busca" tam="p" />
      <input bind:this={campoBusca} type="search" placeholder="Buscar arquivos e pastas" aria-label="Buscar"
        bind:value={texto} oninput={digitou} onkeydown={teclaBusca} />
      <kbd>/</kbd>
    </form>
    {#if !app.online}<span class="offline" title="Sem conexão em tempo real">offline</span>{/if}
    <div class="usuario">
      <span class="avatar">
        {#if app.eu?.avatar}<img src={app.eu.avatar} alt="" />{:else}{(app.eu?.nome || app.eu?.login || '?').slice(0, 1).toUpperCase()}{/if}
      </span>
      <span class="nome cortar">{app.eu?.nome || app.eu?.login}</span>
      <button class="icone" title="Sair" onclick={pedirSair}><Icone nome="sair" /></button>
    </div>
  </header>

  <nav class="lateral" class:aberta={menuAberto} aria-label="Navegação">
    <a href="/" class:atual={atual('pasta')} class:alvo={alvoRaiz}
      ondragover={sobreRaiz} ondragleave={() => (alvoRaiz = false)} ondrop={soltouRaiz}><Icone nome="pasta" /> Meus arquivos</a>
    <a href="/compartilhados" class:atual={atual('compartilhados')}><Icone nome="compartilhar" /> Compartilhados comigo</a>
    <a href="/dispositivos" class:atual={atual('dispositivos')}><Icone nome="dispositivo" /> Dispositivos</a>
    <a href="/lixeira" class:atual={atual('lixeira')}><Icone nome="lixeira" /> Lixeira</a>
  </nav>

  <main class="conteudo">
    {#if app.rota.tela === 'pasta'}
      {#key app.rota.id}<Explorador id={app.rota.id ?? app.eu?.raizId ?? ''} />{/key}
    {:else if app.rota.tela === 'compartilhados'}
      <Compartilhados />
    {:else if app.rota.tela === 'lixeira'}
      <Lixeira />
    {:else if app.rota.tela === 'busca'}
      <Busca q={app.rota.q} />
    {:else if app.rota.tela === 'dispositivos'}
      <Dispositivos />
    {/if}
  </main>
</div>
<PainelEnvios />
{#if ui.detalhes}<Detalhes />{/if}
{#if ui.mover}<DialogoMover />{/if}
{#if ui.previa}<Previa />{/if}
<Menu />
