package io.github.lpfly2000.qinghehr;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.graphics.SurfaceTexture;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Size;
import android.view.Surface;
import android.view.TextureView;

import java.util.Arrays;

/**
 * A single, non-reusable Camera2 session. All camera lifecycle callbacks run on
 * the main thread. Only draining the Y plane and QR analysis run on the worker.
 */
final class QrCamera {
    interface Listener {
        void previewReady(QrCamera source);
        void scanned(QrCamera source, String value);
        void unavailable(QrCamera source, String reason);
    }

    private final TextureView preview;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final QrDecoder decoder = new QrDecoder();
    private final Runnable timeout = () -> fail("相机没有返回画面，请重试或选择二维码图片。");
    private final HandlerThread worker = new HandlerThread("QrFrames");
    private Handler frames;
    private CameraDevice camera;
    private CameraCaptureSession session;
    private ImageReader reader;
    private Surface surface;
    private Size size;
    private int sensorRotation;
    private int displayRotation = Surface.ROTATION_0;
    private int focusMode = CaptureRequest.CONTROL_AF_MODE_OFF;
    private volatile boolean closed;

    // Confined to the frame worker.
    private long nextFrame;
    private int attempts;
    private boolean found;

    QrCamera(TextureView preview, Listener listener) {
        this.preview = preview;
        this.listener = listener;
    }

