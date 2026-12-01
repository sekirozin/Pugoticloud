// Contas puras da fila de envios (progresso, velocidade, ETA e título). Sem DOM nem rede: testável no Node.
import { bytes, tempo, plural } from './formato.ts';

export type Fase = 'na_fila' | 'preparando' | 'enviando' | 'concluindo' | 'pausado' | 'erro' | 'cancelado' | 'concluido';
export const ATIVAS: readonly Fase[] = ['preparando', 'enviando', 'concluindo'];

export interface ItemEnvio {
  fase: Fase;
  lote: number;
  tamanho: number;
  /** bytes já lidos/hasheados */
  preparado: number;
  /** bytes já aceitos pelo servidor (inclui reaproveitados) */
  enviado: number;
  /** bytes que o servidor já tinha (dedup), contados em enviado sem tráfego */
  reaproveitado: number;
}

export const ativo = (i: ItemEnvio) => ATIVAS.includes(i.fase);
export const pendente = (i: ItemEnvio) => ativo(i) || i.fase === 'na_fila';

export interface Resumo {
  total: number;
  enviadoLote: number;
  ponderado: number;
  progresso: number;
  restantes: number;
  erros: number;
  reaproveitado: number;
}

export function resumir(itens: ItemEnvio[], lote: number): Resumo {
  const noLote = itens.filter((i) => i.lote === lote && i.fase !== 'cancelado');
  const validos = noLote.filter((i) => i.fase !== 'erro');
  let total = 0, enviadoLote = 0, ponderado = 0, reaproveitado = 0, restantes = 0;
  for (const i of validos) {
    total += i.tamanho;
    const ok = i.fase === 'concluido';
    enviadoLote += ok ? i.tamanho : i.enviado;
    ponderado += ok ? i.tamanho : 0.15 * i.preparado + 0.85 * i.enviado;
    reaproveitado += i.reaproveitado;
    if (!ok) restantes++;
  }
  return {
    total, enviadoLote, ponderado, reaproveitado, restantes,
    progresso: total ? Math.min(1, ponderado / total) : 1,
    erros: noLote.length - validos.length,
  };
}

/** Medidor de velocidade com média móvel exponencial (amostra a cada ~1 s). */
export class Medidor {
  vv = 0; // bytes/s trafegados (exibição)
  vw = 0; // bytes ponderados/s (ETA)
  private ant: { t: number; n: number; r: number } | null = null;

  amostrar(r: Resumo, agoraMs: number, temAtivos: boolean) {
    if (!temAtivos) { this.zerar(); return; }
    const n = r.enviadoLote - r.reaproveitado;
    const w = r.ponderado - 0.85 * r.reaproveitado;
    if (this.ant) {
      const dt = (agoraMs - this.ant.t) / 1000;
      if (dt > 0) {
        const nv = (n - this.ant.n) / dt, nw = (w - this.ant.r) / dt;
        if (nv >= 0) this.vv = this.vv ? 0.3 * nv + 0.7 * this.vv : nv;
        if (nw >= 0) this.vw = this.vw ? 0.3 * nw + 0.7 * this.vw : nw;
      }
    }
    this.ant = { t: agoraMs, n, r: w };
  }

  zerar() { this.vv = 0; this.vw = 0; this.ant = null; }

  eta(r: Resumo): number | null {
    return this.vw > 0 ? Math.max(0, r.total - r.ponderado) / this.vw : null;
  }
}

/** Texto do cabeçalho do painel de envios. */
export function titulo(r: Resumo, m: Medidor, lendo = 0, temPendentes = r.restantes > 0): string {
  const partes: string[] = [];
  if (temPendentes || r.total) {
    if (r.restantes > 0) {
      partes.push(`${Math.floor(r.progresso * 100)}%`);
      partes.push(`${bytes(r.enviadoLote)} de ${bytes(r.total)}`);
      if (m.vv > 0) partes.push(`${bytes(m.vv)}/s`);
      const eta = m.eta(r);
      if (eta !== null) partes.push(`~${tempo(eta)}`);
      partes.push(`${plural(r.restantes, 'arquivo')} ${r.restantes === 1 ? 'restante' : 'restantes'}`);
    }
  }
  if (r.erros) partes.push(`${r.erros} com erro`);
  if (lendo) partes.push(`Lendo pasta… ${plural(lendo, 'arquivo')}`);
  return partes.length ? partes.join(' · ') : 'Envios concluídos';
}

/** Lote novo quando entra item e nada está pendente (o progresso recomeça do zero). */
export function precisaLoteNovo(itens: ItemEnvio[]): boolean {
  return !itens.some(pendente);
}
