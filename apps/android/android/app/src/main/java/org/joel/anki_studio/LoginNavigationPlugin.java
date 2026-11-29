package org.joel.anki_studio;

import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Lascia nella WebView le pagine del login (Authentik), senza dar loro il bridge nativo.
 *
 * <p>Perché non {@code server.allowNavigation}: Capacitor aggiunge quegli host anche alle origini
 * ammesse dal WebMessageListener del bridge, e le pagine di Authentik potrebbero chiamare i plugin
 * nativi. Qui invece si risponde solo alla domanda «questa navigazione resta nella WebView?»: il
 * bridge resta all'origine del server. Ogni altro link (anche nelle carte) lo decide Capacitor, che
 * lo apre nel browser o nell'app di sistema.
 *
 * <p>Gli host arrivano da {@code plugins.LoginNavigation.hosts} in capacitor.config.ts. Nessun
 * metodo è esposto a JavaScript.
 */
@CapacitorPlugin(name = "LoginNavigation")
public class LoginNavigationPlugin extends Plugin {

    private final Set<String> hosts = new HashSet<>();

    @Override
    public void load() {
        for (String host : getConfig().getArray("hosts", new String[0])) {
            hosts.add(host.toLowerCase(Locale.ROOT));
        }
    }

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        String host = url.getHost();
        if (
            "https".equals(url.getScheme()) &&
            host != null &&
            hosts.contains(host.toLowerCase(Locale.ROOT)) &&
            (url.getPort() == -1 || url.getPort() == 443) &&
            url.getUserInfo() == null
        ) {
            return false; // resta nella WebView
        }
        return null; // decide Capacitor
    }
}
