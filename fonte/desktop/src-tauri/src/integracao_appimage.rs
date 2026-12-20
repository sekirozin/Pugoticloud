//! Atualização dos arquivos de integração do AppImage com o menu e tema de ícones.
use std::{fs, path::Path};

const ICONES: [(&str, &[u8]); 5] = [
    (
        "scalable/apps/pugoticloud-nuvem.svg",
        include_bytes!("../icons/icon.svg"),
    ),
    (
        "32x32/apps/pugoticloud-nuvem.png",
        include_bytes!("../icons/32x32.png"),
    ),
    (
        "128x128/apps/pugoticloud-nuvem.png",
        include_bytes!("../icons/128x128.png"),
    ),
    (
        "256x256/apps/pugoticloud-nuvem.png",
        include_bytes!("../icons/128x128@2x.png"),
    ),
    (
        "512x512/apps/pugoticloud-nuvem.png",
        include_bytes!("../icons/icon.png"),
    ),
];

/// Retorna se algum arquivo mudou, para o chamador invalidar os caches do desktop.
pub(crate) fn atualizar_arquivos(atalho: &Path, icones: &Path, conteudo: &[u8]) -> bool {
    let mut mudou = atualizar_arquivo(atalho, conteudo);
    for (nome, bytes) in ICONES {
        mudou |= atualizar_arquivo(&icones.join(nome), bytes);
    }
    mudou
}

fn atualizar_arquivo(path: &Path, bytes: &[u8]) -> bool {
    if fs::read(path).ok().as_deref() == Some(bytes) {
        return false;
    }
    if let Some(dir) = path.parent() {
        if fs::create_dir_all(dir).is_err() {
            return false;
        }
    }
    fs::write(path, bytes).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atualiza_icones_antigos_com_atalho_inalterado() {
        let dir = tempfile::tempdir().unwrap();
        let atalho = dir.path().join("applications/pugoticloud-desktop.desktop");
        let icones = dir.path().join("icons/hicolor");
        let conteudo = b"[Desktop Entry]\nExec=/caminho/Pugoticloud.AppImage\n";
        assert!(atualizar_arquivos(&atalho, &icones, conteudo));
        assert!(!atualizar_arquivos(&atalho, &icones, conteudo));
        for (nome, _) in ICONES {
            fs::write(icones.join(nome), b"icone antigo").unwrap();
        }
        assert!(atualizar_arquivos(&atalho, &icones, conteudo));
        assert_eq!(fs::read(&atalho).unwrap(), conteudo);
        for (nome, bytes) in ICONES {
            assert_eq!(fs::read(icones.join(nome)).unwrap(), bytes);
        }
        fs::remove_file(icones.join(ICONES[0].0)).unwrap();
        assert!(atualizar_arquivos(&atalho, &icones, conteudo));
        assert!(!atualizar_arquivos(&atalho, &icones, conteudo));
    }
}
