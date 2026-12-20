use crate::atualizacao::{self, InfoAtualizacao};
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
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct EstadoSobDemanda {
    disponivel: bool,
    ativo: bool,
    modo: Option<String>,
    erro: Option<String>,
    #[serde(skip)]
    sync_root_id: Option<String>,
    #[serde(skip)]
    pasta: Option<PathBuf>,
}

#[derive(Default)]
struct Estado {
    conexao: Mutex<Option<Conexao>>,
    pendente: Mutex<Option<Pendente>>,
    painel: Painel,
    pausa: Arc<AtomicBool>,
    gatilho: Mutex<Option<mpsc::Sender<()>>>,
    bandeja: AtomicBool,
    atualizacao_pendente: Mutex<Option<PathBuf>>,
    sob_demanda: Mutex<EstadoSobDemanda>,
}

fn pasta_atualizacoes(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|_| "Pasta de cache indisponível")?
        .join("atualizacoes");
    std::fs::create_dir_all(&dir).map_err(|_| "Não foi possível preparar pasta de atualizações")?;
    Ok(dir)
}

fn aplicar_pendente_ao_sair(app: &AppHandle) {
    let arquivo = app
        .state::<Estado>()
        .atualizacao_pendente
        .lock()
        .ok()
        .and_then(|mut g| g.take());
    let Some(arquivo) = arquivo else { return };
    #[cfg(target_os = "linux")]
    if let Some(destino) = atualizacao::alvo_substituicao_linux() {
        let _ = atualizacao::aplicar_em_disco(&arquivo, &destino);
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new(&arquivo).spawn();
    }
}

