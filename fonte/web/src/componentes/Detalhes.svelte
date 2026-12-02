<script lang="ts">
  import { Api, urlConteudo, type Compartilhamento, type Link, type NoDetalhe, type Versao } from '../api.ts';
  import { app } from '../estado.svelte.ts';
  import { urlLinkPublico } from '../rotas.ts';
  import { avisar, avisarErro, avisos, confirmar, mensagemErro } from '../avisos.svelte.ts';
  import { baixarUrl, recarregar } from '../acoes.ts';
  import { bytes, dataHora, genero } from '../formato.ts';
  import { ui, type Aba } from '../ui.svelte.ts';
  import Icone from '../Icone.svelte';

  // Montado só enquanto ui.detalhes existe (ver Layout).
  const d = $derived(ui.detalhes!);
  const no = $derived(d.no);

  let det = $state<NoDetalhe | null>(null);
  let erro = $state<string | null>(null);
  let versoes = $state<Versao[] | null>(null);
  let links = $state<Link[] | null>(null);
  let comps = $state<Compartilhamento[] | null>(null);
  let ocupado = $state(false);

  // novo link
  let expira = $state('0');
  let senha = $state('');
  let podeEnviar = $state(false);
  let criado = $state<string | null>(null);
  // novo compartilhamento
  let login = $state('');
  let permissao = $state<'leitura' | 'escrita'>('leitura');

  const dono = $derived(det ? det.permissao === 'dono' : d.dono);
  const abas = $derived.by(() => {
    const a: { id: Aba; rotulo: string }[] = [{ id: 'info', rotulo: 'Detalhes' }];
    if (no.tipo === 'arquivo') a.push({ id: 'versoes', rotulo: 'Versões' });
    if (dono) a.push({ id: 'links', rotulo: 'Links' }, { id: 'compartilhar', rotulo: 'Pessoas' });
    return a;
  });

  // Recarrega o detalhe e a aba aberta quando o item, a aba ou os dados do servidor mudam.
  $effect(() => {
    const id = no.id, aba = d.aba;
    void app.versao;
    void carregar(id, aba);
  });

  async function carregar(id: string, aba: Aba) {
    try {
      det = await Api.no(id);
      erro = null;
      if (aba === 'versoes') versoes = (await Api.versoes(id)).versoes;
      else if (aba === 'links') links = (await Api.links(id)).links;
      else if (aba === 'compartilhar') comps = (await Api.compartilhamentos(id)).compartilhamentos;
    } catch (e) { erro = mensagemErro(e); }
  }
  const atualizar = () => carregar(no.id, d.aba);

  function trocar(a: Aba) { d.aba = a; criado = null; }
  const fechar = () => (ui.detalhes = null);

  async function restaurar(v: Versao) {
    if (!(await confirmar('Restaurar esta versão?', `A versão de ${dataHora(v.criada_em)} vira a atual. A atual continua no histórico.`, 'Restaurar'))) return;
    try { await Api.restaurarVersao(no.id, v.id); avisar('Versão restaurada.'); recarregar(); await atualizar(); }
    catch (e) { avisarErro(e); }
  }

  async function criarLink(e: Event) {
    e.preventDefault();
    ocupado = true;
    try {
      const dias = Number(expira);
      const r = await Api.criarLink(no.id, {
        expiraEm: dias ? Date.now() + dias * 86_400_000 : undefined,
        senha: senha || undefined,
        podeEnviar: no.tipo === 'pasta' && podeEnviar,
      });
      criado = urlLinkPublico(location.origin, r.token);
      senha = '';
      await atualizar();
    } catch (err) { avisarErro(err); } finally { ocupado = false; }
  }
  async function copiar(t: string) {
    try { await navigator.clipboard.writeText(t); avisar('Link copiado.'); }
    catch { avisar('Não foi possível copiar; selecione o link e copie.', 'erro'); }
  }
  async function revogar(l: Link) {
    if (!(await confirmar('Revogar este link?', 'Quem tiver o endereço perde o acesso na hora.', 'Revogar', true))) return;
    try { await Api.revogarLink(l.id); await atualizar(); } catch (e) { avisarErro(e); }
  }

  async function compartilhar(e: Event) {
    e.preventDefault();
    const l = login.trim();
    if (!l) return;
    ocupado = true;
    try {
      await Api.compartilhar(no.id, l, permissao);
      avisar(`Compartilhado com ${l}.`);
      login = '';
      await atualizar();
    } catch (err) { avisarErro(err); } finally { ocupado = false; }
  }
  async function descompartilhar(c: Compartilhamento) {
    if (!(await confirmar(`Remover o acesso de ${c.nome || c.login}?`, '', 'Remover', true))) return;
    try { await Api.descompartilhar(c.id); await atualizar(); } catch (e) { avisarErro(e); }
  }

  const local = $derived(det ? det.caminho.slice(0, -1).map((c) => (c.id === app.eu?.raizId ? 'Meus arquivos' : c.nome)).join(' › ') : '');
  const tecla = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !avisos.dialogo && !ui.previa && !ui.menu && !ui.editor && !ui.escritorio && !ui.mover) fechar(); };
