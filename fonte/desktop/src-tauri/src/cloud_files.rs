//! Integração com Windows Cloud Files API (arquivos sob demanda / placeholder NTFS).
//! Fora do Windows, expõe stubs leves para manter compilação e testes no Linux.

use crate::sync::{Bloco, Conteudo, No, Painel, registrar_log};
use serde_json::Value;
use std::path::Path;
use std::sync::{mpsc, Arc};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdentidadeArquivo {
    pub id: String,
    pub versao_id: String,
    pub tamanho: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PlaceholderLocal {
    pub id_remoto: String,
    pub versao_id: String,
    pub desidratado: bool,
    pub em_sincronia: bool,
    pub fixado: bool,
    pub desafixado: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModoRegistro {
    WinRt,
    CfApiFallback,
}

impl ModoRegistro {
    pub fn rotulo(self) -> &'static str {
        match self {
            ModoRegistro::WinRt => "winrt",
            ModoRegistro::CfApiFallback => "cfapi",
        }
    }
}

/// Codifica a identidade armazenada no placeholder do Windows (`v1|<id>|<versao_id>|<tamanho>`).
pub fn codificar_identidade(id: &str, versao_id: &str, tamanho: u64) -> Vec<u8> {
    format!("v1|{id}|{versao_id}|{tamanho}").into_bytes()
}

/// Decodifica e valida a identidade armazenada em um placeholder.
pub fn decodificar_identidade(bytes: &[u8]) -> Option<IdentidadeArquivo> {
    let texto = std::str::from_utf8(bytes).ok()?.trim_end_matches('\0');
    let mut partes = texto.split('|');
    if partes.next()? != "v1" {
        return None;
    }
    let id = partes.next()?;
    let versao_id = partes.next()?;
    let tamanho = partes.next()?.parse::<u64>().ok()?;
    if partes.next().is_some() {
        return None;
    }
    uuid::Uuid::parse_str(id).ok()?;
    uuid::Uuid::parse_str(versao_id).ok()?;
    Some(IdentidadeArquivo {
        id: id.to_string(),
        versao_id: versao_id.to_string(),
        tamanho,
    })
}

/// Codifica a identidade de uma pasta na nuvem (`d1|<id>`).
pub fn codificar_identidade_pasta(id: &str) -> Vec<u8> {
    format!("d1|{id}").into_bytes()
}

/// Remove o prefixo verbatim `\\?\` retornado por `fs::canonicalize` no Windows.
/// APIs WinRT (`StorageFolder::GetFolderFromPathAsync`) e Explorer rejeitam `\\?\`.
pub fn caminho_win32_limpo(p: &Path) -> String {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        s.into_owned()
    }
}

/// Seleciona os blocos completos que intersectam `[offset, offset + length)`.
/// Como cada bloco do servidor tem 4 MiB (múltiplo de 4096 bytes) e o último termina no fim
/// exato do arquivo, transferir blocos inteiros atende ao alinhamento da CFAPI e preserva SHA-256.
pub fn blocos_para_faixa(blocos: &[Bloco], offset: u64, length: u64) -> Vec<(usize, u64, usize)> {
    if length == 0 || blocos.is_empty() {
        return Vec::new();
    }
    let fim_req = offset.saturating_add(length);
    let mut out = Vec::new();
    let mut pos = 0u64;
    for (idx, b) in blocos.iter().enumerate() {
        let len = b.tamanho as u64;
        let fim_bloco = pos.saturating_add(len);
        if fim_bloco > offset && pos < fim_req {
            out.push((idx, pos, b.tamanho));
        }
        pos = fim_bloco;
        if pos >= fim_req {
            break;
        }
    }
    out
}

