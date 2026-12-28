package io.github.lpfly2000.qinghehr;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.util.Collections;
import java.util.concurrent.ExecutorService;

import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;

/** The web application has no JavaScript bindings to Android or arbitrary URL handlers. */
@SuppressLint("ViewConstructor") // Programmatic view with an already checked endpoint, never inflated.
final class MobileWorkspace extends LinearLayout {
    interface Actions {
        void settings();
        void ready();
        void failed(String reason);
    }
    private final WebView web;
    private final ProgressBar bar;
    private final TextView loading;
    private final Endpoint site;
    private final Actions actions;
    final MaterialFiles files;
    private boolean closed;
    private boolean finished;
    private boolean failed;
    private boolean rendererGone;
    private boolean paused;
    private boolean documentLoaded;
    private boolean clearOnReady;
    private int navigation;
    private final Runnable probe=this::checkReady;
    private final Runnable deadline=()->fail(documentLoaded
        ?"未能启动手机工作台。请检查网络，或更新 Android System WebView 或 Chrome 后重试。"
        :"加载时间过长，请检查网络连接。");

    MobileWorkspace(Activity activity, Endpoint site, ExecutorService io, Actions actions) {
        super(activity);
        this.site=site.withoutSecret();
        this.actions=actions;
        files=new MaterialFiles(activity,this.site,io);
        setOrientation(VERTICAL);
        setBackgroundColor(Color.WHITE);
        LinearLayout tool=new LinearLayout(activity);
        tool.setGravity(Gravity.CENTER_VERTICAL);
        tool.setPadding(dp(15),0,dp(6),0);
        TextView label=new TextView(activity);
        label.setTextSize(12);
        label.setTextColor(site.trial?0xff854909:ConnectView.SUB);
        label.setText(site.trial?"体验 · 仅模拟数据":"企业 · "+site.host);
        label.setSingleLine(true);
        label.setEllipsize(android.text.TextUtils.TruncateAt.END);
        tool.addView(label,new LayoutParams(0,WRAP_CONTENT,1));
        Button settings=new Button(activity,null,android.R.attr.borderlessButtonStyle);
        settings.setText("连接管理");
        settings.setTextColor(ConnectView.BRAND);
        settings.setTextSize(13);
        settings.setMinWidth(dp(82));
        settings.setPadding(dp(8),0,dp(8),0);
        settings.setOnClickListener(v->actions.settings());
        tool.addView(settings,WRAP_CONTENT,dp(48));
        addView(tool,MATCH_PARENT,WRAP_CONTENT);
        bar=new ProgressBar(activity,null,android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        addView(bar,MATCH_PARENT,dp(2));
        loading=new TextView(activity);
        loading.setText("正在打开手机工作台…");
        loading.setTextSize(14);
        loading.setTextColor(ConnectView.SUB);
        loading.setPadding(dp(16),dp(12),dp(16),dp(12));
        loading.setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        addView(loading,MATCH_PARENT,WRAP_CONTENT);
        web=new WebView(activity);
        try {
            configure();
            addView(web,new LayoutParams(MATCH_PARENT,0,1));
        } catch(RuntimeException|LinkageError unavailable){
            dispose(false);
            throw unavailable;
        }
    }

    private int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}