fn encerrar_app(app: &AppHandle) {
    aplicar_pendente_ao_sair(app);
    app.exit(0);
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
    let mut _cf_conexao: Option<crate::cloud_files::ConexaoCloudFiles> = None;
    let mut cf_raiz: Option<(PathBuf, String)> = None;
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
                "{}|{}|{}|{}|{}|{}",
                c.config.servidor, c.config.dispositivo_id, sel.pasta_local, sel.pastas.join(","), c.token.len(), sel.sob_demanda
            );
            if motor.as_ref().map(|(k, _)| k != &chave).unwrap_or(true) {
                motor = None;
                _cf_conexao = None;
                if let Some((p_ant, id_ant)) = cf_raiz.take() {
                    if !sel.sob_demanda || p_ant != std::path::Path::new(&sel.pasta_local) {
                        let _ = crate::cloud_files::desregistrar_sync_root(&p_ant, &id_ant);
                    }
                }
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
                    Ok(mut m) => {
                        let mut sd = EstadoSobDemanda {
                            disponivel: crate::cloud_files::disponivel(),
                            ..Default::default()
                        };
                        if sel.sob_demanda && crate::cloud_files::disponivel() {
                            let exe = std::env::current_exe().ok();
                            let tx_cf = estado.gatilho.lock().ok().and_then(|g| g.clone());
                            let pasta_p = std::path::Path::new(&sel.pasta_local);
                            match crate::cloud_files::registrar_sync_root(
                                pasta_p,
                                &c.config.perfil.id,
                                exe.as_deref(),
                            ) {
                                Ok((sync_root_id, modo)) => {
                                    match crate::cloud_files::ConexaoCloudFiles::conectar(
                                        pasta_p,
                                        c.servidor.clone(),
                                        c.token.clone(),
                                        estado.painel.clone(),
                                        tx_cf,
                                    ) {
                                        Ok(conn) => {
                                            m.definir_sob_demanda(true);
                                            _cf_conexao = Some(conn);
                                            cf_raiz = Some((pasta_p.to_path_buf(), sync_root_id.clone()));
                                            sd.ativo = true;
                                            sd.modo = Some(modo.rotulo().to_string());
                                            sd.sync_root_id = Some(sync_root_id);
                                            sd.pasta = Some(pasta_p.to_path_buf());
                                        }
                                        Err(e) => {
                                            crate::sync::registrar_log(&format!("Cloud Files não conectado: {e}"));
                                            sd.erro = Some(e);
                                        }
                                    }
                                }
                                Err(e) => {
                                    crate::sync::registrar_log(&format!("Cloud Files não registrado: {e}"));
                                    sd.erro = Some(e);
                                }
                            }
                        }
                        if let Ok(mut est_sd) = estado.sob_demanda.lock() {
                            *est_sd = sd;
                        }
                        motor = Some((chave, m));
                    }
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
                while rx.try_recv().is_ok() {}
            }
        } else {
            motor = None;
            _cf_conexao = None;
            _observador = None;
            if let Ok(mut est_sd) = estado.sob_demanda.lock() {
                est_sd.ativo = false;
            }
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

/// Estado resumido para a bandeja: (ícone, título, detalhe). O título vai na primeira linha do menu e na
/// dica; o detalhe só na dica (passar o mouse).
fn resumo(estado: &Estado) -> (crate::icones::Estado, String, String) {
    use crate::icones::Estado as I;
    let s = match estado.painel.lock() {
        Ok(s) => s.clone(),
        Err(_) => return (I::Erro, "Estado indisponível".into(), String::new()),
    };
    let ultima = if s.ultima > 0 {
        let min = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0).saturating_sub(s.ultima) / 60;
        match min { 0 => "Última sincronização: agora".to_string(), 1 => "Última sincronização: há 1 minuto".into(), m if m < 60 => format!("Última sincronização: há {m} minutos"), m => format!("Última sincronização: há {} h", m / 60) }
    } else {
        String::new()
    };
    if estado.pausa.load(Ordering::SeqCst) {
        return (I::Pausado, "Sincronização pausada".into(), ultima);
    }
    match s.fase.as_str() {
        "erro" => {
            let e = s.erro.unwrap_or_default();
            let sem_rede = ["conex", "connection", "error sending", "demorou", "timed out", "dns"].iter().any(|x| e.to_lowercase().contains(x));
            if sem_rede {
                (I::Offline, "Sem conexão com o servidor".into(), format!("Tentando de novo em instantes. {ultima}"))
            } else {
                (I::Erro, "Erro na sincronização".into(), e.chars().take(160).collect())
            }
        }
        "sincronizando" | "verificando" | "enviando" | "baixando" => {
            if s.itens > 0 {
                let feitos = s.feitos.min(s.itens);
                let pct = feitos * 100 / s.itens;
                let mut d = format!("{} de {} itens conferidos", milhar(feitos), milhar(s.itens));
                if !s.item.is_empty() {
                    let acao = match s.fase.as_str() { "enviando" => "Enviando", "baixando" => "Baixando", _ => "Verificando" };
                    d.push_str(&format!("\n{acao}: {}", s.item.rsplit('/').next().unwrap_or(&s.item)));
                }
                (I::Sincronizando, format!("Sincronizando — {pct}%"), d)
            } else {
                (I::Sincronizando, "Verificando arquivos…".into(), "Lendo a pasta local e as mudanças da nuvem".into())
            }
        }
        "sincronizado" => match s.erro {
            Some(e) => (I::EmDia, "Arquivos em dia".into(), format!("{e}\n{ultima}")),
            None => (I::EmDia, "Arquivos em dia".into(), ultima),
        },
        "parado" => (I::Pausado, "Sincronização não configurada".into(), "Abra o Pugoticloud para escolher as pastas".into()),
        _ => (I::Sincronizando, "Iniciando…".into(), String::new()),
    }
}

fn alternar_pausa(app: &AppHandle) {
    let p = &app.state::<Estado>().pausa;
    p.store(!p.load(Ordering::SeqCst), Ordering::SeqCst);
    iniciar_sync(app);
}