#[cfg(windows)]
mod imp {
    use super::*;
    use crate::servidor::Servidor;
    use reqwest::Method;
    use sha2::{Digest, Sha256};
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::MetadataExt;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use windows::core::{w, HRESULT, HSTRING, PCWSTR, PWSTR};
    use windows::Security::Cryptography::CryptographicBuffer;
    use windows::Storage::Provider::{
        StorageProviderHardlinkPolicy, StorageProviderHydrationPolicy,
        StorageProviderHydrationPolicyModifier, StorageProviderInSyncPolicy,
        StorageProviderPopulationPolicy, StorageProviderSyncRootInfo,
        StorageProviderSyncRootManager,
    };
    use windows::Storage::StorageFolder;
    use windows::Win32::Foundation::{
        CloseHandle, GetLastError, LocalFree, HANDLE, HLOCAL, NTSTATUS, STATUS_SUCCESS,
    };
    use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
    use windows::Win32::Storage::CloudFilters::*;
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FindClose, FindFirstFileW, GetCompressedFileSizeW,
        FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_BASIC_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, WIN32_FIND_DATAW,
    };
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ};
    use winreg::RegKey;

    const FILE_ATTRIBUTE_PINNED_U32: u32 = 0x0008_0000;
    const FILE_ATTRIBUTE_UNPINNED_U32: u32 = 0x0010_0000;
    const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS_U32: u32 = 0x0040_0000;
    const STATUS_CLOUD_FILE_NETWORK_UNAVAILABLE: NTSTATUS = NTSTATUS(0xC000_CF04u32 as i32);
    const STATUS_CLOUD_FILE_NOT_IN_SYNC: NTSTATUS = NTSTATUS(0xC000_CF0Eu32 as i32);
    const STATUS_CLOUD_FILE_UNSUCCESSFUL: NTSTATUS = NTSTATUS(0xC000_CF12u32 as i32);
    const CLSID_FILE_EXPLORER_FOLDER_INSTANCE: &str = "{0E5AAE11-A475-4c5b-AB00-C66DE400274E}";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn wide_path(p: &Path) -> Vec<u16> {
        p.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn sid_usuario_atual() -> Result<String, String> {
        unsafe {
            let mut token = HANDLE::default();
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token)
                .map_err(|e| format!("Falha ao abrir token do usuário: {e}"))?;
            let _guard = HandleGuard(token);

            let mut tamanho = 0u32;
            let _ = GetTokenInformation(token, TokenUser, None, 0, &mut tamanho);
            if tamanho == 0 {
                return Err("Token de usuário indisponível".into());
            }
            let mut buf = vec![0u8; tamanho as usize];
            GetTokenInformation(
                token,
                TokenUser,
                Some(buf.as_mut_ptr() as *mut c_void),
                tamanho,
                &mut tamanho,
            )
            .map_err(|e| format!("Falha ao consultar SID do usuário: {e}"))?;
            let user = &*(buf.as_ptr() as *const TOKEN_USER);
            let mut sid_pwstr = PWSTR::null();
            ConvertSidToStringSidW(user.User.Sid, &mut sid_pwstr)
                .map_err(|e| format!("Falha ao converter SID: {e}"))?;
            if sid_pwstr.is_null() {
                return Err("SID vazio".into());
            }
            let sid = sid_pwstr
                .to_string()
                .map_err(|e| format!("SID inválido: {e}"));
            let _ = LocalFree(HLOCAL(sid_pwstr.0 as *mut c_void));
            sid
        }
    }

    struct HandleGuard(HANDLE);
    impl Drop for HandleGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    struct CfHandleGuard(HANDLE);
    impl Drop for CfHandleGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    CfCloseHandle(self.0);
                }
            }
        }
    }

    fn guid_fallback(sync_root_id: &str) -> String {
        let d = Sha256::digest(format!("pugoticloud-clsid:{sync_root_id}").as_bytes());
        format!(
            "{{{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-4{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}}}",
            d[0], d[1], d[2], d[3],
            d[4], d[5],
            d[6] & 0x0f, d[7],
            (d[8] & 0x3f) | 0x80, d[9],
            d[10], d[11], d[12], d[13], d[14], d[15]
        )
        .to_uppercase()
    }

    fn registrar_namespace_explorer(
        clean_path: &str,
        sync_root_id: &str,
        exe_path: Option<&Path>,
    ) -> Result<(), String> {
        let clsid = guid_fallback(sync_root_id);
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (clsid_key, _) = hkcu
            .create_subkey(format!(r"Software\Classes\CLSID\{clsid}"))
            .map_err(|e| format!("Erro ao criar CLSID no registro: {e}"))?;
        clsid_key
            .set_value("", &"Pugoticloud")
            .map_err(|e| e.to_string())?;
        clsid_key
            .set_value("System.IsPinnedToNameSpaceTree", &1u32)
            .map_err(|e| e.to_string())?;
        clsid_key
            .set_value("SortOrderIndex", &0x42u32)
            .map_err(|e| e.to_string())?;

        if let Some(exe) = exe_path.map(caminho_win32_limpo) {
            let (icon_key, _) = clsid_key
                .create_subkey("DefaultIcon")
                .map_err(|e| e.to_string())?;
            icon_key
                .set_value("", &format!("{exe},0"))
                .map_err(|e| e.to_string())?;
        }

        let (inproc, _) = clsid_key
            .create_subkey("InProcServer32")
            .map_err(|e| e.to_string())?;
        inproc
            .set_value("", &r"%SYSTEMROOT%\system32\shell32.dll")
            .map_err(|e| e.to_string())?;

        let (instance, _) = clsid_key
            .create_subkey("Instance")
            .map_err(|e| e.to_string())?;
        instance
            .set_value("CLSID", &CLSID_FILE_EXPLORER_FOLDER_INSTANCE)
            .map_err(|e| e.to_string())?;

        let (bag, _) = instance
            .create_subkey("InitPropertyBag")
            .map_err(|e| e.to_string())?;
        bag.set_value("Attributes", &0x11u32)
            .map_err(|e| e.to_string())?;
        bag.set_value("TargetFolderPath", &clean_path)
            .map_err(|e| e.to_string())?;

        let (shell_folder, _) = clsid_key
            .create_subkey("ShellFolder")
            .map_err(|e| e.to_string())?;
        shell_folder
            .set_value("FolderValueFlags", &0x28u32)
            .map_err(|e| e.to_string())?;
        shell_folder
            .set_value("Attributes", &0xF080_004Du32)
            .map_err(|e| e.to_string())?;

        let (ns, _) = hkcu
            .create_subkey(format!(
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\Desktop\NameSpace\{clsid}"
            ))
            .map_err(|e| e.to_string())?;
        ns.set_value("", &"Pugoticloud")
            .map_err(|e| e.to_string())?;

        let (hide, _) = hkcu
            .create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Explorer\HideDesktopIcons\NewStartPanel")
            .map_err(|e| e.to_string())?;
        hide.set_value(&clsid, &1u32).map_err(|e| e.to_string())?;

        unsafe {
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
        Ok(())
    }

    fn remover_namespace_explorer(sync_root_id: &str) {
        let clsid = guid_fallback(sync_root_id);
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let _ = hkcu.delete_subkey_all(format!(r"Software\Classes\CLSID\{clsid}"));
        let _ = hkcu.delete_subkey_all(format!(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\Desktop\NameSpace\{clsid}"
        ));
        if let Ok(hide) = hkcu.open_subkey_with_flags(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\HideDesktopIcons\NewStartPanel",
            winreg::enums::KEY_WRITE | KEY_READ,
        ) {
            let _ = hide.delete_value(&clsid);
        }
        unsafe {
            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
    }

    pub fn disponivel() -> bool {
        true
    }

    pub fn eh_reparse_bloqueado(path: &Path, attrs: u32) -> bool {
        if attrs & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0 {
            return false;
        }
        let w = wide_path(path);
        let mut data = WIN32_FIND_DATAW::default();
        let h = unsafe { FindFirstFileW(PCWSTR(w.as_ptr()), &mut data) };
        let Ok(handle) = h else {
            return true;
        };
        unsafe {
            let _ = FindClose(handle);
        }
        let state = unsafe {
            CfGetPlaceholderStateFromAttributeTag(data.dwFileAttributes, data.dwReserved0)
        };
        (state.0 & CF_PLACEHOLDER_STATE_PLACEHOLDER.0) == 0
    }

    pub fn registrar_sync_root(
        raiz: &Path,
        conta_id: &str,
        exe_path: Option<&Path>,
    ) -> Result<(String, ModoRegistro), String> {
        let clean_path = caminho_win32_limpo(raiz);
        let sid = sid_usuario_atual().unwrap_or_else(|_| "S-1-5-0".into());
        let sync_root_id = format!("Pugoticloud!{sid}!{conta_id}");

        let winrt_path = clean_path.clone();
        let winrt_id = sync_root_id.clone();
        let winrt_exe = exe_path.map(|p| p.to_path_buf());
        let winrt_res = std::thread::Builder::new()
            .name("pugoticloud-winrt-reg".into())
            .spawn(move || -> windows::core::Result<()> {
                unsafe {
                    CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
                }
                struct ComGuard;
                impl Drop for ComGuard {
                    fn drop(&mut self) {
                        unsafe {
                            CoUninitialize();
                        }
                    }
                }
                let _com = ComGuard;

                let folder = StorageFolder::GetFolderFromPathAsync(&HSTRING::from(&winrt_path))?
                    .get()?;
                let info = StorageProviderSyncRootInfo::new()?;
                info.SetId(&HSTRING::from(&winrt_id))?;
                info.SetPath(&folder)?;
                info.SetDisplayNameResource(&HSTRING::from("Pugoticloud"))?;
                if let Some(exe) = winrt_exe {
                    let exe_str = caminho_win32_limpo(&exe);
                    info.SetIconResource(&HSTRING::from(format!("{exe_str},0")))?;
                } else {
                    info.SetIconResource(&HSTRING::from("%SystemRoot%\\System32\\imageres.dll,-1040"))?;
                }
                info.SetHydrationPolicy(StorageProviderHydrationPolicy::Full)?;
                info.SetHydrationPolicyModifier(
                    StorageProviderHydrationPolicyModifier::AutoDehydrationAllowed,
                )?;
                info.SetPopulationPolicy(StorageProviderPopulationPolicy::AlwaysFull)?;
                info.SetInSyncPolicy(
                    StorageProviderInSyncPolicy::FileCreationTime
                        | StorageProviderInSyncPolicy::DirectoryCreationTime,
                )?;
                info.SetHardlinkPolicy(StorageProviderHardlinkPolicy::None)?;
                info.SetVersion(&HSTRING::from(env!("CARGO_PKG_VERSION")))?;
                info.SetShowSiblingsAsGroup(false)?;
                let ctx = CryptographicBuffer::CreateFromByteArray(winrt_id.as_bytes())?;
                info.SetContext(&ctx)?;
                StorageProviderSyncRootManager::Register(&info)?;
                Ok(())
            })
            .map_err(|e| format!("Falha ao iniciar thread WinRT: {e}"))?
            .join()
            .map_err(|_| windows::core::Error::from_hresult(HRESULT(-1)))
            .and_then(|r| r);

        match winrt_res {
            Ok(()) => {
                // Evita duplicar entrada manual no painel lateral quando a WinRT assumiu.
                remover_namespace_explorer(&sync_root_id);
                Ok((sync_root_id, ModoRegistro::WinRt))
            }
            Err(winrt_err) => {
                registrar_log(&format!(
                    "StorageProviderSyncRootManager falhou ({winrt_err}); usando CfRegisterSyncRoot + Explorer"
                ));
                let w_path = wide(&clean_path);
                let w_ver = wide(env!("CARGO_PKG_VERSION"));
                let identity = sync_root_id.as_bytes();
                let reg = CF_SYNC_REGISTRATION {
                    StructSize: std::mem::size_of::<CF_SYNC_REGISTRATION>() as u32,
                    ProviderName: w!("Pugoticloud"),
                    ProviderVersion: PCWSTR(w_ver.as_ptr()),
                    SyncRootIdentity: identity.as_ptr() as *const c_void,
                    SyncRootIdentityLength: identity.len() as u32,
                    FileIdentity: std::ptr::null(),
                    FileIdentityLength: 0,
                    ProviderId: windows::core::GUID::from_u128(0x7c9a_58a2_4930_4e11_9c84_7075_676f_7469),
                };
                let policies = CF_SYNC_POLICIES {
                    StructSize: std::mem::size_of::<CF_SYNC_POLICIES>() as u32,
                    Hydration: CF_HYDRATION_POLICY {
                        Primary: CF_HYDRATION_POLICY_FULL,
                        Modifier: CF_HYDRATION_POLICY_MODIFIER_AUTO_DEHYDRATION_ALLOWED,
                    },
                    Population: CF_POPULATION_POLICY {
                        Primary: CF_POPULATION_POLICY_ALWAYS_FULL,
                        Modifier: CF_POPULATION_POLICY_MODIFIER_NONE,
                    },
                    InSync: CF_INSYNC_POLICY_NONE,
                    HardLink: CF_HARDLINK_POLICY_NONE,
                    PlaceholderManagement: CF_PLACEHOLDER_MANAGEMENT_POLICY_DEFAULT,
                };
                unsafe {
                    CfRegisterSyncRoot(
                        PCWSTR(w_path.as_ptr()),
                        &reg,
                        &policies,
                        CF_REGISTER_FLAG_UPDATE | CF_REGISTER_FLAG_DISABLE_ON_DEMAND_POPULATION_ON_ROOT,
                    )
                    .map_err(|e| format!("CfRegisterSyncRoot falhou: {e}"))?;
                }
                if let Err(e) = registrar_namespace_explorer(&clean_path, &sync_root_id, exe_path) {
                    registrar_log(&format!("Aviso ao fixar no painel lateral: {e}"));
                }
                Ok((sync_root_id, ModoRegistro::CfApiFallback))
            }
        }
    }

    pub fn desregistrar_sync_root(raiz: &Path, sync_root_id: &str) -> Result<(), String> {
        if !sync_root_id.is_empty() {
            let id_clone = sync_root_id.to_string();
            let _ = std::thread::spawn(move || unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                let _ = StorageProviderSyncRootManager::Unregister(&HSTRING::from(&id_clone));
                CoUninitialize();
            })
            .join();
            remover_namespace_explorer(sync_root_id);
        }
        let clean = caminho_win32_limpo(raiz);
        let w = wide(&clean);
        unsafe {
            let _ = CfUnregisterSyncRoot(PCWSTR(w.as_ptr()));
        }
        Ok(())
    }

    struct ContextoCallbacks {
        servidor: Servidor,
        token: String,
        painel: Painel,
        gatilho_sync: Option<mpsc::Sender<()>>,
        rt: tokio::runtime::Handle,
        rt_owner: Mutex<Option<tokio::runtime::Runtime>>,
        cancelamentos: Mutex<HashMap<i64, Arc<AtomicBool>>>,
    }

    pub struct ConexaoCloudFiles {
        chave: CF_CONNECTION_KEY,
        ctx_ptr: *const ContextoCallbacks,
    }

    unsafe impl Send for ConexaoCloudFiles {}
    unsafe impl Sync for ConexaoCloudFiles {}

    impl ConexaoCloudFiles {
        pub fn conectar(
            raiz: &Path,
            servidor: Servidor,
            token: String,
            painel: Painel,
            gatilho_sync: Option<mpsc::Sender<()>>,
        ) -> Result<Self, String> {
            Self::conectar_interno(raiz, servidor, token, painel, gatilho_sync, true)
        }

        pub(crate) fn conectar_interno(
            raiz: &Path,
            servidor: Servidor,
            token: String,
            painel: Painel,
            gatilho_sync: Option<mpsc::Sender<()>>,
            bloquear_proprio_processo: bool,
        ) -> Result<Self, String> {
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(4)
                .enable_all()
                .build()
                .map_err(|e| format!("Falha ao iniciar runtime CFAPI: {e}"))?;
            let rt_handle = rt.handle().clone();
            let ctx = Arc::new(ContextoCallbacks {
                servidor,
                token,
                painel,
                gatilho_sync,
                rt: rt_handle,
                rt_owner: Mutex::new(Some(rt)),
                cancelamentos: Mutex::new(HashMap::new()),
            });
            let ctx_ptr = Arc::into_raw(ctx);
            let clean = caminho_win32_limpo(raiz);
            let w_path = wide(&clean);
            let tabela = [
                CF_CALLBACK_REGISTRATION {
                    Type: CF_CALLBACK_TYPE_FETCH_DATA,
                    Callback: Some(cb_fetch_data),
                },
                CF_CALLBACK_REGISTRATION {
                    Type: CF_CALLBACK_TYPE_CANCEL_FETCH_DATA,
                    Callback: Some(cb_cancel_fetch_data),
                },
                CF_CALLBACK_REGISTRATION {
                    Type: CF_CALLBACK_TYPE_NOTIFY_DEHYDRATE,
                    Callback: Some(cb_notify_dehydrate),
                },
                CF_CALLBACK_REGISTRATION {
                    Type: CF_CALLBACK_TYPE_NOTIFY_FILE_CLOSE_COMPLETION,
                    Callback: Some(cb_file_close_completion),
                },
                CF_CALLBACK_REGISTRATION {
                    Type: CF_CALLBACK_TYPE_NONE,
                    Callback: None,
                },
            ];
            let mut flags = CF_CONNECT_FLAG_REQUIRE_PROCESS_INFO
                | CF_CONNECT_FLAG_REQUIRE_FULL_FILE_PATH;
            if bloquear_proprio_processo {
                flags |= CF_CONNECT_FLAG_BLOCK_SELF_IMPLICIT_HYDRATION;
            }
            let chave = unsafe {
                CfConnectSyncRoot(
                    PCWSTR(w_path.as_ptr()),
                    tabela.as_ptr(),
                    Some(ctx_ptr as *const c_void),
                    flags,
                )
            };
            match chave {
                Ok(chave) => Ok(Self { chave, ctx_ptr }),
                Err(e) => {
                    unsafe {
                        drop(Arc::from_raw(ctx_ptr));
                    }
                    Err(format!("CfConnectSyncRoot falhou: {e}"))
                }
            }
        }
    }

    impl Drop for ConexaoCloudFiles {
        fn drop(&mut self) {
            unsafe {
                let _ = CfDisconnectSyncRoot(self.chave);
                let arc = Arc::from_raw(self.ctx_ptr);
                if tokio::runtime::Handle::try_current().is_ok() {
                    if let Ok(mut guard) = arc.rt_owner.lock() {
                        if let Some(rt) = guard.take() {
                            rt.shutdown_background();
                        }
                    }
                }
                drop(arc);
            }
        }
    }

    fn responder_transferencia(
        connection_key: CF_CONNECTION_KEY,
        transfer_key: i64,
        status: NTSTATUS,
        offset: u64,
        length: u64,
        buffer: Option<&[u8]>,
    ) -> windows::core::Result<()> {
        let op_info = CF_OPERATION_INFO {
            StructSize: std::mem::size_of::<CF_OPERATION_INFO>() as u32,
            Type: CF_OPERATION_TYPE_TRANSFER_DATA,
            ConnectionKey: connection_key,
            TransferKey: transfer_key,
            CorrelationVector: std::ptr::null(),
            SyncStatus: std::ptr::null(),
            RequestKey: 0,
        };
        let mut op_params = CF_OPERATION_PARAMETERS::default();
        unsafe {
            let td = &mut op_params.Anonymous.TransferData;
            td.Flags = CF_OPERATION_TRANSFER_DATA_FLAG_NONE;
            td.CompletionStatus = status;
            td.Buffer = buffer.map(|b| b.as_ptr() as *const c_void).unwrap_or(std::ptr::null());
            td.Offset = offset as i64;
            td.Length = length as i64;
            op_params.ParamSize = (core::mem::offset_of!(CF_OPERATION_PARAMETERS, Anonymous)
                + core::mem::size_of_val(&op_params.Anonymous.TransferData))
                as u32;
            CfExecute(&op_info, &mut op_params)
        }
    }

    fn responder_ack_desidratar(
        connection_key: CF_CONNECTION_KEY,
        transfer_key: i64,
        status: NTSTATUS,
    ) -> windows::core::Result<()> {
        let op_info = CF_OPERATION_INFO {
            StructSize: std::mem::size_of::<CF_OPERATION_INFO>() as u32,
            Type: CF_OPERATION_TYPE_ACK_DEHYDRATE,
            ConnectionKey: connection_key,
            TransferKey: transfer_key,
            CorrelationVector: std::ptr::null(),
            SyncStatus: std::ptr::null(),
            RequestKey: 0,
        };
        let mut op_params = CF_OPERATION_PARAMETERS::default();
        unsafe {
            let ack = &mut op_params.Anonymous.AckDehydrate;
            ack.Flags = CF_OPERATION_ACK_DEHYDRATE_FLAG_NONE;
            ack.CompletionStatus = status;
            ack.FileIdentity = std::ptr::null();
            ack.FileIdentityLength = 0;
            op_params.ParamSize = (core::mem::offset_of!(CF_OPERATION_PARAMETERS, Anonymous)
                + core::mem::size_of_val(&op_params.Anonymous.AckDehydrate))
                as u32;
            CfExecute(&op_info, &mut op_params)
        }
    }

    unsafe fn copiar_identidade(info: &CF_CALLBACK_INFO) -> Vec<u8> {
        if info.FileIdentity.is_null() || info.FileIdentityLength == 0 {
            return Vec::new();
        }
        std::slice::from_raw_parts(
            info.FileIdentity as *const u8,
            info.FileIdentityLength as usize,
        )
        .to_vec()
    }

    unsafe extern "system" fn cb_fetch_data(
        callback_info: *const CF_CALLBACK_INFO,
        callback_parameters: *const CF_CALLBACK_PARAMETERS,
    ) {
        let _ = std::panic::catch_unwind(move || {
            if callback_info.is_null() || callback_parameters.is_null() {
                return;
            }
            let info = &*callback_info;
            let params = &*callback_parameters;
            if info.CallbackContext.is_null() {
                let _ = responder_transferencia(
                    info.ConnectionKey,
                    info.TransferKey,
                    STATUS_CLOUD_FILE_UNSUCCESSFUL,
                    params.Anonymous.FetchData.RequiredFileOffset as u64,
                    params.Anonymous.FetchData.RequiredLength as u64,
                    None,
                );
                return;
            }
            let ctx_raw = info.CallbackContext as *const ContextoCallbacks;
            Arc::increment_strong_count(ctx_raw);
            let ctx = Arc::from_raw(ctx_raw);

            let connection_key = info.ConnectionKey;
            let transfer_key = info.TransferKey;
            let req_offset = params.Anonymous.FetchData.RequiredFileOffset.max(0) as u64;
            let req_len = params.Anonymous.FetchData.RequiredLength.max(0) as u64;
            let id_bytes = copiar_identidade(info);
            let nome_log = if !info.NormalizedPath.is_null() {
                info.NormalizedPath.to_string().unwrap_or_default()
            } else {
                String::new()
            };

            let cancel = Arc::new(AtomicBool::new(false));
            if let Ok(mut map) = ctx.cancelamentos.lock() {
                map.insert(transfer_key, cancel.clone());
            }

            let ctx_task = ctx.clone();
            ctx.rt.spawn(async move {
                let resultado =
                    executar_fetch_data(&ctx_task, connection_key, transfer_key, req_offset, req_len, &id_bytes, &cancel)
                        .await;
                if let Ok(mut map) = ctx_task.cancelamentos.lock() {
                    map.remove(&transfer_key);
                }
                if let Err(e) = resultado {
                    registrar_log(&format!("Falha ao baixar arquivo sob demanda ({nome_log}): {e}"));
                    if let Ok(mut s) = ctx_task.painel.lock() {
                        s.atividade.insert(
                            0,
                            crate::sync::Evento {
                                tipo: "falha",
                                caminho: nome_log.clone(),
                                texto: e.clone(),
                                quando: std::time::SystemTime::now()
                                    .duration_since(std::time::UNIX_EPOCH)
                                    .unwrap_or_default()
                                    .as_secs(),
                            },
                        );
                        s.atividade.truncate(200);
                    }
                    let status = if e.contains("conex")
                        || e.contains("demorou")
                        || e.contains("HTTP 5")
                        || e.contains("HTTP 401")
                    {
                        STATUS_CLOUD_FILE_NETWORK_UNAVAILABLE
                    } else {
                        STATUS_CLOUD_FILE_UNSUCCESSFUL
                    };
                    let _ = responder_transferencia(
                        connection_key,
                        transfer_key,
                        status,
                        req_offset,
                        req_len,
                        None,
                    );
                }
            });
        });
    }

    async fn executar_fetch_data(
        ctx: &ContextoCallbacks,
        connection_key: CF_CONNECTION_KEY,
        transfer_key: i64,
        req_offset: u64,
        req_len: u64,
        id_bytes: &[u8],
        cancel: &AtomicBool,
    ) -> Result<(), String> {
        let ident = decodificar_identidade(id_bytes)
            .ok_or_else(|| "Identidade do placeholder inválida".to_string())?;
        if ident.tamanho == 0 || req_len == 0 {
            responder_transferencia(
                connection_key,
                transfer_key,
                STATUS_SUCCESS,
                req_offset,
                req_len,
                None,
            )
            .map_err(|e| format!("CfExecute (vazio) falhou: {e}"))?;
            return Ok(());
        }
        let manifesto: Conteudo = ctx
            .servidor
            .api(
                Method::GET,
                &format!("/api/desktop/nos/{}/manifesto/{}", ident.id, ident.versao_id),
                Some(&ctx.token),
                None,
            )
            .await?;
        let blocos = blocos_para_faixa(&manifesto.blocos, req_offset, req_len);
        if blocos.is_empty() {
            return Err("Nenhum bloco cobre o intervalo solicitado".into());
        }
        let total_req = blocos.iter().map(|(_, _, l)| *l as u64).sum::<u64>();
        let mut concluidos = 0u64;

        for (_, block_offset, block_len) in blocos {
            if cancel.load(Ordering::SeqCst) {
                return Err("Transferência cancelada".into());
            }
            unsafe {
                let _ = CfReportProviderProgress(
                    connection_key,
                    transfer_key,
                    total_req as i64,
                    concluidos as i64,
                );
            }
            let url = ctx
                .servidor
                .url
                .join(&format!("/api/nos/{}/conteudo?versao={}", ident.id, ident.versao_id))
                .map_err(|e| e.to_string())?;
            let end = block_offset + block_len as u64 - 1;
            let mut resp = ctx
                .servidor
                .client
                .get(url)
                .bearer_auth(&ctx.token)
                .header("range", format!("bytes={block_offset}-{end}"))
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if resp.status() != 206 {
                return Err(format!("HTTP {} ao baixar bloco", resp.status()));
            }
            let mut dados = Vec::with_capacity(block_len);
            while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
                if cancel.load(Ordering::SeqCst) {
                    return Err("Transferência cancelada".into());
                }
                if dados.len() + chunk.len() > block_len {
                    return Err("Bloco excedeu o tamanho esperado".into());
                }
                dados.extend_from_slice(&chunk);
            }
            if dados.len() != block_len {
                return Err("Bloco incompleto recebido".into());
            }
            let sha_esperado = manifesto
                .blocos
                .iter()
                .scan(0u64, |acc, b| {
                    let s = *acc;
                    *acc += b.tamanho as u64;
                    Some((s, &b.sha256))
                })
                .find(|(s, _)| *s == block_offset)
                .map(|(_, h)| h.as_str())
                .ok_or("Bloco ausente no manifesto")?;
            if format!("{:x}", Sha256::digest(&dados)) != sha_esperado {
                return Err("Bloco não passou na verificação SHA-256".into());
            }
            responder_transferencia(
                connection_key,
                transfer_key,
                STATUS_SUCCESS,
                block_offset,
                block_len as u64,
                Some(&dados),
            )
            .map_err(|e| format!("CfExecute falhou: {e}"))?;
            concluidos += block_len as u64;
        }
        unsafe {
            let _ = CfReportProviderProgress(
                connection_key,
                transfer_key,
                total_req as i64,
                total_req as i64,
            );
        }
        Ok(())
    }

    unsafe extern "system" fn cb_cancel_fetch_data(
        callback_info: *const CF_CALLBACK_INFO,
        _callback_parameters: *const CF_CALLBACK_PARAMETERS,
    ) {
        let _ = std::panic::catch_unwind(|| {
            if callback_info.is_null() {
                return;
            }
            let info = &*callback_info;
            if info.CallbackContext.is_null() {
                return;
            }
            let ctx = &*(info.CallbackContext as *const ContextoCallbacks);
            if let Ok(map) = ctx.cancelamentos.lock() {
                if let Some(flag) = map.get(&info.TransferKey) {
                    flag.store(true, Ordering::SeqCst);
                }
            }
        });
    }

    unsafe fn caminho_callback(info: &CF_CALLBACK_INFO) -> Option<String> {
        if info.NormalizedPath.is_null() {
            return None;
        }
        let rel = info.NormalizedPath.to_string().ok()?;
        let vol = if !info.VolumeDosName.is_null() {
            info.VolumeDosName.to_string().unwrap_or_default()
        } else {
            String::new()
        };
        if !vol.is_empty() && rel.starts_with('\\') {
            Some(format!("{vol}{rel}"))
        } else {
            Some(rel)
        }
    }

    unsafe extern "system" fn cb_notify_dehydrate(
        callback_info: *const CF_CALLBACK_INFO,
        _callback_parameters: *const CF_CALLBACK_PARAMETERS,
    ) {
        let _ = std::panic::catch_unwind(|| {
            if callback_info.is_null() {
                return;
            }
            let info = &*callback_info;
            let status = if let Some(p) = caminho_callback(info) {
                if inspecionar_placeholder(Path::new(&p))
                    .is_some_and(|ph| ph.em_sincronia)
                {
                    STATUS_SUCCESS
                } else {
                    STATUS_CLOUD_FILE_NOT_IN_SYNC
                }
            } else {
                STATUS_SUCCESS
            };
            let _ = responder_ack_desidratar(info.ConnectionKey, info.TransferKey, status);
        });
    }

    unsafe extern "system" fn cb_file_close_completion(
        callback_info: *const CF_CALLBACK_INFO,
        _callback_parameters: *const CF_CALLBACK_PARAMETERS,
    ) {
        let _ = std::panic::catch_unwind(|| {
            if callback_info.is_null() {
                return;
            }
            let info = &*callback_info;
            if info.CallbackContext.is_null() {
                return;
            }
            if !info.ProcessInfo.is_null() && (*info.ProcessInfo).ProcessId == std::process::id() {
                return;
            }
            let ctx = &*(info.CallbackContext as *const ContextoCallbacks);
            if let Some(tx) = ctx.gatilho_sync.as_ref() {
                let _ = tx.send(());
            }
        });
    }

    /// Inspeção de placeholder sem disparar hidratação (`FILE_READ_ATTRIBUTES` apenas).
    pub fn inspecionar_placeholder(path: &Path) -> Option<PlaceholderLocal> {
        let meta = std::fs::symlink_metadata(path).ok()?;
        let attrs = meta.file_attributes();
        if attrs & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0 {
            return None;
        }
        let w = wide_path(path);
        let handle = unsafe {
            CreateFileW(
                PCWSTR(w.as_ptr()),
                FILE_READ_ATTRIBUTES.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                None,
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS,
                None,
            )
            .ok()?
        };
        let _guard = HandleGuard(handle);

        let mut buf = vec![0u8; 4096];
        let mut ret = 0u32;
        let res = unsafe {
            CfGetPlaceholderInfo(
                handle,
                CF_PLACEHOLDER_INFO_BASIC,
                buf.as_mut_ptr() as *mut c_void,
                buf.len() as u32,
                Some(&mut ret),
            )
        };
        if res.is_err() || (ret as usize) < std::mem::size_of::<CF_PLACEHOLDER_BASIC_INFO>() {
            return None;
        }
        let basic = unsafe { &*(buf.as_ptr() as *const CF_PLACEHOLDER_BASIC_INFO) };
        let id_len = basic.FileIdentityLength as usize;
        let base_offset = core::mem::offset_of!(CF_PLACEHOLDER_BASIC_INFO, FileIdentity);
        let ident_bytes = if base_offset + id_len <= buf.len() {
            &buf[base_offset..base_offset + id_len]
        } else {
            &[]
        };
        let (id_remoto, versao_id) = decodificar_identidade(ident_bytes)
            .map(|i| (i.id, i.versao_id))
            .unwrap_or_default();
        let desidratado = !meta.is_dir()
            && (attrs & (FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS_U32 | FILE_ATTRIBUTE_OFFLINE.0) != 0);
        let fixado = basic.PinState == CF_PIN_STATE_PINNED
            || (attrs & FILE_ATTRIBUTE_PINNED_U32 != 0);
        let desafixado = basic.PinState == CF_PIN_STATE_UNPINNED
            || (attrs & FILE_ATTRIBUTE_UNPINNED_U32 != 0);
        Some(PlaceholderLocal {
            id_remoto,
            versao_id,
            desidratado,
            em_sincronia: basic.InSyncState == CF_IN_SYNC_STATE_IN_SYNC,
            fixado,
            desafixado,
        })
    }

    pub fn converter_pasta_para_placeholder(path: &Path, no: &No) -> Result<(), String> {
        if !path.is_dir() {
            return Ok(());
        }
        if let Some(ph) = inspecionar_placeholder(path) {
            if ph.em_sincronia {
                return Ok(());
            }
        }
        let w = wide_path(path);
        let handle = unsafe {
            CreateFileW(
                PCWSTR(w.as_ptr()),
                FILE_READ_ATTRIBUTES.0 | windows::Win32::Storage::FileSystem::FILE_WRITE_ATTRIBUTES.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                None,
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS,
                None,
            )
            .map_err(|e| format!("Falha ao abrir pasta para placeholder: {e}"))?
        };
        let _guard = HandleGuard(handle);
        let ident = codificar_identidade_pasta(&no.id);
        let res = unsafe {
            CfConvertToPlaceholder(
                handle,
                Some(ident.as_ptr() as *const c_void),
                ident.len() as u32,
                CF_CONVERT_FLAG_MARK_IN_SYNC,
                None,
                None,
            )
        };
        match res {
            Ok(()) => Ok(()),
            Err(_) => {
                unsafe {
                    let _ = CfUpdatePlaceholder(
                        handle,
                        None,
                        Some(ident.as_ptr() as *const c_void),
                        ident.len() as u32,
                        None,
                        CF_UPDATE_FLAG_MARK_IN_SYNC | CF_UPDATE_FLAG_DISABLE_ON_DEMAND_POPULATION,
                        None,
                        None,
                    );
                    CfSetInSyncState(
                        handle,
                        CF_IN_SYNC_STATE_IN_SYNC,
                        CF_SET_IN_SYNC_FLAG_NONE,
                        None,
                    )
                }
                .map_err(|e| format!("Falha ao marcar pasta como em sincronia: {e}"))
            }
        }
    }

    pub fn criar_placeholder(raiz: &Path, rel: &str, no: &No) -> Result<(), String> {
        let versao_id = no
            .versao_id
            .as_deref()
            .ok_or_else(|| "Arquivo sem versão para placeholder".to_string())?;
        let mut partes: Vec<&str> = rel.split('/').filter(|p| !p.is_empty()).collect();
        let nome = partes.pop().ok_or("Caminho relativo vazio")?;
        let mut pai = raiz.to_path_buf();
        for dir in partes {
            pai.push(dir);
            if !pai.exists() {
                std::fs::create_dir(&pai).map_err(|e| e.to_string())?;
            }
        }
        let w_pai = wide(&caminho_win32_limpo(&pai));
        let w_nome = wide(nome);
        let ident = codificar_identidade(&no.id, versao_id, no.tamanho);
        let agora_ft = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| (d.as_secs() + 11_644_473_600) as i64 * 10_000_000)
            .unwrap_or(0);
        let entry = CF_PLACEHOLDER_CREATE_INFO {
            RelativeFileName: PCWSTR(w_nome.as_ptr()),
            FsMetadata: CF_FS_METADATA {
                BasicInfo: FILE_BASIC_INFO {
                    CreationTime: agora_ft,
                    LastAccessTime: agora_ft,
                    LastWriteTime: agora_ft,
                    ChangeTime: agora_ft,
                    FileAttributes: FILE_ATTRIBUTE_NORMAL.0 | FILE_ATTRIBUTE_OFFLINE.0,
                },
                FileSize: no.tamanho as i64,
            },
            FileIdentity: ident.as_ptr() as *const c_void,
            FileIdentityLength: ident.len() as u32,
            Flags: CF_PLACEHOLDER_CREATE_FLAG_MARK_IN_SYNC,
            Result: HRESULT(0),
            CreateUsn: 0,
        };
        let mut entries = [entry];
        unsafe {
            CfCreatePlaceholders(
                PCWSTR(w_pai.as_ptr()),
                &mut entries,
                CF_CREATE_FLAG_NONE,
                None,
            )
            .map_err(|e| format!("CfCreatePlaceholders falhou: {e}"))?;
        }
        if entries[0].Result.is_err() {
            return Err(format!("Placeholder não criado ({}): {:?}", rel, entries[0].Result));
        }
        Ok(())
    }

    pub fn converter_para_placeholder(
        path: &Path,
        no: &No,
        desidratar: bool,
    ) -> Result<(), String> {
        if inspecionar_placeholder(path).is_some() {
            return atualizar_placeholder(path, no, desidratar);
        }
        let versao_id = no
            .versao_id
            .as_deref()
            .ok_or_else(|| "Arquivo sem versão".to_string())?;
        let w = wide_path(path);
        let handle = unsafe {
            CfOpenFileWithOplock(PCWSTR(w.as_ptr()), CF_OPEN_FILE_FLAG_EXCLUSIVE)
                .map_err(|e| format!("CfOpenFileWithOplock falhou: {e}"))?
        };
        let _guard = CfHandleGuard(handle);
        let ident = codificar_identidade(&no.id, versao_id, no.tamanho);
        let mut flags = CF_CONVERT_FLAG_MARK_IN_SYNC;
        if desidratar {
            flags |= CF_CONVERT_FLAG_DEHYDRATE;
        }
        unsafe {
            CfConvertToPlaceholder(
                handle,
                Some(ident.as_ptr() as *const c_void),
                ident.len() as u32,
                flags,
                None,
                None,
            )
            .map_err(|e| format!("CfConvertToPlaceholder falhou: {e}"))
        }
    }

    pub fn atualizar_placeholder(path: &Path, no: &No, desidratar: bool) -> Result<(), String> {
        let versao_id = no
            .versao_id
            .as_deref()
            .ok_or_else(|| "Arquivo sem versão".to_string())?;
        let w = wide_path(path);
        let handle = unsafe {
            CfOpenFileWithOplock(PCWSTR(w.as_ptr()), CF_OPEN_FILE_FLAG_EXCLUSIVE)
                .map_err(|e| format!("CfOpenFileWithOplock falhou: {e}"))?
        };
        let _guard = CfHandleGuard(handle);
        let ident = codificar_identidade(&no.id, versao_id, no.tamanho);
        let meta = CF_FS_METADATA {
            BasicInfo: FILE_BASIC_INFO {
                FileAttributes: FILE_ATTRIBUTE_NORMAL.0,
                ..Default::default()
            },
            FileSize: no.tamanho as i64,
        };
        let mut flags = CF_UPDATE_FLAG_MARK_IN_SYNC;
        if desidratar {
            flags |= CF_UPDATE_FLAG_DEHYDRATE;
        }
        unsafe {
            CfUpdatePlaceholder(
                handle,
                Some(&meta),
                Some(ident.as_ptr() as *const c_void),
                ident.len() as u32,
                None,
                flags,
                None,
                None,
            )
            .map_err(|e| format!("CfUpdatePlaceholder falhou: {e}"))
        }
    }

    pub fn desidratar_placeholder(path: &Path) -> Result<u64, String> {
        let Some(ph) = inspecionar_placeholder(path) else {
            return Ok(0);
        };
        if ph.desidratado || !ph.em_sincronia || ph.fixado {
            return Ok(0);
        }
        let tamanho_antes = tamanho_em_disco(path).unwrap_or_else(|| {
            std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
        });
        let w = wide_path(path);
        let handle = unsafe {
            CfOpenFileWithOplock(PCWSTR(w.as_ptr()), CF_OPEN_FILE_FLAG_EXCLUSIVE)
                .map_err(|e| format!("Arquivo em uso: {e}"))?
        };
        let _guard = CfHandleGuard(handle);
        unsafe {
            CfDehydratePlaceholder(handle, 0, -1, CF_DEHYDRATE_FLAG_NONE, None)
                .map_err(|e| format!("CfDehydratePlaceholder falhou: {e}"))?;
        }
        let tamanho_depois = tamanho_em_disco(path).unwrap_or(0);
        Ok(tamanho_antes.saturating_sub(tamanho_depois))
    }

    pub fn hidratar_placeholder(path: &Path) -> Result<(), String> {
        let w = wide_path(path);
        let handle = unsafe {
            CfOpenFileWithOplock(PCWSTR(w.as_ptr()), CF_OPEN_FILE_FLAG_NONE)
                .map_err(|e| format!("CfOpenFileWithOplock falhou: {e}"))?
        };
        let _guard = CfHandleGuard(handle);
        unsafe {
            CfHydratePlaceholder(handle, 0, -1, CF_HYDRATE_FLAG_NONE, None)
                .map_err(|e| format!("CfHydratePlaceholder falhou: {e}"))
        }
    }

    pub fn reverter_placeholder(path: &Path) -> Result<(), String> {
        if inspecionar_placeholder(path).is_none() {
            return Ok(());
        }
        let w = wide_path(path);
        let handle = unsafe {
            CfOpenFileWithOplock(PCWSTR(w.as_ptr()), CF_OPEN_FILE_FLAG_EXCLUSIVE)
                .map_err(|e| format!("CfOpenFileWithOplock falhou: {e}"))?
        };
        let _guard = CfHandleGuard(handle);
        unsafe {
            CfRevertPlaceholder(handle, CF_REVERT_FLAG_NONE, None)
                .map_err(|e| format!("CfRevertPlaceholder falhou: {e}"))
        }
    }

    pub fn tamanho_em_disco(path: &Path) -> Option<u64> {
        let w = wide_path(path);
        let mut high = 0u32;
        let low = unsafe { GetCompressedFileSizeW(PCWSTR(w.as_ptr()), Some(&mut high)) };
        if low == u32::MAX {
            let err = unsafe { GetLastError() };
            if err.0 != 0 {
                return None;
            }
        }
        Some(((high as u64) << 32) | (low as u64))
    }

    pub fn liberar_espaco_pasta(raiz: &Path) -> Result<(u64, u64), String> {
        if !raiz.is_dir() {
            return Err("Pasta local indisponível".into());
        }
        let mut fila = vec![raiz.to_path_buf()];
        let mut arquivos = 0u64;
        let mut bytes = 0u64;
        while let Some(dir) = fila.pop() {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let nome = entry.file_name();
                if nome.to_string_lossy().starts_with(".pugoticloud-") {
                    continue;
                }
                let p = entry.path();
                let Ok(meta) = std::fs::symlink_metadata(&p) else {
                    continue;
                };
                if meta.file_type().is_symlink() || eh_reparse_bloqueado(&p, meta.file_attributes()) {
                    continue;
                }
                if meta.is_dir() {
                    fila.push(p);
                } else if meta.is_file() {
                    if let Ok(liberado) = desidratar_placeholder(&p) {
                        if liberado > 0 || inspecionar_placeholder(&p).is_some_and(|ph| ph.desidratado) {
                            arquivos += 1;
                            bytes += liberado;
                        }
                    }
                }
            }
        }
        Ok((arquivos, bytes))
    }

    #[cfg(test)]
    pub(crate) fn _forcar_placeholder_dir_teste(path: &Path, id: &str) -> Result<(), String> {
        let no = No {
            id: id.into(),
            pai_id: None,
            nome: path.file_name().unwrap().to_string_lossy().into_owned(),
            tipo: "pasta".into(),
            tamanho: 0,
            versao_id: None,
            sha256: None,
            excluido_em: None,
        };
        converter_pasta_para_placeholder(path, &no)
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    use crate::servidor::Servidor;

    pub struct ConexaoCloudFiles;
    impl ConexaoCloudFiles {
        pub fn conectar(
            _raiz: &Path,
            _servidor: Servidor,
            _token: String,
            _painel: Painel,
            _gatilho_sync: Option<mpsc::Sender<()>>,
        ) -> Result<Self, String> {
            Err("Disponível apenas no Windows".into())
        }
    }

    pub fn disponivel() -> bool {
        false
    }
    pub fn eh_reparse_bloqueado(_path: &Path, attrs: u32) -> bool {
        attrs & 0x400 != 0
    }
    pub fn registrar_sync_root(
        _raiz: &Path,
        _conta_id: &str,
        _exe_path: Option<&Path>,
    ) -> Result<(String, ModoRegistro), String> {
        Err("Disponível apenas no Windows".into())
    }
    pub fn desregistrar_sync_root(_raiz: &Path, _sync_root_id: &str) -> Result<(), String> {
        Ok(())
    }
    pub fn inspecionar_placeholder(_path: &Path) -> Option<PlaceholderLocal> {
        None
    }
    pub fn converter_pasta_para_placeholder(_path: &Path, _no: &No) -> Result<(), String> {
        Ok(())
    }
    pub fn criar_placeholder(_raiz: &Path, _rel: &str, _no: &No) -> Result<(), String> {
        Err("Disponível apenas no Windows".into())
    }
    pub fn converter_para_placeholder(_path: &Path, _no: &No, _desidratar: bool) -> Result<(), String> {
        Err("Disponível apenas no Windows".into())
    }
    pub fn atualizar_placeholder(_path: &Path, _no: &No, _desidratar: bool) -> Result<(), String> {
        Err("Disponível apenas no Windows".into())
    }
    pub fn desidratar_placeholder(_path: &Path) -> Result<u64, String> {
        Ok(0)
    }
    pub fn hidratar_placeholder(_path: &Path) -> Result<(), String> {
        Err("Disponível apenas no Windows".into())
    }
    pub fn reverter_placeholder(_path: &Path) -> Result<(), String> {
        Ok(())
    }
    pub fn liberar_espaco_pasta(_raiz: &Path) -> Result<(u64, u64), String> {
        Err("Disponível apenas no Windows".into())
    }
}

