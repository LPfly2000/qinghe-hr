package io.github.lpfly2000.qinghehr;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.SurfaceTexture;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.provider.Settings;
import android.view.Gravity;
import android.view.TextureView;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;

/** Private, result-only scanner. The calling connection screen validates the address. */
public final class QrScanActivity extends Activity implements QrCamera.Listener {
    private static final int CAMERA_PERMISSION = 31;
    private static final int OPEN_IMAGE = 32;
    private static final int BRAND = 0xff5146d8;
    private static final int INK = 0xff1d2542;
    private static final int MUTED = 0xff52607a;
    private static final int PAGE = 0xfff7f8fd;
    private static final String LARGE_PHOTO = "图片过大，请裁剪至二维码附近，选择不超过 8 MB 的图片。";

    private final ExecutorService photos = Executors.newSingleThreadExecutor();
    private CancellationSignal decoding;
    private Uri selectedPhoto;
    private QrCamera camera;
    private TextureView preview;
    private Guide guide;
    private TextView status, detail;
    private Button action, choose;
    private boolean resumed, finished, prompted, requesting, choosing;
    private String error;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        setResult(RESULT_CANCELED);
        setTitle("扫描连接码");
        prompted = saved != null && saved.getBoolean("prompted");
        buildScreen();
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        out.putBoolean("prompted", prompted);
        // Never place a photo URI, camera frame or decoded content in saved state.
        super.onSaveInstanceState(out);
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        update();
    }

    @Override protected void onPause() {
        resumed = false;
        stopCamera();
        if (decoding != null) {
            decoding.cancel();
            decoding = null;
            error = "图片识别已暂停，请重新选择图片。";
        }
        super.onPause();
    }

    @Override protected void onDestroy() {
        stopCamera();
        photos.shutdownNow();
        super.onDestroy();
    }

    private void stopCamera() {
        if (camera != null) camera.close();
        camera = null;
        guide.setLive(false);
    }

    private void update() {
        if (!resumed || finished || isFinishing() || choosing || decoding != null || camera != null) return;
        choose.setEnabled(true);
        if (selectedPhoto != null) {
            Uri selected = selectedPhoto;
            selectedPhoto = null;
            readPhoto(selected);
        } else if (error != null) {
            explain("暂时无法识别", error, "重新扫码", () -> {
                error = null;
                update();
            });
        } else if (!getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
            explain("没有可用的摄像头", "可选择电脑端二维码图片，或返回手动输入地址。", null, null);
        } else if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            if (requesting) return;
            if (!prompted) requestCamera();
            else if (shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)) {
                explain("相机权限未开启", "允许使用相机即可扫码，也可直接选择图片。", "允许使用相机", this::requestCamera);
            } else {
                explain("相机权限未开启", "可在应用设置中开启相机权限，或直接选择图片。", "打开应用设置", this::settings);
            }
        } else {
            explain("正在打开相机…", "请准备好电脑工作台「手机端」中的二维码。", null, null);
            if (preview.isAvailable()) {
                camera = new QrCamera(preview, this);
                camera.start();
            }
        }
    }

    private void requestCamera() {
        prompted = requesting = true;
        explain("使用相机扫码", "相机只用于识别连接码，也可以选择已有的二维码图片。", null, null);
        requestPermissions(new String[] { Manifest.permission.CAMERA }, CAMERA_PERMISSION);
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == CAMERA_PERMISSION) {
            requesting = false;
            update();
        }
    }

    private void settings() {
        try {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", getPackageName(), null)));
        } catch (RuntimeException ex) {
            explain("无法打开系统设置", "请在设备设置中开启青禾人事的相机权限，或选择图片。", null, null);
        }
    }

    @Override public void previewReady(QrCamera source) {
        if (!resumed || source != camera) return;
        guide.setLive(true);
        explain("将二维码放入框内", "扫描电脑工作台「手机端」中的二维码。", null, null);
    }

    @Override public void unavailable(QrCamera source, String reason) {
        if (source != camera) return;
        stopCamera();
        error = reason;
        update();
    }

    @Override public void scanned(QrCamera source, String raw) {
        if (source == camera) complete(raw);
    }

    private void complete(String raw) {
        if (finished || !resumed || isFinishing()) return;
        finished = true;
        stopCamera();
        setResult(RESULT_OK, new Intent().putExtra("scan", raw));
        finish();
    }

    private void choosePhoto() {
        if (choosing || decoding != null || finished) return;
        stopCamera();
        choosing = true;
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                    .setType("image/*");
            startActivityForResult(intent, OPEN_IMAGE);
        } catch (RuntimeException ex) {
            choosing = false;
            error = "设备无法打开图片选择器，请重新扫码或手动输入。";
            update();
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != OPEN_IMAGE) return;
        choosing = false;
        if (result == RESULT_OK) {
            selectedPhoto = data == null ? null : data.getData();
            error = selectedPhoto == null ? "没有读取到图片，请重新选择。" : null;
        }
        update();
    }

    private void readPhoto(Uri uri) {
        explain("正在识别图片…", "仅在本机读取您选择的图片。", null, null);
        choose.setEnabled(false);
        CancellationSignal task = new CancellationSignal();
        decoding = task;
        photos.execute(() -> {
            String value = null;
            String problem = "图片中未找到清晰的二维码，请裁剪后重试。";
            try {
                value = QrPhoto.read(getContentResolver(), uri, task);
            } catch (QrPhoto.TooLarge | OutOfMemoryError ex) {
                problem = LARGE_PHOTO;
            } catch (IOException | RuntimeException ex) {
                problem = "无法读取这张图片，请选择本机的清晰截图。";
            }
            if (task.isCanceled()) return;
            String raw = value, reason = problem;
            runOnUiThread(() -> {
                if (task != decoding || !resumed || finished) return;
                decoding = null;
                if (raw != null) complete(raw);
                else {
                    error = reason;
                    update();
                }
            });
        });
    }

    private void explain(String title, String message, String label, Runnable perform) {
        status.setText(title);
        detail.setText(message);
        action.setVisibility(label == null ? View.GONE : View.VISIBLE);
        action.setText(label);
        action.setOnClickListener(perform == null ? null : v -> perform.run());
    }

    private void buildScreen() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(PAGE);
        FrameLayout header = new FrameLayout(this);
        Button back = button("返回", BRAND, PAGE, this::finish);
        header.addView(back, new FrameLayout.LayoutParams(dp(72), WRAP_CONTENT, Gravity.START | Gravity.CENTER_VERTICAL));
        TextView title = label("扫描连接码", 18, INK, true);
        title.setMinHeight(dp(56));
        FrameLayout.LayoutParams heading = new FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT);
        heading.setMargins(dp(74), 0, dp(74), 0);
        header.addView(title, heading);
        if (Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true);
        root.addView(header, MATCH_PARENT, WRAP_CONTENT);

        ScrollView viewport = new ScrollView(this);
        viewport.setFillViewport(true);
        root.addView(viewport, MATCH_PARENT, MATCH_PARENT);
        LinearLayout body = new LinearLayout(this);
        body.setGravity(Gravity.CENTER);
        body.setPadding(dp(16), dp(8), dp(16), dp(12));
        viewport.addView(body, MATCH_PARENT, WRAP_CONTENT);

        FrameLayout finder = new FrameLayout(this);
        finder.setBackground(round(0xffeae9ff, 24));
        finder.setClipToOutline(true);
        finder.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        preview = new TextureView(this);
        preview.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override public void onSurfaceTextureAvailable(SurfaceTexture texture, int w, int h) {
                update();
            }
            @Override public void onSurfaceTextureSizeChanged(SurfaceTexture texture, int w, int h) {
                if (camera != null) camera.transform();
            }
            @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture texture) {
                stopCamera();
                return true;
            }
            @Override public void onSurfaceTextureUpdated(SurfaceTexture texture) {
                if (camera != null) camera.checkRotation();
            }
        });
        finder.addView(preview, MATCH_PARENT, MATCH_PARENT);
        guide = new Guide();
        finder.addView(guide, MATCH_PARENT, MATCH_PARENT);
        body.addView(finder, dp(200), dp(200));

        LinearLayout choices = new LinearLayout(this);
        choices.setOrientation(LinearLayout.VERTICAL);
        status = label("", 19, INK, true);
        detail = label("", 14, MUTED, false);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        detail.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(choices, status, 0);
        add(choices, detail, 5);
        action = button("", BRAND, 0xffe8e7ff, null);
        action.setVisibility(View.GONE);
        add(choices, action, 12);
        choose = button("从图片中识别", Color.WHITE, BRAND, this::choosePhoto);
        add(choices, choose, 14);
        add(choices, button("手动输入地址", BRAND, 0xffeae9ff, this::finish), 9);
        add(choices, label("本机识别 · 不保存图片", 12, MUTED, false), 12);
        body.addView(choices, MATCH_PARENT, WRAP_CONTENT);

        viewport.addOnLayoutChangeListener((view, left, top, right, bottom, oldL, oldT, oldR, oldB) -> {
            int w = right - left, h = bottom - top;
            if (w == oldR - oldL && h == oldB - oldT) return;
            boolean split = w >= dp(680) || (w >= dp(480) && w > h);
            body.setOrientation(split ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
            int side = split
                    ? Math.min(Math.min(w * 42 / 100, dp(360)), Math.max(dp(144), h - dp(20)))
                    : Math.min(Math.min(w - dp(42), dp(372)), Math.max(dp(186), h - dp(247)));
            side = Math.max(1, side);
            finder.setLayoutParams(new LinearLayout.LayoutParams(side, side));
            int choicesWidth = w - dp(32) - (split ? side + dp(20) : 0);
            LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(
                    Math.max(1, Math.min(dp(396), choicesWidth)), WRAP_CONTENT);
            layout.setMargins(split ? dp(20) : 0, split ? 0 : dp(20), 0, 0);
            choices.setLayoutParams(layout);
        });
        // PhoneWindow only has an insets controller after its decor is installed.
        setContentView(root);
        applyInsets(root);
    }

    @SuppressWarnings("deprecation")
    private void applyInsets(View root) {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
            int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS |
                    WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            WindowInsetsController bars = window.getInsetsController();
            if (bars != null) bars.setSystemBarsAppearance(light, light);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets edges = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                view.setPadding(edges.left, edges.top, edges.right, edges.bottom);
                return insets;
            });
        } else {
            window.setStatusBarColor(PAGE);
            window.setNavigationBarColor(PAGE);
            window.getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        }
    }

    private int dp(int n) {
        return Math.round(n * getResources().getDisplayMetrics().density);
    }

    private GradientDrawable round(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }

    private TextView label(String text, int sp, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextColor(color);
        view.setTextSize(sp);
        view.setGravity(Gravity.CENTER);
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        return view;
    }

    private Button button(String text, int color, int background, Runnable action) {
        Button button = new Button(this);
        button.setText(text);
        button.setTextColor(color);
        button.setTextSize(16);
        button.setAllCaps(false);
        button.setGravity(Gravity.CENTER);
        button.setMinimumHeight(dp(48));
        button.setPadding(dp(10), dp(10), dp(10), dp(10));
        button.setStateListAnimator(null);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x224c46c0), round(background, 14), null));
        if (action != null) button.setOnClickListener(v -> action.run());
        return button;
    }

    private void add(LinearLayout parent, View child, int top) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT);
        p.topMargin = dp(top);
        parent.addView(child, p);
    }

    private final class Guide extends View {
        private final Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path corner = new Path();
        private boolean live;

        Guide() { super(QrScanActivity.this); }

        void setLive(boolean value) {
            live = value;
            invalidate();
        }

        @Override protected void onDraw(Canvas canvas) {
            int w = getWidth(), h = getHeight();
            float side = QrDecoder.frameSize(w, h);
            float x = (w - side) / 2, y = (h - side) / 2;
            if (!live) {
                canvas.drawColor(0xffeeedff);
                ink.setStyle(Paint.Style.STROKE);
                ink.setColor(BRAND);
                ink.setStrokeWidth(dp(3));
                canvas.drawRoundRect(w / 2f - dp(29), h / 2f - dp(20),
                        w / 2f + dp(29), h / 2f + dp(20), dp(9), dp(9), ink);
                canvas.drawCircle(w / 2f, h / 2f, dp(10), ink);
                canvas.drawPoint(w / 2f + dp(19), h / 2f - dp(10), ink);
            } else {
                ink.setStyle(Paint.Style.FILL);
                ink.setColor(0x78202445);
                canvas.drawRect(0, 0, w, y, ink);
                canvas.drawRect(0, h - y, w, h, ink);
                canvas.drawRect(0, y, x, h - y, ink);
                canvas.drawRect(w - x, y, w, h - y, ink);
            }
            ink.setStyle(Paint.Style.STROKE);
            ink.setStrokeCap(Paint.Cap.ROUND);
            ink.setStrokeWidth(dp(4));
            ink.setColor(live ? Color.WHITE : 0xff7c76df);
            corner.reset();
            corner.moveTo(x, y + side * .12f);
            corner.lineTo(x, y + dp(10));
            corner.quadTo(x, y, x + dp(10), y);
            corner.lineTo(x + side * .12f, y);
            for (int i = 0; i < 4; i++) {
                canvas.drawPath(corner, ink);
                canvas.rotate(90, w / 2f, h / 2f);
            }
        }
    }
}
