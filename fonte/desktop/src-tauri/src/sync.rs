//! Reconciliação conservadora com base persistente e cópias recuperáveis.
use crate::servidor::Servidor;
use reqwest::Method;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use futures_util::stream::{self, StreamExt};
use std::{collections::{BTreeMap, BTreeSet, HashMap, HashSet}, fs::{self, File}, io::{Read, Write, Seek, SeekFrom}, path::{Path, PathBuf}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}, time::{SystemTime, UNIX_EPOCH}};
use unicode_normalization::UnicodeNormalization;

const BLOCO: usize = 4 * 1024 * 1024;
/// Arquivos reconciliados ao mesmo tempo (envio, download, conferência).
const PARALELO: usize = 4;
type R<T> = Result<T, String>;
fn err(e: impl std::fmt::Display) -> String { e.to_string() }
fn agora() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() }
fn hash(b: &[u8]) -> String { format!("{:x}", Sha256::digest(b)) }

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all="camelCase")]
pub struct No { pub id: String, pub pai_id: Option<String>, pub nome: String, pub tipo: String, pub tamanho: u64, pub versao_id: Option<String>,
    /// sha256 da versão atual como o servidor calcula (hash dos hashes dos blocos); só vem no inventário.
    #[serde(default, skip_serializing_if="Option::is_none")] pub sha256: Option<String>,
    /// Só vem no feed de mudanças: item foi para a lixeira.
    #[serde(default, skip_serializing_if="Option::is_none")] pub excluido_em: Option<Value> }
// Igualdade do estado remoto ignora o sha256 (a resposta de envio não o traz; o inventário traz).
impl PartialEq for No { fn eq(&self, o: &Self) -> bool { self.id==o.id && self.pai_id==o.pai_id && self.nome==o.nome && self.tipo==o.tipo && self.tamanho==o.tamanho && self.versao_id==o.versao_id } }
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Bloco { pub sha256: String, pub tamanho: usize }
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Conteudo { pub blocos: Vec<Bloco>, pub tamanho: u64 }
impl Conteudo {
    fn assinatura(&self) -> String { hash(self.blocos.iter().map(|b| format!("{}:{};", b.sha256,b.tamanho)).collect::<String>().as_bytes()) }
    /// Mesmo cálculo do servidor (sha256 da concatenação dos hashes dos blocos de 4 MiB).
    fn sha_servidor(&self) -> String { hash(self.blocos.iter().map(|b| b.sha256.as_str()).collect::<String>().as_bytes()) }
}
#[derive(Clone, Serialize, Deserialize)]
struct Base { remoto: No, assinatura: String }
#[derive(Clone, Serialize, Deserialize)]
struct Pendente { envio: String, assinatura: String, concluir: bool }
#[derive(Clone)]
struct Local { pasta: bool, conteudo: Option<Conteudo>, placeholder: Option<crate::cloud_files::PlaceholderLocal> }
fn assinatura_cf(n:&No)->String{format!("cf:{}",n.versao_id.as_deref().unwrap_or(""))}
#[derive(Clone, Serialize, Default)]
#[serde(rename_all="camelCase")]
pub struct Status { pub fase: String, pub item: String, pub bytes: u64, pub total: u64, pub ultima: u64, pub atividade: Vec<Evento>, pub erro: Option<String>,
    /// Progresso do ciclo: itens conferidos e total (arquivos e pastas).
    pub feitos: u64, pub itens: u64 }
pub type Painel = Arc<Mutex<Status>>;
/// Item da Atividade. tipo: enviado, baixado, excluido, conflito, preservado, falha, ignorado, aviso.
#[derive(Clone, Default, Serialize, Debug)]
pub struct Evento { pub tipo: &'static str, pub caminho: String, pub texto: String, pub quando: u64 }
/// Arquivo de log da Atividade (definido pelo app; vazio nos testes). Gira em 5 MiB, guardando um .1.
pub static LOG: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
pub fn registrar_log(texto: &str) {
    let Some(p)=LOG.get() else {return};
    if fs::metadata(p).is_ok_and(|m|m.len()>5*1024*1024) {let _=fs::rename(p,p.with_extension("log.1"));}
    if let Ok(mut f)=File::options().create(true).append(true).open(p) {let _=writeln!(f,"{} {texto}",agora());}
}
fn evento(p: &Painel, tipo: &'static str, caminho: &str, texto: String) {
    registrar_log(&if caminho.is_empty() {texto.clone()} else {format!("{texto}: {caminho}")});
    if let Ok(mut s)=p.lock() { s.atividade.insert(0,Evento{tipo,caminho:caminho.into(),texto,quando:agora()}); s.atividade.truncate(200); }
}
fn progresso(p: &Painel, fase: &str, item: &str, bytes: u64, total: u64) { if let Ok(mut s)=p.lock() { s.fase=fase.into();s.item=item.into();s.bytes=bytes;s.total=total; } }
fn continuar(pausa: &AtomicBool) -> R<()> { if pausa.load(Ordering::Relaxed) { Err("Sincronização pausada".into()) } else { Ok(()) } }

/// Erros que valem para o ciclo todo (não adianta seguir para o próximo arquivo).
fn erro_geral(e: &str) -> bool {
    ["pausada","HTTP 5","HTTP 401","HTTP 403","HTTP 429","error sending request","timed out","Pasta local","disco trocado","conexão","connection"].iter().any(|x| e.contains(x))
}

pub fn nome_valido(nome: &str) -> bool {
    let stem=nome.split('.').next().unwrap_or("").to_uppercase();
    !nome.is_empty() && nome != "." && nome != ".." && !nome.ends_with([' ','.']) && nome.trim()==nome && nome.len()<=240 &&
    !nome.chars().any(|c| c<' ' || "<>:\"/\\|?*".contains(c)) &&
    !["CON","PRN","AUX","NUL","COM1","COM2","COM3","COM4","COM5","COM6","COM7","COM8","COM9","LPT1","LPT2","LPT3","LPT4","LPT5","LPT6","LPT7","LPT8","LPT9"].contains(&stem.as_str()) && nome.nfc().collect::<String>()==nome
}
fn interno(n: &str) -> bool { n.starts_with(".pugoticloud-") }

#[cfg(windows)]
fn ocultar_no_windows(path: &Path) {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        GetFileAttributesW, SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN,
        FILE_FLAGS_AND_ATTRIBUTES, INVALID_FILE_ATTRIBUTES,
    };
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        let attrs = GetFileAttributesW(PCWSTR(wide.as_ptr()));
        if attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_HIDDEN.0) == 0 {
            let _ = SetFileAttributesW(
                PCWSTR(wide.as_ptr()),
                FILE_FLAGS_AND_ATTRIBUTES(attrs | FILE_ATTRIBUTE_HIDDEN.0),
            );
        }
    }
}
#[cfg(not(windows))]
fn ocultar_no_windows(_path: &Path) {}

