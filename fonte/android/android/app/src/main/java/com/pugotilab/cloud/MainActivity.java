package com.pugotilab.cloud;

import android.app.DownloadManager;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * Pugoticloud web dentro do app. O WebView do Android não baixa arquivos sozinho: os cliques em links de
 * download (a[download]) são passados para cá — links do servidor vão para o DownloadManager com o cookie
 * da sessão; arquivos gerados na página (blob:) chegam em base64 e são gravados em Downloads.
 */
public class MainActivity extends BridgeActivity {
    private static final String HOST = "cloud.pugotilab.com";
    /** Lido na thread principal: a ponte JavaScript roda em outra thread e não pode tocar no WebView. */
    private volatile String userAgent;

    // Injetado a cada página: intercepta downloads antes do WebView (que os ignoraria).
    private static final String SCRIPT =
        "(function(){if(window.__pugoticloudDownloads)return;window.__pugoticloudDownloads=1;" +
        "document.addEventListener('click',function(e){" +
        "var a=e.target&&e.target.closest?e.target.closest('a[download]'):null;if(!a||!window.PugoticloudAndroid)return;" +
        "var nome=a.getAttribute('download')||'';var url=a.href;" +
        "if(url.indexOf('blob:')===0){e.preventDefault();" +
        "fetch(url).then(function(r){return r.blob()}).then(function(b){var f=new FileReader();" +
        "f.onload=function(){PugoticloudAndroid.salvar(String(f.result).split(',')[1]||'',nome||'arquivo',b.type||'application/octet-stream')};" +
        "f.readAsDataURL(b)}).catch(function(){PugoticloudAndroid.aviso('Não foi possível baixar o arquivo')});}" +
        "else if(url.indexOf('https://" + HOST + "/')===0){e.preventDefault();PugoticloudAndroid.baixar(url,nome);}" +
        "},true);})();";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        final WebView webView = getBridge().getWebView();
        userAgent = webView.getSettings().getUserAgentString();
        webView.addJavascriptInterface(new Ponte(), "PugoticloudAndroid");

        // Reserva: downloads que não passaram pelo clique (ex.: redirecionamento do servidor).
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, tamanho) -> {
            if (url.startsWith("https://" + HOST + "/")) baixar(url, URLUtil.guessFileName(url, contentDisposition, mimeType), userAgent);
        });

        getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url != null && url.startsWith("https://" + HOST + "/")) view.evaluateJavascript(SCRIPT, null);
            }
        });

        // Voltar navega no histórico do site (pastas, prévias) antes de fechar o app.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                }
            }
        });
    }

    private static String nomeSeguro(String nome) {
        String n = nome == null ? "" : nome.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (n.isEmpty() || n.equals(".") || n.equals("..")) n = "arquivo";
        return n.length() > 180 ? n.substring(0, 180) : n;
    }

    private void avisar(final String texto) {
        runOnUiThread(() -> Toast.makeText(this, texto, Toast.LENGTH_SHORT).show());
    }

    private void baixar(String url, String nome, String userAgent) {
        try {
            String arquivo = nomeSeguro(nome);
            DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url));
            String cookie = CookieManager.getInstance().getCookie(url);
            if (cookie != null) r.addRequestHeader("Cookie", cookie);
            if (userAgent != null) r.addRequestHeader("User-Agent", userAgent);
            r.setTitle(arquivo);
            r.setDescription("Pugoticloud");
            r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, arquivo);
            } else {
                // Android 9 ou anterior: pasta do app, sem pedir permissão de armazenamento.
                r.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, arquivo);
            }
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            dm.enqueue(r);
            avisar("Baixando " + arquivo + "…");
        } catch (Exception e) {
            avisar("Não foi possível baixar: " + e.getMessage());
        }
    }

    private void salvar(String base64, String nome, String mime) {
        String arquivo = nomeSeguro(nome);
        try {
            byte[] dados = Base64.decode(base64, Base64.DEFAULT);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, arquivo);
                v.put(MediaStore.Downloads.MIME_TYPE, mime);
                Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) throw new IllegalStateException("sem acesso a Downloads");
                try (OutputStream o = getContentResolver().openOutputStream(uri)) {
                    if (o == null) throw new IllegalStateException("sem acesso a Downloads");
                    o.write(dados);
                }
            } else {
                File pasta = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (pasta == null) throw new IllegalStateException("armazenamento indisponível");
                try (FileOutputStream o = new FileOutputStream(new File(pasta, arquivo))) {
                    o.write(dados);
                }
            }
            avisar(arquivo + " salvo em Downloads");
        } catch (Exception e) {
            avisar("Não foi possível salvar: " + e.getMessage());
        }
    }

    /** Chamado pelo script da página. Só aceita downloads do próprio Pugoticloud. */
    private class Ponte {
        @JavascriptInterface
        public void baixar(String url, String nome) {
            if (url == null || !url.startsWith("https://" + HOST + "/")) return;
            MainActivity.this.baixar(url, nome, userAgent);
        }

        @JavascriptInterface
        public void salvar(String base64, String nome, String mime) {
            MainActivity.this.salvar(base64, nome, mime == null ? "application/octet-stream" : mime);
        }

        @JavascriptInterface
        public void aviso(String texto) {
            avisar(texto);
        }
    }
}
