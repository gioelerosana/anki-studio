package org.joel.anki_studio;

import android.app.Activity;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.net.Uri;
import android.view.Window;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/**
 * Il WebViewClient di Capacitor con due correzioni.
 *
 * <p>Pagina d'errore locale (www/offline.html): Capacitor la apre per qualunque risposta HTTP ≥ 400
 * del frame principale, comprese le pagine d'errore di Authentik, che invece dicono all'utente cosa
 * è andato storto e come rimediare. Qui vale solo per i 5xx del server dell'app (container che
 * riparte, Traefik senza backend) e, come in Capacitor, per gli errori di rete. Con la PWA nel
 * service worker non capita quasi mai: il service worker risponde con la shell in cache.
 *
 * <p>Barre di sistema: la PWA colora le icone secondo il proprio tema, che può non essere quello
 * del sistema. Le altre pagine (Authentik, la pagina d'errore) seguono il sistema, e così le icone.
 */
class AppWebViewClient extends BridgeWebViewClient {

    private final Bridge bridge;
    private final Uri server;

    AppWebViewClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
        this.server = Uri.parse(bridge.getServerUrl());
    }

    @Override
    public void onPageStarted(WebView view, String url, Bitmap favicon) {
        super.onPageStarted(view, url, favicon);
        if (!isServer(url)) followSystemTheme();
    }

    /** Dopo una rotazione o un cambio di tema (MainActivity): fuori dalla PWA, tema del sistema. */
    void refreshSystemBars(WebView view) {
        String url = view.getUrl();
        if (url != null && !isServer(url)) followSystemTheme();
    }

    /** L'origine del server, come la vede location.origin (es. https://anki.jshep.xyz). */
    String serverOrigin() {
        int port = server.getPort();
        return server.getScheme() + "://" + server.getHost() + (port == -1 ? "" : ":" + port);
    }

    boolean isServer(String url) {
        return url != null && isServer(Uri.parse(url));
    }

    @Override
    public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
        if (request.isForMainFrame() && isServer(request.getUrl()) && errorResponse.getStatusCode() >= 500) {
            super.onReceivedHttpError(view, request, errorResponse);
        }
    }

    private void followSystemTheme() {
        Activity activity = bridge.getActivity();
        Window window = activity.getWindow();
        boolean night =
            (activity.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES;
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(!night);
        controller.setAppearanceLightNavigationBars(!night);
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
