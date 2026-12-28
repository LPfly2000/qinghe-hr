package io.github.lpfly2000.qinghehr;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;
import java.util.regex.Pattern;

/** A verified origin. Secrets from an invitation are never part of toString(). */
final class Endpoint {
    static final String MOBILE = "/mobile/";
    private static final Pattern INVITE = Pattern.compile("pair=[a-zA-Z0-9_-]{32}");
    private static final Pattern DNS = Pattern.compile(
        "(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?");
    final boolean trial;
    final String origin;
    final String host;
    private final String invitation;

    private Endpoint(boolean trial, String origin, String host, String invitation) {
        this.trial = trial;
        this.origin = origin;
        this.host = host;
        this.invitation = invitation;
    }

    static Endpoint parse(String value, boolean trial) {
        String text = value == null ? "" : value.trim();
        if (text.isEmpty() || text.length() > 1024) throw bad(trial);
        if (!trial && !text.contains("://")) text = "https://" + text;
        try {
            URI uri = new URI(text);
            if (uri.getRawUserInfo() != null || uri.getHost() == null || uri.getRawQuery() != null
                    || uri.getPort() > 65535 || uri.getPort() == 0) throw bad(trial);
            String host = uri.getHost().toLowerCase(Locale.ROOT);
            String authority = host + (uri.getPort() == -1 ? "" : ":" + uri.getPort());
            if (!authority.equalsIgnoreCase(uri.getRawAuthority())) throw bad(trial);
            String path = uri.getRawPath();
            if (trial) {
                if (!"http".equalsIgnoreCase(uri.getScheme()) || !privateV4(host) || uri.getPort() <= 0
                    || !MOBILE.equals(path) || uri.getRawFragment() == null
                    || !INVITE.matcher(uri.getRawFragment()).matches()) throw bad(true);
                return new Endpoint(true, "http://" + authority, authority, uri.getRawFragment());
            }
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getRawFragment() != null
                || !("".equals(path) || "/".equals(path) || "/mobile".equals(path) || MOBILE.equals(path))
                || !enterpriseHost(host)) throw bad(false);
            if (uri.getPort() == 443) authority = host;
            return new Endpoint(false, "https://" + authority, authority, "");
        } catch (URISyntaxException ignored) {
            throw bad(trial);
        }
    }

    private static IllegalArgumentException bad(boolean trial) {
        return new IllegalArgumentException(trial
            ? "请使用电脑工作台生成的同网体验码或完整配对地址。企业站点请使用「青禾人事」。"
            : "请填写完整的企业 HTTPS 域名，例如 https://hr.example.com。临时配对请使用「青禾体验」。");
    }

    private static boolean enterpriseHost(String host) {
        if (host.equals("localhost") || host.endsWith(".localhost")) return false;
        if (DNS.matcher(host).matches()) return true;
        // Allow internal DNS names and canonical IPv4 addresses from the workbench.
        // Alternative numeric spellings are not interpreted consistently by URL clients.
        if (host.matches("[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?")) return true;
        int[] ip = ipv4(host);
        return ip != null && ip[0] > 0 && ip[0] != 127 && ip[0] < 224
                && !(ip[0] == 169 && ip[1] == 254);
    }

    private static int[] ipv4(String host) {
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return null;
        int[] ip = new int[4];
        for (int i = 0; i < ip.length; i++) {
            if (!parts[i].matches("0|[1-9][0-9]{0,2}")) return null;
            ip[i] = Integer.parseInt(parts[i]);
            if (ip[i] > 255) return null;
        }
        return ip;
    }

    private static boolean privateV4(String host) {
        int[] ip = ipv4(host);
        if (ip == null) return false;
        return ip[0] == 10 || (ip[0] == 192 && ip[1] == 168)
            || (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31);
    }

    String firstPage() {
        return origin + MOBILE + (invitation.isEmpty() ? "" : "#" + invitation);
    }

    Endpoint withoutSecret() {
        return new Endpoint(trial, origin, host, "");
    }

    /** Main frames stay inside the product. Subrequests have the same, exact origin. */
    boolean permits(String address, boolean mainFrame) {
        if (address == null || address.length() > 16384) return false;
        try {
            URI uri = new URI(address);
            if (uri.getRawUserInfo() != null || uri.getHost() == null ||
                !origin.equalsIgnoreCase(uri.getScheme() + "://" + uri.getRawAuthority())) return false;
            String path = uri.getRawPath();
            if (path.contains("%") || !uri.normalize().getRawPath().equals(path)) return false;
            if (mainFrame) return MOBILE.equals(path) || "/mobile".equals(path)
                || "/mobile/offline.html".equals(path);
            return path.startsWith(MOBILE) || path.startsWith("/api/") ||
                path.startsWith("/assets/") || "/icon.svg".equals(path);
        } catch (URISyntaxException ignored) {
            return false;
        }
    }

    @Override public String toString() {
        return origin;
    }
}