/// Bandeja do Tauri (Windows/macOS e reserva no Linux). A dica com o detalhe aparece no Windows.
fn bandeja_tauri(app: &tauri::App) -> tauri::Result<()> {
    use crate::icones::Estado as I;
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
    TrayIconBuilder::with_id("principal")
        .tooltip("Pugoticloud")
        .menu(&menu)
        .icon(icone(I::Sincronizando))
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            "mostrar" => mostrar(app),
            "pausar" => alternar_pausa(app),
            "agora" => iniciar_sync(app),
            "sair" => encerrar_app(app),
            _ => {}
        })
        .build(app)?;
    let app = h.clone();
    let icones: Vec<(I, tauri::image::Image<'static>)> =
        [I::Sincronizando, I::EmDia, I::Pausado, I::Offline, I::Erro].into_iter().map(|e| (e, icone(e))).collect();
    let _ = std::thread::Builder::new().name("pugoticloud-bandeja".into()).spawn(move || {
        let mut anterior = None;
        loop {
            let r = resumo(&app.state::<Estado>());
            if Some(&r) != anterior.as_ref() {
                if let Some(tray) = app.tray_by_id("principal") {
                    if anterior.as_ref().map(|a: &(I, String, String)| a.0) != Some(r.0) {
                        if let Some((_, img)) = icones.iter().find(|(c, _)| *c == r.0) {
                            let _ = tray.set_icon(Some(img.clone()));
                        }
                    }
                    let _ = tray.set_tooltip(Some(format!("Pugoticloud — {}\n{}", r.1, r.2).trim_end().to_string()));
                }
                let _ = status.set_text(&r.1);
                anterior = Some(r);
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
    Ok(())
}

/// Linux: StatusNotifierItem direto (ksni). A libappindicator usada pelo Tauri não mostra dica ao passar o
/// mouse; o KDE mostra título e descrição da dica do SNI.
#[cfg(target_os = "linux")]
mod bandeja_sni {
    use super::*;
    use crate::icones::Estado as I;
    use ksni::blocking::TrayMethods;

    pub struct Bandeja {
        app: AppHandle,
        estado: (I, String, String),
        icones: Vec<(I, Vec<ksni::Icon>)>,
    }

    fn pixmap(e: I) -> Vec<ksni::Icon> {
        [22u32, 32, 64]
            .into_iter()
            .map(|lado| {
                let rgba = crate::icones::desenhar(e, lado);
                let data = rgba.chunks_exact(4).flat_map(|p| [p[3], p[0], p[1], p[2]]).collect();
                ksni::Icon { width: lado as i32, height: lado as i32, data }
            })
            .collect()
    }

    impl ksni::Tray for Bandeja {
        fn id(&self) -> String {
            "pugoticloud".into()
        }
        fn title(&self) -> String {
            "Pugoticloud".into()
        }
        fn icon_pixmap(&self) -> Vec<ksni::Icon> {
            self.icones.iter().find(|(e, _)| *e == self.estado.0).map(|(_, p)| p.clone()).unwrap_or_default()
        }
        fn tool_tip(&self) -> ksni::ToolTip {
            ksni::ToolTip {
                title: format!("Pugoticloud — {}", self.estado.1),
                description: self.estado.2.clone(),
                ..Default::default()
            }
        }
        fn activate(&mut self, _x: i32, _y: i32) {
            mostrar(&self.app);
        }
        fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
            use ksni::menu::*;
            let pausado = self.estado.0 == I::Pausado;
            vec![
                StandardItem { label: self.estado.1.clone(), enabled: false, ..Default::default() }.into(),
                MenuItem::Separator,
                StandardItem { label: "Abrir Pugoticloud".into(), activate: Box::new(|t: &mut Self| mostrar(&t.app)), ..Default::default() }.into(),
                StandardItem {
                    label: if pausado { "Retomar sincronização" } else { "Pausar sincronização" }.into(),
                    activate: Box::new(|t: &mut Self| alternar_pausa(&t.app)),
                    ..Default::default()
                }
                .into(),
                StandardItem { label: "Sincronizar agora".into(), activate: Box::new(|t: &mut Self| iniciar_sync(&t.app)), ..Default::default() }.into(),
                MenuItem::Separator,
                StandardItem { label: "Sair".into(), activate: Box::new(|t: &mut Self| t.app.exit(0)), ..Default::default() }.into(),
            ]
        }
    }

    pub fn iniciar(app: &AppHandle) -> bool {
        let icones = [I::Sincronizando, I::EmDia, I::Pausado, I::Offline, I::Erro].into_iter().map(|e| (e, pixmap(e))).collect();
        let estado = resumo(&app.state::<Estado>());
        let Ok(handle) = (Bandeja { app: app.clone(), estado, icones }).spawn() else { return false };
        let app = app.clone();
        let _ = std::thread::Builder::new().name("pugoticloud-bandeja".into()).spawn(move || loop {
            std::thread::sleep(Duration::from_secs(2));
            let r = resumo(&app.state::<Estado>());
            if handle.update(|t: &mut Bandeja| if t.estado != r { t.estado = r; }).is_none() {
                return;
            }
        });
        true
    }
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
    // Mesmo resumo da bandeja: a janela e o ícone dizem a mesma coisa.
    let (icone, titulo, detalhe) = resumo(&estado);
    v["icone"] = json!(nome_icone(icone));
    v["titulo"] = json!(titulo);
    v["detalhe"] = json!(detalhe);
    let sd = estado.sob_demanda.lock().map(|x| x.clone()).unwrap_or_default();
    v["sobDemandaDisponivel"] = json!(crate::cloud_files::disponivel());
    v["sobDemandaAtivo"] = json!(sd.ativo);
    v["sobDemandaModo"] = json!(sd.modo);
    v["sobDemandaErro"] = json!(sd.erro);
    Ok(v)
}

fn nome_icone(e: crate::icones::Estado) -> &'static str {
    use crate::icones::Estado as I;
    match e { I::Sincronizando => "sincronizando", I::EmDia => "em-dia", I::Pausado => "pausado", I::Offline => "offline", I::Erro => "erro" }
}

/// Ícone de estado (o mesmo da bandeja) em RGBA, para a janela desenhar.
#[tauri::command]
fn icone_estado(nome: String, lado: u32) -> Vec<u8> {
    use crate::icones::Estado as I;
    let e = match nome.as_str() { "em-dia" => I::EmDia, "pausado" => I::Pausado, "offline" => I::Offline, "erro" => I::Erro, _ => I::Sincronizando };
    crate::icones::desenhar(e, lado.clamp(16, 256))
}

fn pasta_local(estado: &Estado) -> Result<std::path::PathBuf, String> {
    let c = estado.conexao.lock().map_err(|_| "Estado indisponível")?;
    let sel = c.as_ref().and_then(|c| c.config.selecao.as_ref()).ok_or("Sincronização não configurada")?;
    Ok(std::path::PathBuf::from(&sel.pasta_local))
}

/// Abre a pasta local no gerenciador de arquivos; com `caminho`, mostra o item (ou a pasta dele, se sumiu).
#[tauri::command]
fn abrir_local(caminho: Option<String>, app: AppHandle, estado: State<'_, Estado>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let raiz = pasta_local(&estado)?;
    let Some(rel) = caminho.filter(|c| !c.is_empty()) else {
        return abrir_externo(&app, &raiz.to_string_lossy());
    };
    // Nome que o PC não aceita (item ignorado): abre a pasta mais próxima que é válida.
    let (mut rel, mut encurtado) = (rel, false);
    let mut alvo = loop {
        match crate::sync::caminho_seguro(&raiz, &rel) {
            Ok(a) => break a,
            Err(_) => { encurtado = true; match rel.rfind('/') { Some(i) => rel.truncate(i), None => break raiz.clone() } }
        }
    };
    if alvo.exists() && !encurtado {
        return app.opener().reveal_item_in_dir(&alvo).map_err(|e| e.to_string());
    }
    while !alvo.exists() && alvo.pop() && alvo.starts_with(&raiz) {}
    let alvo = if alvo.starts_with(&raiz) { alvo } else { raiz };
    abrir_externo(&app, &alvo.to_string_lossy())
}

/// Abre um link ou pasta no programa padrão do sistema. Dentro de um AppImage, as variáveis que ele define
/// (GTK, GIO, bibliotecas, XDG_DATA_DIRS apontando para dentro do pacote) vazam para o navegador e fazem ele
/// falhar sem aviso; por isso o xdg-open roda com o ambiente do sistema.
fn abrir_externo(app: &AppHandle, alvo: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if let Some(appdir) = std::env::var_os("APPDIR") {
        let appdir = appdir.to_string_lossy().into_owned();
        let mut c = std::process::Command::new("xdg-open");
        c.arg(alvo).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        for v in ["APPDIR", "APPIMAGE", "ARGV0", "OWD", "LD_LIBRARY_PATH", "LD_PRELOAD", "GTK_DATA_PREFIX", "GTK_THEME", "GTK_EXE_PREFIX", "GTK_PATH",
                  "GTK_IM_MODULE_FILE", "GDK_PIXBUF_MODULE_FILE", "GSETTINGS_SCHEMA_DIR", "GI_TYPELIB_PATH", "GIO_MODULE_DIR", "GIO_EXTRA_MODULES",
                  "GST_PLUGIN_SYSTEM_PATH", "GST_PLUGIN_SYSTEM_PATH_1_0", "GST_PLUGIN_SCANNER", "PYTHONHOME", "PYTHONPATH", "PERLLIB", "QT_PLUGIN_PATH"] {
            c.env_remove(v);
        }
        for v in ["XDG_DATA_DIRS", "PATH"] {
            if let Ok(atual) = std::env::var(v) {
                let limpo: Vec<&str> = atual.split(':').filter(|p| !p.is_empty() && !p.starts_with(&appdir)).collect();
                if limpo.is_empty() { c.env_remove(v); } else { c.env(v, limpo.join(":")); }
            }
        }
        let mut filho = c.spawn().map_err(|_| "Não foi possível abrir o navegador. Copie o link mostrado na tela".to_string())?;
        std::thread::spawn(move || { let _ = filho.wait(); });
        return Ok(());
    }
    use tauri_plugin_opener::OpenerExt;
    if alvo.starts_with("http://") || alvo.starts_with("https://") {
        app.opener().open_url(alvo, None::<&str>).map_err(|_| "Não foi possível abrir o navegador. Copie o link mostrado na tela".into())
    } else {
        app.opener().open_path(alvo, None::<&str>).map_err(|e| e.to_string())
    }
}

/// Abre o Pugoticloud no navegador.
#[tauri::command]
fn abrir_web(app: AppHandle, estado: State<'_, Estado>) -> Result<(), String> {
    let url = estado.conexao.lock().map_err(|_| "Estado indisponível")?.as_ref().map(|c| c.config.servidor.clone()).ok_or("Conta não conectada")?;
    if !url.starts_with("https://") && !url.starts_with("http://") { return Err("Endereço inválido".into()); }
    abrir_externo(&app, &url)
}

/// Caminho estável para abrir o app no Linux: o arquivo .AppImage real (o executável fica numa montagem
/// temporária que muda a cada abertura) ou o lançador instalado em ~/.local/bin.
#[cfg(target_os = "linux")]
fn lancador_linux() -> Option<std::path::PathBuf> {
    if let Some(a) = std::env::var_os("APPIMAGE").map(std::path::PathBuf::from).filter(|p| p.is_file()) {
        return Some(a);
    }
    std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".local/bin/pugoticloud")).filter(|l| l.exists())
}

