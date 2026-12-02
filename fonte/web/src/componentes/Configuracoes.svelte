<script lang="ts">
  import Icone from '../Icone.svelte';
  import { ui, alternarVisao, type Visao } from '../ui.svelte.ts';
  let painel: HTMLDialogElement;
  function mudar(visao: Visao) { if (ui.visao !== visao) alternarVisao(); }
</script>

<button class="icone" aria-label="Configurações" title="Configurações" aria-haspopup="dialog" onclick={() => painel.showModal()}><Icone nome="configuracoes" /></button>
<dialog class="configuracoes-modal" bind:this={painel} aria-label="Configurações">
  <div class="cabecalho">
    <h2>Configurações</h2>
    <button class="icone" aria-label="Fechar configurações" onclick={() => painel.close()}><Icone nome="fechar" /></button>
  </div>
  <label class="campo">
    <span>Visualização dos arquivos</span>
    <select value={ui.visao} onchange={(e) => mudar(e.currentTarget.value as Visao)}>
      <option value="lista">Lista</option>
      <option value="grade">Grade</option>
    </select>
  </label>
  <a class="conta-item" href="/dispositivos" onclick={() => painel.close()}><Icone nome="dispositivo" />Gerenciar dispositivos</a>
</dialog>