/// Pastas geradas por ferramentas de programação: recriadas a cada instalação/compilação, não vão para a
/// nuvem. As cópias que já estão lá ficam intocadas (nem baixadas, nem excluídas).
const GERADAS: &[&str] = &["node_modules", ".gradle", "__pycache__", ".pytest_cache", ".mypy_cache", ".venv", ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache"];
/// Nomes comuns que só são gerados quando a pasta-mãe é um projeto daquele tipo (como nos modelos de .gitignore).
const GERADAS_EM_PROJETO: &[(&str, &[&str])] = &[("build", &["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"]), ("target", &["Cargo.toml", "pom.xml"])];

/// Se `rel` está dentro de (ou é) uma pasta gerada. `existe` diz se um caminho relativo existe (local ou nuvem).
pub fn gerada(rel: &str, existe: &dyn Fn(&str) -> bool) -> bool {
    let partes: Vec<&str> = rel.split('/').collect();
    // O último segmento só conta como pasta gerada se tiver filhos; um arquivo chamado "build" não é pasta.
    for (i, n) in partes.iter().enumerate() {
        if GERADAS.contains(n) { return true }
        if let Some((_, marcas)) = GERADAS_EM_PROJETO.iter().find(|(g, _)| g == n) {
            let pai = partes[..i].join("/");
            if marcas.iter().any(|m| existe(&if pai.is_empty() { m.to_string() } else { format!("{pai}/{m}") })) { return true }
        }
    }
    false
}
pub fn caminho_seguro(raiz: &Path, rel: &str) -> R<PathBuf> {
    let mut p=raiz.to_path_buf();
    for n in rel.split('/').filter(|n| !n.is_empty()) {
        if !nome_valido(n) || interno(n) { return Err(format!("Nome incompatível: {n}")); }
        p.push(n);
        if let Ok(m)=fs::symlink_metadata(&p) {
            if m.file_type().is_symlink() { return Err(format!("Link simbólico ignorado: {rel}")); }
            #[cfg(windows)] { use std::os::windows::fs::MetadataExt; if crate::cloud_files::eh_reparse_bloqueado(&p, m.file_attributes()) { return Err(format!("Junction ignorada: {rel}")); } }
        }
    }
    Ok(p)
}
fn ler_conteudo(p: &Path, pausa: &AtomicBool) -> R<Conteudo> {
    let mut f=File::open(p).map_err(err)?;
    let antes=f.metadata().map_err(err)?;
    if !antes.is_file() { return Err("O item não é arquivo regular".into()); }
    let mut blocos=vec![]; let mut tamanho=0;
    loop { continuar(pausa)?; let mut b=vec![0;BLOCO];let mut n=0;
        while n<BLOCO { let l=f.read(&mut b[n..]).map_err(err)?;if l==0 {break} n+=l; }
        if n==0 {break} b.truncate(n); tamanho+=n as u64;blocos.push(Bloco{sha256:hash(&b),tamanho:n});
    }
    let depois=f.metadata().map_err(err)?;
    if antes.len()!=depois.len() || antes.modified().ok()!=depois.modified().ok() || tamanho!=antes.len() { return Err("Arquivo mudou durante a leitura; nova tentativa no próximo ciclo".into()); }
    Ok(Conteudo{blocos,tamanho})
}
fn confere_manifesto(path: &Path, c: &Conteudo) -> R<bool> {
    let mut f=File::open(path).map_err(err)?;
    if f.metadata().map_err(err)?.len()!=c.tamanho{return Ok(false)}
    for b in &c.blocos {if b.tamanho>8*1024*1024{return Err("Bloco remoto inválido".into())}let mut dados=vec![0;b.tamanho];if f.read_exact(&mut dados).is_err()||hash(&dados)!=b.sha256{return Ok(false)}}Ok(true)
}
/// Marca barata de "não mudou": tamanho, mtime e, no Unix, ctime/inode/dispositivo. None quando o arquivo
/// foi tocado há menos de 2 s (granularidade do relógio): nesse caso relê sem guardar no cache.
fn marca(m: &fs::Metadata) -> Option<String> {
    let ns=|t:SystemTime|t.duration_since(UNIX_EPOCH).ok().map(|d|d.as_nanos());
    let mtime=ns(m.modified().ok()?)?;
    let agora_ns=ns(SystemTime::now())?;
    if agora_ns.saturating_sub(mtime) < 2_000_000_000 { return None; }
    #[cfg(unix)] { use std::os::unix::fs::MetadataExt; Some(format!("{}:{mtime}:{}.{}:{}:{}",m.len(),m.ctime(),m.ctime_nsec(),m.ino(),m.dev())) }
    #[cfg(not(unix))] { Some(format!("{}:{mtime}",m.len())) }
}

pub struct Motor { db: Connection, raiz: PathBuf, avisados: Mutex<BTreeSet<String>>, criando_pastas: tokio::sync::Mutex<()>, pub modo_sob_demanda: bool, pub servidor: Servidor, pub token: String, pub raiz_id: String, pub selecionadas: Vec<String>, pub painel: Painel, pub pausa: Arc<AtomicBool> }
impl Motor {
    pub fn definir_sob_demanda(&mut self, ativo: bool) { self.modo_sob_demanda = ativo; }
    pub fn abrir(db_path: &Path, raiz: &Path, servidor: Servidor, token: String, raiz_id: String, selecionadas: Vec<String>, painel: Painel, pausa: Arc<AtomicBool>) -> R<Self> {
        if !raiz.is_dir() || fs::symlink_metadata(raiz).map_err(err)?.file_type().is_symlink() {return Err("Pasta local ausente ou inválida; sincronização suspensa".into());}
        let db=Connection::open(db_path).map_err(err)?;
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; CREATE TABLE IF NOT EXISTS cache_local(path TEXT PRIMARY KEY, marca TEXT NOT NULL, conteudo TEXT NOT NULL); CREATE TABLE IF NOT EXISTS remoto(id TEXT PRIMARY KEY, dados TEXT NOT NULL); CREATE TABLE IF NOT EXISTS base(path TEXT PRIMARY KEY, dados TEXT NOT NULL); CREATE TABLE IF NOT EXISTS pendente(path TEXT PRIMARY KEY, dados TEXT NOT NULL); CREATE TABLE IF NOT EXISTS downloads(path TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS meta(chave TEXT PRIMARY KEY, valor TEXT NOT NULL);").map_err(err)?;
        let marker=raiz.join(".pugoticloud-raiz");
        let id:Option<String>=db.query_row("SELECT valor FROM meta WHERE chave='raiz'",[],|r|r.get(0)).optional().map_err(err)?;
        match id {Some(id)=>{if fs::read_to_string(&marker).ok().as_deref()!=Some(&id){return Err("Pasta local trocada ou disco desconectado. Nenhuma exclusão foi propagada".into());}},None=>{
            let id=if marker.is_file(){fs::read_to_string(&marker).map_err(err)?}else{let id=uuid::Uuid::new_v4().to_string();let mut f=File::options().write(true).create_new(true).open(&marker).map_err(err)?;f.write_all(id.as_bytes()).map_err(err)?;f.sync_all().map_err(err)?;id};
            db.execute("INSERT INTO meta VALUES('raiz',?)",[id]).map_err(err)?;
        }}
        ocultar_no_windows(&marker);
        let lixo = raiz.join(".pugoticloud-lixeira");
        if lixo.exists() {
            ocultar_no_windows(&lixo);
        }
        Ok(Self{db,raiz:raiz.to_path_buf(),avisados:Mutex::new(BTreeSet::new()),criando_pastas:tokio::sync::Mutex::new(()),modo_sob_demanda:false,servidor,token,raiz_id,selecionadas,painel,pausa})
    }
    fn base(&self) -> R<BTreeMap<String,Base>> {
        let mut stmt=self.db.prepare("SELECT path,dados FROM base").map_err(err)?;
        let rows=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).map_err(err)?;
        let mut out=BTreeMap::new();for row in rows {let (p,s)=row.map_err(err)?;out.insert(p,serde_json::from_str(&s).map_err(err)?);}Ok(out)
    }
    fn gravar(&self,path:&str,n:&No,assinatura:String)->R<()> {self.db.execute("INSERT OR REPLACE INTO base VALUES(?,?)",params![path,serde_json::to_string(&Base{remoto:n.clone(),assinatura}).map_err(err)?]).map_err(err)?;self.db.execute("DELETE FROM pendente WHERE path=?",[path]).map_err(err)?;Ok(())}
    fn esquecer(&self,path:&str)->R<()> {self.db.execute("DELETE FROM base WHERE path=?",[path]).map_err(err)?;Ok(())}
    /// Avisa na Atividade só uma vez por execução (o ciclo roda a cada minuto).
    fn avisar(&self,tipo:&'static str,caminho:&str,texto:String){if self.avisados.lock().map(|mut a|a.insert(format!("{texto}\0{caminho}"))).unwrap_or(false){evento(&self.painel,tipo,caminho,texto)}}
    fn meta(&self,chave:&str)->R<Option<String>>{self.db.query_row("SELECT valor FROM meta WHERE chave=?",[chave],|r|r.get(0)).optional().map_err(err)}
    async fn inventario_completo(&self)->R<(BTreeMap<String,No>,u64)> {
        let mut nos=BTreeMap::<String,No>::new();let mut apos=String::new();let mut seq=None;let mut paginas=BTreeSet::new();
        loop {continuar(&self.pausa)?;let url=format!("/api/desktop/inventario?apos={apos}{}",seq.map(|s:u64|format!("&seq={s}")).unwrap_or_default());
            let r:Value=self.servidor.api(Method::GET,&url,Some(&self.token),None).await?;
            seq=Some(r["seq"].as_u64().ok_or("Inventário inválido")?);
            let itens:Vec<No>=serde_json::from_value(r["itens"].clone()).map_err(err)?;
            progresso(&self.painel,"verificando","Lista da nuvem",nos.len() as u64,0);
            for n in itens {uuid::Uuid::parse_str(&n.id).map_err(err)?;nos.insert(n.id.clone(),n);}
            match r["proximo"].as_str(){Some(p)=>{uuid::Uuid::parse_str(p).map_err(err)?;if !paginas.insert(p.to_string()){return Err("Paginação repetida".into())}apos=p.into();},None=>break}
        }
        Ok((nos,seq.unwrap_or(0)))
    }
    /// Estado remoto por id, guardado no banco local e atualizado pelo feed /api/mudancas. O inventário
    /// completo só roda na primeira vez, a cada 24 h, quando o cursor volta (servidor restaurado) ou quando
    /// uma pasta é restaurada da lixeira (o feed só registra a pasta, não os filhos).
    async fn remotos(&self)->R<(BTreeMap<String,No>,BTreeSet<String>)> {
        let seq:Option<u64>=self.meta("seq")?.and_then(|s|s.parse().ok());
        let quando:u64=self.meta("inventario_em")?.and_then(|s|s.parse().ok()).unwrap_or(0);
        let mut nos:BTreeMap<String,No>=BTreeMap::new();
        let mut completo=seq.is_none()||agora().saturating_sub(quando)>24*3600;
        if let (false,Some(mut desde))=(completo,seq) {
            let mut stmt=self.db.prepare("SELECT dados FROM remoto").map_err(err)?;
            for d in stmt.query_map([],|r|r.get::<_,String>(0)).map_err(err)? {let n:No=serde_json::from_str(&d.map_err(err)?).map_err(err)?;nos.insert(n.id.clone(),n);}
            drop(stmt);
            loop {continuar(&self.pausa)?;
                let r:Value=self.servidor.api(Method::GET,&format!("/api/mudancas?desde={desde}"),Some(&self.token),None).await?;
                let novo=r["seq"].as_u64().ok_or("Feed de mudanças inválido")?;
                if novo<desde {completo=true;break}
                let lista=r["mudancas"].as_array().cloned().unwrap_or_default();
                if lista.is_empty() {break}
                let tx=self.db.unchecked_transaction().map_err(err)?;
                for m in lista {
                    let id=m["id"].as_str().ok_or("Mudança sem id")?.to_string();
                    let no:Option<No>=if m["no"].is_null(){None}else{Some(serde_json::from_value(m["no"].clone()).map_err(err)?)};
                    match no {
                        Some(n) if n.excluido_em.as_ref().is_none_or(|v|v.is_null()) => {
                            if m["op"]=="restaurado"&&n.tipo=="pasta" {completo=true}
                            tx.execute("INSERT OR REPLACE INTO remoto VALUES(?,?)",params![id,serde_json::to_string(&n).map_err(err)?]).map_err(err)?;nos.insert(id,n);
                        }
                        _ => {tx.execute("DELETE FROM remoto WHERE id=?",[&id]).map_err(err)?;nos.remove(&id);}
                    }
                }
                tx.execute("INSERT OR REPLACE INTO meta VALUES('seq',?)",[novo.to_string()]).map_err(err)?;tx.commit().map_err(err)?;
                if completo||novo==desde {break}
                desde=novo;
            }
        }
        if completo {
            let (todos,s)=self.inventario_completo().await?;
            let tx=self.db.unchecked_transaction().map_err(err)?;tx.execute("DELETE FROM remoto",[]).map_err(err)?;
            {let mut ins=tx.prepare("INSERT INTO remoto VALUES(?,?)").map_err(err)?;for n in todos.values(){ins.execute(params![n.id,serde_json::to_string(n).map_err(err)?]).map_err(err)?;}}
            tx.execute("INSERT OR REPLACE INTO meta VALUES('seq',?)",[s.to_string()]).map_err(err)?;tx.execute("INSERT OR REPLACE INTO meta VALUES('inventario_em',?)",[agora().to_string()]).map_err(err)?;tx.commit().map_err(err)?;
            nos=todos;
        }
        Ok(self.caminhos(&nos))
    }
    /// Caminho de cada nó. Nome incompatível ignora a subárvore (com aviso), órfãos (pai na lixeira) somem e
    /// nomes que só diferem por maiúsculas ficam de fora dos dois lados, sem interromper o resto.
    fn caminhos(&self,nos:&BTreeMap<String,No>)->(BTreeMap<String,No>,BTreeSet<String>) {
        let mut out=BTreeMap::new();let mut ignorados=BTreeSet::new();let mut chaves:HashMap<String,String>=HashMap::new();
        'nos: for n in nos.values() {if n.id==self.raiz_id{continue}let mut partes=vec![];let mut atual=n;let mut vistos=HashSet::new();
            while atual.id!=self.raiz_id {
                if !vistos.insert(atual.id.as_str()) {self.avisar("ignorado",&n.nome,"Ciclo de pastas na nuvem ignorado".into());continue 'nos}
                partes.push(atual.nome.as_str());
                match atual.pai_id.as_ref().and_then(|p|nos.get(p)) {Some(p)=>atual=p,None=>continue 'nos}
            }
            partes.reverse();
            if let Some(i)=partes.iter().position(|x|!nome_valido(x)||interno(x)) {
                let p=partes[..=i].join("/");if i+1==partes.len(){self.avisar("ignorado",&p,"Nome não permitido neste computador; fica só na nuvem".into());}ignorados.insert(p);continue;
            }
            let path=partes.join("/");
            if let Some(outro)=chaves.insert(path.to_lowercase(),path.clone()) {
                self.avisar("ignorado",&path,format!("Nome igual a {outro} exceto por maiúsculas; os dois ficam só na nuvem"));ignorados.insert(outro.clone());ignorados.insert(path.clone());out.remove(&outro);continue;
            }
            if !ignorados.contains(&path) {out.insert(path,n.clone());}
        }
        (out,ignorados)
    }
    /// Varredura local. Arquivos com a mesma marca (tamanho, datas, inode) reaproveitam o hash guardado;
    /// só os novos ou alterados são lidos. Arquivo ilegível ou mudando é pulado neste ciclo.
    fn varrer(&self)->R<(BTreeMap<String,Local>,BTreeSet<String>)> {
        let mut cache:HashMap<String,(String,String)>=HashMap::new();
        {let mut st=self.db.prepare("SELECT path,marca,conteudo FROM cache_local").map_err(err)?;
         for r in st.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?))).map_err(err)? {let (p,m,c)=r.map_err(err)?;cache.insert(p,(m,c));}}
        let mut itens=BTreeMap::new(); let mut ignorados=BTreeSet::new();let mut fila=vec![String::new()];
        let mut novos:Vec<(String,String,String)>=vec![];let mut vistos:HashSet<String>=HashSet::new();let mut lidos=0u64;let mut geradas=0u64;
        while let Some(rel)=fila.pop() {
            continuar(&self.pausa)?;
            let p=caminho_seguro(&self.raiz,&rel)?;
            let mut nomes=BTreeSet::new();
            for e in fs::read_dir(&p).map_err(|e|format!("Não foi possível ler {}: {e}",p.display()))? {
                let e=e.map_err(err)?;
                let Ok(nome)=e.file_name().into_string() else {self.avisar("ignorado",if rel.is_empty(){"(pasta principal)"}else{&rel},"Contém um nome com caracteres inválidos; não sincronizado".into());continue};
                if interno(&nome) {continue}
                let r=if rel.is_empty(){nome.clone()}else{format!("{rel}/{nome}")};
                if !nome_valido(&nome) || caminho_seguro(&self.raiz,&r).is_err() {
                    ignorados.insert(r.clone());self.avisar("ignorado",&r,"Nome ou link não suportado; não sincronizado".into());continue;
                }
                if !nomes.insert(nome.to_lowercase()) {ignorados.insert(r.clone());self.avisar("ignorado",&r,"Outro item tem o mesmo nome com maiúsculas diferentes; não sincronizado".into());continue;}
                let t=e.file_type().map_err(err)?;
                if t.is_dir() && gerada(&r,&|x|self.raiz.join(x).exists()) {geradas+=1;continue}
                if t.is_dir() {itens.insert(r.clone(),Local{pasta:true,conteudo:None,placeholder:None});fila.push(r);}
                else if t.is_file() {
                    let ph=if self.modo_sob_demanda{crate::cloud_files::inspecionar_placeholder(&e.path())}else{None};
                    if ph.as_ref().is_some_and(|p|p.desidratado) {
                        vistos.insert(r.clone());itens.insert(r,Local{pasta:false,conteudo:None,placeholder:ph});continue;
                    }
                    let m=e.metadata().ok().and_then(|m|marca(&m));
                    let guardado=match (&m,cache.get(&r)) {(Some(m),Some((mc,c))) if m==mc=>serde_json::from_str::<Conteudo>(c).ok(),_=>None};
                    let c=match guardado {Some(c)=>c,None=>{
                        progresso(&self.painel,"verificando",&r,lidos,0);
                        match ler_conteudo(&e.path(),&self.pausa) {
                            Ok(c)=>{lidos+=1;if let Some(m)=m {novos.push((r.clone(),m,serde_json::to_string(&c).map_err(err)?));}c}
                            Err(x)=>{if erro_geral(&x){return Err(x)}ignorados.insert(r.clone());evento(&self.painel,"falha",&r,format!("Não foi possível ler; tenta de novo no próximo ciclo ({x})"));continue}
                        }
                    }};
                    vistos.insert(r.clone());itens.insert(r,Local{pasta:false,conteudo:Some(c),placeholder:ph});
                }
                else {ignorados.insert(r.clone());self.avisar("ignorado",&r,"Item especial do sistema; não sincronizado".into());}
            }
        }
        let tx=self.db.unchecked_transaction().map_err(err)?;
        {let mut ins=tx.prepare("INSERT OR REPLACE INTO cache_local VALUES(?,?,?)").map_err(err)?;for (p,m,c) in &novos {ins.execute(params![p,m,c]).map_err(err)?;}
         let mut del=tx.prepare("DELETE FROM cache_local WHERE path=?").map_err(err)?;for p in cache.keys().filter(|p|!vistos.contains(*p)) {del.execute([p]).map_err(err)?;}}
        tx.commit().map_err(err)?;
        if geradas>0 {self.avisar("aviso","",format!("{geradas} pasta(s) geradas por ferramentas de programação não são sincronizadas (node_modules, build do Gradle, target…)"));}
        Ok((itens,ignorados))
    }
    async fn manifesto(&self,n:&No)->R<Conteudo> {
        let v=n.versao_id.as_ref().ok_or("Arquivo sem versão")?;uuid::Uuid::parse_str(v).map_err(err)?;
        self.servidor.api(Method::GET,&format!("/api/desktop/nos/{}/manifesto/{v}",n.id),Some(&self.token),None).await
    }
    /// Garante as pastas do caminho na nuvem. Envios paralelos para a mesma pasta nova: o primeiro cria,
    /// os outros esperam a trava e encontram a pasta no mapa.
    async fn pais(&self,path:&str,remotos:&RefCell<BTreeMap<String,No>>)->R<String> {
        let mut pai=self.raiz_id.clone();let mut prefixo=String::new();let partes:Vec<_>=path.split('/').collect();
        for nome in &partes[..partes.len()-1] {prefixo=if prefixo.is_empty(){nome.to_string()}else{format!("{prefixo}/{nome}")};
            let existente=|| -> R<Option<String>> {match remotos.borrow().get(&prefixo){Some(n) if n.tipo!="pasta"=>Err("Arquivo ocupa o caminho de uma pasta".into()),Some(n)=>Ok(Some(n.id.clone())),None=>Ok(None)}};
            if let Some(id)=existente()? {pai=id;continue}
            let _trava=self.criando_pastas.lock().await;
            if let Some(id)=existente()? {pai=id;continue}
            let n:No=self.servidor.api(Method::POST,&format!("/api/nos/{pai}/pastas"),Some(&self.token),Some(json!({"nome":nome}))).await?;pai=n.id.clone();self.gravar(&prefixo,&n,String::new())?;remotos.borrow_mut().insert(prefixo.clone(),n);
        }Ok(pai)
    }
    async fn enviar(&self,path:&str,c:&Conteudo,base:Option<&Base>,remotos:&RefCell<BTreeMap<String,No>>)->R<(No,bool)> {
        let pai=self.pais(path,remotos).await?;let nome=path.rsplit('/').next().unwrap();let assinatura=c.assinatura();
        let salvo:Option<String>=self.db.query_row("SELECT dados FROM pendente WHERE path=?",[path],|r|r.get(0)).optional().map_err(err)?;
        let mut p:Option<Pendente>=salvo.map(|s|serde_json::from_str(&s)).transpose().map_err(err)?;
        if p.as_ref().is_some_and(|p|p.assinatura!=assinatura){p=None;}
        if p.is_none(){let r:Value=self.servidor.api(Method::POST,"/api/envios",Some(&self.token),Some(json!({"paiId":pai,"nome":nome,"tamanho":c.tamanho,"blocos":c.blocos,"versaoBase":base.and_then(|b|b.remoto.versao_id.clone()),"exclusivo":base.is_none()}))).await?;
            p=Some(Pendente{envio:r["envioId"].as_str().ok_or("Envio sem ID")?.into(),assinatura:assinatura.clone(),concluir:false});}
        let mut p=p.unwrap();uuid::Uuid::parse_str(&p.envio).map_err(err)?;
        self.db.execute("INSERT OR REPLACE INTO pendente VALUES(?,?)",params![path,serde_json::to_string(&p).map_err(err)?]).map_err(err)?;
        let local=caminho_seguro(&self.raiz,path)?;
        if !p.concluir {
            let mut f=File::open(&local).map_err(err)?;let mut bytes=0;
            for (i,b) in c.blocos.iter().enumerate(){continuar(&self.pausa)?;let mut dados=vec![0;b.tamanho];f.read_exact(&mut dados).map_err(err)?;
                if hash(&dados)!=b.sha256 {return Err(format!("Arquivo mudou durante o envio: {path}"))}
                let res=self.servidor.client.put(self.servidor.url.join(&format!("/api/envios/{}/blocos/{i}",p.envio)).map_err(err)?).bearer_auth(&self.token).header("x-pugoti","1").header("content-type","application/octet-stream").body(dados).send().await.map_err(err)?;
                if !res.status().is_success(){if res.status()==404{self.db.execute("DELETE FROM pendente WHERE path=?",[path]).map_err(err)?;}return Err(format!("HTTP {} ao enviar {path}",res.status()))}
                bytes+=b.tamanho as u64;progresso(&self.painel,"enviando",path,bytes,c.tamanho);
            }
            if ler_conteudo(&local,&self.pausa)?!=*c{return Err("Arquivo alterado antes de concluir".into())}
            p.concluir=true;self.db.execute("UPDATE pendente SET dados=? WHERE path=?",params![serde_json::to_string(&p).map_err(err)?,path]).map_err(err)?;
        }
        continuar(&self.pausa)?;
        let r:Value=match self.servidor.api(Method::POST,&format!("/api/envios/{}/concluir",p.envio),Some(&self.token),Some(json!({"aparelho":"Desktop"}))).await {Ok(r)=>r,Err(e)=>{if e.contains("HTTP 404"){self.db.execute("DELETE FROM pendente WHERE path=?",[path]).map_err(err)?;}return Err(e)}};
        let n:No=serde_json::from_value(r["no"].clone()).map_err(err)?;evento(&self.painel,"enviado",path,"Enviado".into());Ok((n,r["conflito"].as_bool().unwrap_or(false)))
    }
    fn guardar_local(&self,path:&str)->R<()> {
        let src=caminho_seguro(&self.raiz,path)?;
        if self.modo_sob_demanda { let _=crate::cloud_files::reverter_placeholder(&src); }
        let lixo=self.raiz.join(".pugoticloud-lixeira");
        if fs::symlink_metadata(&lixo).is_ok_and(|m|m.file_type().is_symlink()){return Err("Lixeira local inválida".into())}
        fs::create_dir_all(&lixo).map_err(err)?;
        ocultar_no_windows(&lixo);
        let dest=lixo.join(format!("{}-{}-{}",agora(),uuid::Uuid::new_v4(),src.file_name().unwrap().to_string_lossy()));
        fs::rename(src,&dest).map_err(err)?;evento(&self.painel,"preservado",path,"Apagado na nuvem; a cópia deste computador foi guardada em .pugoticloud-lixeira".into());Ok(())
    }
    async fn baixar(&self,path:&str,n:&No,antes:Option<&Conteudo>)->R<()> {
        self.db.execute("INSERT OR IGNORE INTO downloads VALUES(?)",[path]).map_err(err)?;
        let c=self.manifesto(n).await?;if c.tamanho!=n.tamanho || c.blocos.iter().map(|b|b.tamanho as u64).sum::<u64>()!=c.tamanho || c.blocos.iter().any(|b|b.tamanho==0||b.tamanho>8*1024*1024){return Err("Manifesto inválido".into())}
        let dst=caminho_seguro(&self.raiz,path)?;fs::create_dir_all(dst.parent().ok_or("Caminho inválido")?).map_err(err)?;
        let versao=n.versao_id.as_ref().ok_or("Versão ausente")?;
        let temp=dst.parent().unwrap().join(format!(".pugoticloud-download-{}-{versao}",n.id));
        if fs::symlink_metadata(&temp).is_ok_and(|m|m.file_type().is_symlink()){return Err("Arquivo temporário inválido".into())}
        let mut f=File::options().read(true).write(true).create(true).truncate(false).open(&temp).map_err(err)?;
        ocultar_no_windows(&temp);
        let mut offset=0u64;
        for b in &c.blocos {continuar(&self.pausa)?;
            let mut antigo=vec![0;b.tamanho];f.seek(SeekFrom::Start(offset)).map_err(err)?;
            if f.read_exact(&mut antigo).is_ok()&&hash(&antigo)==b.sha256 {offset+=b.tamanho as u64;continue}
            let url=self.servidor.url.join(&format!("/api/nos/{}/conteudo?versao={versao}",n.id)).map_err(err)?;
            let mut r=self.servidor.client.get(url).bearer_auth(&self.token).header("range",format!("bytes={offset}-{}",offset+b.tamanho as u64-1)).send().await.map_err(err)?;
            if r.status()!=206{return Err(format!("HTTP {} ao baixar {path}",r.status()))}
            let mut dados=Vec::new();while let Some(chunk)=r.chunk().await.map_err(err)? {if dados.len()+chunk.len()>b.tamanho{return Err("Bloco excedeu tamanho".into())}dados.extend_from_slice(&chunk);}
            if dados.len()!=b.tamanho||hash(&dados)!=b.sha256{return Err("Download não passou na verificação de integridade".into())}
            f.seek(SeekFrom::Start(offset)).map_err(err)?;f.write_all(&dados).map_err(err)?;f.sync_data().map_err(err)?;offset+=b.tamanho as u64;progresso(&self.painel,"baixando",path,offset,c.tamanho);
        }
        f.set_len(c.tamanho).map_err(err)?;f.sync_all().map_err(err)?;drop(f);continuar(&self.pausa)?;
        let dst=caminho_seguro(&self.raiz,path)?;
        if let Some(antes)=antes {if !dst.is_file()||ler_conteudo(&dst,&self.pausa)?!=*antes{return Err("Arquivo local editado durante download; preservado para o próximo ciclo".into())}self.guardar_local(path)?;}
        // persist_noclobber evita sobrescrever um arquivo criado durante a transferência.
        let mut staging=tempfile::Builder::new().prefix(".pugoticloud-stage-").tempfile_in(dst.parent().unwrap()).map_err(err)?;
        let mut source=File::open(&temp).map_err(err)?;std::io::copy(&mut source,&mut staging).map_err(err)?;staging.as_file().sync_all().map_err(err)?;
        staging.persist_noclobber(&dst).map_err(|_|"O destino mudou durante o download; conteúdo preservado")?;
        let _=fs::remove_file(temp);self.gravar(path,n,ler_conteudo(&dst,&self.pausa)?.assinatura())?;self.db.execute("DELETE FROM downloads WHERE path=?",[path]).map_err(err)?;evento(&self.painel,"baixado",path,"Baixado".into());Ok(())
    }
    async fn excluir_remoto(&self,n:&No)->R<()> {let _:Value=self.servidor.api(Method::POST,&format!("/api/desktop/nos/{}/excluir",n.id),Some(&self.token),Some(json!({"paiId":n.pai_id,"nome":n.nome,"versaoId":n.versao_id}))).await?;Ok(())}
    async fn reconciliar_arquivo(&self,p:&String,locais:&BTreeMap<String,Local>,remotos:&RefCell<BTreeMap<String,No>>,base:&BTreeMap<String,Base>)->R<()> {
let local=locais.get(p);let remoto=remotos.borrow().get(p).cloned();let b=base.get(p);
            if local.is_some_and(|l|l.pasta)||remoto.as_ref().is_some_and(|n|n.tipo=="pasta") {
                if local.is_some_and(|l|!l.pasta)||remoto.as_ref().is_some_and(|n|n.tipo!="pasta"){return Err(format!("Conflito entre arquivo e pasta: {p}"))}return Ok(());
            }
            match (local,remoto) {
                (Some(l),Some(n))=>{
                    let sincronizar_ph=|dst:&Path,no:&No,ph:Option<&crate::cloud_files::PlaceholderLocal>|->R<()>{
                        if !self.modo_sob_demanda {return Ok(());}
                        match ph {
                            None=>crate::cloud_files::converter_para_placeholder(dst,no,false)?,
                            Some(x) if !x.em_sincronia || x.id_remoto!=no.id || x.versao_id.as_str()!=no.versao_id.as_deref().unwrap_or("") => {
                                crate::cloud_files::atualizar_placeholder(dst,no,false)?;
                            }
                            _=>{}
                        }
                        if ph.is_some_and(|x|x.desafixado && !x.fixado) { let _=crate::cloud_files::desidratar_placeholder(dst); }
                        Ok(())
                    };
                    let Some(c)=l.conteudo.as_ref() else {
                        let dst=caminho_seguro(&self.raiz,p)?;
                        let ph=l.placeholder.as_ref();
                        let mesmo=b.is_some_and(|b|b.remoto==n) && ph.is_some_and(|x|x.id_remoto==n.id && Some(x.versao_id.as_str())==n.versao_id.as_deref());
                        if !mesmo {
                            crate::cloud_files::atualizar_placeholder(&dst,&n,true)?;
                            self.gravar(p,&n,assinatura_cf(&n))?;
                            if ph.is_some_and(|x|x.fixado) {
                                crate::cloud_files::hidratar_placeholder(&dst)?;
                                let cl=ler_conteudo(&dst,&self.pausa)?;
                                self.gravar(p,&n,cl.assinatura())?;
                            }
                        } else {
                            if ph.is_some_and(|x|!x.em_sincronia) { crate::cloud_files::atualizar_placeholder(&dst,&n,false)?; }
                            if ph.is_some_and(|x|x.fixado) {
                                crate::cloud_files::hidratar_placeholder(&dst)?;
                                let cl=ler_conteudo(&dst,&self.pausa)?;
                                self.gravar(p,&n,cl.assinatura())?;
                            }
                        }
                        return Ok(());
                    };
                    // Nada mudou dos dois lados desde a última sincronização.
                    if b.is_some_and(|b|b.remoto==n&&b.assinatura==c.assinatura()) {sincronizar_ph(&caminho_seguro(&self.raiz,p)?,&n,l.placeholder.as_ref())?;return Ok(());}
                    // Igual ao da nuvem (sha256 do inventário): registra sem pedir o manifesto.
                    if n.sha256.as_deref()==Some(c.sha_servidor().as_str()) {self.gravar(p,&n,c.assinatura())?;sincronizar_ph(&caminho_seguro(&self.raiz,p)?,&n,l.placeholder.as_ref())?;return Ok(());}
                    let remote_c=self.manifesto(&n).await?;
                    let dst=caminho_seguro(&self.raiz,p)?;
                    if confere_manifesto(&dst, &remote_c)? {self.gravar(p,&n,c.assinatura())?;sincronizar_ph(&dst,&n,l.placeholder.as_ref())?;}
                    else if b.is_some_and(|b|b.assinatura==c.assinatura()) {
                        if self.modo_sob_demanda && !l.placeholder.as_ref().is_some_and(|x|x.fixado) {
                            if l.placeholder.is_some() { crate::cloud_files::atualizar_placeholder(&dst,&n,true)?; }
                            else { crate::cloud_files::converter_para_placeholder(&dst,&n,true)?; }
                            self.gravar(p,&n,assinatura_cf(&n))?;evento(&self.painel,"baixado",p,"Atualizado (sob demanda)".into());
                        } else {
                            self.baixar(p,&n,Some(c)).await?;
                            if self.modo_sob_demanda { let _=crate::cloud_files::converter_para_placeholder(&caminho_seguro(&self.raiz,p)?,&n,false); }
                        }
                    }
                    else {let (novo,conflito)=self.enviar(p,c,b,remotos).await?;
                        if conflito {evento(&self.painel,"conflito",p,format!("Editado nos dois lados; a outra versão foi guardada como {}",novo.nome));self.gravar(p,&n,c.assinatura())?;self.baixar(p,&n,Some(c)).await?;
                            if self.modo_sob_demanda { let _=crate::cloud_files::converter_para_placeholder(&caminho_seguro(&self.raiz,p)?,&n,false); }}
                        else {self.gravar(p,&novo,c.assinatura())?;if self.modo_sob_demanda { let _=crate::cloud_files::converter_para_placeholder(&caminho_seguro(&self.raiz,p)?,&novo,false); }}
                    }
                },
                (Some(l),None)=>{
                    if l.conteudo.is_none() {
                        if b.is_some() { let _=fs::remove_file(caminho_seguro(&self.raiz,p)?);self.esquecer(p)?;evento(&self.painel,"excluido",p,"Apagado na nuvem".into()); }
                        return Ok(());
                    }
                    let c=l.conteudo.as_ref().unwrap();if b.is_some_and(|b|b.assinatura==c.assinatura()) {self.guardar_local(p)?;self.esquecer(p)?;}
                    else {let (n,conflito)=self.enviar(p,c,None,remotos).await?;if conflito{return Err(format!("Outro cliente criou {p}; a cópia foi preservada na nuvem"))}self.gravar(p,&n,c.assinatura())?;if self.modo_sob_demanda{let _=crate::cloud_files::converter_para_placeholder(&caminho_seguro(&self.raiz,p)?,&n,false);}remotos.borrow_mut().insert(p.clone(),n);}
                },
                (None,Some(n))=>{let retomando=self.db.query_row("SELECT 1 FROM downloads WHERE path=?",[p],|r|r.get::<_,i32>(0)).optional().map_err(err)?.is_some(); if !retomando && b.is_some_and(|b|b.remoto==n) {self.excluir_remoto(&n).await?;self.esquecer(p)?;remotos.borrow_mut().remove(p);evento(&self.painel,"excluido",p,"Apagado aqui; movido para a lixeira da nuvem".into());}else if self.modo_sob_demanda && !retomando {crate::cloud_files::criar_placeholder(&self.raiz,p,&n)?;self.gravar(p,&n,assinatura_cf(&n))?;evento(&self.painel,"baixado",p,"Disponível sob demanda".into());}else{self.baixar(p,&n,None).await?;if self.modo_sob_demanda{let _=crate::cloud_files::converter_para_placeholder(&caminho_seguro(&self.raiz,p)?,&n,false);}}},
                (None,None)=>{self.esquecer(p)?;},
            }
        
        Ok(())
    }
    pub async fn ciclo(&self)->R<()> {
        continuar(&self.pausa)?;
        let marker:String=self.db.query_row("SELECT valor FROM meta WHERE chave='raiz'",[],|r|r.get(0)).map_err(err)?;
        if fs::read_to_string(self.raiz.join(".pugoticloud-raiz")).ok()!=Some(marker){return Err("Pasta local indisponível ou disco trocado; nenhuma exclusão propagada".into())}
        let descoberta:Value=self.servidor.api(Method::GET,"/api/desktop/config",None,None).await?;
        if descoberta["sincronizacao"]!=1 {return Err("Este servidor ainda precisa da atualização de sincronização desktop".into())}
        progresso(&self.painel,"verificando","Inventário",0,0);
        let (remotos,ignorados_remotos)=self.remotos().await?;
        let prefixos:Vec<String>=if self.selecionadas.contains(&self.raiz_id){vec![String::new()]}else{self.selecionadas.iter().map(|id|remotos.iter().find(|(_,n)|&n.id==id).map(|(p,_)|p.clone()).ok_or_else(||"Pasta selecionada ausente na nuvem; confira a seleção".to_string())).collect::<R<_>>()?};
        let escolhido=|p:&str|prefixos.iter().any(|x|x.is_empty()||p==x||p.starts_with(&format!("{x}/")));
        let (locais,mut ignorados)=self.varrer()?;ignorados.extend(ignorados_remotos);let base=self.base()?;
        let existe=|x:&str|locais.contains_key(x)||remotos.contains_key(x)||base.contains_key(x);
        let seguro=|p:&str|escolhido(p)&&!ignorados.iter().any(|x|p==x||p.starts_with(&format!("{x}/")))&&!gerada(p,&existe);
        let paths:BTreeSet<String>=remotos.keys().chain(locais.keys()).chain(base.keys()).filter(|p|seguro(p)).cloned().collect();
        // Arquivos primeiro. Pastas vazias são reconciliadas depois, de baixo para cima.
        // Falha num arquivo vai para a Atividade e o ciclo segue; só erros gerais (rede, servidor, sessão,
        // pausa, pasta local) interrompem.
        // PARALELO arquivos por vez: a latência do servidor domina (3 chamadas por envio).
        let mut falhas=0usize;
        if let Ok(mut s)=self.painel.lock(){s.itens=paths.len() as u64;s.feitos=0;}
        let rem=RefCell::new(remotos);
        {let (rem,locais_r,base_r)=(&rem,&locais,&base);
         let mut fila=stream::iter(paths.iter()).map(|p| async move {(p,self.reconciliar_arquivo(p,locais_r,rem,base_r).await)}).buffer_unordered(PARALELO);
         while let Some((p,r))=fila.next().await {continuar(&self.pausa)?;
            if let Ok(mut s)=self.painel.lock(){s.feitos+=1;}
            if let Err(e)=r {
                if erro_geral(&e) {return Err(e)}
                falhas+=1; evento(&self.painel,"falha",p,e.clone());
            }
         }}
        let mut remotos=rem.into_inner();
        // Criar pastas locais novas na nuvem, incluindo pastas vazias.
        for p in &paths {if locais.get(p).is_some_and(|l|l.pasta)&&!remotos.contains_key(p)&&!base.contains_key(p){let fake=format!("{p}/.placeholder");let r=RefCell::new(std::mem::take(&mut remotos));let x=self.pais(&fake,&r).await;remotos=r.into_inner();x?;}}
        let mut dirs:Vec<_>=paths.iter().filter(|p|locais.get(*p).is_some_and(|l|l.pasta)||remotos.get(*p).is_some_and(|n|n.tipo=="pasta")||base.get(*p).is_some_and(|b|b.remoto.tipo=="pasta")).cloned().collect();dirs.sort_by_key(|p|std::cmp::Reverse(p.split('/').count()));
        for p in dirs {continuar(&self.pausa)?;let dst=caminho_seguro(&self.raiz,&p)?;let n=remotos.get(&p);let b=base.get(&p);
            match (dst.is_dir(),n) {
                (true,Some(n))=>{if self.modo_sob_demanda{let _=crate::cloud_files::converter_pasta_para_placeholder(&dst,n);}if b.is_none_or(|b|b.remoto!=*n) {self.gravar(&p,n,String::new())?}},
                (false,Some(n))=>{if b.is_some() {self.excluir_remoto(n).await?;self.esquecer(&p)?;}else{fs::create_dir_all(&dst).map_err(err)?;if self.modo_sob_demanda{let _=crate::cloud_files::converter_pasta_para_placeholder(&dst,n);}self.gravar(&p,n,String::new())?;}},
                (true,None)=>{if b.is_some() && fs::read_dir(&dst).map_err(err)?.next().is_none(){self.guardar_local(&p)?;self.esquecer(&p)?;}},
                (false,None)=>self.esquecer(&p)?,
            }
        }
        if let Ok(mut s)=self.painel.lock(){s.fase="sincronizado".into();s.item.clear();s.ultima=agora();
            s.erro=if falhas>0 {Some(format!("{falhas} item(ns) com falha; veja Atividade"))} else {None};}Ok(())
    }
}

