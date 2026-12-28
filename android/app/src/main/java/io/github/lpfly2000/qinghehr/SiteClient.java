package io.github.lpfly2000.qinghehr;

import org.json.JSONException;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import javax.net.ssl.SSLException;

/** Small native requests only. Login and business actions stay in the mobile app. */
final class SiteClient {
    static final String AGENT = "QingheHR-Android/" + BuildConfig.VERSION_NAME;
    private SiteClient() {}

    static final class Problem extends IOException {
        Problem(String message) { super(message); }
    }

    private static HttpURLConnection open(Endpoint site, String path) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(site.origin + path).openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(12000);
        c.setInstanceFollowRedirects(false);
        c.setUseCaches(false);
        c.setRequestProperty("Accept-Encoding", "identity");
        c.setRequestProperty("User-Agent", AGENT);
        return c;
    }

    static void verify(Endpoint site) throws IOException {
        // Pairing is deliberately left to the mobile app. No fragment or
        // credentials are sent during preflight, and no redirect is followed.
        JSONObject meta = readJson(site, "/mobile/manifest.webmanifest");
        if (!"/mobile/".equals(meta.optString("start_url")) || !"青禾人事".equals(meta.optString("short_name")))
            throw new Problem("该地址没有可用的青禾手机端，请向管理员核对网址和版本。");
        if (!site.trial) {
            JSONObject info = readJson(site, "/api/info");
            if (!Boolean.FALSE.equals(info.opt("demo")) || info.optBoolean("trial") || info.optBoolean("drill"))
                throw new Problem("只允许连接企业站点。临时演示请安装「青禾体验」。");
            if (!Boolean.TRUE.equals(info.opt("androidReady")))
                throw new Problem("该站点尚未启用安卓服务。请让管理员核对正式网址、服务版本和 QH_SITE_ORIGIN 配置。");
        }
    }

    private static JSONObject readJson(Endpoint site, String path) throws IOException {
        HttpURLConnection c = open(site, path);
        try {
            if ("/api/info".equals(path)) c.setRequestProperty("Origin", site.origin);
            if (c.getResponseCode() != 200)
                throw new Problem(site.trial ? "暂时无法连接。请重新生成体验码，并确认手机和电脑在同一网络。"
                    : "无法验证企业站点，请核对域名和 HTTPS 转发设置。");
            return new JSONObject(new String(read(c,32768),StandardCharsets.UTF_8));
        } catch (JSONException ignored) {
            throw new Problem("未找到青禾移动服务，请向管理员核实地址。");
        } finally {
            c.disconnect();
        }
    }

    static byte[] collect(Endpoint site, String cookie, MaterialTicket ticket) throws IOException {
        if (cookie == null || cookie.isEmpty()) throw new Problem("登录已过期，请重新登录后下载。");
        HttpURLConnection c = open(site, "/api/mobile/material-file");
        try {
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Origin", site.origin);
            c.setRequestProperty("Cookie", cookie);
            c.setRequestProperty("Content-Type", "application/json");
            byte[] body = ("{\"ticket\":\"" + ticket.token + "\"}").getBytes(StandardCharsets.UTF_8);
            // Streaming mode prevents transparent authentication/redirect retries.
            c.setFixedLengthStreamingMode(body.length);
            try (OutputStream output = c.getOutputStream()) { output.write(body); }
            int status = c.getResponseCode();
            if (status == 401 || status == 403) throw new Problem("登录或权限已变化，请重新登录并核对材料。");
            if (status == 409 || status == 410) throw new Problem("下载已过期或材料已更新，请刷新材料后重新下载。");
            if (status != 200 || c.getContentType() == null
                || !c.getContentType().toLowerCase(Locale.ROOT).startsWith("application/octet-stream"))
                throw new Problem("未取得有效材料，请返回详情重新下载。");
            byte[] file = read(c, MaterialTicket.MAX_FILE);
            if (!ticket.matches(file)) throw new Problem("材料格式不符，未写入文件。");
            return file;
        } finally {
            c.disconnect();
        }
    }

    private static byte[] read(HttpURLConnection c, int limit) throws IOException {
        long expected = c.getContentLengthLong();
        if (expected > limit) throw new Problem("服务器返回的内容过大。");
        try (InputStream input = c.getInputStream(); ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192];
            int count;
            while ((count = input.read(chunk)) != -1) {
                if (buffer.size()+count > limit) throw new Problem("服务器返回的内容过大。");
                buffer.write(chunk,0,count);
            }
            if (expected >= 0 && expected != buffer.size()) throw new Problem("传输中断，请重新尝试。");
            return buffer.toByteArray();
        }
    }

    static String message(Exception e) {
        if (e instanceof Problem) return e.getMessage();
        if (e instanceof SSLException) return "站点证书未通过验证，请联系管理员检查 HTTPS 配置。";
        if (e instanceof UnknownHostException) return "找不到这个站点，请检查企业网址和网络。";
        if (e instanceof SocketTimeoutException) return "等待服务器超时，请检查网络后重试。";
        return BuildConfig.TRIAL
                ? "连接失败。请检查手机和电脑是否连接同一 Wi-Fi，以及临时演示是否仍开启。"
                : "无法连接企业服务，请检查网络或联系管理员。";
    }
}
