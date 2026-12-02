use crate::servidor::{Autorizacao, Consulta, Perfil, Servidor};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use crate::sync::{Motor, Painel};
use std::{
    io::Write,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    time::Duration,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, State, WindowEvent,
};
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
    painel: Painel,
    pausa: Arc<AtomicBool>,
    gatilho: Mutex<Option<mpsc::Sender<()>>>,
    bandeja: AtomicBool,
}

/// Acorda o laço de sincronização, criando a thread na primeira chamada.
fn iniciar_sync(app: &AppHandle) {
    let estado = app.state::<Estado>();
    let Ok(mut gatilho) = estado.gatilho.lock() else { return };
    if let Some(tx) = gatilho.as_ref() {
        if tx.send(()).is_ok() {
            return;
        }
    }
    let (tx, rx) = mpsc::channel();
    let app2 = app.clone();
    if std::thread::Builder::new()
        .name("pugoticloud-sync".into())
        .spawn(move || laco(app2, rx))
        .is_ok()
    {
        *gatilho = Some(tx);
    }
}

fn fase(painel: &Painel, fase: &str, erro: Option<String>) {
    if let Some(e) = erro.as_ref() {
        crate::sync::registrar_log(&format!("Erro ({fase}): {e}"));
    }
    if let Ok(mut s) = painel.lock() {
        s.fase = fase.into();
        s.erro = erro;
    }
}

fn laco(app: AppHandle, rx: mpsc::Receiver<()>) {
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(_) => {
            fase(&app.state::<Estado>().painel, "erro", Some("Falha ao iniciar a sincronização".into()));
            return;
        }
    };
    let mut motor: Option<(String, Motor)> = None;
    // Observador da pasta local: acorda o ciclo logo depois de uma alteração. Sem ele, o ciclo de 60 s cobre.
    let mut _observador: Option<notify::RecommendedWatcher> = None;
    loop {
        let estado = app.state::<Estado>();
        let conexao = estado.conexao.lock().ok().and_then(|c| c.clone());
        if estado.pausa.load(Ordering::SeqCst) {
            fase(&estado.painel, "pausado", None);
        } else if let Some((c, sel)) = conexao.and_then(|c| {
            let sel = c.config.selecao.clone()?;
            Some((c, sel))
        }) {
            let chave = format!(
                "{}|{}|{}|{}|{}",
                c.config.servidor, c.config.dispositivo_id, sel.pasta_local, sel.pastas.join(","), c.token.len()
            );
            if motor.as_ref().map(|(k, _)| k != &chave).unwrap_or(true) {
                motor = None;
                let aberto = app
                    .path()
                    .app_data_dir()
                    .map_err(|_| "Pasta de dados indisponível".to_string())
                    .and_then(|dir| {
                        std::fs::create_dir_all(&dir).map_err(|_| "Não foi possível criar a pasta de dados".to_string())?;
                        let _ = crate::sync::LOG.set(dir.join("atividade.log"));
                        let id = Sha256::digest(
                            format!("{}|{}|{}", c.config.servidor, c.config.perfil.id, sel.pasta_local).as_bytes(),
                        );
                        Motor::abrir(
                            &dir.join(format!("sync-{:x}.db", id)),
                            std::path::Path::new(&sel.pasta_local),
                            c.servidor.clone(),
                            c.token.clone(),
                            c.config.perfil.raiz_id.clone(),
                            sel.pastas.clone(),
                            estado.painel.clone(),
                            estado.pausa.clone(),
                        )
                    });
                _observador = None;
                if aberto.is_ok() {
                    _observador = observar(&app, std::path::Path::new(&sel.pasta_local));
                }
                match aberto {
                    Ok(m) => motor = Some((chave, m)),
                    Err(e) => fase(&estado.painel, "erro", Some(e)),
                }
            }
            if let Some((_, m)) = motor.as_ref() {
                fase(&estado.painel, "sincronizando", None);
                if let Err(e) = rt.block_on(m.ciclo()) {
                    if estado.pausa.load(Ordering::SeqCst) {
                        fase(&estado.painel, "pausado", None);
                    } else {
                        fase(&estado.painel, "erro", Some(e));
                    }
                }
            }
        } else {
            motor = None;
            _observador = None;
            fase(&estado.painel, "parado", None);
        }
        match rx.recv_timeout(Duration::from_secs(60)) {
            Ok(()) => {
                // Junta a rajada de eventos de um salvamento ou cópia num ciclo só.
                std::thread::sleep(Duration::from_secs(3));
                while rx.try_recv().is_ok() {}
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// Observa a pasta local recursivamente e manda um gatilho ao laço. Ignora os arquivos internos
/// (.pugoticloud-*: temporários de download, lixeira local, marcador da raiz).
fn observar(app: &AppHandle, pasta: &std::path::Path) -> Option<notify::RecommendedWatcher> {
    use notify::{EventKind, RecursiveMode, Watcher};
    let tx = app.state::<Estado>().gatilho.lock().ok()?.clone()?;
    let mut w = notify::recommended_watcher(move |r: notify::Result<notify::Event>| {
        let Ok(ev) = r else { return };
        if matches!(ev.kind, EventKind::Access(_)) {
            return;
        }
        let interno = |p: &std::path::PathBuf| {
            p.components().any(|c| c.as_os_str().to_string_lossy().starts_with(".pugoticloud-"))
        };
        if ev.paths.iter().all(interno) {
            return;
        }
        let _ = tx.send(());
    })
    .ok()?;
    w.watch(pasta, RecursiveMode::Recursive).ok()?;
    Some(w)
}

fn icone(e: crate::icones::Estado) -> tauri::image::Image<'static> {
    tauri::image::Image::new_owned(crate::icones::desenhar(e, 64), 64, 64)
}

fn milhar(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push('.');
        }
        out.push(c);
    }
    out
}

