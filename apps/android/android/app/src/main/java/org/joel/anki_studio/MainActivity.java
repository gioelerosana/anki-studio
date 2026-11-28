package org.joel.anki_studio;

import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebView;
import androidx.core.content.ContextCompat;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;

/**
 * La WebView che apre la PWA dal server (server.url in capacitor.config.ts).
 *
 * <p>Capacitor fa quasi tutto; qui ci sono solo le scelte di sicurezza e di aspetto che non si
 * possono esprimere nella configurazione. Il perché di ognuna è nel README di apps/android.
 */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // prima di super.onCreate: i plugin vanno registrati prima che il bridge nasca
        registerPlugin(LoginNavigationPlugin.class);
        super.onCreate(savedInstanceState);

        Bridge bridge = getBridge();
        if (bridge == null) return; // nessuna WebView sul dispositivo: Capacitor mostra il suo errore
        WebView webView = bridge.getWebView();

        // CapacitorCookies e CapacitorHttp sono spenti (fetch e cookie restano quelli della
        // WebView), ma i loro oggetti JavaScript vengono registrati lo stesso e
        // addJavascriptInterface li espone a ogni frame di ogni origine, iframe delle carte e
        // pagine di Authentik compresi: setCookie() scriverebbe cookie per qualunque dominio.
        // Il bridge di Capacitor non ne ha bisogno (li cerca con typeof). La prima pagina non è
        // ancora stata caricata: la navigazione parte dopo onCreate.
        webView.removeJavascriptInterface("CapacitorCookiesAndroidInterface");
        webView.removeJavascriptInterface("CapacitorHttpAndroidInterface");

        // Fino al primo disegno della PWA si vede lo sfondo della WebView: del colore dell'app
        // (values-night per il tema scuro), non bianco.
        webView.setBackgroundColor(ContextCompat.getColor(this, R.color.app_background));

        // Passkey e chiavi di sicurezza nel login di Authentik: funzionano quando il dominio
        // di Authentik dichiara questa app in /.well-known/assetlinks.json (README). Senza,
        // Authentik ripiega sugli altri fattori (TOTP, codice via email).
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
            WebSettingsCompat.setWebAuthenticationSupport(
                webView.getSettings(),
                WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP
            );
        }

        AppWebViewClient client = new AppWebViewClient(bridge);
        bridge.setWebViewClient(client);

        // Il bridge deve entrare nella pagina con addDocumentStartJavaScript (solo nell'origine
        // del server) e parlare con un WebMessageListener (solo origini ammesse). Senza queste
        // due funzioni Capacitor ripiega su un proxy che segue i redirect da sé e perde gli
        // header (il login con Authentik si rompe) e su un addJavascriptInterface visibile a
        // ogni frame. Meglio fermarsi e chiedere di aggiornare la WebView.
        boolean supported =
            bridge.isMinimumWebViewInstalled() &&
            WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
        if (!supported) {
            client.blockApp();
            webView.loadUrl(bridge.getErrorUrl() + "#webview");
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        // la WebView salva i cookie su disco ogni tanto: se Android chiude l'app subito dopo
        // il login, il cookie di sessione andrebbe perso e servirebbe un altro login
        CookieManager.getInstance().flush();
    }
}
