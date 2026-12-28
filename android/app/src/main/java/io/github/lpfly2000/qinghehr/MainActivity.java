package io.github.lpfly2000.qinghehr;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.Toast;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** One trusted site per installation. No external deep links, embedded login or stored pairing token. */
public final class MainActivity extends Activity implements ConnectView.Actions, MobileWorkspace.Actions {
    private static final int SCAN = 101;
    private static final String WEB_UNAVAILABLE =
        "系统 WebView 无法使用，请启用或更新 Android System WebView 或 Chrome 后重试。";
    private final ExecutorService io=Executors.newFixedThreadPool(2);
    private FrameLayout frame;
    private ConnectView connection;
    private MobileWorkspace workspace;
    private Endpoint active;
    private SharedPreferences prefs;
    private int generation;
    private boolean checking;
    private boolean scanning;
    private boolean clearing;
    private boolean resumed;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs=getSharedPreferences("company-link",MODE_PRIVATE);
        WindowCompat.setDecorFitsSystemWindows(getWindow(),false);
        frame=new FrameLayout(this);
        setContentView(frame);
        WindowCompat.getInsetsController(getWindow(),frame).setAppearanceLightStatusBars(true);
        WindowCompat.getInsetsController(getWindow(),frame).setAppearanceLightNavigationBars(true);
        ViewCompat.setOnApplyWindowInsetsListener(frame,(view,insets)->{
            Insets space=insets.getInsets(WindowInsetsCompat.Type.systemBars()
                |WindowInsetsCompat.Type.displayCutout()|WindowInsetsCompat.Type.ime());
            view.setPadding(space.left,space.top,space.right,space.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        if(Build.VERSION.SDK_INT>=33){
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT,this::back);
            if(!BuildConfig.DEBUG)setRecentsScreenshotEnabled(false);
        }
        MaterialFiles.clearAbandonedCaptures(this);
        scanning=state!=null && state.getBoolean("awaitingScan");
        setup("");
        if (!scanning && !BuildConfig.TRIAL && !known().isEmpty()) {
            try { verify(Endpoint.parse(known(),false)); }
            catch(IllegalArgumentException e){prefs.edit().remove("origin").apply();setup(e.getMessage());}
        }
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        // Restoring the previous origin must not take precedence over a returning scanner.
        state.putBoolean("awaitingScan",scanning);
        super.onSaveInstanceState(state);
    }

    private String known(){return BuildConfig.TRIAL?"":prefs.getString("origin","");}

    private void setup(String message) {
        generation++;
        checking=false;
        clearing=false;
        if(workspace!=null){workspace.dispose(false);workspace=null;}
        active=null;
        frame.removeAllViews();
        frame.setBackgroundColor(ConnectView.BASE);
        connection=new ConnectView(this,this,known());
        frame.addView(connection);
        connection.status(false,message);
        if(!BuildConfig.DEBUG)getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }

    @Override public void scan(){
        if(scanning||checking||connection==null)return;
        scanning=true;
        try{startActivityForResult(new Intent(this,QrScanActivity.class),SCAN);}
        catch(RuntimeException e){scanning=false;connection.status(false,"无法打开扫码页面，请手动输入地址。");}
    }

    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        if(request==SCAN) {
            scanning=false;
            if(connection!=null&&result==RESULT_OK&&data!=null)connect(data.getStringExtra("scan"));
        }else if(workspace!=null)workspace.files.result(request,result,data);
    }

    @Override public void onRequestPermissionsResult(int request,String[] permissions,int[] granted){
        super.onRequestPermissionsResult(request,permissions,granted);
        if(request==MaterialFiles.CAMERA_PERMISSION&&workspace!=null)
            workspace.files.permission(granted.length>0 && granted[0]==PackageManager.PERMISSION_GRANTED);
    }

    @Override public void connect(String value) {
        if(checking||connection==null)return;
        final Endpoint endpoint;
        try {endpoint=Endpoint.parse(value,BuildConfig.TRIAL);}
        catch(IllegalArgumentException e){connection.status(false,e.getMessage());return;}
        InputMethodManager input=getSystemService(InputMethodManager.class);
        if(input!=null)input.hideSoftInputFromWindow(frame.getWindowToken(),0);
        String details=BuildConfig.TRIAL
            ?"仅在可信 Wi-Fi 下使用。此连接使用明文 HTTP，请只录入模拟信息。"
            :"请与企业管理员核对以上域名。确认后会在本机记住站点地址。";
        new AlertDialog.Builder(this)
            .setTitle(BuildConfig.TRIAL?"核对演示工作台":"核对企业站点")
            .setMessage(endpoint.origin+"\n\n"+details)
            .setPositiveButton("确认连接",(dlg,which)->verify(endpoint))
            .setNegativeButton("取消",null).show();
    }

    private boolean webAvailable(){
        try {
            if(WebView.getCurrentWebViewPackage()==null)return false;
            WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
            return true;
        } catch(RuntimeException|LinkageError unavailable){
            return false;
        }
    }

    private void verify(Endpoint site){
        if(connection==null||checking||scanning||isFinishing()||isDestroyed())return;
        if(!webAvailable()){
            connection.status(false,WEB_UNAVAILABLE);
            return;
        }
        int id=++generation;
        checking=true;
        connection.status(true,"");
        io.execute(()->{
            String error="";
            try{SiteClient.verify(site);}
            catch(Exception e){error=SiteClient.message(e);}
            final String result=error;
            runOnUiThread(()->{
                if(!current(id))return;
                if(!result.isEmpty()){
                    checking=false;
                    connection.status(false,result);
                    return;
                }
                if(BuildConfig.TRIAL||!known().equals(site.origin)){
                    resetData(id,()->show(site));
                }else show(site);
            });
        });
    }

