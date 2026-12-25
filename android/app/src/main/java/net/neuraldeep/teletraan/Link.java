package net.neuraldeep.teletraan;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * The line to one computer. It trusts one certificate and no other: the one whose fingerprint was in the code on that
 * computer's screen. No company and no name can stand in for it. It uses nothing of Android, so a test can run it.
 */
final class Link {
    static final class Answer {
        final int status;
        final String body;

        Answer(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    private final SSLContext context;
    private final int port;

    Link(int port, String fingerprint) throws GeneralSecurityException {
        this.port = port;
        context = SSLContext.getInstance("TLSv1.3");
        context.init(null, new TrustManager[] {new X509TrustManager() {
            @Override
            public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
                try {
                    StringBuilder print = new StringBuilder();
                    for (byte b : MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded())) print.append(String.format("%02x", b & 255));
                    if (!print.toString().equals(fingerprint)) throw new CertificateException("This is not the computer that you paired.");
                } catch (java.security.NoSuchAlgorithmException e) {
                    throw new CertificateException(e);
                }
            }

            @Override
            public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {
                throw new CertificateException("Not a server");
            }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return new X509Certificate[0];
            }
        }}, null);
    }

    /** Sends one call. The token is left out while pairing. */
    Answer post(String host, String name, String body, String token) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) new URL("https", host, port, "/" + name).openConnection(java.net.Proxy.NO_PROXY);
        connection.setSSLSocketFactory(context.getSocketFactory());
        // The certificate above says who it is. The address of a computer in a home network changes.
        connection.setHostnameVerifier((hostname, session) -> true);
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(3000);
        connection.setReadTimeout(20000);
        connection.setRequestMethod("POST");
        connection.setDoOutput(true);
        if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token);
        try {
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body.getBytes(StandardCharsets.UTF_8));
            }
            int status = connection.getResponseCode();
            try (InputStream in = status < 400 ? connection.getInputStream() : connection.getErrorStream()) {
                ByteArrayOutputStream all = new ByteArrayOutputStream();
                byte[] part = new byte[8192];
                for (int n; in != null && (n = in.read(part)) > 0; ) {
                    all.write(part, 0, n);
                    if (all.size() > 2_000_000) throw new IOException("The answer is too big.");
                }
                return new Answer(status, new String(all.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }
}
