# Pugoticloud para Android

App Capacitor que abre o Pugoticloud web (`https://cloud.pugotilab.com`), no mesmo padrão do Pugotilist.

- `MainActivity.java`: downloads (links do servidor pelo DownloadManager com o cookie da sessão; `blob:` gravado em
  Downloads), botão voltar navega no histórico do site, ponte JavaScript restrita ao próprio domínio.
- `www/offline.html`: tela de "sem conexão" quando o servidor não responde.
- Ícones e telas de abertura gerados de `fonte/desktop/src/assets/logo.svg`.

## Versões

Crie a tag `android-vX.Y.Z`: o workflow `.github/workflows/android-release.yml` compila, assina e publica o APK nos
Releases. A chave de assinatura fica nos segredos `ANDROID_KEYSTORE_B64` e `ANDROID_KEYSTORE_SENHA`; a cópia local
está em `~/.config/pugoticloud-android/` (faça backup: sem ela o app não pode ser atualizado, só reinstalado).

Compilar localmente exige JDK 21 e Android SDK: `npm ci && npm run build:debug`.
