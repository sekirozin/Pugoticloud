<script lang="ts">
  import { app, sair } from '../estado.svelte.ts';
  import { urlRota, type Rota } from '../rotas.ts';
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
  import Pugotitext from './Pugotitext.svelte';
  import Documento from './Documento.svelte';
  import Escritorio from './Escritorio.svelte';
  import Detalhes from './Detalhes.svelte';
  import DialogoMover from './DialogoMover.svelte';
  import Menu from './Menu.svelte';
  import MenuUsuario from './MenuUsuario.svelte';
  import BuscaGlobal from './BuscaGlobal.svelte';
  import Configuracoes from './Configuracoes.svelte';
  import { ui, TIPO_IDS } from '../ui.svelte.ts';
  import { moverPara } from '../acoes.ts';

  let menuAberto = $state(false);
  let ultimaRotaArquivos = $state<Rota>({ tela: 'pasta', id: null });
  const atual = (t: string) => app.rota.tela === t;
  const emConfiguracoes = $derived(app.rota.tela === 'configuracoes' || app.rota.tela === 'dispositivos');
  const urlVoltar = $derived(urlRota(ultimaRotaArquivos));
  $effect(() => {
    const r = app.rota;
    if (r.tela !== 'configuracoes' && r.tela !== 'dispositivos') ultimaRotaArquivos = r;
    menuAberto = false;
    ui.menu = null;
    ui.previa = null;
  });
  async function pedirSair() {
    if (temPendentes() && !(await confirmar('Sair agora?', 'Há envios em andamento que serão interrompidos.', 'Sair', true))) return;
    await sair();
  }
  const antesDeFechar = (e: BeforeUnloadEvent) => { if (temPendentes()) e.preventDefault(); };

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

<div class="layout" class:menu-expandido={menuAberto}>
  <header class="topo">
    <button class="icone menu-lateral-gatilho" title={menuAberto ? 'Recolher menu' : 'Expandir menu'} aria-label="Menu" aria-controls="menu-lateral" aria-expanded={menuAberto} onclick={() => (menuAberto = !menuAberto)}><Icone nome="menu" /></button>
    <a class="marca-app" href="/"><img src="/icone.svg?v=pugoti-solid-20261206" alt="" /><span>Pugoticloud</span></a>
    {#if !app.online}<span class="offline" title="Sem conexão em tempo real">offline</span>{/if}
    <div class="acoes-topo">
      <BuscaGlobal />
      <a class="icone configuracoes-gatilho" href={emConfiguracoes ? urlVoltar : '/configuracoes'} aria-label="Configurações" title={emConfiguracoes ? 'Voltar aos arquivos' : 'Configurações'} aria-current={emConfiguracoes ? 'page' : undefined}><Icone nome="configuracoes" /></a>
      <MenuUsuario aoSair={pedirSair} />
    </div>
  </header>

  <nav id="menu-lateral" class="lateral" class:aberta={menuAberto} aria-label={emConfiguracoes ? 'Configurações' : 'Navegação'}>
    {#if emConfiguracoes}
      <a href={urlVoltar} aria-label="Voltar aos arquivos" title="Voltar aos arquivos"><Icone nome="esq" /> <span class="lateral-rotulo">Voltar aos arquivos</span></a>
      <h2 class="lateral-titulo">Configurações</h2>
      <a href="/configuracoes" class:atual={atual('configuracoes')} aria-current={atual('configuracoes') ? 'page' : undefined} aria-label="Aparência" title="Aparência"><Icone nome="grade" /> <span class="lateral-rotulo">Aparência</span></a>
      <a href="/configuracoes/dispositivos" class:atual={atual('dispositivos')} aria-current={atual('dispositivos') ? 'page' : undefined} aria-label="Dispositivos" title="Dispositivos"><Icone nome="dispositivo" /> <span class="lateral-rotulo">Dispositivos</span></a>
    {:else}
    <a href="/" class:atual={atual('pasta')} class:alvo={alvoRaiz}
      ondragover={sobreRaiz} ondragleave={() => (alvoRaiz = false)} ondrop={soltouRaiz} aria-label="Meus arquivos" title="Meus arquivos"><Icone nome="pasta" /> <span class="lateral-rotulo">Meus arquivos</span></a>
    <a href="/compartilhados" class:atual={atual('compartilhados')} aria-label="Compartilhados comigo" title="Compartilhados comigo"><Icone nome="compartilhar" /> <span class="lateral-rotulo">Compartilhados comigo</span></a>
    <a href="/lixeira" class:atual={atual('lixeira')} aria-label="Lixeira" title="Lixeira"><Icone nome="lixeira" /> <span class="lateral-rotulo">Lixeira</span></a>
    {/if}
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
{#if ui.documento}{#key ui.documento.no.id}<Documento />{/key}{/if}
{#if ui.escritorio}{#key ui.escritorio.no.id}<Escritorio />{/key}{/if}
{#if ui.editor}{#key ui.editor.no.id}<Pugotitext />{/key}{/if}
<Menu />