    private boolean current(int id) {
        return id==generation && !isFinishing() && !isDestroyed();
    }

    private void show(Endpoint site){
        checking=false;
        connection.forgetInput();
        connection=null;
        if(!BuildConfig.DEBUG)getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        frame.removeAllViews();
        frame.setBackgroundColor(Color.WHITE);
        active=site.withoutSecret();
        try {
            workspace=new MobileWorkspace(this,active,io,this);
            frame.addView(workspace);
            workspace.start(site);
            if(!resumed)workspace.pausePage();
        } catch(RuntimeException|LinkageError unavailable){
            setup(WEB_UNAVAILABLE);
        }
    }

    @Override public void ready() {
        if(active!=null&&!active.trial&&!active.origin.equals(known())){
            prefs.edit().putString("origin",active.origin).apply();
        }
    }

    private void resetData(int id,Runnable done){
        clearing=true;
        try {
            WebStorage.getInstance().deleteAllData();
            CookieManager cookies=CookieManager.getInstance();
            cookies.removeAllCookies(value->{
                if(!current(id))return;
                try {
                    cookies.flush();
                    if(cookies.hasCookies()){cleanupFailed();return;}
                } catch(RuntimeException|LinkageError unavailable){
                    cleanupFailed();
                    return;
                }
                clearing=false;
                done.run();
            });
        } catch(RuntimeException|LinkageError unavailable){
            if(current(id))cleanupFailed();
        }
    }

    private void cleanupFailed(){
        setup("未能清除本机登录信息，已停止连接。请更新系统 WebView，或在系统设置中清除此应用的数据。");
    }

    @Override public void forget(){
        if(connection==null||scanning||clearing||known().isEmpty())return;
        // Allow an offline user to forget the site without waiting for network timeouts.
        if(checking){
            generation++;
            checking=false;
            connection.status(false,"已暂停自动连接。");
        }
        String origin=known();
        new AlertDialog.Builder(this)
            .setTitle("忘记此站点？")
            .setMessage(origin+"\n\n将移除本机保存的站点和登录信息。服务器上的账号、对话和业务记录会保留。")
            .setNegativeButton("取消",null)
            .setPositiveButton("确认忘记",(dlg,which)->{
                if(connection!=null&&origin.equals(known())&&!checking)disconnect();
            }).show();
    }

    private void disconnect(){
        prefs.edit().remove("origin").apply();
        if(workspace!=null){workspace.dispose(true);workspace=null;}
        setup("");
        checking=true;
        connection.clearing();
        resetData(generation,()->{
            setup("");
            Toast.makeText(this,"已清除本机连接信息",Toast.LENGTH_SHORT).show();
        });
    }

    @Override public void failed(String reason) {
        if(isFinishing()||isDestroyed())return;
        setup(reason);
    }

    @Override public void settings() {
        if(workspace==null||active==null)return;
        String heading=BuildConfig.TRIAL?"体验版 · 临时 HTTP 连接":"企业版 · HTTPS 连接";
        new AlertDialog.Builder(this).setTitle("连接管理")
            .setMessage(active.origin+"\n"+heading+"\n\n青禾人事 "+BuildConfig.VERSION_NAME+"\n更换服务前，建议先在「我的」退出登录。")
            .setNegativeButton("返回",null)
            .setNeutralButton("重新加载",(dlg,w)->confirmChange(false))
            .setPositiveButton("断开连接",(dlg,w)->confirmChange(true)).show();
    }

    private void confirmChange(boolean disconnect) {
        if(workspace==null)return;
        if(workspace.files.isWriting()){
            Toast.makeText(this,"请等待材料保存完成。",Toast.LENGTH_SHORT).show();
            return;
        }
        String content=disconnect?"将清除本应用的登录信息和站点地址。未提交的内容会丢失。服务器上的对话与业务记录会保留。"
            :"将返回手机首页。未提交的内容会丢失，已送出的业务请先查进度，避免重复提交。";
        new AlertDialog.Builder(this).setTitle(disconnect?"断开当前连接？":"重新打开首页？")
            .setMessage(content).setNegativeButton("取消",null)
            .setPositiveButton(disconnect?"确认断开":"重新打开",(dlg,w)->{
                if(workspace==null)return;
                if(!disconnect){workspace.reloadHome();return;}
                disconnect();
            }).show();
    }

    // Android 13+ uses the dispatcher registered in onCreate. Android 8–12 need this callback.
    @SuppressLint("GestureBackNavigation")
    @Override public void onBackPressed(){back();}
    private void back() {
        if(clearing){moveTaskToBack(true);return;}
        if(checking){
            ++generation;
            checking=false;
            if(connection!=null)connection.status(false,"已取消连接。");
            return;
        }
        if(workspace!=null) {
            if(!workspace.back())moveTaskToBack(true);
        }else finish();
    }

    @Override protected void onPause(){
        resumed=false;
        if(workspace!=null)workspace.pausePage();
        super.onPause();
    }
    @Override protected void onResume(){
        super.onResume();
        resumed=true;
        if(workspace!=null)workspace.resumePage();
    }

    @Override protected void onDestroy(){
        generation++;
        if(workspace!=null)workspace.dispose(false);
        io.shutdownNow();
        super.onDestroy();
    }
}
