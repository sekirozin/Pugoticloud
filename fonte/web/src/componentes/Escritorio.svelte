<script lang="ts">
  // Janela dos editores de documento e planilha (estilo Google Docs/Planilhas). Cuida do que é comum:
  // título, status ("Salvo", "Salvando…"), salvamento automático, Ctrl+S, aviso do que se perde ao salvar,
  // conversão de .xls/.ods para .xlsx, Voltar/fechar salvando. Montada só enquanto ui.escritorio existe.
  import { onDestroy } from 'svelte';
  import { urlConteudo, type No } from '../api.ts';
  import { ui } from '../ui.svelte.ts';
  import { avisar, avisarErro, confirmar, mensagemErro } from '../avisos.svelte.ts';
  import { baixar, recarregar } from '../acoes.ts';
  import { aoFechar } from '../camadas.svelte.ts';
  import { salvarDados } from '../texto.ts';
  import { gravaNoMesmoArquivo, nomeConvertido, type ApiEditor } from '../escritorio.ts';
  import Icone from '../Icone.svelte';

  const AUTO_SALVAR_MS = 10_000;
  const pedido = ui.escritorio!;
  const tipo = pedido.tipo;
  const somenteLeitura = pedido.somenteLeitura;
  let no = $state<No>(pedido.no);
  let converter = $state(!gravaNoMesmoArquivo(pedido.no.nome));

  let api: ApiEditor | null = null;
  let ultima = '';
  let status = $state<'carregando' | 'salvo' | 'pendente' | 'salvando' | 'erro'>('carregando');
  let avisos = $state<string[]>([]);
  let aceitouPerda = $state(false);
  let temporizador: ReturnType<typeof setTimeout> | null = null;

  // Carregado uma vez só: depois de salvar, `no` muda e o editor não deve recarregar.
  const nomeInicial = pedido.no.nome;
  const carregamento = Promise.all([
    fetch(urlConteudo(pedido.no.id), { credentials: 'same-origin' }).then((r) => {
      if (!r.ok) throw new Error(`erro ${r.status} ao baixar o arquivo`);
      return r.arrayBuffer();
    }),
    tipo === 'planilha' ? import('./EditorPlanilha.svelte') : import('./EditorDocumento.svelte'),
  ]);

  function aoPronto(a: ApiEditor, lista: string[]) {
    api = a;
    ultima = a.assinatura();
    avisos = lista;
    status = 'salvo';
  }

  function aoMudar() {
    if (!api || somenteLeitura) return;
    if (status !== 'salvando') status = 'pendente';
    if (temporizador) clearTimeout(temporizador);
    // Com perda pendente de confirmação, não salva sozinho: espera o Ctrl+S/Salvar.
    if (!avisos.length || aceitouPerda) temporizador = setTimeout(() => void salvar(true), AUTO_SALVAR_MS);
  }

  async function salvar(automatico = false): Promise<boolean> {
    if (!api || somenteLeitura) return true;
    if (status === 'salvando') return false;
    const assinatura = api.assinatura();
    if (assinatura === ultima && !converter) { status = 'salvo'; return true; }
    if (avisos.length && !aceitouPerda) {
      if (automatico) return false;
      const ok = await confirmar('Salvar alterações?',
        `Este arquivo tem: ${avisos.join('; ')}.\nO editor não mostra esses itens e eles não estarão na versão salva. A versão atual continua em Detalhes → Versões.`,
        'Salvar mesmo assim', true);
      if (!ok) return false;
      aceitouPerda = true;
    }
    status = 'salvando';
    try {
      const bytes = await api.gerar();
      const destino = converter ? nomeConvertido(no.nome, tipo) : no.nome;
      const r = await salvarDados({ paiId: no.paiId!, nome: destino, dados: bytes, versaoBase: converter ? undefined : no.versaoId, exclusivo: converter, aparelho: 'Pugoticloud Office' });
      if (converter) avisar(`Salvo como “${r.no.nome}”. O arquivo original ficou como estava.`, 'info', 7000);
      else if (r.conflito) avisar(`O arquivo mudou em outro lugar. Sua versão foi salva como “${r.no.nome}” e continua aberta aqui.`, 'erro', 9000);
      no = r.no;
      converter = false;
      ultima = assinatura;
      // Se mudou de novo enquanto salvava, continua pendente.
      status = api.assinatura() === ultima ? 'salvo' : 'pendente';
      recarregar();
      return true;
    } catch (e) {
      status = 'erro';
      avisarErro(e);
      return false;
    }
  }

  async function fechar(): Promise<boolean> {
    if (temporizador) clearTimeout(temporizador);
    if (api && !somenteLeitura && status !== 'carregando') {
      const ok = (api.assinatura() === ultima && !converter) || (await salvar());
      if (!ok && !(await confirmar('Fechar sem salvar?', 'As alterações não foram salvas e serão perdidas.', 'Fechar sem salvar', true))) return false;
    }
    ui.escritorio = null;
    return true;
  }
  aoFechar('escritorio', fechar);

  function tecla(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void salvar(); }
  }
  const antesDeSair = (e: BeforeUnloadEvent) => { if (status === 'pendente' || status === 'salvando') e.preventDefault(); };

  onDestroy(() => { if (temporizador) clearTimeout(temporizador); aoFechar('escritorio', null); });

  const rotuloStatus = $derived({
    carregando: 'Abrindo…', salvo: 'Todas as alterações foram salvas', pendente: 'Alterações não salvas',
    salvando: 'Salvando…', erro: 'Erro ao salvar',
  }[status]);
  const icone = tipo === 'planilha' ? 'planilha' : 'documento';
