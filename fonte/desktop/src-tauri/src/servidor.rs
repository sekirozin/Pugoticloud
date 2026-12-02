use reqwest::{Client, Method};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;
use url::Url;

pub fn normalizar(endereco: &str) -> Result<Url, String> {
    let entrada = endereco.trim();
    if entrada.is_empty() {
        return Err("Informe o endereço do servidor".into());
    }
    let texto = if entrada.contains("://") {
        entrada.to_string()
    } else {
        format!("https://{entrada}")
    };
    let mut url = Url::parse(&texto).map_err(|_| "Endereço de servidor inválido")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        return Err("Use HTTPS. HTTP só é permitido em localhost para desenvolvimento".into());
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
        || url.host_str().is_none()
    {
        return Err(
            "Informe apenas o endereço do servidor, sem caminho, senha ou parâmetros".into(),
        );
    }
    url.set_path("/");
    Ok(url)
}

#[derive(Clone)]
pub struct Servidor {
    pub url: Url,
    pub(crate) client: Client,
}

#[derive(Deserialize)]
pub struct Descoberta {
    pub produto: String,
    pub protocolo: u32,
    #[serde(default)]
    pub sincronizacao: u32,
    #[serde(rename = "loginPugotilab")]
    pub login_pugotilab: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Perfil {
    pub id: String,
    pub login: String,
    pub nome: String,
    pub raiz_id: String,
    #[serde(default)]
    pub avatar: Option<String>,
    #[serde(default)]
    pub administrador: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Autorizacao {
    pub id: String,
    pub segredo: String,
    pub codigo: String,
    pub expira_em: u64,
    pub intervalo: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Consulta {
    pub estado: String,
    pub token: Option<String>,
    pub dispositivo_id: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Pasta {
    pub id: String,
    pub nome: String,
}

impl Servidor {
    pub fn novo(endereco: &str) -> Result<Self, String> {
        Ok(Self {
            url: normalizar(endereco)?,
            client: Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                // O Zima com disco saturado leva mais de 1 min em consultas grandes (feed com centenas de
                // itens); 20 s fazia o ciclo desistir sempre da mesma chamada.
                .timeout(Duration::from_secs(120))
                .connect_timeout(Duration::from_secs(10))
                .user_agent("Pugoticloud-Desktop/0.4.0")
                .build()
                .map_err(|_| "Não foi possível preparar a conexão")?,
        })
    }

    pub async fn api<T: DeserializeOwned>(
        &self,
        method: Method,
        caminho: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> Result<T, String> {
        let url = self.url.join(caminho).map_err(|_| "Caminho inválido")?;
        if url.origin() != self.url.origin() {
            return Err("Origem inesperada".into());
        }
        let mut req = self.client.request(method, url).header("x-pugoti", "1");
        if let Some(t) = token {
            req = req.bearer_auth(t);
        }
        if let Some(b) = body {
            req = req.json(&b);
        }
        let mut res = req.send().await.map_err(|e| {
            if e.is_timeout() {
                "O servidor demorou para responder. Tente novamente".to_string()
            } else {
                "Não foi possível conectar. Confira o endereço, a conexão e o certificado HTTPS"
                    .to_string()
            }
        })?;
        let status = res.status();
        if status.is_redirection() {
            return Err("O endereço redireciona. Informe o endereço final do Pugoticloud".into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|_| "Resposta interrompida")? {
            if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
                return Err("Resposta do servidor excedeu o limite".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        if !status.is_success() {
            if status == 401 {
                return Err("HTTP 401: Sessão expirada ou computador revogado. Conecte novamente".into());
            }
            let mensagem = serde_json::from_slice::<Value>(&bytes).ok().and_then(|v| {
                v.get("mensagem")
                    .and_then(Value::as_str)
                    .map(|s| s.chars().take(240).collect::<String>())
            });
            return Err(format!("HTTP {}: {}", status.as_u16(), mensagem.unwrap_or_else(|| {
                format!(
                    "Servidor retornou HTTP {}. Confira se ele tem suporte ao desktop",
                    status.as_u16()
                )
            })));
        }
        serde_json::from_slice(&bytes)
            .map_err(|_| "O servidor respondeu em um formato incompatível".into())
    }

    pub async fn descobrir(&self) -> Result<(), String> {
        let d: Descoberta = self
            .api(Method::GET, "/api/desktop/config", None, None)
            .await?;
        if d.produto != "pugoticloud" || d.protocolo != 1 {
            return Err("Servidor incompatível com esta versão do app".into());
        }
        if !d.login_pugotilab {
            return Err("Este servidor ainda não configurou o Pugotilab Auth".into());
        }
        Ok(())
    }

    pub async fn perfil(&self, token: &str) -> Result<Perfil, String> {
        self.api(Method::GET, "/api/eu", Some(token), None).await
    }

    pub async fn pasta(&self, token: &str, id: &str) -> Result<Value, String> {
        uuid::Uuid::parse_str(id).map_err(|_| "Identificador de pasta inválido")?;
        let v: Value = self
            .api(Method::GET, &format!("/api/nos/{id}"), Some(token), None)
            .await?;
        if v["no"]["tipo"] != "pasta" || !v["no"]["excluidoEm"].is_null() {
            return Err("A pasta não está mais disponível".into());
        }
        Ok(v)
    }

    pub async fn listar(
        &self,
        token: &str,
        id: &str,
        cursor: Option<String>,
    ) -> Result<Value, String> {
        uuid::Uuid::parse_str(id).map_err(|_| "Identificador de pasta inválido")?;
        let mut path = format!("/api/nos/{id}/itens?limite=200");
        if let Some(c) = cursor {
            if c.len() > 4096 {
                return Err("Cursor inválido".into());
            }
            path.push('&');
            path.push_str(
                &url::form_urlencoded::Serializer::new(String::new())
                    .append_pair("cursor", &c)
                    .finish(),
            );
        }
        self.api(Method::GET, &path, Some(token), None).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    #[test]
    fn valida_enderecos_sem_reduzir_tls() {
        assert_eq!(
            normalizar(" cloud.example ").unwrap().as_str(),
            "https://cloud.example/"
        );
        assert!(normalizar("http://127.0.0.1:3170").is_ok());
        assert!(normalizar("http://[::1]:3170").is_ok());
        for url in [
            "",
            "http://cloud.example",
            "file:///tmp",
            "https://user:senha@cloud.example",
            "https://cloud.example/pasta",
            "https://cloud.example/?token=x",
            "https://cloud.example/#x",
            "http://localhost.evil.example",
        ] {
            assert!(normalizar(url).is_err(), "aceitou {url}");
        }
    }
    #[tokio::test]
    async fn nao_segue_redirecionamento_com_credencial() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut buf = [0; 4096];
            let n = s.read(&mut buf).await.unwrap();
            assert!(String::from_utf8_lossy(&buf[..n]).contains("Bearer teste"));
            s.write_all(b"HTTP/1.1 302 Found\r\nLocation: https://other.example/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
        });
        let s = Servidor::novo(&format!("http://{addr}")).unwrap();
        let err = s
            .api::<Value>(Method::GET, "/api/eu", Some("teste"), None)
            .await
            .unwrap_err();
        assert!(err.contains("redireciona"));
        task.await.unwrap();
    }
}