/// Estado resumido para a bandeja: (ícone, texto).
fn resumo(estado: &Estado) -> (crate::icones::Estado, String) {
    use crate::icones::Estado as I;
    let s = match estado.painel.lock() {
        Ok(s) => s.clone(),
        Err(_) => return (I::Erro, "Estado indisponível".into()),
    };
    if estado.pausa.load(Ordering::SeqCst) {
        return (I::Pausado, "Sincronização pausada".into());
    }
    match s.fase.as_str() {
        "erro" => {
            let e = s.erro.unwrap_or_default();
            let sem_rede = ["conex", "connection", "error sending", "demorou", "timed out", "dns"].iter().any(|x| e.to_lowercase().contains(x));
            if sem_rede {
                (I::Offline, "Sem conexão com o servidor; tentando de novo".into())
            } else {
                (I::Erro, format!("Erro: {}", e.chars().take(80).collect::<String>()))
            }
        }
        "sincronizando" | "verificando" | "enviando" | "baixando" => {
            if s.itens > 0 {
                (I::Sincronizando, format!("Sincronizando: {} de {} itens", milhar(s.feitos.min(s.itens)), milhar(s.itens)))
            } else {
                (I::Sincronizando, "Verificando arquivos…".into())
            }
        }
        "sincronizado" => match s.erro {
            Some(e) => (I::EmDia, format!("Em dia ({e})")),
            None => (I::EmDia, "Arquivos em dia".into()),
        },
        "parado" => (I::Pausado, "Sincronização não configurada".into()),
        _ => (I::Sincronizando, "Iniciando…".into()),
    }
}

