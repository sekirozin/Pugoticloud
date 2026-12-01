// Testa o cofre do sistema (Secret Service / Keychain / Credential Manager) com um serviço descartável.
// Roda só quando pedido: cargo test --features desktop --test cofre_nativo -- --ignored
#![cfg(feature = "desktop")]

#[test]
#[ignore = "precisa do cofre do sistema desbloqueado"]
fn grava_le_e_apaga() {
    let e = keyring::Entry::new("com.pugotilab.pugoticloud.teste", "teste@local").unwrap();
    e.set_password("valor-de-teste").unwrap();
    assert_eq!(e.get_password().unwrap(), "valor-de-teste");
    e.delete_credential().unwrap();
    assert!(e.get_password().is_err());
}
