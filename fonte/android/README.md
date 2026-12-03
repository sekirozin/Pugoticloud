# Pugoticloud para Android (beta)

App nativo em Kotlin + Jetpack Compose.

- `motor/`: módulo Kotlin puro (sem Android) com o cliente da API e o motor de sincronização, porta fiel do
  motor do desktop (`fonte/desktop/src-tauri/src/sync.rs`). Testado contra o servidor real
  (`server/test/desktop-fixture.ts`): `./gradlew :motor:test` (precisa de Node 22.18+ e `npm ci` em `fonte/`).
- `app/`: interface (Arquivos, Sincronização, Conta), login por código como o desktop (token cifrado com o
  Android Keystore), SQLite do motor, WorkManager (sincronização periódica só no Wi‑Fi; "agora" e envios em
  qualquer rede), fila de envios e "Compartilhar → Enviar ao Pugoticloud".
- Pasta sincronizada: `Armazenamento interno/Pugoticloud` (exige "acesso a todos os arquivos").

## Compilar

JDK 21 e Android SDK (`local.properties` com `sdk.dir`). `./gradlew :app:assembleDebug`.
Na versão de desenvolvimento, `http://10.0.2.2:PORTA` (o computador visto do emulador) é aceito e o login de
teste do servidor local funciona.

## Versões

Tag `android-*` ou execução manual de `.github/workflows/android-release.yml`: testa, compila, assina e publica
`Pugoticloud_Beta.apk` no Release `android-beta`. Chave de assinatura nos segredos `ANDROID_KEYSTORE_B64` e
`ANDROID_KEYSTORE_SENHA`; cópia local em `~/.config/pugoticloud-android/` (faça backup: sem ela o app não
atualiza por cima).
