# Patch envios01 (27/11): progresso/ETA por lote no painel de envios.
# O código-fonte Svelte do front não está neste repositório (só o dist publicado no Zima, que é ignorado pelo git),
# então a correção foi aplicada direto no bundle minificado.
#
# Uso:  python3 envios01.py dist/assets/index-C-HNLG2r.js dist/assets/index-Envios01.js
#       rm dist/assets/index-C-HNLG2r.js
#       sed -i 's|/assets/index-C-HNLG2r.js|/assets/index-Envios01.js|' dist/index.html
# sha256 da entrada:  89281d468a1ba4a865c7fb33fd24c4d2eef50dea1d6e2bd5cba379bb6c907d21
# sha256 da saída:    598073515c894f3bd03fb7ec6b28be26ffce3eb513ab2c0a0f4ca8b111161cdb
import sys
src, dst = sys.argv[1], sys.argv[2]
s = open(src, encoding='utf-8').read()
def rep(old, new):
    global s
    n = s.count(old)
    assert n == 1, f'{n}x: {old[:80]}'
    s = s.replace(old, new)

LOJA = (
 "#lt=P(0);#ld=P(null);#vv=P(0);#vw=P(0);#tm=null;#am=null;"
 "get lendo(){return U(this.#ld)}set lendo(e){F(this.#ld,e)}"
 "get velocidade(){return U(this.#vv)}"
 "get noLote(){let e=U(this.#lt);return this.lista.filter(t=>t.lote===e&&t.fase!==`cancelado`)}"
 "get validos(){return this.noLote.filter(e=>e.fase!==`erro`)}"
 "get total(){return this.validos.reduce((e,t)=>e+t.arquivo.size,0)}"
 "get enviadoLote(){return this.validos.reduce((e,t)=>e+(t.fase===`concluido`?t.arquivo.size:t.enviado),0)}"
 "get ponderado(){return this.validos.reduce((e,t)=>e+(t.fase===`concluido`?t.arquivo.size:.15*t.preparado+.85*t.enviado),0)}"
 "get progresso(){let e=this.total;return e?Math.min(1,this.ponderado/e):1}"
 "get restantes(){return this.validos.filter(e=>e.fase!==`concluido`).length}"
 "get erros(){return this.noLote.filter(e=>e.fase===`erro`).length}"
 "get eta(){let e=U(this.#vw);return e>0?Math.max(0,this.total-this.ponderado)/e:null}"
 "novoLote(){F(this.#lt,U(this.#lt)+1),F(this.#vv,0),F(this.#vw,0),this.#am=null}"
 "medir(){if(!this.ativos.length){clearInterval(this.#tm),this.#tm=null,F(this.#vv,0),F(this.#vw,0),this.#am=null;return}"
 "let e=performance.now(),t=this.validos.reduce((e,t)=>e+t.reaproveitado,0),n=this.enviadoLote-t,r=this.ponderado-.85*t,i=this.#am;"
 "if(this.#am={t:e,n,r},!i)return;let a=(e-i.t)/1e3;if(a<=0)return;let o=(n-i.n)/a,c=(r-i.r)/a,l=U(this.#vv),u=U(this.#vw);"
 "o>=0&&F(this.#vv,l?.3*o+.7*l:o),c>=0&&F(this.#vw,u?.3*c+.7*u:c)}"
 "tempo(e){e=Math.max(1,Math.round(e));if(e<60)return`${e} s`;let t=Math.round(e/60);if(t<60)return`${t} min`;"
 "return`${Math.floor(t/60)}h${String(t%60).padStart(2,`0`)}`}"
 "get titulo(){let e=[];if(this.ativos.length){e.push(`${Math.floor(this.progresso*100)}%`,`${ho(Math.round(this.enviadoLote))} de ${ho(this.total)}`);"
 "let t=U(this.#vv);t>0&&e.push(`${ho(Math.round(t))}/s`);let n=this.eta;n!==null&&e.push(`~${this.tempo(n)}`);"
 "let r=this.restantes;e.push(`${r} ${r===1?`arquivo restante`:`arquivos restantes`}`)}"
 "let t=this.erros;t&&e.push(`${t} com erro`);let n=this.lendo;n!==null&&e.push(`Lendo pasta… ${n} ${n===1?`arquivo`:`arquivos`}`);"
 "return e.length?e.join(` · `):`Envios concluídos`}"
)
rep("get progresso(){let e=this.lista.filter(e=>e.fase!==`cancelado`),t=e.reduce((e,t)=>e+t.arquivo.size,0),n=e.reduce((e,t)=>e+t.enviado,0);return t?n/t:1}", LOJA)
rep("async adicionar(e,t){let n=new Map;", "async adicionar(e,t){this.ativos.length||this.novoLote();let n=new Map;")
rep("fase:`na_fila`,preparado:0", "lote:U(this.#lt),fase:`na_fila`,preparado:0")
rep("retomar(e){(e.fase===`pausado`||e.fase===`erro`)&&(e.fase=`na_fila`,",
    "retomar(e){(e.fase===`pausado`||e.fase===`erro`)&&(this.ativos.length||this.novoLote(),e.lote=U(this.#lt),e.fase=`na_fila`,")
rep("this.rodar(t).finally(()=>this.bombear())}async rodar(e){",
    "this.rodar(t).finally(()=>this.bombear());this.ativos.length&&!this.#tm&&(this.#tm=setInterval(()=>this.medir(),1e3))}async rodar(e){")
# Leitura de pasta: mostra quantos arquivos já achou.
rep("t.push({arquivo:r,caminho:n+r.name})", "t.push({arquivo:r,caminho:n+r.name}),Oo.lendo=t.length")
rep("for(let e of n)await r(e,``);return t}", "Oo.lendo=0;try{for(let e of n)await r(e,``)}finally{Oo.lendo=null}return t}")
# Painel
rep("B(e=>J(t,`Enviando ${Oo.ativos.length??``} ${Oo.ativos.length===1?`item`:`itens`} · ${e??``}%`),[()=>Math.round(Oo.progresso*100)])",
    "B(()=>J(t,Oo.titulo))")
rep("Oo.ativos.length?e(c):e(l,-1)", "Oo.ativos.length||Oo.lendo!==null||Oo.erros?e(c):e(l,-1)")
rep("Y(u,e=>{Oo.ativos.length||e(d)})", "Y(u,e=>{e(d)})")
rep("U(i).length&&e(s)", "(U(i).length||Oo.lendo!==null)&&e(s)")
open(dst, 'w', encoding='utf-8').write(s)
print('ok', len(s))
