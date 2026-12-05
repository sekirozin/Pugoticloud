use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};
use url::Url;

pub const ORIGEM_LOJA_PADRAO: &str = "https://pugotilab.com";

pub fn versao_atual() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

pub fn plataforma_atual() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

pub fn origem_loja() -> String {
    std::env::var("PUGOTISTORE_ORIGIN")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| ORIGEM_LOJA_PADRAO.to_string())
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PacoteLoja {
    pub label: Option<String>,
    pub filename: String,
    #[serde(default)]
    pub size: u64,
    pub sha256: String,
    pub download: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VersaoLoja {
    pub version: String,
    pub display_version: Option<String>,
    pub notes: Option<String>,
    #[serde(default)]
    pub size: u64,
    pub sha256: Option<String>,
    pub download: String,
    #[serde(default)]
    pub packages: Vec<PacoteLoja>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RespostaLoja {
    available: bool,
    latest: Option<VersaoLoja>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InfoAtualizacao {
    pub versao_atual: String,
    pub disponivel: bool,
    pub versao: Option<String>,
    pub rotulo: Option<String>,
    pub notas: Option<String>,
    pub arquivo: Option<String>,
    pub tamanho: u64,
    pub sha256: Option<String>,
    pub download_url: Option<String>,
    pub baixado_em: Option<String>,
    pub pronto: bool,
}

fn escolher_pacote<'a>(latest: &'a VersaoLoja, plataforma: &str) -> (String, String, u64, Option<String>) {
    if !latest.packages.is_empty() {
        let preferido = if plataforma == "linux" {
            latest
                .packages
                .iter()
                .find(|p| p.filename.to_lowercase().ends_with(".appimage"))
        } else if plataforma == "windows" {
            latest
                .packages
                .iter()
                .find(|p| p.filename.to_lowercase().ends_with(".exe"))
                .or_else(|| {
                    latest
                        .packages
                        .iter()
                        .find(|p| p.filename.to_lowercase().ends_with(".msi"))
                })
        } else {
            None
        }
        .unwrap_or(&latest.packages[0]);
        return (
            preferido.filename.clone(),
            preferido.download.clone(),
            preferido.size,
            Some(preferido.sha256.clone()),
        );
    }
    let nome = if plataforma == "windows" {
        format!("Pugoticloud-{}-setup.exe", latest.version)
    } else {
        format!("Pugoticloud-{}.AppImage", latest.version)
    };
    (nome, latest.download.clone(), latest.size, latest.sha256.clone())
}

fn cliente() -> Result<Client, String> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(180))
        .user_agent(format!("Pugoticloud-Desktop/{}", versao_atual()))
        .build()
        .map_err(|_| "Não foi possível preparar a verificação de atualização".to_string())
}

fn caminho_staged(pasta_cache: &Path, sha: &str, arquivo: &str) -> PathBuf {
    let prefixo: String = sha.chars().take(12).collect();
    let limpo: String = arquivo
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    pasta_cache.join(format!("{prefixo}-{limpo}"))
}

pub fn sha256_arquivo(caminho: &Path) -> Result<String, String> {
    let mut f = fs::File::open(caminho).map_err(|_| "Arquivo de atualização inacessível")?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = std::io::Read::read(&mut f, &mut buf).map_err(|_| "Falha ao ler arquivo")?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

pub async fn verificar(
    store_origin: &str,
    token: &str,
    versao: &str,
    plataforma: &str,
    pasta_cache: &Path,
) -> Result<InfoAtualizacao, String> {
    let base = Url::parse(store_origin).map_err(|_| "Endereço da loja inválido")?;
    let mut url = base
        .join(&format!("/store/api/updates/cloud/{plataforma}"))
        .map_err(|_| "Caminho da loja inválido")?;
    url.query_pairs_mut().append_pair("version", versao);

    let res = cliente()?
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| "Não foi possível consultar a Pugotistore")?;
    let status = res.status();
    if status.as_u16() == 401 {
        return Err("Sessão não autorizada para consultar atualizações".into());
    }
    if !status.is_success() {
        return Err(format!("A loja respondeu HTTP {}", status.as_u16()));
    }
    let body: RespostaLoja = res
        .json()
        .await
        .map_err(|_| "Resposta de atualização em formato inválido")?;

    let Some(latest) = body.latest else {
        return Ok(InfoAtualizacao {
            versao_atual: versao.to_string(),
            disponivel: false,
            versao: None,
            rotulo: None,
            notas: None,
            arquivo: None,
            tamanho: 0,
            sha256: None,
            download_url: None,
            baixado_em: None,
            pronto: false,
        });
    };

    let (arquivo, download_url, tamanho, sha) = escolher_pacote(&latest, plataforma);
    let mut baixado_em = None;
    let mut pronto = false;
    if body.available {
        if let Some(esperado) = sha.as_deref() {
            let candidato = caminho_staged(pasta_cache, esperado, &arquivo);
            if candidato.is_file() {
                if sha256_arquivo(&candidato)
                    .map(|h| h.eq_ignore_ascii_case(esperado))
                    .unwrap_or(false)
                {
                    baixado_em = Some(candidato.to_string_lossy().into_owned());
                    pronto = true;
                }
            }
        }
    }

    Ok(InfoAtualizacao {
        versao_atual: versao.to_string(),
        disponivel: body.available,
        versao: Some(latest.version),
        rotulo: latest.display_version,
        notas: latest.notes,
        arquivo: Some(arquivo),
        tamanho,
        sha256: sha,
        download_url: Some(download_url),
        baixado_em,
        pronto,
    })
}

