package io.github.lpfly2000.qinghehr;

import android.content.ContentResolver;
import android.content.res.AssetFileDescriptor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.CancellationSignal;

import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;

/** Decode only the document selected by the user. Never copy it into app storage. */
final class QrPhoto {
    static final class TooLarge extends IOException {
        private static final long serialVersionUID = 1L;
    }

    private QrPhoto() {}

    static String read(ContentResolver resolver, Uri uri, CancellationSignal signal) throws IOException {
        if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) throw new IOException();
        // Read the content once. A provider can return an unknown length or a different
        // document on a second open; bounds and pixels must refer to identical bytes.
        byte[] bytes = new byte[64 * 1024];
        int count = 0;
        try (AssetFileDescriptor file = resolver.openAssetFileDescriptor(uri, "r", signal)) {
            if (file == null) throw new IOException();
            if (file.getLength() > QrDecoder.MAX_FILE_BYTES) throw new TooLarge();
            try (InputStream input = file.createInputStream()) {
                while (true) {
                    signal.throwIfCanceled();
                    if (count == bytes.length) {
                        if (bytes.length == QrDecoder.MAX_FILE_BYTES) {
                            if (input.read() != -1) throw new TooLarge();
                            break;
                        }
                        bytes = Arrays.copyOf(bytes, bytes.length * 2);
                    }
                    int n = input.read(bytes, count, bytes.length - count);
                    if (n < 0) break;
                    if (n == 0) throw new IOException();
                    count += n;
                }
            }
        }
        signal.throwIfCanceled();
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        options.inScaled = false;
        BitmapFactory.decodeByteArray(bytes, 0, count, options);
        if (options.outWidth <= 0 || options.outHeight <= 0) throw new IOException();
        options.inSampleSize = QrDecoder.sampleSize(options.outWidth, options.outHeight);
        if (options.inSampleSize == 0) throw new TooLarge();
        options.inJustDecodeBounds = false;
        options.inPreferredConfig = Bitmap.Config.ARGB_8888;
        signal.throwIfCanceled();
        Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, count, options);
        if (bitmap == null) throw new IOException();
        int width = bitmap.getWidth(), height = bitmap.getHeight();
        byte[] gray;
        try {
            if (!QrDecoder.allowedBitmap(width, height)) throw new TooLarge();
            gray = new byte[width * height];
            int[] row = new int[width];
            for (int y = 0; y < height; y++) {
                if ((y & 63) == 0) signal.throwIfCanceled();
                bitmap.getPixels(row, 0, width, 0, y, width, 1);
                QrDecoder.toLuma(row, gray, y * width);
            }
        } finally {
            bitmap.recycle();
        }
        signal.throwIfCanceled();
        return new QrDecoder().decode(gray, width, height, true);
    }
}