pub use imp::*;

/// Helper de formatação amigável para UI ou logs.
pub fn resumo_bytes_log(_v: &Value) -> String {
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codifica_e_decodifica_identidade_valida() {
        let id = "11111111-1111-4111-8111-111111111111";
        let vid = "22222222-2222-4222-8222-222222222222";
        let bytes = codificar_identidade(id, vid, 4096);
        let dec = decodificar_identidade(&bytes).unwrap();
        assert_eq!(dec.id, id);
        assert_eq!(dec.versao_id, vid);
        assert_eq!(dec.tamanho, 4096);

        assert!(decodificar_identidade(b"v2|a|b|1").is_none());
        assert!(decodificar_identidade(b"v1|nao-uuid|22222222-2222-4222-8222-222222222222|1").is_none());
        assert!(decodificar_identidade(b"v1|11111111-1111-4111-8111-111111111111|22222222-2222-4222-8222-222222222222|abc").is_none());
    }

    #[test]
    fn limpa_prefixo_verbatim_win32() {
        assert_eq!(
            caminho_win32_limpo(Path::new(r"\\?\C:\Users\teste\Pugoticloud")),
            r"C:\Users\teste\Pugoticloud"
        );
        assert_eq!(
            caminho_win32_limpo(Path::new(r"\\?\UNC\srv\compartilhado\pasta")),
            r"\\srv\compartilhado\pasta"
        );
        assert_eq!(
            caminho_win32_limpo(Path::new(r"C:\Users\teste")),
            r"C:\Users\teste"
        );
    }

    #[test]
    fn calcula_blocos_sobrepostos_para_faixa() {
        let blocos = vec![
            Bloco { sha256: "a".repeat(64), tamanho: 4096 },
            Bloco { sha256: "b".repeat(64), tamanho: 4096 },
            Bloco { sha256: "c".repeat(64), tamanho: 1000 },
        ];
        assert_eq!(blocos_para_faixa(&blocos, 0, 4096), vec![(0, 0, 4096)]);
        assert_eq!(
            blocos_para_faixa(&blocos, 4000, 200),
            vec![(0, 0, 4096), (1, 4096, 4096)]
        );
        assert_eq!(blocos_para_faixa(&blocos, 8192, 1000), vec![(2, 8192, 1000)]);
        assert!(blocos_para_faixa(&blocos, 0, 0).is_empty());
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use crate::servidor::Servidor;
    use crate::sync::{Painel, Status};
    use sha2::{Digest, Sha256};
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    struct CleanupSyncRoot(std::path::PathBuf, String);
    impl Drop for CleanupSyncRoot {
        fn drop(&mut self) {
            let _ = desregistrar_sync_root(&self.0, &self.1);
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn ciclo_completo_placeholder_cfapi_com_servidor_mock() {
        let dir = tempfile::Builder::new()
            .prefix("pugoti-cfapi-")
            .tempdir_in(std::env::temp_dir())
            .unwrap();
        let raiz = dir.path().join("Nuvem");
        std::fs::create_dir_all(&raiz).unwrap();

        let payload = vec![b'P'; 8192];
        let mut conteudo_final = payload.clone();
        conteudo_final[4096..8192].fill(b'Q');
        let sha1 = format!("{:x}", Sha256::digest(&conteudo_final[0..4096]));
        let sha2 = format!("{:x}", Sha256::digest(&conteudo_final[4096..8192]));
        let file_id = "11111111-1111-4111-8111-111111111111";
        let versao_id = "22222222-2222-4222-8222-222222222222";

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let dados_srv = Arc::new(conteudo_final.clone());
        let s1 = sha1.clone();
        let s2 = sha2.clone();
        let srv_task = tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let d = dados_srv.clone();
                let s1 = s1.clone();
                let s2 = s2.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let Ok(n) = sock.read(&mut buf).await else {
                        return;
                    };
                    if n == 0 {
                        return;
                    }
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let first = req.lines().next().unwrap_or("");
                    if first.contains("/manifesto/") {
                        let body = serde_json::json!({
                            "blocos": [
                                { "sha256": s1, "tamanho": 4096 },
                                { "sha256": s2, "tamanho": 4096 }
                            ],
                            "tamanho": 8192
                        })
                        .to_string();
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = sock.write_all(resp.as_bytes()).await;
                    } else if first.contains("/conteudo") {
                        let range_line = req
                            .lines()
                            .find(|l| l.to_ascii_lowercase().starts_with("range:"))
                            .unwrap_or("");
                        let nums = range_line
                            .split('=')
                            .nth(1)
                            .unwrap_or("0-4095")
                            .trim();
                        let mut sp = nums.split('-');
                        let start: usize = sp.next().unwrap().parse().unwrap();
                        let end: usize = sp.next().unwrap().parse().unwrap();
                        let slice = &d[start..=end];
                        let header = format!(
                            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-{end}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            d.len(),
                            slice.len()
                        );
                        let _ = sock.write_all(header.as_bytes()).await;
                        let _ = sock.write_all(slice).await;
                    }
                });
            }
        });

        let conta = uuid::Uuid::new_v4().to_string();
        let (sync_root_id, _modo) = registrar_sync_root(&raiz, &conta, None).unwrap();
        let _cleanup = CleanupSyncRoot(raiz.clone(), sync_root_id);

        let srv = Servidor::novo(&format!("http://{addr}")).unwrap();
        let painel: Painel = Arc::new(Mutex::new(Status::default()));
        let conn = imp::ConexaoCloudFiles::conectar_interno(
            &raiz,
            srv,
            "tok-teste".into(),
            painel,
            None,
            false,
        )
        .unwrap();

        let no = No {
            id: file_id.into(),
            pai_id: None,
            nome: "demo.bin".into(),
            tipo: "arquivo".into(),
            tamanho: 8192,
            versao_id: Some(versao_id.into()),
            sha256: None,
            excluido_em: None,
        };
        criar_placeholder(&raiz, "Sub/demo.bin", &no).unwrap();
        let arq = raiz.join("Sub/demo.bin");
        let ph1 = inspecionar_placeholder(&arq).expect("placeholder deve existir");
        assert!(ph1.desidratado, "placeholder recem-criado deve iniciar desidratado");
        assert!(ph1.em_sincronia);
        assert_eq!(imp::tamanho_em_disco(&arq), Some(0));

        // Hidratação explícita e leitura real disparam FETCH_DATA contra o servidor mock
        let arq_hid = arq.clone();
        tokio::task::spawn_blocking(move || hidratar_placeholder(&arq_hid))
            .await
            .unwrap()
            .unwrap();
        let lido = std::fs::read(&arq).unwrap();
        assert_eq!(lido, conteudo_final);
        let ph2 = inspecionar_placeholder(&arq).unwrap();
        assert!(!ph2.desidratado, "depois de ler deve estar hidratado");
        assert!(imp::tamanho_em_disco(&arq).unwrap_or(0) >= 8192);

        // Desidratar zera o uso em disco novamente
        let liberado = desidratar_placeholder(&arq).unwrap();
        assert!(liberado >= 8192);
        let ph3 = inspecionar_placeholder(&arq).unwrap();
        assert!(ph3.desidratado);
        assert_eq!(imp::tamanho_em_disco(&arq), Some(0));

        // Converter arquivo preexistente preservando conteúdo
        let existente = raiz.join("local.bin");
        std::fs::write(&existente, &conteudo_final).unwrap();
        let no_local = No {
            id: "33333333-3333-4333-8333-333333333333".into(),
            pai_id: None,
            nome: "local.bin".into(),
            tipo: "arquivo".into(),
            tamanho: 8192,
            versao_id: Some("44444444-4444-4444-8444-444444444444".into()),
            sha256: None,
            excluido_em: None,
        };
        converter_para_placeholder(&existente, &no_local, false).unwrap();
        let ph_local = inspecionar_placeholder(&existente).unwrap();
        assert!(ph_local.em_sincronia);
        assert!(!ph_local.desidratado);
        assert_eq!(std::fs::read(&existente).unwrap(), conteudo_final);
        let lib2 = desidratar_placeholder(&existente).unwrap();
        assert!(lib2 >= 8192);

        drop(conn);
        srv_task.abort();
    }
}