/// Atualiza ícone, dica e a primeira linha do menu da bandeja a cada 2 s.
fn vigiar_bandeja(app: AppHandle, status: MenuItem<tauri::Wry>) {
    use crate::icones::Estado as I;
    let icones: Vec<(I, tauri::image::Image<'static>)> =
        [I::Sincronizando, I::EmDia, I::Pausado, I::Offline, I::Erro].into_iter().map(|e| (e, icone(e))).collect();
    let _ = std::thread::Builder::new().name("pugoticloud-bandeja".into()).spawn(move || {
        let mut anterior: (Option<I>, String) = (None, String::new());
        loop {
            let (k, texto) = resumo(&app.state::<Estado>());
            if (Some(k), texto.clone()) != anterior {
                if let Some(tray) = app.tray_by_id("principal") {
                    if anterior.0 != Some(k) {
                        if let Some((_, img)) = icones.iter().find(|(c, _)| *c == k) {
                            let _ = tray.set_icon(Some(img.clone()));
                        }
                    }
                    let _ = tray.set_tooltip(Some(format!("Pugoticloud — {texto}")));
                }
                let _ = status.set_text(&texto);
                anterior = (Some(k), texto);
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
}

fn mostrar(app: &AppHandle) {
    if let Some(janela) = app.get_webview_window("main") {
        let _ = janela.unminimize();
        let _ = janela.show();
        let _ = janela.set_focus();
    }
}

#[tauri::command]
fn status_sync(estado: State<'_, Estado>) -> Result<Value, String> {
    let s = estado.painel.lock().map_err(|_| "Estado indisponível")?.clone();
    let configurado = estado
        .conexao
        .lock()
        .map_err(|_| "Estado indisponível")?
        .as_ref()
        .map(|c| c.config.selecao.is_some())
        .unwrap_or(false);
    let mut v = serde_json::to_value(s).map_err(|_| "Status inválido")?;
    v["pausado"] = json!(estado.pausa.load(Ordering::SeqCst));
    v["configurado"] = json!(configurado);
    Ok(v)
}

#[tauri::command]
fn pausar_sync(pausado: bool, app: AppHandle, estado: State<'_, Estado>) {
    estado.pausa.store(pausado, Ordering::SeqCst);
    iniciar_sync(&app);
}

#[tauri::command]
fn sincronizar_agora(app: AppHandle) {
    iniciar_sync(&app);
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
    drop(pendente);
    iniciar_sync(&app);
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
    iniciar_sync(&app);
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
    drop(atual);
    iniciar_sync(&app);
    Ok(config)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| mostrar(app)))
        .plugin(tauri_plugin_deep_link::init())
        .manage(Estado::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let h = app.handle();
            let status = MenuItem::with_id(h, "status", "Iniciando…", false, None::<&str>)?;
            let separador = tauri::menu::PredefinedMenuItem::separator(h)?;
            let itens = (
                MenuItem::with_id(h, "mostrar", "Abrir Pugoticloud", true, None::<&str>)?,
                MenuItem::with_id(h, "pausar", "Pausar/retomar", true, None::<&str>)?,
                MenuItem::with_id(h, "agora", "Sincronizar agora", true, None::<&str>)?,
                MenuItem::with_id(h, "sair", "Sair", true, None::<&str>)?,
            );
            let menu = Menu::with_items(h, &[&status, &separador, &itens.0, &itens.1, &itens.2, &itens.3])?;
            let mut tray = TrayIconBuilder::with_id("principal")
                .tooltip("Pugoticloud")
                .menu(&menu)
                .on_menu_event(|app, ev| match ev.id().as_ref() {
                    "mostrar" => mostrar(app),
                    "pausar" => {
                        let p = &app.state::<Estado>().pausa;
                        p.store(!p.load(Ordering::SeqCst), Ordering::SeqCst);
                        iniciar_sync(app);
                    }
                    "agora" => iniciar_sync(app),
                    "sair" => app.exit(0),
                    _ => {}
                });
            tray = tray.icon(icone(crate::icones::Estado::Sincronizando));
            if tray.build(app).is_ok() {
                app.state::<Estado>().bandeja.store(true, Ordering::SeqCst);
                vigiar_bandeja(h.clone(), status);
                // Início com a sessão (--minimizado): só a bandeja, sem abrir a janela.
                if std::env::args().any(|a| a == "--minimizado") {
                    if let Some(j) = app.get_webview_window("main") {
                        let _ = j.hide();
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|janela, ev| {
            if let WindowEvent::CloseRequested { api, .. } = ev {
                if janela.state::<Estado>().bandeja.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = janela.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            descobrir_servidor,
            iniciar_login,
            abrir_login,
            cancelar_login,
            consultar_login,
            carregar_conexao,
            listar_pastas,
            pasta_local_padrao,
            salvar_selecao,
            status_sync,
            pausar_sync,
            sincronizar_agora
        ])
        .run(tauri::generate_context!())
        .expect("Não foi possível iniciar o Pugoticloud");
}
