package com.alertaia;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.view.ViewGroup;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.util.ArrayList;
import java.util.List;

public final class WebViewLauncher {
    private WebViewLauncher() {}

    public static void open(Activity activity, String origin) {
        activity.runOnUiThread(() -> {
            Uri base = Uri.parse(origin);
            WebView webView = new WebView(activity);
            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setGeolocationEnabled(true);
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            webView.setWebChromeClient(new PermissionsChromeClient(activity, base));
            webView.setWebViewClient(new WebViewClient() {
                @Override
                public void onReceivedError(
                        WebView view,
                        WebResourceRequest request,
                        android.webkit.WebResourceError error
                ) {
                    if (request.isForMainFrame()) {
                        android.widget.Toast.makeText(
                                activity,
                                "No se pudo conectar al servidor. Revisa la URL y la conexión.",
                                android.widget.Toast.LENGTH_LONG
                        ).show();
                    }
                }

                @Override
                public boolean shouldOverrideUrlLoading(
                        WebView view,
                        WebResourceRequest request
                ) {
                    Uri target = request.getUrl();
                    if (sameOrigin(base, target)) {
                        return false;
                    }
                    openExternalLink(activity, target);
                    return true;
                }
            });
            activity.addContentView(
                    webView,
                    new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                    )
            );
            webView.loadUrl(origin);
        });
    }

    private static boolean sameOrigin(Uri base, Uri target) {
        return "https".equals(target.getScheme())
                && base.getHost() != null
                && base.getHost().equalsIgnoreCase(target.getHost())
                && effectivePort(base) == effectivePort(target);
    }

    private static int effectivePort(Uri uri) {
        return uri.getPort() == -1 ? 443 : uri.getPort();
    }

    private static void openExternalLink(Activity activity, Uri uri) {
        String scheme = uri.getScheme();
        if (!"https".equals(scheme)
                && !"mailto".equals(scheme)
                && !"tel".equals(scheme)
                && !"geo".equals(scheme)) {
            return;
        }
        try {
            activity.startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException error) {
            android.widget.Toast.makeText(
                    activity,
                    "No hay una aplicación disponible para abrir este enlace.",
                    android.widget.Toast.LENGTH_SHORT
            ).show();
        }
    }

    private static boolean hasPermission(Activity activity, String permission) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M
                || activity.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private static final class PermissionsChromeClient extends WebChromeClient {
        private final Activity activity;
        private final Uri base;

        private PermissionsChromeClient(Activity activity, Uri base) {
            this.activity = activity;
            this.base = base;
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            if (!sameOrigin(base, request.getOrigin())) {
                request.deny();
                return;
            }
            List<String> granted = new ArrayList<>();
            for (String resource : request.getResources()) {
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)
                        && hasPermission(activity, Manifest.permission.CAMERA)) {
                    granted.add(resource);
                } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)
                        && hasPermission(activity, Manifest.permission.RECORD_AUDIO)) {
                    granted.add(resource);
                }
            }
            if (granted.isEmpty()) {
                request.deny();
            } else {
                request.grant(granted.toArray(new String[0]));
            }
        }

        @Override
        public void onGeolocationPermissionsShowPrompt(
                String origin,
                GeolocationPermissions.Callback callback
        ) {
            boolean allowed = hasPermission(activity, Manifest.permission.ACCESS_FINE_LOCATION)
                    || hasPermission(activity, Manifest.permission.ACCESS_COARSE_LOCATION);
            callback.invoke(origin, allowed && sameOrigin(base, Uri.parse(origin)), false);
        }
    }
}
