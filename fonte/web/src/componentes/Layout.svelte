<script lang="ts">
  import { app, sair } from '../estado.svelte.ts';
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
  import MenuUsuario from './MenuUsuario.svelte';
  import BuscaGlobal from './BuscaGlobal.svelte';
  import Configuracoes from './Configuracoes.svelte';
  import { ui, TIPO_IDS } from '../ui.svelte.ts';
  import { moverPara } from '../acoes.ts';

  let menuAberto = $state(false);
  $effect(() => { void app.rota; menuAberto = false; ui.menu = null; ui.previa = null; });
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

<svelte:window onbeforeunload={antesDeFechar} />

<div class="layout">
  <header class="topo">
    <button class="icone menu-movel" title="Menu" aria-expanded={menuAberto} onclick={() => (menuAberto = !menuAberto)}><Icone nome="menu" /></button>
    <a class="marca-app" href="/"><img src="/icone.svg" alt="" /><span>Pugoticloud</span></a>
    {#if !app.online}<span class="offline" title="Sem conexão em tempo real">offline</span>{/if}
    <div class="acoes-topo">
      <BuscaGlobal />
      <a class="icone configuracoes-gatilho" href="/configuracoes" aria-label="Configurações" title="Configurações" aria-current={atual('configuracoes') ? 'page' : undefined}><Icone nome="configuracoes" /></a>
      <MenuUsuario aoSair={pedirSair} />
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
    {:else if app.rota.tela === 'configuracoes'}
      <Configuracoes />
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