</script>

<!-- Captura: o Univer trata as teclas no próprio campo e não deixa o Ctrl+S chegar à janela. -->
<svelte:window onkeydowncapture={tecla} onbeforeunload={antesDeSair} />

<div class="escritorio" role="dialog" aria-modal="true" aria-label={no.nome}>
  <header class="escritorio-barra">
    <span class="escritorio-icone {icone}"><Icone nome={icone} /></span>
    <div class="coluna cresce escritorio-titulo">
      <strong class="cortar" title={no.nome}>{no.nome}</strong>
      <span class="pequeno suave" class:erro-texto={status === 'erro'} aria-live="polite">
        {somenteLeitura ? 'Somente leitura' : converter && status !== 'carregando' ? `Será salvo como ${nomeConvertido(no.nome, tipo)}` : rotuloStatus}
      </span>
    </div>
    {#if !somenteLeitura}
      <button class="primario" disabled={status === 'carregando' || status === 'salvando'} onclick={() => salvar()} title="Salvar (Ctrl+S)"><Icone nome="salvar" tam="p" /> Salvar</button>
    {/if}
    <button class="icone" title="Baixar" aria-label="Baixar" onclick={() => baixar(no)}><Icone nome="baixar" /></button>
    <button class="icone" title="Fechar" aria-label="Fechar" onclick={fechar}><Icone nome="fechar" /></button>
  </header>
  {#if avisos.length && !somenteLeitura}
    <div class="escritorio-aviso" role="note">
      <Icone nome="info" tam="p" />
      <span>Este arquivo tem itens que o editor não mostra e que não estarão na versão salva: {avisos.join('; ')}. Edite à vontade; ao salvar você confirma, e a versão atual continua em Versões.</span>
    </div>
  {/if}
  <div class="escritorio-corpo">
    {#await carregamento}
      <div class="carregando">Abrindo {tipo === 'planilha' ? 'planilha' : 'documento'}…</div>
    {:then [buffer, m]}
      <m.default dados={buffer} nome={nomeInicial} {somenteLeitura} {aoMudar} {aoPronto} />
    {:catch e}
      <div class="vazio"><p class="erro-texto">Não foi possível abrir: {mensagemErro(e)}</p></div>
    {/await}
  </div>
</div>
