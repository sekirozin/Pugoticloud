use crate::servidor::{Autorizacao, Consulta, Perfil, Servidor};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{io::Write, path::PathBuf, sync::Mutex};
use tauri::{Manager, State};
use tauri_plugin_opener::OpenerExt;

#[derive(Clone)]
struct Conexao {
    servidor: Servidor,
    token: String,
    config: Configuracao,
}
#[derive(Clone)]
struct Pendente {
    servidor: Servidor,
    autorizacao: Autorizacao,
}
#[derive(Default)]
struct Estado {
    conexao: Mutex<Option<Conexao>>,
    pendente: Mutex<Option<Pendente>>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Configuracao {
    servidor: String,
    perfil: Perfil,
    dispositivo_id: String,
    selecao: Option<Selecao>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Selecao {
    pasta_local: String,
    tudo: bool,
    pastas: Vec<String>,
}

fn cofre(config: &Configuracao) -> Result<keyring::Entry, String> {
    let conta = format!(
        "{:x}:{}",
        Sha256::digest(config.servidor.as_bytes()),
        config.perfil.id
    );
    keyring::Entry::new("com.pugotilab.pugoticloud", &conta)
        .map_err(|_| "Não foi possível acessar o cofre do sistema".into())
}
fn arquivo(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|_| "Pasta de configuração indisponível")?;
    std::fs::create_dir_all(&dir).map_err(|_| "Não foi possível criar a pasta de configuração")?;
    Ok(dir.join("conexao.json"))
}
fn gravar(app: &tauri::AppHandle, config: &Configuracao) -> Result<(), String> {
    let path = arquivo(app)?;
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap())
        .map_err(|_| "Não foi possível salvar a configuração")?;
    tmp.write_all(&serde_json::to_vec_pretty(config).map_err(|_| "Configuração inválida")?)
        .map_err(|_| "Falha ao gravar configuração")?;
    tmp.as_file()
        .sync_all()
        .map_err(|_| "Falha ao persistir configuração")?;
    tmp.persist(path)
        .map_err(|_| "Falha ao substituir configuração")?;
    Ok(())
}
fn conexao(estado: &Estado) -> Result<Conexao, String> {
    estado
        .conexao
        .lock()
        .map_err(|_| "Estado indisponível")?
        .clone()
        .ok_or("Conecte sua conta primeiro".into())
}

#[tauri::command]
async fn descobrir_servidor(endereco: String) -> Result<String, String> {
    let s = Servidor::novo(&endereco)?;
    s.descobrir().await?;
    Ok(s.url.to_string())
}

#[tauri::command]
async fn iniciar_login(
    endereco: String,
    nome: String,
    estado: State<'_, Estado>,
) -> Result<Value, String> {
    let servidor = Servidor::novo(&endereco)?;
    servidor.descobrir().await?;
    let a: Autorizacao = servidor
        .api(
            Method::POST,
            "/api/desktop/autorizacoes",
            None,
            Some(json!({ "nome": nome })),
        )
        .await?;
    uuid::Uuid::parse_str(&a.id).map_err(|_| "Autorização inválida")?;
    let resposta = json!({ "id": a.id, "codigo": a.codigo, "expiraEm": a.expira_em, "intervalo": a.intervalo.clamp(3, 30) });
    *estado.pendente.lock().map_err(|_| "Estado indisponível")? = Some(Pendente {
        servidor,
        autorizacao: a,
    });
    Ok(resposta)
}

#[tauri::command]
fn abrir_login(app: tauri::AppHandle, estado: State<'_, Estado>) -> Result<(), String> {
    let p = estado
        .pendente
        .lock()
        .map_err(|_| "Estado indisponível")?
        .clone()
        .ok_or("Inicie a conexão novamente")?;
    let url = p
        .servidor
        .url
        .join(&format!("/desktop/autorizar/{}", p.autorizacao.id))
        .map_err(|_| "Endereço inválido")?;
    app.opener()
        .open_url(url.to_string(), None::<&str>)
        .map_err(|_| "Não foi possível abrir o navegador".into())
}

#[tauri::command]
fn cancelar_login(estado: State<'_, Estado>) -> Result<(), String> {
    *estado.pendente.lock().map_err(|_| "Estado indisponível")? = None;
    Ok(())
}

#[tauri::command]
async fn consultar_login(
    app: tauri::AppHandle,
    estado: State<'_, Estado>,
) -> Result<Value, String> {
    let p = estado
        .pendente
        .lock()
        .map_err(|_| "Estado indisponível")?
        .clone()
        .ok_or("Conexão cancelada")?;
    let r: Consulta = p
        .servidor
        .api(
            Method::POST,
            "/api/desktop/consultar",
            None,
            Some(json!({ "segredo": p.autorizacao.segredo })),
        )
        .await?;
    if r.estado != "autorizado" {
        return Ok(json!({ "estado": r.estado }));
    }
    let token = r.token.ok_or("Resposta de autorização incompleta")?;
    let perfil = p.servidor.perfil(&token).await?;
    let config = Configuracao {
        servidor: p.servidor.url.to_string(),
        perfil,
        dispositivo_id: r.dispositivo_id.ok_or("Dispositivo ausente")?,
        selecao: None,
    };
    let mut pendente = estado.pendente.lock().map_err(|_| "Estado indisponível")?;
    if pendente.as_ref().map(|x| &x.autorizacao.id) != Some(&p.autorizacao.id) {
        return Err("Conexão cancelada".into());
    }
    cofre(&config)?
        .set_password(&token)
        .map_err(|_| "Desbloqueie o cofre de senhas do sistema e tente novamente")?;
    gravar(&app, &config)?;
    *estado.conexao.lock().map_err(|_| "Estado indisponível")? = Some(Conexao {
        servidor: p.servidor,
        token,
        config: config.clone(),
    });
    *pendente = None;
    Ok(json!({ "estado": "autorizado", "config": config }))
}

