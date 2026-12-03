use pugoticloud_desktop::{servidor::Servidor,sync::{Motor,Status}};
use std::{fs,io::{BufRead,BufReader},process::{Command,Stdio,Child},sync::{Arc,Mutex,atomic::AtomicBool}};
use serde_json::{Value,json};
use reqwest::Method;
struct Processo(Child);impl Drop for Processo{fn drop(&mut self){let _=self.0.kill();let _=self.0.wait();}}
#[tokio::test]
async fn dois_clientes_offline_conflito_exclusao_retomada_e_bytes(){
 let tmp=tempfile::tempdir().unwrap();let fixture=std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../server/test/desktop-fixture.ts");
 let mut child=Processo(Command::new("node").arg("--disable-warning=ExperimentalWarning").arg(fixture).arg(tmp.path()).stdout(Stdio::piped()).spawn().unwrap());
 let mut line=String::new();BufReader::new(child.0.stdout.take().unwrap()).read_line(&mut line).unwrap();let r:Value=serde_json::from_str(&line).unwrap();
 let url=r["url"].as_str().unwrap();let token=r["token"].as_str().unwrap();let root=r["raizId"].as_str().unwrap();
 let construir=|nome:&str|{let pasta=tmp.path().join(nome);fs::create_dir_all(&pasta).unwrap();Motor::abrir(&tmp.path().join(format!("{nome}.db")),&pasta,Servidor::novo(url).unwrap(),token.into(),root.into(),vec![root.into()],Arc::new(Mutex::new(Status::default())),Arc::new(AtomicBool::new(false))).unwrap()};
 let a=construir("a");let b=construir("b");let pa=tmp.path().join("a");let pb=tmp.path().join("b");
 fs::create_dir(pa.join("Documentos")).unwrap();let dados:Vec<u8>=(0..(4*1024*1024+123)).map(|i|(i%251)as u8).collect();fs::write(pa.join("Documentos/grande.bin"),&dados).unwrap();fs::write(pa.join("vazio"),[]).unwrap();fs::write(pa.join("texto.txt"),"inicial").unwrap();
 a.ciclo().await.unwrap();b.ciclo().await.unwrap();assert_eq!(fs::read(pb.join("Documentos/grande.bin")).unwrap(),dados);assert_eq!(fs::read(pb.join("vazio")).unwrap(),Vec::<u8>::new());
 fs::write(pa.join("texto.txt"),"edição A").unwrap();fs::write(pb.join("texto.txt"),"edição B").unwrap();a.ciclo().await.unwrap();b.ciclo().await.unwrap();a.ciclo().await.unwrap();b.ciclo().await.unwrap();
 let textos:Vec<_>=fs::read_dir(&pa).unwrap().filter_map(|e|fs::read_to_string(e.unwrap().path()).ok()).collect();assert!(textos.contains(&"edição A".into()));assert!(textos.contains(&"edição B".into()));
 // Exclusão local só vai à lixeira remota quando a base não mudou.
 fs::remove_file(pa.join("vazio")).unwrap();a.ciclo().await.unwrap();b.ciclo().await.unwrap();assert!(!pb.join("vazio").exists());assert!(pb.join(".pugoticloud-lixeira").is_dir());
 // Resposta de conclusão perdida: reiniciar e repetir não cria versões extras.
 let _:Value=a.servidor.api(Method::POST,"/__test/falhar",None,Some(json!({}))).await.unwrap();fs::write(pa.join("retomavel.txt"),"persistente").unwrap();assert!(a.ciclo().await.is_err());
 let antes:Value=a.servidor.api(Method::GET,"/__test/versoes",None,None).await.unwrap();drop(a);let a=construir("a");a.ciclo().await.unwrap();let depois:Value=a.servidor.api(Method::GET,"/__test/versoes",None,None).await.unwrap();assert_eq!(antes,depois);b.ciclo().await.unwrap();assert_eq!(fs::read_to_string(pb.join("retomavel.txt")).unwrap(),"persistente");
 // Renomeação preserva os bytes no outro computador.
 fs::rename(pa.join("Documentos"),pa.join("Renomeada")).unwrap();a.ciclo().await.unwrap();b.ciclo().await.unwrap();assert_eq!(fs::read(pb.join("Renomeada/grande.bin")).unwrap(),dados);assert!(!pb.join("Documentos").exists());
 // Pasta para a lixeira pela web e restaurada: o feed só registra a pasta; o cliente refaz o inventário e recupera os filhos.
 let inv:Value=a.servidor.api(Method::GET,"/api/desktop/inventario",Some(token),None).await.unwrap();let pasta=inv["itens"].as_array().unwrap().iter().find(|n|n["nome"]=="Renomeada").unwrap()["id"].as_str().unwrap().to_string();
 let _:Value=a.servidor.api(Method::POST,"/api/excluir",Some(token),Some(json!({"ids":[pasta]}))).await.unwrap();a.ciclo().await.unwrap();b.ciclo().await.unwrap();assert!(!pb.join("Renomeada/grande.bin").exists());assert!(!pa.join("Renomeada/grande.bin").exists());
 let _:Value=a.servidor.api(Method::POST,"/api/lixeira/restaurar",Some(token),Some(json!({"ids":[pasta]}))).await.unwrap();a.ciclo().await.unwrap();b.ciclo().await.unwrap();assert_eq!(fs::read(pb.join("Renomeada/grande.bin")).unwrap(),dados);assert_eq!(fs::read(pa.join("Renomeada/grande.bin")).unwrap(),dados);
 // Envios paralelos para a mesma pasta nova: uma pasta só, sem cópias de conflito.
 fs::create_dir_all(pa.join("Nova/Sub")).unwrap();for i in 0..20 {fs::write(pa.join(format!("Nova/Sub/f{i}.txt")),format!("conteúdo {i}")).unwrap();}
 a.ciclo().await.unwrap();b.ciclo().await.unwrap();for i in 0..20 {assert_eq!(fs::read_to_string(pb.join(format!("Nova/Sub/f{i}.txt"))).unwrap(),format!("conteúdo {i}"));}
 let inv:Value=a.servidor.api(Method::GET,"/api/desktop/inventario",Some(token),None).await.unwrap();let nomes:Vec<&str>=inv["itens"].as_array().unwrap().iter().map(|n|n["nome"].as_str().unwrap()).collect();
 assert_eq!(nomes.iter().filter(|n|**n=="Nova").count(),1);assert_eq!(nomes.iter().filter(|n|**n=="Sub").count(),1);assert!(!nomes.iter().any(|n|(n.starts_with('f')&&n.contains("conflito"))||n.contains("(2)")),"{nomes:?}");assert_eq!(nomes.iter().filter(|n|n.starts_with('f')&&n.ends_with(".txt")).count(),20);
 // Pastas geradas (node_modules, build do Gradle) não sobem; as que já estão na nuvem não descem nem são apagadas.
 fs::create_dir_all(pa.join("Proj/node_modules/lib")).unwrap();fs::write(pa.join("Proj/package.json"),"{}").unwrap();fs::write(pa.join("Proj/node_modules/lib/index.js"),"x").unwrap();
 fs::create_dir_all(pa.join("Proj/android/build/out")).unwrap();fs::write(pa.join("Proj/android/build.gradle"),"").unwrap();fs::write(pa.join("Proj/android/build/out/gerado.json"),"{}").unwrap();
 fs::create_dir_all(pa.join("Docs/build")).unwrap();fs::write(pa.join("Docs/build/plano.txt"),"meu").unwrap();
 let velho:Value=a.servidor.api(Method::POST,&format!("/api/nos/{root}/pastas"),Some(token),Some(json!({"nome":"node_modules"}))).await.unwrap();
 a.ciclo().await.unwrap();b.ciclo().await.unwrap();
 let inv:Value=a.servidor.api(Method::GET,"/api/desktop/inventario",Some(token),None).await.unwrap();let nomes:Vec<&str>=inv["itens"].as_array().unwrap().iter().map(|n|n["nome"].as_str().unwrap()).collect();
 assert!(nomes.contains(&"package.json")&&nomes.contains(&"build.gradle")&&nomes.contains(&"plano.txt"),"{nomes:?}");
 assert!(!nomes.contains(&"index.js")&&!nomes.contains(&"gerado.json"),"pasta gerada subiu: {nomes:?}");
 assert!(inv["itens"].as_array().unwrap().iter().any(|n|n["id"]==velho["id"]),"node_modules antigo da nuvem foi apagado");
 assert!(!pb.join("node_modules").exists(),"node_modules da nuvem foi baixado");assert_eq!(fs::read_to_string(pb.join("Docs/build/plano.txt")).unwrap(),"meu");
 assert!(pa.join("Proj/node_modules/lib/index.js").exists()&&pa.join("node_modules").exists()==false);
}
