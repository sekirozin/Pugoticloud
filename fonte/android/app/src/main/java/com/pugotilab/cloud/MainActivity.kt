package com.pugotilab.cloud

import android.Manifest
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val app = application as App
        if (Build.VERSION.SDK_INT >= 33) registerForActivityResult(ActivityResultContracts.RequestPermission()) {}.launch(Manifest.permission.POST_NOTIFICATIONS)
        setContent {
            TemaPugoticloud {
                Surface(color = MaterialTheme.colorScheme.background) {
                    var conectada by remember { mutableStateOf(app.conta.conectada) }
                    if (!conectada) TelaEntrar { conectada = true; Agenda.periodica(this) }
                    else Principal { conectada = false }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        // Ao abrir o app, sincroniza (em qualquer rede: foi a pessoa que abriu).
        val conta = (application as App).conta
        if (conta.conectada && conta.config?.modo != Modo.NENHUMA) Agenda.agora(this)
    }
}

@Composable
private fun Principal(aoSair: () -> Unit) {
    var aba by rememberSaveable { mutableIntStateOf(0) }
    var escolhendo by remember { mutableStateOf(false) }
    val c = androidx.compose.ui.platform.LocalContext.current
    val conta = (c.applicationContext as App).conta
    if (escolhendo) {
        TelaArquivos(escolher = { id, nome ->
            val cfg = conta.config!!
            if (cfg.pastas.none { it.id == id }) { conta.salvar(cfg.copy(pastas = cfg.pastas + PastaEscolhida(id, nome))); Agenda.periodica(c); Agenda.agora(c) }
            escolhendo = false
        }, aoCancelar = { escolhendo = false }, textoEscolher = "Sincronizar")
        androidx.activity.compose.BackHandler { escolhendo = false }
        return
    }
    // As telas internas cuidam da barra de status (TopAppBar); aqui só a barra de navegação embaixo.
    Scaffold(contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0, 0, 0, 0), bottomBar = {
        NavigationBar(containerColor = Fundo2) {
            NavigationBarItem(aba == 0, { aba = 0 }, { Icon(painterResource(R.drawable.ic_pasta), null) }, label = { Text("Arquivos") },
                colors = NavigationBarItemDefaults.colors(indicatorColor = Color(0xFF2A2142)))
            NavigationBarItem(aba == 1, { aba = 1 }, { Icon(painterResource(R.drawable.ic_sincronizar), null) }, label = { Text("Sincronização") },
                colors = NavigationBarItemDefaults.colors(indicatorColor = Color(0xFF2A2142)))
            NavigationBarItem(aba == 2, { aba = 2 }, { Icon(Icons.Default.AccountCircle, null) }, label = { Text("Conta") },
                colors = NavigationBarItemDefaults.colors(indicatorColor = Color(0xFF2A2142)))
        }
    }) { pad ->
        androidx.compose.foundation.layout.Box(Modifier.padding(pad)) {
            when (aba) {
                0 -> TelaArquivos()
                1 -> TelaSincronizacao { escolhendo = true }
                else -> TelaConta(aoSair)
            }
        }
    }
}
