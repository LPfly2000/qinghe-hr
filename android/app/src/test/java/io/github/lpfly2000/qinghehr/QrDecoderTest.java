package io.github.lpfly2000.qinghehr;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.WriterException;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;

import org.junit.Test;

import java.nio.ByteBuffer;
import java.util.Map;
import java.util.Random;

import static org.junit.Assert.*;

/** Synthetic QR fixtures only. No device, network, file picker or company data needed. */
public final class QrDecoderTest {
    private static final String ENTERPRISE = "https://people.example.com/mobile/";
    private static final String TRIAL =
            "http://192.168.12.23:4781/mobile/#pair=012345678901234567890123456789_s";
    private final QrDecoder decoder = new QrDecoder();

    private static BitMatrix code(String value, int size) throws WriterException {
        return new QRCodeWriter().encode(value, BarcodeFormat.QR_CODE, size, size, Map.of(
                EncodeHintType.CHARACTER_SET, "UTF-8",
                EncodeHintType.ERROR_CORRECTION, ErrorCorrectionLevel.M));
    }

    @Test public void rearCameraReadsBothEditionsDespiteScreenNoiseAndRotation() throws Exception {
        camera(ENTERPRISE, 1280, 960, 0, false, false);
        camera(TRIAL, 1280, 960, 0, false, false);
    }

    @Test public void handlesPaddedRowsReversedColorsAndMirroredFrontCamera() throws Exception {
        camera(TRIAL, 720, 1280, 41, false, true);
        camera(ENTERPRISE, 640, 480, 26, true, false);
        camera(TRIAL, 320, 240, 0, false, false);
    }

    private void camera(String expected, int w, int h, int padding, boolean mirror, boolean invert)
            throws WriterException {
        int side = Math.min(w, h) * 2 / 3;
        BitMatrix qr = code(expected, side);
        int start = 36, stride = w + padding;
        // Camera planes can start at an offset and omit padding after the final row.
        ByteBuffer yPlane = ByteBuffer.allocateDirect(start + stride * h - padding);
        for (int turn = 0; turn < 4; turn++) {
            Random noise = new Random(123);
            yPlane.position(start);
            for (int row = 0; row < h; row++) {
                for (int col = 0; col < w; col++) {
                    int x = col - (w - side) / 2, y = row - (h - side) / 2;
                    boolean dark = x >= 0 && y >= 0 && x < side && y < side &&
                            qr.get(mirror ? side - 1 - x : x, y);
                    int luminance = ((dark ^ invert) ? 20 : 204) + noise.nextInt(27) + row * 20 / h;
                    yPlane.put((byte) luminance);
                }
                if (row + 1 < h) yPlane.position(yPlane.position() + padding);
            }
            yPlane.position(start);
            assertEquals("rotation " + turn * 90, expected, decoder.liveFrame(yPlane, w, h, stride, true));
            assertEquals(start, yPlane.position());
            qr.rotate90();
        }
    }

    @Test public void doesNotScanCodesOutsideTheVisibleSquare() throws Exception {
        int w = 1280, h = 480, side = 240;
        BitMatrix qr = code(ENTERPRISE, side);
        ByteBuffer frame = ByteBuffer.allocate(w * h);
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x++) {
                frame.put((byte) (x < side && y < side && qr.get(x, y) ? 0 : 255));
            }
        }
        frame.rewind();
        assertEquals(ENTERPRISE, decoder.decode(frame.array(), w, h, true));
        assertNull(decoder.liveFrame(frame, w, h, w, true));
    }

    @Test public void readsOffCenterCodesFromTransparentOrInvertedScreenshots() throws Exception {
        screenshot(ENTERPRISE, true, false);
        screenshot(TRIAL, false, true);
        screenshot("  https://hr.example.cn/青禾人事  ", true, false);
    }

    private void screenshot(String expected, boolean transparent, boolean invert) throws WriterException {
        int width = 864, height = 1760, side = 390;
        BitMatrix qr = code(expected, side);
        int[] pixels = new int[width];
        byte[] image = new byte[width * height];
        for (int row = 0; row < height; row++) {
            for (int col = 0; col < width; col++) {
                int x = col - 130, y = row - 890;
                boolean dark = x >= 0 && y >= 0 && x < side && y < side && qr.get(x, y);
                pixels[col] = (dark ^ invert) ? 0xff17142a : transparent ? 0 : 0xfffafafa;
            }
            QrDecoder.toLuma(pixels, image, row * width);
        }
        assertEquals(expected, decoder.decode(image, width, height, true));
    }

    @Test public void ignoresEmptyTruncatedAndInvalidPlanes() {
        assertNull(decoder.decode(new byte[640 * 480], 640, 480, true));
        assertNull(decoder.liveFrame(ByteBuffer.allocate(50), 640, 480, 640, true));
        assertNull(decoder.liveFrame(ByteBuffer.allocate(64 * 64), 64, 64, 42, true));
        assertNull(decoder.liveFrame(ByteBuffer.allocate(64 * 64), 64, 64, Integer.MAX_VALUE, true));
    }

    @Test public void samplesBeforeAllocatingPixelsAndRejectsPathologicalBounds() {
        for (int[] pair : new int[][]{{2049, 3000}, {3840, 2160}, {12000, 4200}, {2080, 1322},
                {1920, 1080}, {16384, 240}, {8000, 8000}, {1080, 2412}}) {
            int sample = QrDecoder.sampleSize(pair[0], pair[1]);
            assertTrue(sample > 0 && (sample & (sample - 1)) == 0);
            int w = (pair[0] + sample - 1) / sample, h = (pair[1] + sample - 1) / sample;
            assertTrue(QrDecoder.allowedBitmap(w, h));
            assertTrue(w <= 2048 && h <= 2048 && (long) w * h <= 2_100_000);
        }
        for (int[] pair : new int[][]{{Integer.MAX_VALUE, Integer.MAX_VALUE}, {-1, 22}, {42, 0},
                {16385, 320}, {12000, 8000}}) {
            assertEquals(0, QrDecoder.sampleSize(pair[0], pair[1]));
        }
    }
}