pub async fn baixar(
    store_origin: &str,
    token: &str,
    info: &InfoAtualizacao,
    pasta_cache: &Path,
) -> Result<InfoAtualizacao, String> {
    if !info.disponivel {
        return Err("Não há atualização disponível".into());
    }
    let download_path = info
        .download_url
        .as_deref()
        .ok_or("Link de download ausente")?;
    let sha_esperado = info
        .sha256
        .as_deref()
        .filter(|s| s.len() == 64)
        .ok_or("A loja não informou o SHA-256 desta atualização; download recusado")?;
    let arquivo = info
        .arquivo
        .as_deref()
        .ok_or("Nome do arquivo ausente")?;

    fs::create_dir_all(pasta_cache).map_err(|_| "Não foi possível preparar a pasta de atualizações")?;
    let destino = caminho_staged(pasta_cache, sha_esperado, arquivo);
    if destino.is_file()
        && sha256_arquivo(&destino)
            .map(|h| h.eq_ignore_ascii_case(sha_esperado))
            .unwrap_or(false)
    {
        let mut atualizado = info.clone();
        atualizado.baixado_em = Some(destino.to_string_lossy().into_owned());
        atualizado.pronto = true;
        return Ok(atualizado);
    }

    let base = Url::parse(store_origin).map_err(|_| "Endereço da loja inválido")?;
    let url = base
        .join(download_path)
        .map_err(|_| "Endereço de download inválido")?;
    if url.origin() != base.origin() {
        return Err("Origem de download inesperada".into());
    }

    let mut res = cliente()?
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| "Falha ao baixar a atualização")?;
    if !res.status().is_success() {
        return Err(format!("Falha no download (HTTP {})", res.status().as_u16()));
    }

    let mut tmp = tempfile::Builder::new()
        .prefix(".upd-")
        .suffix(".part")
        .tempfile_in(pasta_cache)
        .map_err(|_| "Não foi possível criar arquivo temporário")?;
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|_| "Download interrompido antes do fim")?
    {
        total = total.saturating_add(chunk.len() as u64);
        if total > 512 * 1024 * 1024 {
            return Err("Arquivo excedeu o limite permitido".into());
        }
        hasher.update(&chunk);
        tmp.write_all(&chunk)
            .map_err(|_| "Erro ao gravar arquivo da atualização")?;
    }
    tmp.as_file()
        .sync_all()
        .map_err(|_| "Erro ao sincronizar arquivo em disco")?;

    if info.tamanho > 0 && total != info.tamanho {
        return Err("Download incompleto: tamanho diferente do publicado".into());
    }
    let calculado = format!("{:x}", hasher.finalize());
    if !calculado.eq_ignore_ascii_case(sha_esperado) {
        return Err("SHA-256 não confere com o publicado na Pugotistore; arquivo descartado".into());
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o755));
    }

    tmp.persist(&destino)
        .map_err(|_| "Não foi possível salvar a atualização verificada")?;

    let mut atualizado = info.clone();
    atualizado.baixado_em = Some(destino.to_string_lossy().into_owned());
    atualizado.pronto = true;
    Ok(atualizado)
}

/// Caminho do executável/AppImage atual no Linux que pode ser substituído atomicamente.
pub fn alvo_substituicao_linux() -> Option<PathBuf> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    if let Some(appimage) = std::env::var_os("APPIMAGE") {
        let p = PathBuf::from(appimage);
        if p.is_file() {
            return Some(p);
        }
    }
    std::env::current_exe().ok().filter(|p| p.is_file())
}