    private static WebResourceResponse reject() {
        return new WebResourceResponse("text/plain","UTF-8",403,"Unavailable",Collections.emptyMap(),
            new ByteArrayInputStream(new byte[0]));
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configure() {
        WebSettings settings=web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setSafeBrowsingEnabled(true);
        settings.setUserAgentString(settings.getUserAgentString()+" "+SiteClient.AGENT);
        web.setBackgroundColor(ConnectView.BASE);
        web.setSaveEnabled(false);
        web.setSaveFromParentEnabled(false);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        // The Android app does not register workers. Deny background requests
        // from a worker left over from an old installation as well.
        ServiceWorkerController controller=ServiceWorkerController.getInstance();
        controller.getServiceWorkerWebSettings().setAllowFileAccess(false);
        controller.getServiceWorkerWebSettings().setAllowContentAccess(false);
        controller.setServiceWorkerClient(new ServiceWorkerClient(){
            @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest request){return reject();}
        });
        web.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if(closed||failed||!request.isForMainFrame())return true;
                String url=request.getUrl().toString();
                if (site.permits(url,true)) return false;
                MaterialTicket ticket=MaterialTicket.read(url);
                if (ticket!=null && finished && site.permits(view.getUrl(),true)) {
                    files.offer(ticket);
                } else {
                    Toast.makeText(getContext(),"请在电脑工作台打开此内容。",Toast.LENGTH_SHORT).show();
                }
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request){
                String url=request.getUrl().toString();
                if(!request.isForMainFrame()&&url.startsWith("data:image/"))return null;
                return site.permits(url,request.isForMainFrame())?null:reject();
            }
            @Override public void onPageStarted(WebView view,String url,Bitmap favicon) {
                if(closed||failed)return;
                if(!site.permits(url,true)){
                    view.stopLoading();
                    fail("已阻止离开已核对的移动站点。");
                    return;
                }
                beginLoad();
            }
            @Override public void onPageFinished(WebView view,String url) {
                if(closed||failed||finished||documentLoaded||!site.permits(url,true))return;
                documentLoaded=true;
                watchStartup();
            }
            @Override public void onReceivedSslError(WebView view,SslErrorHandler handler,SslError error) {
                handler.cancel();
                fail("HTTPS 证书未通过验证，请联系管理员。");
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request,WebResourceError error) {
                if(request.isForMainFrame())fail("无法加载移动工作台。请检查服务地址、网络和系统 WebView。");
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if(request.isForMainFrame())fail(site.trial?"体验入口不可用。请重新扫码。":"移动入口不可用，请联系管理员。");
            }
            @Override public boolean onRenderProcessGone(WebView view,RenderProcessGoneDetail detail) {
                rendererGone=true;
                fail("移动工作台已停止响应，请重新连接。未提交的内容可能丢失。");
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public void onProgressChanged(WebView view,int progress){bar.setProgress(progress);}
            @Override public void onPermissionRequest(PermissionRequest request){request.deny();}
            @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> cb,FileChooserParams params){
                if(closed||failed||!finished||!site.permits(view.getUrl(),true)){
                    cb.onReceiveValue(null);
                    return true;
                }
                return files.choose(cb,params);
            }
            // Never copy browser logs, invitation URLs or tickets into logcat.
            @Override public boolean onConsoleMessage(android.webkit.ConsoleMessage message){return true;}
        });
        web.setDownloadListener((url,ua,disposition,type,length)->
            Toast.makeText(getContext(),"请从材料详情选择「保存到手机」，或在电脑工作台下载。",Toast.LENGTH_LONG).show());
    }

    void start(Endpoint initial) {
        if(closed||failed)return;
        if(!site.origin.equals(initial.origin)||!site.permits(initial.firstPage(),true)){
            fail("无法打开此地址，请核对连接码。");
            return;
        }
        beginLoad();
        web.loadUrl(initial.firstPage());
    }

    private void beginLoad(){
        navigation++;
        finished=false;
        documentLoaded=false;
        bar.setVisibility(VISIBLE);
        loading.setVisibility(VISIBLE);
        watchStartup();
    }

    private void cancelWatch(){
        removeCallbacks(deadline);
        removeCallbacks(probe);
    }

    private void watchStartup(){
        cancelWatch();
        if(paused||closed||failed||finished)return;
        postDelayed(deadline,documentLoaded?8000:30000);
        if(documentLoaded)post(probe);
    }

    // onPageFinished also runs when the JS bundle failed. Check only a boolean
    // DOM marker, never page content, login values or the URL containing a pair code.
    private void checkReady(){
        if(paused||closed||failed||finished||!documentLoaded)return;
        final int page=navigation;
        try {
            web.evaluateJavascript(
                "!!(document.getElementById('root') && document.getElementById('root').firstElementChild)",
                rendered->{
                    if(paused||closed||failed||finished||page!=navigation)return;
                    if(!"true".equals(rendered)){
                        postDelayed(probe,300);
                        return;
                    }
                    try {
                        if(clearOnReady)web.clearHistory();
                        clearOnReady=false;
                        CookieManager.getInstance().flush();
                    }catch(RuntimeException|LinkageError unavailable){
                        fail("系统 WebView 暂时不可用，请重新连接。");
                        return;
                    }
                    finished=true;
                    cancelWatch();
                    bar.setVisibility(GONE);
                    loading.setVisibility(GONE);
                    actions.ready();
                });
        }catch(RuntimeException|LinkageError unavailable){
            fail("无法启动手机工作台，请更新系统 WebView 后重试。");
        }
    }

    private void fail(String reason) {
        if(failed||closed)return;
        failed=true;
        cancelWatch();
        post(()->{if(!closed)actions.failed(reason);});
    }

    void reloadHome() {
        if(closed||failed)return;
        // Clear after navigation so Back cannot return to the previous page.
        clearOnReady=true;
        start(site);
    }

    void pausePage() {
        if(closed||failed||paused)return;
        paused=true;
        navigation++;
        cancelWatch();
        web.onPause();
    }

    void resumePage() {
        if(closed||failed||!paused)return;
        paused=false;
        web.onResume();
        watchStartup();
    }

    boolean back() {
        if (closed || failed || !web.canGoBack()) return false;
        web.goBack();
        return true;
    }

    void dispose(boolean clear) {
        if(closed)return;
        closed=true;
        cancelWatch();
        files.close(rendererGone);
        // Android forbids reusing a WebView after onRenderProcessGone.
        try {
            if(!rendererGone){
                web.stopLoading();
                if(clear){
                    web.clearHistory();
                    web.clearCache(true);
                    web.clearFormData();
                }
            }
        }catch(RuntimeException|LinkageError unavailable){
            // Continue detaching the view if its provider was replaced during cleanup.
        }
        ViewGroup parent=(ViewGroup)web.getParent();
        if(parent!=null)parent.removeView(web);
        try { web.destroy(); }
        catch(RuntimeException|LinkageError unavailable){ /* Already detached. */ }
    }
}