/// Aberto como AppImage, o app se instala no sistema (como os AppImages integrados): ícone no tema, atalho no
/// menu com o nome que o KDE/GNOME associam à janela (app_id pugoticloud-desktop) e o link pugoticloud://.
/// Refeito só quando o arquivo muda de lugar ou o atalho some.
#[cfg(target_os = "linux")]
fn integrar_appimage() {
    let (Some(appimage), Some(home)) = (std::env::var_os("APPIMAGE").map(std::path::PathBuf::from), std::env::var_os("HOME").map(std::path::PathBuf::from)) else { return };
    if !appimage.is_file() { return }
    let dados = std::env::var_os("XDG_DATA_HOME").map(std::path::PathBuf::from).unwrap_or_else(|| home.join(".local/share"));
    let icones = dados.join("icons/hicolor");
    let atalho = dados.join("applications/pugoticloud-desktop.desktop");
    let exec = appimage.display().to_string().replace('"', "\\\"");
    let conteudo = format!("[Desktop Entry]\nType=Application\nName=Pugoticloud\nComment=Sincroniza uma pasta com o Pugoticloud\nExec=\"{exec}\" %u\nIcon=pugoticloud-nuvem\nTerminal=false\nCategories=Network;FileTransfer;\nMimeType=x-scheme-handler/pugoticloud;\nStartupWMClass=pugoticloud-desktop\nX-Pugoticloud-AppImage=true\n");
    if std::fs::read_to_string(&atalho).ok().as_deref() == Some(conteudo.as_str()) && icones.join("scalable/apps/pugoticloud-nuvem.svg").exists() { return }
    let gravar = |p: std::path::PathBuf, b: &[u8]| { if let Some(d) = p.parent() { let _ = std::fs::create_dir_all(d); } let _ = std::fs::write(p, b); };
    gravar(icones.join("scalable/apps/pugoticloud-nuvem.svg"), include_bytes!("../icons/icon.svg"));
    gravar(icones.join("32x32/apps/pugoticloud-nuvem.png"), include_bytes!("../icons/32x32.png"));
    gravar(icones.join("128x128/apps/pugoticloud-nuvem.png"), include_bytes!("../icons/128x128.png"));
    gravar(icones.join("256x256/apps/pugoticloud-nuvem.png"), include_bytes!("../icons/128x128@2x.png"));
    gravar(icones.join("512x512/apps/pugoticloud-nuvem.png"), include_bytes!("../icons/icon.png"));
    gravar(atalho.clone(), conteudo.as_bytes());
    // Ferramentas do sistema, se existirem; falha não impede o app de abrir.
    let rodar = |cmd: &str, args: &[&str]| { let _ = std::process::Command::new(cmd).args(args).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status(); };
    rodar("update-desktop-database", &[&dados.join("applications").to_string_lossy()]);
    rodar("xdg-mime", &["default", "pugoticloud-desktop.desktop", "x-scheme-handler/pugoticloud"]);
    rodar("gtk-update-icon-cache", &["-f", "-t", &icones.to_string_lossy()]);
    rodar("kbuildsycoca6", &[]);
}

