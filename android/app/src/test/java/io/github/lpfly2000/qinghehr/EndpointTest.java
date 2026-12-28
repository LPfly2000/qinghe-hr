package io.github.lpfly2000.qinghehr;

import static org.junit.Assert.*;
import org.junit.Test;

public class EndpointTest {
    private static final String KEY = "AbCdEf12-x_y12345678901234567890";
    private static final String PATH = "/mobile/#pair=" + KEY;
    private static final String URL = "http://192.168.1.2:49123" + PATH;
    private static final String SAVE = "qinghe-save://material/0123456789_0123456789_0123456789_0123456789?name=qh-3a39ee32-6814-4a1b-a92b-5b8a057b1077-v2.pdf";

    @Test public void enterpriseNormalizesToOneSite() {
        Endpoint endpoint = Endpoint.parse(" Hr.Example.COM:443/mobile/ ", false);
        assertEquals("https://hr.example.com", endpoint.origin);
        assertEquals("https://hr.example.com/mobile/", endpoint.firstPage());
        assertEquals("https://hr.example.com:8443", Endpoint.parse("https://hr.example.com:8443/",false).origin);
        assertEquals("https://10.0.0.2",Endpoint.parse("https://10.0.0.2", false).origin);
        assertEquals("https://203.0.113.9:8443",Endpoint.parse("https://203.0.113.9:8443/mobile/",false).origin);
        assertEquals("https://hr-office",Endpoint.parse("https://hr-office/mobile/",false).origin);
    }

    @Test public void enterpriseRejectsWrongModeAndAmbiguousAddresses() {
        for (String invalid : new String[]{"", null, URL, "http://hr.test", "file:///mobile/",
             "https://a@hr.test", "https://hr.test@another.test/mobile/", "https://hr.test/mobile/#chat",
             "https://hr.test?x=A", "https://hr.test:65536", "https://localhost:443",
             "https://hr.test/mobile/%2f", "https://hr.test:0", "https://127.0.0.1/",
             "https://hr.test/other/", "https://hr.test#pair=a","https://hr.test\\@fake.net",
             "https://0.0.0.0","https://127.0.0.2","https://169.254.1.2","https://224.0.0.2",
             "https://0x7f000001","https://0177.0.0.1","https://2130706433","https://hr.localhost",
             "https://hr.test:","https://127.1","https://hr.test/%2E%2E/mobile/"}) {
            assertThrows(IllegalArgumentException.class, () -> Endpoint.parse(invalid,false));
        }
    }

    @Test public void trialOnlyUsesPrivateIPv4AndSingleUseInvitations() {
        for(String host : new String[]{"192.168.1.2","10.0.2.2","172.16.34.9","172.31.0.254"}){
            String full = "http://" + host + ":30567" + PATH;
            Endpoint e = Endpoint.parse(full, true);
            assertEquals(full, e.firstPage());
            assertFalse(e.toString().contains(KEY));
            assertFalse(e.withoutSecret().firstPage().contains(KEY));
            assertTrue(e.trial);
        }
        for(String host : new String[]{"127.0.0.1","172.15.0.1","172.32.0.0","10.10.10.256",
            "192.168.01.2","192.168.1.2.bad.net","169.254.1.2","10.0.0.1@evil.test","localhost","8.8.8.8"}){
            assertThrows(IllegalArgumentException.class,()->Endpoint.parse("http://"+host+":40500"+PATH,true));
        }
        for(String value:new String[]{URL+"-",URL+"&extra=x",URL.replace("http:","https:"),
                URL.replace(":49123",""),URL.replace("#pair","?pair"),URL.replace("/mobile/","/")}) {
            assertThrows(IllegalArgumentException.class,()->Endpoint.parse(value,true));
        }
    }

    @Test public void webViewDoesNotNavigateOffSite() {
        Endpoint e=Endpoint.parse("hr.example.com",false);
        assertTrue(e.permits(e.origin+"/mobile/#chat",true));
        assertTrue(e.permits(e.origin+"/mobile/",true));
        for(String path:new String[]{"/assets/work.js","/api/mobile/home","/api/live","/api/chat/thread?id=123","/mobile/icon-192.png"}){
            assertTrue(e.permits(e.origin+path,false));
            assertFalse(e.permits(e.origin+path,true));
        }
        for(String u:new String[]{null, "javascript:alert(1)","file:///data/android", "content://media/file",
            "https://hr.example.com.other.site/mobile/", "http://hr.example.com/mobile/",
            "https://hr.example.com@other.site/mobile/", "https://hr.example.com:444/mobile/",
            "https://hr.example.com/mobile/../admin", "https://hr.example.com/mobile/%2e%2e/admin",SAVE}){
            assertFalse(e.permits(u,true));
            assertFalse(e.permits(u,false));
        }
    }

    @Test public void downloadOnlyAcceptsGeneratedNames() {
        MaterialTicket m=MaterialTicket.read(SAVE);
        assertNotNull(m);
        assertEquals("application/pdf",m.mime);
        assertTrue(m.matches("%PDF-1.4 Content".getBytes()));
        assertFalse(m.matches("<html>Not a file</html>".getBytes()));
        assertFalse(m.matches(new byte[MaterialTicket.MAX_FILE+1]));
        for(String bad:new String[]{null,SAVE+"#test",SAVE.replace("name=qh","name=../qh"),
             SAVE.replace("material/","admin/"),SAVE.replace(".pdf",".exe"),SAVE+"&name=test",
             SAVE.replace("0123456789_",""),SAVE.replace("qh-","%2fqh-"),SAVE.replace("material/","user@material/")}){
            assertNull(MaterialTicket.read(bad));
        }
    }
}