    void start() {
        Context context = preview.getContext();
        CameraManager manager = context.getSystemService(CameraManager.class);
        SurfaceTexture texture = preview.getSurfaceTexture();
        if (context.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED ||
                manager == null || texture == null) {
            fail("无法访问相机，请检查系统权限。");
            return;
        }
        try {
            String selected = null;
            CameraCharacteristics active = null;
            for (String id : manager.getCameraIdList()) {
                CameraCharacteristics info = manager.getCameraCharacteristics(id);
                Size candidate = streamSize(info.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP));
                if (candidate == null) continue;
                boolean rear = Integer.valueOf(CameraCharacteristics.LENS_FACING_BACK)
                        .equals(info.get(CameraCharacteristics.LENS_FACING));
                if (selected == null || rear) {
                    selected = id;
                    active = info;
                    size = candidate;
                }
                if (rear) break;
            }
            if (active == null) {
                fail("没有找到可用的摄像头，请选择二维码图片。");
                return;
            }
            Integer angle = active.get(CameraCharacteristics.SENSOR_ORIENTATION);
            sensorRotation = angle == null ? 0 : angle;
            int[] modes = active.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES);
            if (modes != null) {
                for (int mode : modes) {
                    if (mode == CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE) {
                        focusMode = mode;
                        break;
                    }
                    if (mode == CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO ||
                            (mode == CaptureRequest.CONTROL_AF_MODE_AUTO &&
                                    focusMode == CaptureRequest.CONTROL_AF_MODE_OFF)) focusMode = mode;
                }
            }
            texture.setDefaultBufferSize(size.getWidth(), size.getHeight());
            surface = new Surface(texture);
            transform();
            reader = ImageReader.newInstance(size.getWidth(), size.getHeight(), ImageFormat.YUV_420_888, 2);
            worker.start();
            frames = new Handler(worker.getLooper());
            reader.setOnImageAvailableListener(this::frame, frames);
            main.postDelayed(timeout, 8500);
            manager.openCamera(selected, state, main);
        } catch (CameraAccessException | RuntimeException ex) {
            fail("无法打开相机，请检查相机权限或关闭占用相机的应用。");
        }
    }

    // Select a matching preview and YUV stream to keep the viewfinder and crop aligned.
    private static Size streamSize(StreamConfigurationMap map) {
        if (map == null) return null;
        Size[] available = map.getOutputSizes(ImageFormat.YUV_420_888);
        Size[] textures = map.getOutputSizes(SurfaceTexture.class);
        if (available == null || textures == null) return null;
        Size best = null;
        int bestScore = Integer.MAX_VALUE;
        for (Size candidate : available) {
            int w = candidate.getWidth(), h = candidate.getHeight();
            int wide = Math.max(w, h), shortSide = Math.min(w, h);
            if (wide > 1920 || shortSide > 1080 || shortSide < 240 ||
                    !Arrays.asList(textures).contains(candidate)) continue;
            int score = Math.abs(wide - 1280) + 2 * Math.abs(shortSide - 960);
            if (score < bestScore) {
                best = candidate;
                bestScore = score;
            }
        }
        return best;
    }

    // TextureView already accounts for sensor orientation. Correct the original
    // aspect ratio, then undo display rotation, including a 180° turn.
    void transform() {
        if (closed || size == null || preview.getDisplay() == null) return;
        int width = preview.getWidth(), height = preview.getHeight();
        if (width == 0 || height == 0) return;
        displayRotation = preview.getDisplay().getRotation();
        float x = size.getWidth(), y = size.getHeight();
        if (sensorRotation % 180 != 0) {
            x = size.getHeight();
            y = size.getWidth();
        }
        float scale = Math.max(width, height) / Math.min(x, y);
        Matrix matrix = new Matrix();
        matrix.setScale(x * scale / width, y * scale / height, width / 2f, height / 2f);
        matrix.postRotate(-90f * displayRotation, width / 2f, height / 2f);
        preview.setTransform(matrix);
    }

    void checkRotation() {
        if (preview.getDisplay() != null && displayRotation != preview.getDisplay().getRotation()) {
            transform();
        }
    }

    private final CameraDevice.StateCallback state = new CameraDevice.StateCallback() {
        @Override @SuppressWarnings("deprecation") // Handler-based API for Android 8.
        public void onOpened(CameraDevice device) {
            if (closed) {
                device.close();
                return;
            }
            camera = device;
            try {
                device.createCaptureSession(Arrays.asList(surface, reader.getSurface()), configured, main);
            } catch (CameraAccessException | RuntimeException ex) {
                fail("无法启动相机预览，请重试。");
            }
        }

        @Override public void onDisconnected(CameraDevice device) {
            device.close();
            fail("摄像头已断开，请重新连接或选择图片。");
        }

        @Override public void onError(CameraDevice device, int error) {
            device.close();
            if (error == ERROR_CAMERA_IN_USE || error == ERROR_MAX_CAMERAS_IN_USE) {
                fail("相机正在使用中，请关闭其他拍摄应用后重试。");
            } else if (error == ERROR_CAMERA_DISABLED) {
                fail("系统限制了相机访问，请检查设备设置。");
            } else {
                fail("相机暂时不可用，请重试或选择二维码图片。");
            }
        }
    };

    private final CameraCaptureSession.StateCallback configured = new CameraCaptureSession.StateCallback() {
        @Override public void onConfigured(CameraCaptureSession current) {
            if (closed) {
                current.close();
                return;
            }
            session = current;
            try {
                CaptureRequest.Builder builder = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                builder.addTarget(surface);
                builder.addTarget(reader.getSurface());
                if (focusMode != CaptureRequest.CONTROL_AF_MODE_OFF) {
                    builder.set(CaptureRequest.CONTROL_AF_MODE, focusMode);
                }
                current.setRepeatingRequest(builder.build(), null, main);
                if (focusMode == CaptureRequest.CONTROL_AF_MODE_AUTO) {
                    builder.set(CaptureRequest.CONTROL_AF_TRIGGER, CaptureRequest.CONTROL_AF_TRIGGER_START);
                    current.capture(builder.build(), null, main);
                }
            } catch (CameraAccessException | RuntimeException ex) {
                fail("相机预览中断，请重试或选择图片。");
            }
        }

        @Override public void onConfigureFailed(CameraCaptureSession current) {
            current.close();
            fail("设备无法开启扫码预览，请使用二维码图片。");
        }
    };

    private void frame(ImageReader source) {
        if (closed || found) return;
        try (Image image = source.acquireLatestImage()) {
            long now = SystemClock.uptimeMillis();
            if (image == null || now < nextFrame) return;
            nextFrame = now + 180;
            if (attempts++ == 0) {
                main.post(() -> {
                    main.removeCallbacks(timeout);
                    if (!closed) listener.previewReady(this);
                });
            }
            Image.Plane luma = image.getPlanes()[0];
            String value = decoder.liveFrame(luma.getBuffer(), image.getWidth(), image.getHeight(),
                    luma.getRowStride(), attempts % 4 == 0);
            if (value == null || closed) return;
            found = true;
            main.post(() -> {
                if (!closed) listener.scanned(this, value);
            });
        } catch (RuntimeException ex) {
            if (!closed) main.post(() -> fail("读取相机画面失败，请重试或选择图片。"));
        }
    }

    private void fail(String text) {
        if (closed) return;
        close();
        listener.unavailable(this, text);
    }

    void close() {
        if (closed) return;
        closed = true;
        main.removeCallbacks(timeout);
        if (session != null) session.close();
        if (camera != null) camera.close();
        if (surface != null) surface.release();
        if (reader != null) {
            // Release only after any in-flight Y plane read has returned.
            if (frames == null) reader.close();
            else frames.post(reader::close);
        }
        if (frames != null) worker.quitSafely();
    }
}