#[cfg(test)] mod tests { use super::*;
    #[test] fn pastas_geradas_sao_reconhecidas(){
        let tem=["Proj/build.gradle","App/android/settings.gradle","Rs/Cargo.toml"];let existe=|x:&str|tem.contains(&x);
        assert!(gerada("Softwares/X/node_modules",&existe));assert!(gerada("a/node_modules/b/c.js",&existe));assert!(gerada("p/__pycache__/m.pyc",&existe));
        assert!(gerada("Proj/build/out/x.json",&existe));assert!(gerada("App/android/build",&existe));assert!(gerada("Rs/target/debug/a",&existe));
        assert!(!gerada("Documentos/build/plano.pdf",&existe),"build fora de projeto Gradle continua");assert!(!gerada("Documentos/target/x",&existe));
        assert!(!gerada("Proj/build.gradle",&existe));assert!(!gerada("Proj/src/Main.kt",&existe));assert!(!gerada("notas/node_modules.txt",&existe));}
    #[test] fn espaco_nas_pontas_e_ignorado(){assert!(!nome_valido(" .Destination}}"));assert!(!nome_valido("a "));assert!(nome_valido("a b.txt"));}
    #[test] fn sha_igual_ao_do_servidor(){
        // servidor: sha256Hex(Buffer.from(blocos.map(b=>b.sha256).join('')))
        let c=Conteudo{blocos:vec![Bloco{sha256:"ab".repeat(32),tamanho:4},Bloco{sha256:"cd".repeat(32),tamanho:2}],tamanho:6};
        assert_eq!(c.sha_servidor(),hash(format!("{}{}","ab".repeat(32),"cd".repeat(32)).as_bytes()));
    }
    #[test] fn erros_gerais_param_o_ciclo(){assert!(erro_geral("HTTP 503 Service Unavailable"));assert!(erro_geral("Sincronização pausada"));assert!(!erro_geral("Outro cliente criou x; a cópia foi preservada na nuvem"));assert!(!erro_geral("Nome incompatível: x"));}
    #[test] fn igualdade_ignora_sha(){let a=No{id:"1".into(),pai_id:None,nome:"a".into(),tipo:"arquivo".into(),tamanho:1,versao_id:Some("v".into()),sha256:None,excluido_em:None};let mut b=a.clone();b.sha256=Some("x".into());assert_eq!(a,b);}
    #[test] fn nomes_nao_escapam_ou_colidem_com_windows(){for n in ["..","a/b","a\\b","CON.txt","lpt1","a:","x.","x "]{assert!(!nome_valido(n),"{n}")}assert!(nome_valido("Relatório 2026.pdf"));}
    #[test] fn raiz_substituida_interrompe_sem_excluir(){let dir=tempfile::tempdir().unwrap();let raiz=dir.path().join("arquivos");fs::create_dir(&raiz).unwrap();let db=dir.path().join("s.db");let abrir=||Motor::abrir(&db,&raiz,Servidor::novo("http://localhost:3170").unwrap(),"fake".into(),"root".into(),vec!["root".into()],Arc::new(Mutex::new(Status::default())),Arc::new(AtomicBool::new(false)));drop(abrir().unwrap());fs::remove_file(raiz.join(".pugoticloud-raiz")).unwrap();assert!(abrir().is_err());}
    fn motor_teste(dir:&Path)->Motor{let raiz=dir.join("arquivos");fs::create_dir_all(&raiz).unwrap();Motor::abrir(&dir.join("s.db"),&raiz,Servidor::novo("http://localhost:3170").unwrap(),"fake".into(),"raiz".into(),vec!["raiz".into()],Arc::new(Mutex::new(Status::default())),Arc::new(AtomicBool::new(false))).unwrap()}
    fn envelhecer(p:&Path,s:u64){File::options().write(true).open(p).unwrap().set_modified(SystemTime::now()-std::time::Duration::from_secs(s)).unwrap();}
    #[test] fn cache_evita_reler_arquivo_sem_mudanca(){
        let dir=tempfile::tempdir().unwrap();let m=motor_teste(dir.path());let f=dir.path().join("arquivos/a.txt");
        fs::write(&f,"um").unwrap();envelhecer(&f,10);
        let (l,_)=m.varrer().unwrap();assert_eq!(l["a.txt"].conteudo.as_ref().unwrap().tamanho,2);
        // Troca o conteúdo guardado: se a segunda varredura usa o cache, devolve o valor falso.
        let falso=Conteudo{blocos:vec![],tamanho:999};m.db.execute("UPDATE cache_local SET conteudo=?",[serde_json::to_string(&falso).unwrap()]).unwrap();
        assert_eq!(m.varrer().unwrap().0["a.txt"].conteudo.as_ref().unwrap().tamanho,999);
        // Alterou (tamanho e data): relê.
        fs::write(&f,"outro").unwrap();envelhecer(&f,5);assert_eq!(m.varrer().unwrap().0["a.txt"].conteudo.as_ref().unwrap().tamanho,5);
        // Recém-alterado (< 2 s): lido mas não guardado.
        let g=dir.path().join("arquivos/b.txt");fs::write(&g,"x").unwrap();m.varrer().unwrap();
        assert_eq!(m.db.query_row("SELECT COUNT(*) FROM cache_local WHERE path='b.txt'",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        // Apagado: sai do cache.
        fs::remove_file(&f).unwrap();m.varrer().unwrap();assert_eq!(m.db.query_row("SELECT COUNT(*) FROM cache_local",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    }
    #[test] fn nomes_locais_problematicos_nao_param_a_varredura(){
        let dir=tempfile::tempdir().unwrap();let m=motor_teste(dir.path());let r=dir.path().join("arquivos");
        fs::write(r.join("ok.txt"),"1").unwrap();fs::write(r.join(" espaco"),"2").unwrap();fs::write(r.join("Caixa.txt"),"3").unwrap();fs::write(r.join("caixa.TXT"),"4").unwrap();
        // Windows/macOS não diferenciam maiúsculas: o segundo arquivo sobrescreve o primeiro e só um existe.
        let diferencia=fs::read_dir(&r).unwrap().filter(|e|e.as_ref().unwrap().file_name().to_string_lossy().to_lowercase()=="caixa.txt").count()==2;
        let (l,ign)=m.varrer().unwrap();assert!(l.contains_key("ok.txt"));assert!(ign.contains(" espaco"));assert_eq!(l.keys().filter(|k|k.to_lowercase()=="caixa.txt").count(),1);
        assert_eq!(ign.iter().any(|k|k.to_lowercase()=="caixa.txt"),diferencia);
    }
    #[test] fn caminhos_remotos_toleram_nomes_orfaos_e_maiusculas(){
        let dir=tempfile::tempdir().unwrap();let m=motor_teste(dir.path());
        let no=|id:&str,pai:&str,nome:&str,tipo:&str|No{id:id.into(),pai_id:Some(pai.into()),nome:nome.into(),tipo:tipo.into(),tamanho:0,versao_id:None,sha256:None,excluido_em:None};
        let mut nos=BTreeMap::new();for n in [no("raiz","",".","pasta"),no("p","raiz","Pasta","pasta"),no("f","p","a.txt","arquivo"),no("ruim","raiz","CON","pasta"),no("filho","ruim","x.txt","arquivo"),no("orfao","sumiu","y.txt","arquivo"),no("m1","raiz","Nota.md","arquivo"),no("m2","raiz","nota.MD","arquivo")]{nos.insert(n.id.clone(),n);}
        let (c,ign)=m.caminhos(&nos);
        assert!(c.contains_key("Pasta/a.txt"));assert!(!c.values().any(|n|n.id=="filho"||n.id=="orfao"||n.id=="m1"||n.id=="m2"));
        assert!(ign.contains("CON"));assert!(ign.contains("Nota.md")&&ign.contains("nota.MD"));
    }
    #[cfg(windows)]
    #[tokio::test(flavor="multi_thread",worker_threads=2)]
    async fn modo_sob_demanda_cria_atualiza_e_remove_placeholder_sem_hidratar(){
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        struct RmSyncRoot(PathBuf,String);
        impl Drop for RmSyncRoot{fn drop(&mut self){let _=crate::cloud_files::desregistrar_sync_root(&self.0,&self.1);}}
        let dir=tempfile::Builder::new().prefix("pugoti-sync-cf-").tempdir_in(std::env::temp_dir()).unwrap();
        let raiz=dir.path().join("arquivos");fs::create_dir_all(&raiz).unwrap();
        let conta=uuid::Uuid::new_v4().to_string();
        let raiz_id="00000000-0000-4000-8000-000000000001".to_string();
        let arq_id="11111111-1111-4111-8111-111111111111".to_string();
        let v1="22222222-2222-4222-8222-222222222221".to_string();
        let v2="22222222-2222-4222-8222-222222222222".to_string();
        let inv=Arc::new(Mutex::new(vec![
            No{id:raiz_id.clone(),pai_id:None,nome:".".into(),tipo:"pasta".into(),tamanho:0,versao_id:None,sha256:None,excluido_em:None},
            No{id:arq_id.clone(),pai_id:Some(raiz_id.clone()),nome:"remoto.bin".into(),tipo:"arquivo".into(),tamanho:8192,versao_id:Some(v1.clone()),sha256:Some("aa".repeat(32)),excluido_em:None},
        ]));
        let seq=Arc::new(Mutex::new(1u64));
        let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr=listener.local_addr().unwrap();
        let inv_srv=inv.clone();let seq_srv=seq.clone();
        let srv_task=tokio::spawn(async move {
            loop {
                let Ok((mut sock,_))=listener.accept().await else {break};
                let inv_srv=inv_srv.clone();let seq_srv=seq_srv.clone();
                tokio::spawn(async move {
                    let mut buf=[0u8;4096];
                    let Ok(n)=sock.read(&mut buf).await else {return};
                    if n==0{return}
                    let req=String::from_utf8_lossy(&buf[..n]);
                    let first=req.lines().next().unwrap_or("");
                    let body=if first.contains("/api/desktop/config"){
                        json!({"produto":"pugoticloud","protocolo":1,"sincronizacao":1,"loginPugotilab":true}).to_string()
                    }else if first.contains("/api/desktop/inventario"){
                        let itens=inv_srv.lock().unwrap().clone();
                        let s=*seq_srv.lock().unwrap();
                        json!({"seq":s,"itens":itens,"proximo":null}).to_string()
                    }else if first.contains("/api/mudancas"){
                        let s=*seq_srv.lock().unwrap();
                        json!({"seq":s,"mudancas":[]}).to_string()
                    }else{return};
                    let resp=format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body);
                    let _=sock.write_all(resp.as_bytes()).await;
                });
            }
        });

        let mut m=Motor::abrir(&dir.path().join("s.db"),&raiz,Servidor::novo(&format!("http://{addr}")).unwrap(),"tok".into(),raiz_id.clone(),vec![raiz_id.clone()],Arc::new(Mutex::new(Status::default())),Arc::new(AtomicBool::new(false))).unwrap();
        let (sid,_)=crate::cloud_files::registrar_sync_root(&raiz,&conta,None).unwrap();
        let _guard=RmSyncRoot(raiz.clone(),sid);
        let _cf=crate::cloud_files::ConexaoCloudFiles::conectar(&raiz,m.servidor.clone(),m.token.clone(),m.painel.clone(),None).unwrap();
        m.definir_sob_demanda(true);
        // 1. Primeiro ciclo cria placeholder desidratado sem baixar conteúdo (servidor mock nem tem /conteudo)
        m.ciclo().await.unwrap();
        let ph=crate::cloud_files::inspecionar_placeholder(&raiz.join("remoto.bin")).expect("deve criar placeholder");
        assert!(ph.desidratado);assert_eq!(ph.versao_id,v1);
        assert_eq!(crate::cloud_files::tamanho_em_disco(&raiz.join("remoto.bin")),Some(0));
        // 2. Segundo ciclo varre o placeholder sem hidratar
        m.ciclo().await.unwrap();
        assert!(crate::cloud_files::inspecionar_placeholder(&raiz.join("remoto.bin")).unwrap().desidratado);
        // 3. Atualização remota atualiza identidade sem hidratar
        { let mut l=inv.lock().unwrap(); l[1].versao_id=Some(v2.clone()); l[1].tamanho=16384; }
        m.db.execute("DELETE FROM meta WHERE chave='inventario_em'",[]).unwrap();
        m.ciclo().await.unwrap();
        let ph2=crate::cloud_files::inspecionar_placeholder(&raiz.join("remoto.bin")).unwrap();
        assert!(ph2.desidratado);assert_eq!(ph2.versao_id,v2);
        // 4. Exclusão remota remove placeholder sem jogar em .pugoticloud-lixeira
        { inv.lock().unwrap().truncate(1); }
        m.db.execute("DELETE FROM meta WHERE chave='inventario_em'",[]).unwrap();
        m.ciclo().await.unwrap();
        assert!(!raiz.join("remoto.bin").exists());
        assert!(!raiz.join(".pugoticloud-lixeira").exists());
        srv_task.abort();
    }
    #[cfg(windows)]
    #[test]
    fn itens_internos_ficam_ocultos_no_windows() {
        use std::os::windows::ffi::OsStrExt;
        use std::os::windows::fs::MetadataExt;
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{
            GetFileAttributesW, SetFileAttributesW, FILE_FLAGS_AND_ATTRIBUTES,
        };
        const HIDDEN: u32 = 0x2;

        let dir = tempfile::tempdir().unwrap();
        let m = motor_teste(dir.path());
        let raiz = dir.path().join("arquivos");
        let marker = raiz.join(".pugoticloud-raiz");
        assert_ne!(fs::metadata(&marker).unwrap().file_attributes() & HIDDEN, 0);

        fs::write(raiz.join("x.txt"), "oi").unwrap();
        m.guardar_local("x.txt").unwrap();
        let lixo = raiz.join(".pugoticloud-lixeira");
        assert_ne!(fs::metadata(&lixo).unwrap().file_attributes() & HIDDEN, 0);
        drop(m);

        for p in [&marker, &lixo] {
            let wide: Vec<u16> = p.as_os_str().encode_wide().chain(Some(0)).collect();
            unsafe {
                let attrs = GetFileAttributesW(PCWSTR(wide.as_ptr()));
                SetFileAttributesW(
                    PCWSTR(wide.as_ptr()),
                    FILE_FLAGS_AND_ATTRIBUTES(attrs & !HIDDEN),
                )
                .unwrap();
            }
            assert_eq!(fs::metadata(p).unwrap().file_attributes() & HIDDEN, 0);
        }

        let _m2 = Motor::abrir(
            &dir.path().join("s.db"),
            &raiz,
            Servidor::novo("http://localhost:3170").unwrap(),
            "fake".into(),
            "raiz".into(),
            vec!["raiz".into()],
            Arc::new(Mutex::new(Status::default())),
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        assert_ne!(fs::metadata(&marker).unwrap().file_attributes() & HIDDEN, 0);
        assert_ne!(fs::metadata(&lixo).unwrap().file_attributes() & HIDDEN, 0);

        let dl = raiz.join(".pugoticloud-download-test");
        File::options().read(true).write(true).create(true).truncate(false).open(&dl).unwrap();
        ocultar_no_windows(&dl);
        assert_ne!(fs::metadata(&dl).unwrap().file_attributes() & HIDDEN, 0);
        let mut f = File::options().read(true).write(true).create(true).truncate(false).open(&dl).unwrap();
        f.write_all(b"abc").unwrap();
    }
}