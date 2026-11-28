package org.joel.anki_studio;

import android.annotation.SuppressLint;
import android.content.Context;
import android.util.AttributeSet;
import com.getcapacitor.CapacitorWebView;
import com.getcapacitor.Logger;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * La WebView dell'app: quella di Capacitor, ma senza oggetti Java globali.
 *
 * <p>{@code addJavascriptInterface} espone l'oggetto a ogni frame di ogni origine (iframe delle
 * carte, pagine di Authentik) e non si può limitare. Capacitor ne registra tre:
 * {@code CapacitorCookiesAndroidInterface} e {@code CapacitorHttpAndroidInterface} anche con i
 * plugin spenti ({@code setCookie()} scriverebbe cookie per qualunque dominio), e
 * {@code androidBridge} come ripiego se il WebMessageListener (limitato alle origini ammesse) non
 * si registra. Qui non entrano mai: niente da togliere dopo e nessuna finestra temporale. Il bridge
 * di Capacitor li cerca con {@code typeof}; senza WebMessageListener i plugin semplicemente non
 * rispondono, e MainActivity non avvia nemmeno il bridge.
 */
public class AppWebView extends CapacitorWebView {

    private static final Set<String> BLOCKED = new HashSet<>(
        Arrays.asList("CapacitorCookiesAndroidInterface", "CapacitorHttpAndroidInterface", "androidBridge")
    );

    public AppWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @SuppressLint("JavascriptInterface")
    @Override
    public void addJavascriptInterface(Object object, String name) {
        if (BLOCKED.contains(name)) {
            Logger.warn("AppWebView", "Oggetto JavaScript globale non registrato: " + name);
            return;
        }
        super.addJavascriptInterface(object, name);
    }
}