/// Início automático com o sistema. Linux: ~/.config/autostart; Windows: HKCU\\...\\Run (sem administrador).
#[cfg(target_os = "linux")]
fn arquivo_autostart() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".config/autostart/pugoticloud.desktop"))
}
#[cfg(windows)]
const CHAVE_RUN: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";

#[tauri::command]
fn inicio_automatico() -> Option<bool> {
    #[cfg(target_os = "linux")]
    { arquivo_autostart().map(|p| p.exists()) }
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        Some(RegKey::predef(HKEY_CURRENT_USER).open_subkey(CHAVE_RUN).and_then(|k| k.get_value::<String, _>("Pugoticloud")).is_ok())
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    { None }
}

#[tauri::command]
fn definir_inicio_automatico(ativo: bool) -> Result<bool, String> {
    #[cfg(target_os = "linux")]
    {
        let p = arquivo_autostart().ok_or("Pasta pessoal não encontrada")?;
        if ativo {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            // Prefere o lançador instalado (~/.local/bin/pugoticloud) ao binário direto.
            let lancador = lancador_linux().unwrap_or(exe);
            if let Some(d) = p.parent() { std::fs::create_dir_all(d).map_err(|e| e.to_string())?; }
            std::fs::write(&p, format!("[Desktop Entry]\nType=Application\nName=Pugoticloud\nComment=Sincroniza a pasta do Pugoticloud\nExec=\"{}\" --minimizado\nIcon=pugoticloud-nuvem\nTerminal=false\nX-GNOME-Autostart-enabled=true\n", lancador.display())).map_err(|e| e.to_string())?;
        } else if p.exists() {
            std::fs::remove_file(&p).map_err(|e| e.to_string())?;
        }
        Ok(p.exists())
    }
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let (k, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(CHAVE_RUN).map_err(|e| e.to_string())?;
        if ativo {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            k.set_value("Pugoticloud", &format!("\"{}\" --minimizado", exe.display())).map_err(|e| e.to_string())?;
        } else {
            let _ = k.delete_value("Pugoticloud");
        }
        Ok(inicio_automatico().unwrap_or(false))
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    { let _ = ativo; Err("Ainda não disponível neste sistema".into()) }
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
fn padrao_sob_demanda() -> bool {
    cfg!(windows)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Selecao {
    pasta_local: String,
    tudo: bool,
    pastas: Vec<String>,
    #[serde(default = "padrao_sob_demanda")]
    sob_demanda: bool,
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
    let link = servidor.url.join(&format!("/desktop/autorizar/{}", a.id)).map_err(|_| "Endereço inválido")?.to_string();
    let resposta = json!({ "id": a.id, "codigo": a.codigo, "expiraEm": a.expira_em, "intervalo": a.intervalo.clamp(3, 30), "link": link });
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
    abrir_externo(&app, url.as_str())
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
    // Abre com a conta salva mesmo sem servidor (como os clientes de sincronização): o perfil só é
    // atualizado se o servidor responder logo. Sessão recusada (401/403) ou conta trocada ainda bloqueiam.
    match tokio::time::timeout(std::time::Duration::from_secs(8), servidor.perfil(&token)).await {
        Ok(Ok(perfil)) => {
            if perfil.id != config.perfil.id {
                return Err("A conta do servidor mudou. Conecte novamente".into());
            }
            config.perfil = perfil;
        }
        Ok(Err(e)) if e.contains("HTTP 401") || e.contains("HTTP 403") => return Err(e),
        _ => {} // offline ou lento: a sincronização tenta de novo sozinha
    }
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
        sob_demanda: selecao.sob_demanda,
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

#[tauri::command]
fn definir_sob_demanda(
    ativo: bool,
    app: AppHandle,
    estado: State<'_, Estado>,
) -> Result<Configuracao, String> {
    if ativo && !crate::cloud_files::disponivel() {
        return Err("Arquivos sob demanda está disponível apenas no Windows".into());
    }
    let mut atual = estado.conexao.lock().map_err(|_| "Estado indisponível")?;
    let c = atual.as_mut().ok_or("Conecte sua conta primeiro")?;
    let sel = c.config.selecao.as_mut().ok_or("Sincronização não configurada")?;
    sel.sob_demanda = ativo;
    gravar(&app, &c.config)?;
    let config = c.config.clone();
    drop(atual);
    iniciar_sync(&app);
    Ok(config)
}

#[tauri::command]
async fn liberar_espaco_local(estado: State<'_, Estado>) -> Result<Value, String> {
    let raiz = pasta_local(&estado)?;
    let ativo = estado
        .sob_demanda
        .lock()
        .map(|s| s.ativo)
        .unwrap_or(false);
    if !ativo {
        return Err("Ative 'Arquivos sob demanda' e aguarde a sincronização conectar primeiro".into());
    }
    let (arquivos, bytes) = tokio::task::spawn_blocking(move || {
        crate::cloud_files::liberar_espaco_pasta(&raiz)
    })
    .await
    .map_err(|_| "Falha ao liberar espaço".to_string())??;
    Ok(json!({ "arquivos": arquivos, "bytes": bytes }))
}

#[tauri::command]
async fn verificar_atualizacao(
    app: AppHandle,
    estado: State<'_, Estado>,
) -> Result<InfoAtualizacao, String> {
    let c = conexao(&estado)?;
    let pasta = pasta_atualizacoes(&app)?;
    atualizacao::verificar(
        &atualizacao::origem_loja(),
        &c.token,
        atualizacao::versao_atual(),
        atualizacao::plataforma_atual(),
        &pasta,
    )
    .await
}

#[tauri::command]
async fn baixar_atualizacao(
    app: AppHandle,
    info: InfoAtualizacao,
    estado: State<'_, Estado>,
) -> Result<InfoAtualizacao, String> {
    let c = conexao(&estado)?;
    let pasta = pasta_atualizacoes(&app)?;
    atualizacao::baixar(&atualizacao::origem_loja(), &c.token, &info, &pasta).await
}

#[tauri::command]
async fn aplicar_atualizacao(
    app: AppHandle,
    arquivo: String,
    reiniciar: bool,
    estado: State<'_, Estado>,
) -> Result<String, String> {
    let caminho = PathBuf::from(&arquivo);
    if !caminho.is_file() {
        return Err("Arquivo de atualização não encontrado. Baixe novamente.".into());
    }
    if !reiniciar {
        if let Ok(mut pend) = estado.atualizacao_pendente.lock() {
            *pend = Some(caminho);
        }
        return Ok("Atualização agendada: será aplicada automaticamente ao fechar o Pugoticloud.".into());
    }

    // Pausa novos ciclos e aguarda a sincronização em andamento encerrar sem corromper envios.
    let estava_pausado = estado.pausa.swap(true, Ordering::SeqCst);
    let mut livre = false;
    for _ in 0..60 {
        let ocupado = estado
            .painel
            .lock()
            .map(|p| matches!(p.fase.as_str(), "sincronizando" | "enviando" | "baixando" | "preparando"))
            .unwrap_or(false);
        if !ocupado {
            livre = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    if !livre {
        estado.pausa.store(estava_pausado, Ordering::SeqCst);
        return Err("Há uma sincronização em andamento. Aguarde terminar ou escolha 'Aplicar ao fechar'.".into());
    }

    #[cfg(target_os = "linux")]
    {
        let destino = atualizacao::alvo_substituicao_linux()
            .ok_or("Não foi possível localizar o executável atual para atualização automática")?;
        atualizacao::aplicar_em_disco(&caminho, &destino)?;
        let _ = std::process::Command::new(&destino).spawn();
        app.exit(0);
        return Ok("Atualizando e reiniciando…".into());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new(&caminho)
            .spawn()
            .map_err(|_| "Não foi possível abrir o instalador")?;
        app.exit(0);
        return Ok("Abrindo instalador…".into());
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        Err("Atualização automática ainda não disponível nesta plataforma".into())
    }
}

pub fn run() {
    // Antes de tudo (inclusive da checagem de instância única, que encerra este processo se o app já estiver
    // aberto): o AppImage se instala no menu mesmo quando outra cópia está rodando na bandeja.
    #[cfg(target_os = "linux")]
    integrar_appimage();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| mostrar(app)))
        .plugin(tauri_plugin_deep_link::init())
        .manage(Estado::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            crate::win_helpers::hide_helper_windows(&app.config().identifier);
            #[cfg(target_os = "linux")]
            let tem_bandeja = bandeja_sni::iniciar(app.handle()) || bandeja_tauri(app).is_ok();
            #[cfg(not(target_os = "linux"))]
            let tem_bandeja = bandeja_tauri(app).is_ok();
            if tem_bandeja {
                app.state::<Estado>().bandeja.store(true, Ordering::SeqCst);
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
            sincronizar_agora,
            icone_estado,
            abrir_local,
            abrir_web,
            inicio_automatico,
            definir_inicio_automatico,
            definir_sob_demanda,
            liberar_espaco_local,
            verificar_atualizacao,
            baixar_atualizacao,
            aplicar_atualizacao
        ])
        .run(tauri::generate_context!())
        .expect("Não foi possível iniciar o Pugoticloud");
}
