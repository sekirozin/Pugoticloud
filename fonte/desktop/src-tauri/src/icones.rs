//! Ícones da bandeja desenhados em código: círculo com a cor de fundo do app e, no meio, o símbolo do
//! estado (como o cliente Nextcloud). Antisserrilhado por supersampling 4×4.

pub const FUNDO: [u8; 3] = [0xa9, 0xed, 0xcd];
const TINTA: [u8; 3] = [0x15, 0x3a, 0x2c];
const ALERTA: [u8; 3] = [0xc9, 0x2a, 0x2f];
/// Fração do quadro ocupada pelo círculo; o resto é margem transparente (a bandeja escala o quadro todo).
const ESCALA: f64 = 0.8;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Estado { Sincronizando, EmDia, Pausado, Offline, Erro }

/// Distância do ponto ao segmento a-b.
fn segmento(p: (f64, f64), a: (f64, f64), b: (f64, f64)) -> f64 {
    let (vx, vy) = (b.0 - a.0, b.1 - a.1);
    let t = (((p.0 - a.0) * vx + (p.1 - a.1) * vy) / (vx * vx + vy * vy)).clamp(0.0, 1.0);
    ((p.0 - a.0 - t * vx).powi(2) + (p.1 - a.1 - t * vy).powi(2)).sqrt()
}

fn no_triangulo(p: (f64, f64), a: (f64, f64), b: (f64, f64), c: (f64, f64)) -> bool {
    let s = |p: (f64, f64), q: (f64, f64), r: (f64, f64)| (p.0 - r.0) * (q.1 - r.1) - (q.0 - r.0) * (p.1 - r.1);
    let (d1, d2, d3) = (s(p, a, b), s(p, b, c), s(p, c, a));
    !((d1 < 0.0 || d2 < 0.0 || d3 < 0.0) && (d1 > 0.0 || d2 > 0.0 || d3 > 0.0))
}

/// Cor do símbolo no ponto (coordenadas numa grade 0..1), ou None se for fundo.
fn simbolo(e: Estado, x: f64, y: f64) -> Option<[u8; 3]> {
    let p = (x, y);
    let traco = 0.085; // meia espessura do traço
    match e {
        Estado::EmDia => (segmento(p, (0.29, 0.52), (0.44, 0.67)) < traco || segmento(p, (0.44, 0.67), (0.72, 0.36)) < traco).then_some(TINTA),
        Estado::Pausado => (segmento(p, (0.40, 0.32), (0.40, 0.68)) < traco || segmento(p, (0.60, 0.32), (0.60, 0.68)) < traco).then_some(TINTA),
        Estado::Offline => (segmento(p, (0.34, 0.34), (0.66, 0.66)) < traco || segmento(p, (0.66, 0.34), (0.34, 0.66)) < traco).then_some(TINTA),
        Estado::Erro => (segmento(p, (0.5, 0.25), (0.5, 0.52)) < traco || ((x - 0.5).powi(2) + (y - 0.75).powi(2)).sqrt() < traco * 1.1).then_some(ALERTA),
        Estado::Sincronizando => {
            // Dois arcos de anel com uma ponta de seta cada (giram no sentido horário).
            let (cx, cy, r) = (0.5, 0.5, 0.235);
            let d = ((x - cx).powi(2) + (y - cy).powi(2)).sqrt();
            let ang = (y - cy).atan2(x - cx).to_degrees().rem_euclid(360.0);
            let no_arco = (ang > 25.0 && ang < 150.0) || (ang > 205.0 && ang < 330.0);
            if (d - r).abs() < traco * 0.95 && no_arco {
                return Some(TINTA);
            }
            // Setas no fim de cada arco (150° e 330°), apontando no sentido do giro.
            for fim in [150f64, 330f64] {
                let a = fim.to_radians();
                let (px, py) = (cx + r * a.cos(), cy + r * a.sin());
                let (tx, ty) = (-a.sin(), a.cos()); // tangente no sentido horário (eixo y para baixo)
                let (nx, ny) = (a.cos(), a.sin());
                let ponta = (px + tx * 0.17, py + ty * 0.17);
                let b1 = (px + nx * 0.14, py + ny * 0.14);
                let b2 = (px - nx * 0.14, py - ny * 0.14);
                if no_triangulo(p, ponta, b1, b2) {
                    return Some(TINTA);
                }
            }
            None
        }
    }
}

/// RGBA lado×lado do ícone redondo para o estado.
pub fn desenhar(e: Estado, lado: u32) -> Vec<u8> {
    let n = lado as usize;
    let mut px = vec![0u8; n * n * 4];
    const SS: usize = 4;
    for py in 0..n {
        for pxx in 0..n {
            let (mut acc, mut cobertura) = ([0f64; 3], 0f64);
            for sy in 0..SS {
                for sx in 0..SS {
                    let x = 0.5 + ((pxx as f64 + (sx as f64 + 0.5) / SS as f64) / n as f64 - 0.5) / ESCALA;
                    let y = 0.5 + ((py as f64 + (sy as f64 + 0.5) / SS as f64) / n as f64 - 0.5) / ESCALA;
                    if ((x - 0.5).powi(2) + (y - 0.5).powi(2)).sqrt() > 0.5 {
                        continue;
                    }
                    let c = simbolo(e, x, y).unwrap_or(FUNDO);
                    for k in 0..3 {
                        acc[k] += c[k] as f64;
                    }
                    cobertura += 1.0;
                }
            }
            let i = (py * n + pxx) * 4;
            if cobertura > 0.0 {
                for k in 0..3 {
                    px[i + k] = (acc[k] / cobertura).round() as u8;
                }
                px[i + 3] = (cobertura / (SS * SS) as f64 * 255.0).round() as u8;
            }
        }
    }
    px
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redondo_com_cantos_transparentes_e_simbolo_no_meio() {
        for e in [Estado::Sincronizando, Estado::EmDia, Estado::Pausado, Estado::Offline, Estado::Erro] {
            let px = desenhar(e, 64);
            assert_eq!(px[3], 0, "canto deve ser transparente");
            let meio = |x: usize, y: usize| &px[(y * 64 + x) * 4..(y * 64 + x) * 4 + 4];
            assert_eq!(meio(32, 2)[3], 0, "margem transparente");
            assert_eq!(meio(32, 9)[3], 255, "borda do círculo opaca");
            let tinta = (0..64 * 64).filter(|i| px[i * 4 + 3] == 255 && px[i * 4..i * 4 + 3] != FUNDO).count();
            assert!(tinta > 100, "{e:?} sem símbolo ({tinta} px)");
        }
    }
    #[test]
    #[ignore]
    fn gerar_amostras() {
        // cargo test --no-default-features gerar_amostras -- --ignored ; gera PAMs em $PUGOTICLOUD_AMOSTRAS
        let dir = std::env::var("PUGOTICLOUD_AMOSTRAS").unwrap();
        for (nome, e) in [("sinc", Estado::Sincronizando), ("ok", Estado::EmDia), ("pausa", Estado::Pausado), ("off", Estado::Offline), ("erro", Estado::Erro)] {
            let mut f = format!("P7\nWIDTH 128\nHEIGHT 128\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n").into_bytes();
            f.extend(desenhar(e, 128));
            std::fs::write(format!("{dir}/{nome}.pam"), f).unwrap();
        }
    }
}