/// Troca atômica no Linux mantendo `<arquivo>.anterior` para rollback.
pub fn aplicar_em_disco(arquivo_baixado: &Path, destino: &Path) -> Result<(), String> {
    if !arquivo_baixado.is_file() {
        return Err("Arquivo de atualização não encontrado".into());
    }
    let pasta = destino
        .parent()
        .ok_or("Destino de instalação inválido")?;
    let mut tmp = tempfile::Builder::new()
        .prefix(".pugoticloud-novo-")
        .tempfile_in(pasta)
        .map_err(|_| "Sem permissão para atualizar nesta pasta")?;
    let mut origem = fs::File::open(arquivo_baixado)
        .map_err(|_| "Não foi possível abrir o arquivo baixado")?;
    std::io::copy(&mut origem, tmp.as_file_mut())
        .map_err(|_| "Falha ao copiar a nova versão")?;
    tmp.as_file()
        .sync_all()
        .map_err(|_| "Falha ao gravar a nova versão")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o755));
    }
    let backup = destino.with_file_name(format!(
        "{}.anterior",
        destino
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("pugoticloud")
    ));
    if destino.exists() {
        let _ = fs::remove_file(&backup);
        fs::rename(destino, &backup)
            .map_err(|_| "Não foi possível guardar a versão anterior")?;
    }
    if let Err(_) = tmp.persist(destino) {
        if backup.exists() {
            let _ = fs::rename(&backup, destino);
        }
        return Err("Não foi possível substituir o executável; versão anterior restaurada".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn mock_store(payload: Vec<u8>, sha_override: Option<String>) -> (String, tokio::task::JoinHandle<()>) {
        let sha = sha_override.unwrap_or_else(|| format!("{:x}", Sha256::digest(&payload)));
        let size = payload.len();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            for _ in 0..4 {
                let Ok((mut socket, _)) = listener.accept().await else { break };
                let mut buf = [0u8; 2048];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let authed = req.to_lowercase().contains("authorization: bearer aaaa");
                let (status, ctype, body): (&str, &str, Vec<u8>) = if !authed {
                    ("401 Unauthorized", "application/json", b"{\"error\":\"unauth\"}".to_vec())
                } else if req.starts_with("GET /store/api/updates/cloud/linux") {
                    let json = serde_json::json!({
                        "channel": "stable",
                        "available": true,
                        "latest": {
                            "version": "0.6.0",
                            "displayVersion": "Beta 0.6.0",
                            "notes": "Correções de estabilidade",
                            "size": size,
                            "sha256": sha,
                            "download": "/store/download/11111111-1111-1111-1111-111111111111",
                            "packages": [
                                {
                                    "label": "AppImage",
                                    "filename": "Pugoticloud_Beta_amd64.AppImage",
                                    "size": size,
                                    "sha256": sha,
                                    "download": "/store/download/11111111-1111-1111-1111-111111111111"
                                }
                            ]
                        }
                    });
                    ("200 OK", "application/json", json.to_string().into_bytes())
                } else if req.starts_with("GET /store/download/11111111-1111-1111-1111-111111111111") {
                    ("200 OK", "application/octet-stream", payload.clone())
                } else {
                    ("404 Not Found", "text/plain", b"not found".to_vec())
                };
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = socket.write_all(head.as_bytes()).await;
                let _ = socket.write_all(&body).await;
            }
        });
        (format!("http://{addr}"), handle)
    }

    #[tokio::test]
    async fn verifica_baixa_valida_sha_e_aplica_com_rollback() {
        let bytes = b"#!/bin/sh\necho nova-versao\n".to_vec();
        let (origin, _srv) = mock_store(bytes.clone(), None).await;
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("updates");

        let info = verificar(&origin, "aaaa", "0.5.0", "linux", &cache)
            .await
            .expect("verificação deveria funcionar");
        assert!(info.disponivel);
        assert_eq!(info.versao.as_deref(), Some("0.6.0"));
        assert!(!info.pronto);

        let baixado = baixar(&origin, "aaaa", &info, &cache)
            .await
            .expect("download válido deveria passar");
        assert!(baixado.pronto);
        let staged = PathBuf::from(baixado.baixado_em.as_deref().unwrap());
        assert!(staged.is_file());

        // Troca atômica preserva .anterior
        let destino = dir.path().join("Pugoticloud.AppImage");
        fs::write(&destino, b"versao-antiga").unwrap();
        aplicar_em_disco(&staged, &destino).expect("aplicação atômica deveria funcionar");
        assert_eq!(fs::read(&destino).unwrap(), bytes);
        assert_eq!(
            fs::read(dir.path().join("Pugoticloud.AppImage.anterior")).unwrap(),
            b"versao-antiga"
        );
    }

    #[tokio::test]
    async fn recusa_arquivo_com_sha256_invalido() {
        let bytes = b"conteudo-corrompido".to_vec();
        let (origin, _srv) = mock_store(bytes, Some("0".repeat(64))).await;
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("updates");

        let info = verificar(&origin, "aaaa", "0.5.0", "linux", &cache).await.unwrap();
        let err = baixar(&origin, "aaaa", &info, &cache).await.unwrap_err();
        assert!(err.contains("SHA-256"), "erro inesperado: {err}");
    }
}
