package org.joel.anki_studio;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AlertDialog;
import androidx.core.content.ContextCompat;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import org.json.JSONObject;

/**
 * La WebView che apre la PWA dal server (server.url in capacitor.config.ts).
 *
 * <p>Capacitor fa quasi tutto; qui ci sono solo le scelte di sicurezza e di comportamento che non
 * si possono esprimere nella configurazione. Il perché di ognuna è anche nel README di apps/android.
 */
public class MainActivity extends BridgeActivity {

    private AppWebViewClient client;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // prima di super.onCreate: i plugin vanno registrati prima che il bridge nasca
        registerPlugin(LoginNavigationPlugin.class);
        super.onCreate(savedInstanceState);

        Bridge bridge = getBridge();
        if (bridge == null) return; // WebView assente o non adatta: vedi load()
        WebView webView = bridge.getWebView();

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

        client = new AppWebViewClient(bridge);
        bridge.setWebViewClient(client);

        // Il tasto indietro chiede alla PWA che cosa fare: window.ankiStudioBack()
        // (src/app/native.ts) chiude ciò che è in primo piano o torna alla schermata madre e
        // risponde "handled", oppure "exit" sulla home. Solo sulla pagina del server: le altre
        // (Authentik, la pagina d'errore) non decidono niente e seguono la cronologia della
        // WebView. L'origine la ricontrolla anche lo script, perché la pagina può cambiare tra il
        // controllo qui e l'esecuzione. Registrato dopo i plugin, quindi chiamato per primo; non
        // si usa il backButton di @capacitor/app, che sulle pagine senza bridge e senza
        // cronologia lascerebbe il tasto senza effetto.
        String backScript =
            "(function(){try{if(location.origin!==" +
            JSONObject.quote(client.serverOrigin()) +
            ")return null;return typeof window.ankiStudioBack==='function'?window.ankiStudioBack():null}" +
            "catch(e){return null}})()";
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    if (!client.isServer(webView.getUrl())) {
                        historyOrBackground(webView);
                        return;
                    }
                    webView.evaluateJavascript(backScript, (result) -> {
                        if ("\"handled\"".equals(result)) return;
                        if ("\"exit\"".equals(result)) moveTaskToBack(true);
                        else historyOrBackground(webView);
                    });
                }
            }
        );
    }

    /** Indietro nella cronologia; senza cronologia, l'app in secondo piano come una nativa
     * (alla riapertura tutto è com'era, senza ricaricare la pagina). */
    private void historyOrBackground(WebView webView) {
        if (webView.canGoBack()) webView.goBack();
        else moveTaskToBack(true);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        // SystemBars riapplica qui lo stile della PWA: sulle altre pagine va rimesso quello del sistema
        super.onConfigurationChanged(newConfig);
        if (client != null) client.refreshSystemBars(getBridge().getWebView());
    }

    /**
     * Crea il bridge solo se la WebView è adatta. Senza DOCUMENT_START_SCRIPT Capacitor inietta il
     * bridge facendo da proxy alle pagine con un HttpURLConnection che segue i redirect da sé e
     * perde gli header (il login con Authentik si rompe); senza WEB_MESSAGE_LISTENER lo
     * esporrebbe come oggetto globale a ogni origine. Il controllo avviene prima che il bridge
     * carichi qualunque pagina.
     */
    @Override
    protected void load() {
        PackageInfo webViewPackage = WebViewCompat.getCurrentWebViewPackage(this);
        if (isWebViewSupported(webViewPackage)) {
            super.load();
        } else {
            askToUpdateWebView(webViewPackage);
        }
    }

    private boolean isWebViewSupported(PackageInfo webViewPackage) {
        if (webViewPackage == null || webViewPackage.versionName == null) return false;
        int major;
        try {
            major = Integer.parseInt(webViewPackage.versionName.split("\\.")[0]);
        } catch (NumberFormatException e) {
            return false;
        }
        CapConfig config = CapConfig.loadDefault(this);
        // la WebView di Huawei ha una numerazione sua (come in Capacitor)
        int minimum = "com.huawei.webview".equals(webViewPackage.packageName)
            ? config.getMinHuaweiWebViewVersion()
            : config.getMinWebViewVersion();
        return (
            major >= minimum &&
            WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
        );
    }

    private void askToUpdateWebView(PackageInfo webViewPackage) {
        String packageName = webViewPackage != null ? webViewPackage.packageName : "com.google.android.webview";
        new AlertDialog.Builder(this)
            .setTitle(R.string.webview_update_title)
            .setMessage(R.string.webview_update_message)
            .setCancelable(false)
            .setPositiveButton(R.string.webview_update_open_store, (dialog, which) -> {
                openStore(packageName);
                finish();
            })
            .setNegativeButton(R.string.webview_update_close, (dialog, which) -> finish())
            .show();
    }

    private void openStore(String packageName) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + packageName)));
        } catch (ActivityNotFoundException e) {
            try {
                startActivity(
                    new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=" + packageName))
                );
            } catch (ActivityNotFoundException ignored) {
                // nessuno store né browser: resta il messaggio
            }
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        // La WebView salva i cookie su disco ogni tanto: se Android chiude l'app subito dopo
        // il login, il cookie di sessione andrebbe perso e servirebbe un altro login. Solo con
        // il bridge avviato: senza WebView (o non adatta) CookieManager può non esistere.
        if (getBridge() != null) CookieManager.getInstance().flush();
    }
}
