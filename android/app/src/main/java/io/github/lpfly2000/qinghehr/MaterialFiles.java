package io.github.lpfly2000.qinghehr;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;

/** One file, one deliberate picker action. No unrestricted filesystem permission. */
final class MaterialFiles {
    static final int OPEN = 102, CAPTURE = 103, SAVE = 104, CAMERA_PERMISSION = 105;
    private final Activity activity;
    private final Endpoint endpoint;
    private final ExecutorService io;
    private ValueCallback<Uri[]> callback;
    private Uri cameraImage;
    private File cameraFile;
    private MaterialTicket pending;
    private long expires;
    private boolean writing;
    private volatile boolean closed;
    private final File captures;
    private final String authority;

    MaterialFiles(Activity activity, Endpoint endpoint, ExecutorService io) {
        this.activity = activity;
        this.endpoint = endpoint;
        this.io = io;
        this.authority = activity.getPackageName() + ".material.capture";
        captures = new File(activity.getCacheDir(),"material-capture");
        clean(captures);
    }

    static void clearAbandonedCaptures(Activity activity) {
        clean(new File(activity.getCacheDir(),"material-capture"));
    }

    private static void clean(File folder) {
        File[] entries = folder.listFiles();
        if (entries != null) for (File f : entries) {
            if (f.isFile() && f.getName().startsWith("photo-") && f.getName().endsWith(".jpg")) {
                // A leftover is private app cache and is retried on the next start.
                if (!f.delete()) f.deleteOnExit();
            }
        }
    }

    private void note(String message) {
        if (!closed && !activity.isFinishing()) Toast.makeText(activity,message,Toast.LENGTH_LONG).show();
    }

