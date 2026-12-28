package io.github.lpfly2000.qinghehr;

import com.google.zxing.Binarizer;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.GlobalHistogramBinarizer;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

import java.nio.ByteBuffer;
import java.util.EnumMap;
import java.util.Map;

/** One decoder per worker. No Android objects, input history or persistent storage. */
final class QrDecoder {
    static final int MAX_FILE_BYTES = 8 * 1024 * 1024;
    private static final long MAX_INPUT_PIXELS = 64_000_000;
    private static final int MAX_BITMAP_PIXELS = 2_100_000;
    private final QRCodeReader reader = new QRCodeReader();
    private final Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
    private byte[] crop;

    QrDecoder() {
        hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
    }

    // The preview is square, center-cropped. Keep the live decoder inside the drawn frame.
    static int frameSize(int width, int height) {
        return Math.min(width, height) * 7 / 8;
    }

    // YUV_420_888 guarantees a pixel stride of one on plane 0. Rows may have padding,
    // and the final row need not include that padding. Do not read chroma planes.
    String liveFrame(ByteBuffer y, int width, int height, int rowStride, boolean tryInverted) {
        if (width <= 0 || height <= 0 || width > 2048 || height > 2048 || rowStride < width ||
                (long) (height - 1) * rowStride + width > y.remaining()) return null;
        int size = frameSize(width, height);
        if (size < 32) return null;
        if (crop == null || crop.length != size * size) crop = new byte[size * size];
        ByteBuffer source = y.duplicate();
        int first = source.position() + ((height - size) / 2) * rowStride + (width - size) / 2;
        for (int r = 0; r < size; r++) {
            source.position(first + r * rowStride);
            source.get(crop, r * size, size);
        }
        return decode(crop, size, size, tryInverted);
    }

    // Reject pathological dimensions before allocating pixels. The power-of-two
    // sample is understood by BitmapFactory on every supported Android version.
    static int sampleSize(int width, int height) {
        if (width <= 0 || height <= 0 || width > 16_384 || height > 16_384 ||
                (long) width * height > MAX_INPUT_PIXELS) return 0;
        int sample = 1;
        while (!allowedBitmap((width + sample - 1) / sample, (height + sample - 1) / sample)) {
            sample *= 2;
        }
        return sample;
    }

    static boolean allowedBitmap(int width, int height) {
        return width > 0 && height > 0 && Math.max(width, height) <= 2048 &&
                (long) width * height <= MAX_BITMAP_PIXELS;
    }

    // Composite transparent backgrounds over white. Reading one row at a time
    // avoids keeping a second full ARGB copy of the decoded bitmap.
    static void toLuma(int[] pixels, byte[] output, int offset) {
        for (int color : pixels) {
            int alpha = color >>> 24;
            int gray = (((color >>> 16) & 255) + 2 * ((color >>> 8) & 255) + (color & 255)) / 4;
            output[offset++] = (byte) (255 - ((255 - gray) * alpha + 127) / 255);
        }
    }

    String decode(byte[] gray, int width, int height, boolean tryInverted) {
        if (!allowedBitmap(width, height) || width * height > gray.length ||
                Math.min(width, height) < 21) return null;
        LuminanceSource source = new PlanarYUVLuminanceSource(
                gray, width, height, 0, 0, width, height, false);
        String value = read(new HybridBinarizer(source));
        if (value != null || !tryInverted) return value;
        // High-frequency display noise can defeat local thresholds. Try global
        // contrast and reversed colors once per still image or every fourth frame.
        value = read(new GlobalHistogramBinarizer(source));
        if (value != null) return value;
        LuminanceSource inverted = source.invert();
        value = read(new HybridBinarizer(inverted));
        return value != null ? value : read(new GlobalHistogramBinarizer(inverted));
    }

    private String read(Binarizer strategy) {
        try {
            String value = reader.decode(new BinaryBitmap(strategy), hints).getText();
            return value == null || value.trim().isEmpty() ? null : value;
        } catch (ReaderException | IllegalArgumentException | IndexOutOfBoundsException ignored) {
            return null;
        } finally {
            reader.reset();
        }
    }
}
