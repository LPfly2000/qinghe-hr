package io.github.lpfly2000.qinghehr;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.regex.Pattern;

/** Only an opaque, short-lived server ticket and a generated filename are accepted. */
final class MaterialTicket {
    private static final Pattern PATH = Pattern.compile("/[a-zA-Z0-9_-]{43}");
    private static final Pattern NAME = Pattern.compile(
        "name=qh-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}-v[1-9][0-9]{0,14}\\.(?:pdf|jpg|png)");
    static final int MAX_FILE = 1024 * 1024;
    final String token;
    final String name;
    final String mime;

    static MaterialTicket read(String url) {
        if (url == null || url.length() > 250) return null;
        try {
            URI uri = new URI(url);
            if (!"qinghe-save".equals(uri.getScheme()) || !"material".equals(uri.getRawAuthority())
                || uri.getRawFragment() != null || uri.getRawQuery() == null ||
                !PATH.matcher(uri.getRawPath()).matches() || !NAME.matcher(uri.getRawQuery()).matches()) return null;
            return new MaterialTicket(uri.getRawPath().substring(1), uri.getRawQuery().substring(5));
        } catch (URISyntaxException ignored) {
            return null;
        }
    }

    private MaterialTicket(String token, String name) {
        this.token = token;
        this.name = name;
        mime = name.endsWith(".pdf") ? "application/pdf" : name.endsWith(".png") ? "image/png" : "image/jpeg";
    }

    boolean matches(byte[] data) {
        if (data == null || data.length < 8 || data.length > MAX_FILE) return false;
        if (mime.equals("application/pdf")) return data[0] == '%' && data[1] == 'P' && data[2] == 'D'
            && data[3] == 'F' && data[4] == '-';
        if (mime.equals("image/jpeg")) return (data[0] & 255) == 255 && (data[1] & 255) == 216
            && (data[2] & 255) == 255;
        return (data[0] & 255) == 137 && data[1] == 'P' && data[2] == 'N' && data[3] == 'G'
            && data[4] == 13 && data[5] == 10 && data[6] == 26 && data[7] == 10;
    }
}