#[tauri::command]
async fn carregar_conexao(
    app: tauri::AppHandle,
    estado: State<'_, Estado>,
) -> Result<Option<Configuracao>, String> {
    let path = arquivo(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let texto = std::fs::read(path).map_err(|_| "Não foi possível ler a conexão salva")?;
    let mut config: Configuracao =
        serde_json::from_slice(&texto).map_err(|_| "Configuração salva inválida")?;
    let servidor = Servidor::novo(&config.servidor)?;
    let token = cofre(&config)?
        .get_password()
        .map_err(|_| "Desbloqueie o cofre do sistema ou conecte sua conta novamente")?;
    let perfil = servidor.perfil(&token).await?;
    if perfil.id != config.perfil.id {
        return Err("A conta do servidor mudou. Conecte novamente".into());
    }
    config.perfil = perfil;
    *estado.conexao.lock().map_err(|_| "Estado indisponível")? = Some(Conexao {
        servidor,
        token,
        config: config.clone(),
    });
    Ok(Some(config))
}

#[tauri::command]
async fn listar_pastas(
    id: String,
    cursor: Option<String>,
    estado: State<'_, Estado>,
) -> Result<Value, String> {
    let c = conexao(&estado)?;
    let mut r = c.servidor.listar(&c.token, &id, cursor).await?;
    if let Some(itens) = r["itens"].as_array_mut() {
        itens.retain(|v| v["tipo"] == "pasta");
    }
    Ok(r)
}

#[tauri::command]
fn pasta_local_padrao() -> Result<String, String> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))
        .ok_or("Pasta pessoal indisponível")?;
    Ok(std::path::PathBuf::from(home).join("Pugoticloud").to_string_lossy().into_owned())
}

#[tauri::command]
async fn salvar_selecao(
    app: tauri::AppHandle,
    selecao: Selecao,
    estado: State<'_, Estado>,
) -> Result<Configuracao, String> {
    let mut c = conexao(&estado)?;
    let padrao = pasta_local_padrao()?;
    if selecao.pasta_local == padrao {
        std::fs::create_dir_all(&padrao).map_err(|_| "Não foi possível criar a pasta padrão")?;
    }
    let path = std::fs::canonicalize(&selecao.pasta_local)
        .map_err(|_| "Escolha uma pasta local existente")?;
    if !path.is_dir() || path.parent().is_none() {
        return Err("Escolha uma pasta, não a raiz do disco".into());
    }
    // Verifica escrita sem modificar arquivos existentes.
    let prova =
        tempfile::NamedTempFile::new_in(&path).map_err(|_| "A pasta local não permite escrita")?;
    drop(prova);
    if !selecao.tudo && selecao.pastas.is_empty() {
        return Err("Selecione ao menos uma pasta".into());
    }
    if selecao.pastas.len() > 500 {
        return Err("Selecione até 500 pastas ou sincronize tudo".into());
    }
    let ids = if selecao.tudo {
        vec![c.config.perfil.raiz_id.clone()]
    } else {
        selecao.pastas.clone()
    };
    for id in &ids {
        c.servidor.pasta(&c.token, id).await?;
    }
    c.config.selecao = Some(Selecao {
        pasta_local: path.to_string_lossy().to_string(),
        tudo: selecao.tudo,
        pastas: ids,
    });
    let mut atual = estado.conexao.lock().map_err(|_| "Estado indisponível")?;
    if atual.as_ref().map(|x| &x.config.dispositivo_id) != Some(&c.config.dispositivo_id) {
        return Err("A conexão mudou. Tente novamente".into());
    }
    gravar(&app, &c.config)?;
    let config = c.config.clone();
    *atual = Some(c);
    Ok(config)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argumentos, _| {
            if !argumentos.iter().any(|a| a == "pugoticloud://autorizado") { return; }
            if let Some(janela) = app.get_webview_window("main") {
                let _ = janela.unminimize();
                let _ = janela.show();
                let _ = janela.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .manage(Estado::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            descobrir_servidor,
            iniciar_login,
            abrir_login,
            cancelar_login,
            consultar_login,
            carregar_conexao,
            listar_pastas,
            pasta_local_padrao,
            salvar_selecao
        ])
        .run(tauri::generate_context!())
        .expect("Não foi possível iniciar o Pugoticloud");
}
