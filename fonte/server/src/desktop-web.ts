// Página independente do bundle web: o login desktop funciona em qualquer instalação da API.
export const paginaDesktop = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Conectar computador · Pugoticloud</title><link rel="stylesheet" href="/desktop/autorizar.css">
<script src="/desktop/autorizar.js" defer></script></head><body><main>
<p class="marca">PUGOTICLOUD</p><h1>Conectar seu computador</h1>
<p id="estado" role="status">Conferindo sua conta…</p>
<a id="login" hidden>Entrar com Pugotilab Auth</a>
<a id="voltar" href="pugoticloud://autorizado" hidden>Voltar ao Pugoticloud</a>
<form id="autorizar" hidden><p>Computador: <strong id="aparelho"></strong></p>
<p>Este computador poderá ler e alterar seus arquivos. Autorize apenas uma conexão que você iniciou.</p>
<label for="codigo">Digite o código que aparece no app</label>
<input id="codigo" name="codigo" autocomplete="off" maxlength="8" required pattern="[A-Fa-f0-9]{8}">
<div><button type="submit">Autorizar computador</button><button type="button" id="negar">Recusar</button></div>
</form></main></body></html>`;

export const estiloDesktop = `:root{color-scheme:dark;font:16px system-ui;background:#10171d;color:#e5ecef}body{margin:0;padding:8vh 24px}main{max-width:480px;margin:auto;padding:36px;border:1px solid #34434e;border-radius:20px;background:#17222b}.marca{letter-spacing:.2em;color:#79d9bf;font-size:13px}h1{font-size:28px}p{line-height:1.6}label{display:block;margin:24px 0 8px}input{box-sizing:border-box;width:100%;padding:12px;font:24px monospace;letter-spacing:.2em;background:#10171d;color:inherit;border:1px solid #76918d;border-radius:8px}button,a{display:inline-block;margin:20px 8px 0 0;padding:12px 16px;border:0;border-radius:8px;background:#79d9bf;color:#10251d;font:inherit;cursor:pointer}button:disabled{opacity:.5}#negar{background:#34434e;color:inherit}[hidden]{display:none!important}`;

export const scriptDesktop = `
const estado = document.querySelector('#estado');
const form = document.querySelector('#autorizar');
const id = location.pathname.split('/').pop();
const base = '/api/desktop/autorizacoes/' + encodeURIComponent(id);
async function json(url, opts) {
  const r = await fetch(url, opts);
  const d = await r.json();
  if (!r.ok) throw Object.assign(new Error(d.mensagem || 'Não foi possível continuar'), { status: r.status });
  return d;
}
async function iniciar() {
  try {
    const eu = await json('/api/eu');
    const a = await json(base);
    estado.textContent = 'Conectado como ' + eu.nome + ' (' + eu.login + ').';
    document.querySelector('#aparelho').textContent = a.nome;
    if (a.estado === 'pendente') form.hidden = false;
    else estado.textContent = 'Esta solicitação já foi respondida. Volte ao app.';
  } catch (e) {
    estado.textContent = e.message;
    if (e.status === 401) {
      const c = await json('/api/config');
      if (!c.loginPugotilab) { estado.textContent = 'O login Pugotilab não está configurado neste servidor.'; return; }
      const url = new URL(c.urlLogin);
      url.searchParams.set('return', location.href);
      url.searchParams.set('prompt', 'login');
      const a = document.querySelector('#login'); a.href = url.href; a.hidden = false;
    }
  }
}
async function decidir(permitir) {
  const botoes = form.querySelectorAll('button'); botoes.forEach(b => b.disabled = true);
  try {
    await json(base + '/decidir', { method: 'POST', headers: { 'content-type': 'application/json', 'x-pugoti': '1' },
      body: JSON.stringify({ permitir, codigo: document.querySelector('#codigo').value.trim().toUpperCase() }) });
    form.hidden = true;
    estado.textContent = permitir ? 'Computador autorizado. Voltando ao Pugoticloud…' : 'Conexão recusada.';
    if (permitir) {
      const voltar = document.querySelector('#voltar'); voltar.hidden = false;
      setTimeout(() => { location.href = voltar.href; }, 350);
    }
  } catch (e) { estado.textContent = e.message; }
  finally { botoes.forEach(b => b.disabled = false); }
}
form.addEventListener('submit', e => { e.preventDefault(); decidir(true); });
document.querySelector('#negar').addEventListener('click', () => decidir(false));
iniciar().catch(() => estado.textContent = 'Servidor indisponível. Atualize a página para tentar novamente.');
`;
