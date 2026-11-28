package org.joel.anki_studio;

import android.net.Uri;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/**
 * Quando mostrare la pagina d'errore locale (www/offline.html).
 *
 * <p>Capacitor la apre per qualunque risposta HTTP ≥ 400 del frame principale, comprese le pagine
 * d'errore di Authentik, che invece dicono all'utente cosa è andato storto e come rimediare. Qui
 * vale solo per gli errori del server dell'app (5xx: container che riparte, Traefik senza
 * backend) e, come in Capacitor, per gli errori di rete. Con la PWA nel service worker il caso
 * non capita quasi mai: il service worker risponde con la shell in cache.
 */
class AppWebViewClient extends BridgeWebViewClient {

    private final Uri server;
    private boolean blocked = false;

    AppWebViewClient(Bridge bridge) {
        super(bridge);
        this.server = Uri.parse(bridge.getServerUrl());
    }

    /** WebView non adatta (MainActivity): resta la pagina di aggiornamento, nient'altro. */
    void blockApp() {
        blocked = true;
    }

    @Override
    public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
        if (blocked) return;
        if (request.isForMainFrame() && isServer(request.getUrl()) && errorResponse.getStatusCode() >= 500) {
            super.onReceivedHttpError(view, request, errorResponse);
        }
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        // la navigazione interrotta da loadUrl della pagina di aggiornamento non deve
        // sostituirla con quella di rete
        if (blocked) return;
        super.onReceivedError(view, request, error);
    }

    private boolean isServer(Uri url) {
        return (
            server.getScheme() != null &&
            server.getScheme().equals(url.getScheme()) &&
            server.getHost() != null &&
            server.getHost().equalsIgnoreCase(url.getHost()) &&
            server.getPort() == url.getPort()
        );
    }
}