</script>

<svelte:window onkeydown={tecla} />

<aside class="lado" aria-label="Detalhes de {no.nome}">
  <header>
    <Icone nome={genero(no)} />
    <h2 class="cortar cresce" title={no.nome}>{det?.no.nome ?? no.nome}</h2>
    <button class="icone" title="Fechar" onclick={fechar}><Icone nome="fechar" /></button>
  </header>
  <div class="abas" role="tablist">
    {#each abas as a (a.id)}
      <button role="tab" aria-selected={d.aba === a.id} class:atual={d.aba === a.id} onclick={() => trocar(a.id)}>{a.rotulo}</button>
    {/each}
  </div>
  <div class="corpo">
    {#if erro}<p class="erro-texto">{erro}</p>{/if}

    {#if d.aba === 'info'}
      {@const n = det?.no ?? no}
      <dl>
        <dt>Tipo</dt><dd>{n.tipo === 'pasta' ? 'Pasta' : n.mime || 'Arquivo'}</dd>
        {#if n.tipo === 'arquivo'}<dt>Tamanho</dt><dd>{bytes(n.tamanho)}</dd>{/if}
        {#if local}<dt>Local</dt><dd>{local}</dd>{/if}
        <dt>Criado</dt><dd>{dataHora(n.criadoEm)}</dd>
        <dt>Modificado</dt><dd>{dataHora(n.modificadoEm)}</dd>
        {#if det}<dt>Acesso</dt><dd>{det.permissao === 'dono' ? 'Seu' : det.permissao === 'escrita' ? 'Pode editar' : 'Somente leitura'}</dd>{/if}
      </dl>
      {#if n.tipo === 'arquivo'}
        <button onclick={() => baixarUrl(urlConteudo(n.id), n.nome)}><Icone nome="baixar" tam="p" /> Baixar</button>
      {/if}

    {:else if d.aba === 'versoes'}
      {#if !versoes}<div class="carregando">Carregando…</div>
      {:else if !versoes.length}<p class="suave">Sem versões.</p>
      {:else}
        <div class="cartoes">
          {#each versoes as v (v.id)}
            <div class="cartao-item">
              <div class="coluna cresce">
                <span>{dataHora(v.criada_em)} {#if v.atual}<span class="selo acento">atual</span>{/if}</span>
                <span class="pequeno suave cortar">{bytes(v.tamanho)}{v.aparelho ? ' · ' + v.aparelho : ''}</span>
              </div>
              {#if dono}
                <button class="icone" title="Baixar esta versão" onclick={() => baixarUrl(urlConteudo(no.id, { versao: v.id }), no.nome)}><Icone nome="baixar" /></button>
                {#if !v.atual}<button class="icone" title="Restaurar" onclick={() => restaurar(v)}><Icone nome="restaurar" /></button>{/if}
              {/if}
            </div>
          {/each}
        </div>
        {#if !dono}<p class="pequeno suave">Só o dono pode baixar ou restaurar versões antigas.</p>{/if}
      {/if}

    {:else if d.aba === 'links'}
      <section>
        <h3>Novo link público</h3>
        <form onsubmit={criarLink}>
          <label class="campo">Validade
            <select bind:value={expira}>
              <option value="0">Sem prazo</option>
              <option value="1">1 dia</option>
              <option value="7">7 dias</option>
              <option value="30">30 dias</option>
            </select>
          </label>
          <label class="campo">Senha (opcional)
            <input type="password" bind:value={senha} autocomplete="new-password" maxlength="200" />
          </label>
          {#if no.tipo === 'pasta'}
            <label class="marca"><input type="checkbox" bind:checked={podeEnviar} /> Quem tiver o link pode enviar arquivos</label>
          {/if}
          <button class="primario" type="submit" disabled={ocupado}><Icone nome="link" tam="p" /> Criar link</button>
        </form>
        {#if criado}
          <p class="pequeno">Copie agora: o endereço completo não aparece de novo.</p>
          <div class="link-novo">
            <input readonly value={criado} aria-label="Link criado" onfocus={(e) => e.currentTarget.select()} />
            <button class="primario" onclick={() => copiar(criado!)}><Icone nome="copiar" tam="p" /> Copiar</button>
          </div>
        {/if}
      </section>
      <section>
        <h3>Links ativos</h3>
        {#if !links}<div class="carregando">Carregando…</div>
        {:else if !links.length}<p class="suave">Nenhum link ativo.</p>
        {:else}
          <div class="cartoes">
            {#each links as l (l.id)}
              <div class="cartao-item">
                <Icone nome="link" tam="p" />
                <div class="coluna cresce">
                  <span class="pequeno">Criado em {dataHora(l.criado_em)}</span>
                  <span class="linha pequeno">
                    <span class="selo">{l.expira_em ? 'até ' + dataHora(l.expira_em) : 'sem prazo'}</span>
                    {#if l.tem_senha}<span class="selo"><Icone nome="cadeado" tam="p" /> senha</span>{/if}
                    {#if l.pode_enviar}<span class="selo">envio</span>{/if}
                  </span>
                </div>
                <button class="icone" title="Revogar" onclick={() => revogar(l)}><Icone nome="lixeira" /></button>
              </div>
            {/each}
          </div>
        {/if}
      </section>

    {:else if d.aba === 'compartilhar'}
      <section>
        <h3>Compartilhar com uma pessoa</h3>
        <form onsubmit={compartilhar}>
          <label class="campo">Login no PugotiLab
            <input bind:value={login} autocomplete="off" required />
          </label>
          <label class="campo">Permissão
            <select bind:value={permissao}>
              <option value="leitura">Somente leitura</option>
              <option value="escrita">Pode editar</option>
            </select>
          </label>
          <button class="primario" type="submit" disabled={ocupado || !login.trim()}><Icone nome="compartilhar" tam="p" /> Compartilhar</button>
        </form>
      </section>
      <section>
        <h3>Com acesso</h3>
        {#if !comps}<div class="carregando">Carregando…</div>
        {:else if !comps.length}<p class="suave">Ninguém além de você.</p>
        {:else}
          <div class="cartoes">
            {#each comps as c (c.id)}
              <div class="cartao-item">
                <span class="avatar">{(c.nome || c.login).slice(0, 1).toUpperCase()}</span>
                <div class="coluna cresce">
                  <span class="cortar">{c.nome || c.login}</span>
                  <span class="pequeno suave">{c.login} · {c.permissao === 'escrita' ? 'pode editar' : 'somente leitura'}</span>
                </div>
                <button class="icone" title="Remover acesso" onclick={() => descompartilhar(c)}><Icone nome="fechar" /></button>
              </div>
            {/each}
          </div>
        {/if}
      </section>
    {/if}
  </div>
</aside>