    boolean choose(ValueCallback<Uri[]> result, WebChromeClient.FileChooserParams params) {
        if (closed || callback != null || params == null || params.getMode() != WebChromeClient.FileChooserParams.MODE_OPEN) {
            result.onReceiveValue(null);
            return true;
        }
        callback = result;
        if (params.isCaptureEnabled()) {
            if (activity.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) takePicture();
            else activity.requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_PERMISSION);
        } else {
            Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"image/jpeg","image/png","application/pdf"})
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE,false).putExtra(Intent.EXTRA_LOCAL_ONLY,true)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            try { activity.startActivityForResult(picker, OPEN); }
            catch (RuntimeException e) {
                complete(null);
                note("未找到可用的文件选择器，请检查系统设置。");
            }
        }
        return true;
    }

    void permission(boolean granted) {
        if (callback == null || closed) return;
        if (granted) takePicture();
        else { complete(null); note("未获得相机权限，仍可从文件中选择已有材料。"); }
    }

    private void takePicture() {
        try {
            if (!captures.isDirectory() && !captures.mkdirs()) throw new IOException();
            cameraFile=File.createTempFile("photo-",".jpg",captures);
            cameraImage=FileProvider.getUriForFile(activity,authority,cameraFile);
            Intent camera=new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                .putExtra(MediaStore.EXTRA_OUTPUT,cameraImage)
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION|Intent.FLAG_GRANT_READ_URI_PERMISSION);
            camera.setClipData(ClipData.newRawUri("申请材料",cameraImage));
            activity.startActivityForResult(camera,CAPTURE);
        } catch (IOException|RuntimeException e) {
            complete(null);
            note("无法打开相机，请从文件中选择已有材料。");
        }
    }

    private void complete(Uri uri) {
        if(cameraImage!=null){
            try {
                activity.revokeUriPermission(cameraImage,
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION|Intent.FLAG_GRANT_READ_URI_PERMISSION);
            }catch(SecurityException ignored){ /* The grant may already have expired. */ }
            cameraImage=null;
        }
        // The WebView reads successful captures asynchronously. A cancelled capture
        // has no reader and can be removed now, even if opening the camera failed.
        if(cameraFile!=null && (uri==null||closed||callback==null)){
            if(!cameraFile.delete())cameraFile.deleteOnExit();
        }
        cameraFile=null;
        ValueCallback<Uri[]> current=callback;
        callback=null;
        if(current!=null)current.onReceiveValue(uri==null?null:new Uri[]{uri});
    }

    private boolean document(Uri uri) {
        return uri!=null && "content".equals(uri.getScheme()) && uri.getAuthority()!=null
            && !authority.equals(uri.getAuthority()) && uri.getUserInfo()==null;
    }

    void result(int request, int code, Intent data) {
        if(closed)return;
        Uri uri=code==Activity.RESULT_OK && data!=null?data.getData():null;
        if(request==CAPTURE){
            complete(code==Activity.RESULT_OK?cameraImage:null);
        }else if(request==OPEN){
            boolean ok=false;
            if(document(uri)){
                try{
                    String mime=activity.getContentResolver().getType(uri);
                    ok="image/jpeg".equals(mime)||"image/png".equals(mime)||"application/pdf".equals(mime);
                }catch(RuntimeException ignored){ /* An inaccessible document is never forwarded. */ }
            }
            complete(ok?uri:null);
            if(!ok&&code==Activity.RESULT_OK)note("请在系统文件中选择可读取的 JPG、PNG 或 PDF。");
        }else if(request==SAVE){
            MaterialTicket ticket=pending;
            pending=null;
            if(code!=Activity.RESULT_OK)return;
            if(ticket==null||!document(uri)){
                notSaved("没有取得有效的保存位置，请重新选择。");
                return;
            }
            if(SystemClock.elapsedRealtime()>=expires){
                notSaved("本次下载已超时，请回到材料页面重试。");
                return;
            }
            final String cookie;
            try { cookie=CookieManager.getInstance().getCookie(endpoint.origin+"/"); }
            catch(RuntimeException|LinkageError unavailable){
                notSaved("无法核验登录状态，请重新连接后重试。");
                return;
            }
            writing=true;
            io.execute(()->write(ticket,cookie,uri));
        }
    }

    void offer(MaterialTicket ticket) {
        if(closed||pending!=null||writing||callback!=null||activity.isFinishing())return;
        pending=ticket;
        expires=SystemClock.elapsedRealtime()+120_000;
        new AlertDialog.Builder(activity).setTitle("保存个人材料")
            .setMessage("来源　"+endpoint.host+"\n\n请在两分钟内选择可信位置。保存后的文件由你保管，退出登录不会删除。")
            .setNegativeButton("取消",(d,w)->pending=null)
            .setOnCancelListener(d->pending=null)
            .setPositiveButton("选择保存位置",(d,w)->{
                if(closed||pending!=ticket)return;
                Intent create=new Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE).setType(ticket.mime)
                    .putExtra(Intent.EXTRA_TITLE,ticket.name)
                    .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                try{activity.startActivityForResult(create,SAVE);}
                catch(RuntimeException e){pending=null;note("未找到可保存文件的应用。");}
            }).show();
    }

    private void notSaved(String reason) {
        // A document provider may already have created an empty destination. It
        // belongs to the user, so never attempt to delete a URI returned by a picker.
        note(reason+"所选位置可能留下空文件或不完整文件。");
    }

    private void write(MaterialTicket ticket, String cookie, Uri destination) {
        String problem=null;
        try {
            if(closed)return;
            byte[] content=SiteClient.collect(endpoint,cookie,ticket);
            if(closed)return;
            try(OutputStream out=activity.getContentResolver().openOutputStream(destination,"wt")) {
                if(out==null)throw new IOException();
                out.write(content);out.flush();
            }
        } catch (SiteClient.Problem e) {
            problem=e.getMessage();
        } catch (Exception e) {
            problem="未能保存材料，请核对网络和存储位置后重试。";
        }
        final String message=problem;
        activity.runOnUiThread(()->{
            writing=false;
            if(message==null)note("已保存到所选位置");
            else notSaved(message);
        });
    }

    boolean isWriting(){return writing;}
    void close(boolean rendererGone){
        closed=true;pending=null;
        if(rendererGone)callback=null;
        complete(null);
        clean(captures);
    }
}
