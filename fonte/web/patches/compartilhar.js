// Pugoticloud — interface de compartilhamento (script independente injetado no index.html).
// Usa só a API: /api/nos/:id, /api/nos/:id/compartilhamentos, /api/compartilhamentos/:id, /api/compartilhados.
(function () {
  'use strict';
  if (window.__pcCompartilhar) return;
  window.__pcCompartilhar = true;

  async function api(metodo, url, corpo) {
    const h = { 'x-pugoti': '1' };
    if (corpo !== undefined) h['content-type'] = 'application/json';
    const r = await fetch(url, { method: metodo, headers: h, credentials: 'same-origin', body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    let j = null;
    try { j = await r.json(); } catch (_) { /* sem corpo */ }
    if (!r.ok) throw new Error((j && j.mensagem) || 'Erro ' + r.status);
    return j;
  }

  function el(tag, attrs, filhos) {
    const e = document.createElement(tag);
    for (const k in attrs || {}) {
      if (k === 'texto') e.textContent = attrs[k];
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), attrs[k]);
      else e.setAttribute(k, attrs[k]);
    }
    for (const f of filhos || []) if (f) e.appendChild(f);
    return e;
  }

  const css = `
  .pc-cs-barra{position:fixed;right:18px;bottom:18px;z-index:9000;display:flex;gap:8px}
  .pc-cs-btn{font:500 14px system-ui,sans-serif;border:0;border-radius:999px;padding:10px 16px;cursor:pointer;
    background:#2563eb;color:#fff;box-shadow:0 4px 14px rgba(0,0,0,.25)}
  .pc-cs-btn.sec{background:#334155}
  .pc-cs-btn:hover{filter:brightness(1.1)}
  .pc-cs-fundo{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9001;display:flex;align-items:center;justify-content:center;padding:16px}
  .pc-cs-caixa{background:#fff;color:#0f172a;border-radius:12px;width:min(460px,100%);max-height:85vh;overflow:auto;padding:20px;
    font:14px system-ui,sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.35)}
  .pc-cs-caixa h2{margin:0 0 12px;font-size:17px}
  .pc-cs-caixa form{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}
  .pc-cs-caixa input,.pc-cs-caixa select{font:inherit;padding:7px 9px;border:1px solid #cbd5e1;border-radius:6px;background:inherit;color:inherit}
  .pc-cs-caixa input{flex:1;min-width:140px}
  .pc-cs-caixa ul{list-style:none;margin:0;padding:0}
  .pc-cs-caixa li{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 0;border-top:1px solid #e2e8f0}
  .pc-cs-caixa a{color:#2563eb;text-decoration:none}
  .pc-cs-caixa small{color:#64748b}
  .pc-cs-msg{min-height:18px;margin:4px 0 8px;color:#b91c1c}
  .pc-cs-mini{font:inherit;border:1px solid #cbd5e1;background:transparent;color:inherit;border-radius:6px;padding:4px 8px;cursor:pointer}
  .pc-cs-fechar{float:right}
  @media (prefers-color-scheme: dark){
    .pc-cs-caixa{background:#1e293b;color:#e2e8f0}
    .pc-cs-caixa li{border-color:#334155}
    .pc-cs-caixa input,.pc-cs-caixa select,.pc-cs-mini{border-color:#475569}
    .pc-cs-caixa a{color:#60a5fa}
    .pc-cs-caixa small{color:#94a3b8}
  }`;
  document.head.appendChild(el('style', { texto: css }));

  let barra = null;
  let btnCompartilhar = null;
  let pastaAtual = null;

  function pastaDaUrl() {
    const m = location.pathname.match(/^\/pasta\/([^/?#]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  }

  function dialogo(titulo, montar) {
    const caixa = el('div', { class: 'pc-cs-caixa', role: 'dialog', 'aria-modal': 'true' });
    const fundo = el('div', { class: 'pc-cs-fundo' }, [caixa]);
    function fechar() { fundo.remove(); document.removeEventListener('keydown', esc); }
    function esc(e) { if (e.key === 'Escape') fechar(); }
    fundo.addEventListener('click', (e) => { if (e.target === fundo) fechar(); });
    document.addEventListener('keydown', esc);
    caixa.appendChild(el('button', { class: 'pc-cs-mini pc-cs-fechar', texto: 'Fechar', onclick: fechar }));
    caixa.appendChild(el('h2', { texto: titulo }));
    document.body.appendChild(fundo);
    montar(caixa, fechar);
  }

  function abrirCompartilhar(no) {
    dialogo('Compartilhar “' + no.nome + '”', (caixa) => {
      const msg = el('div', { class: 'pc-cs-msg' });
      const login = el('input', { placeholder: 'login do usuário', autocomplete: 'off', required: 'required' });
      const perm = el('select', {}, [el('option', { value: 'leitura', texto: 'Só leitura' }), el('option', { value: 'escrita', texto: 'Leitura e escrita' })]);
      const lista = el('ul');
      async function recarregar() {
        lista.textContent = '';
        try {
          const { compartilhamentos } = await api('GET', '/api/nos/' + encodeURIComponent(no.id) + '/compartilhamentos');
          if (!compartilhamentos.length) lista.appendChild(el('li', {}, [el('small', { texto: 'Ainda não compartilhado com ninguém.' })]));
          for (const c of compartilhamentos) {
            lista.appendChild(el('li', {}, [
              el('span', {}, [el('span', { texto: c.nome || c.login }), el('small', { texto: ' @' + c.login + ' · ' + (c.permissao === 'escrita' ? 'leitura e escrita' : 'só leitura') })]),
              el('button', { class: 'pc-cs-mini', texto: 'Remover', onclick: async () => {
                try { await api('DELETE', '/api/compartilhamentos/' + encodeURIComponent(c.id)); recarregar(); } catch (e) { msg.textContent = e.message; }
              } }),
            ]));
          }
        } catch (e) { msg.textContent = e.message; }
      }
      const form = el('form', { onsubmit: async (e) => {
        e.preventDefault();
        msg.textContent = '';
        try {
          await api('POST', '/api/nos/' + encodeURIComponent(no.id) + '/compartilhamentos', { login: login.value.trim(), permissao: perm.value });
          login.value = '';
          recarregar();
        } catch (err) { msg.textContent = err.message; }
      } }, [login, perm, el('button', { class: 'pc-cs-btn', type: 'submit', texto: 'Compartilhar' })]);
      caixa.append(form, msg, lista);
      login.focus();
      recarregar();
    });
  }

  function abrirComigo() {
    dialogo('Compartilhados comigo', async (caixa, fechar) => {
      const lista = el('ul');
      caixa.appendChild(lista);
      try {
        const { itens } = await api('GET', '/api/compartilhados');
        if (!itens.length) lista.appendChild(el('li', {}, [el('small', { texto: 'Ninguém compartilhou nada com você ainda.' })]));
        for (const n of itens) {
          const pasta = n.tipo === 'pasta';
          const href = pasta ? '/pasta/' + encodeURIComponent(n.id) : '/api/nos/' + encodeURIComponent(n.id) + '/conteudo';
          const link = el('a', { href, texto: (pasta ? '📁 ' : '📄 ') + n.nome });
          if (pasta) link.addEventListener('click', (e) => {
            e.preventDefault(); fechar();
            history.pushState({}, '', href);
            dispatchEvent(new PopStateEvent('popstate', { state: {} }));
          });
          lista.appendChild(el('li', {}, [link, el('small', { texto: 'de @' + n.donoLogin + ' · ' + (n.permissao === 'escrita' ? 'leitura e escrita' : 'só leitura') })]));
        }
      } catch (e) { caixa.appendChild(el('div', { class: 'pc-cs-msg', texto: e.message })); }
    });
  }

  async function atualizar() {
    // Só aparece quando há sessão (a tela de login não tem /api/eu válido).
    const id = pastaDaUrl();
    if (!barra) {
      btnCompartilhar = el('button', { class: 'pc-cs-btn', texto: 'Compartilhar pasta', onclick: () => pastaAtual && abrirCompartilhar(pastaAtual) });
      barra = el('div', { class: 'pc-cs-barra' }, [el('button', { class: 'pc-cs-btn sec', texto: 'Compartilhados comigo', onclick: abrirComigo }), btnCompartilhar]);
    }
    pastaAtual = null;
    btnCompartilhar.style.display = 'none';
    try {
      await api('GET', '/api/eu');
    } catch (_) { barra.remove(); return; }
    if (!barra.isConnected) document.body.appendChild(barra);
    if (!id) return;
    try {
      const r = await api('GET', '/api/nos/' + encodeURIComponent(id));
      if (pastaDaUrl() !== id) return;
      // Só o dono compartilha; a raiz (sem pai) não é compartilhável.
      if (r.permissao === 'dono' && r.no && r.no.tipo === 'pasta' && r.no.paiId) {
        pastaAtual = r.no;
        btnCompartilhar.style.display = '';
      }
    } catch (_) { /* sem acesso: botão fica oculto */ }
  }

  let ultimo = null;
  function talvezAtualizar() {
    if (location.pathname === ultimo) return;
    ultimo = location.pathname;
    atualizar();
  }
  for (const m of ['pushState', 'replaceState']) {
    const orig = history[m];
    history[m] = function () { const r = orig.apply(this, arguments); setTimeout(talvezAtualizar, 0); return r; };
  }
  addEventListener('popstate', () => setTimeout(talvezAtualizar, 0));
  // Login/logout não mudam a URL; revalida periodicamente de forma barata.
  setInterval(() => { ultimo = null; talvezAtualizar(); }, 30000);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', talvezAtualizar);
  else talvezAtualizar();
})();
