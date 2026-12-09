package com.yunshu.ssh;

import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.AlgorithmParameters;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.util.Arrays;
import java.util.concurrent.ConcurrentHashMap;

import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** 同步接口应用层加密：ECDH P-256 + HKDF-SHA256 + AES-256-GCM。 */
final class TransportCrypto {
    private static final String CURVE = "secp256r1";
    private static final byte[] SALT = "yunshu-transport-v1".getBytes(StandardCharsets.UTF_8);
    private static final byte[] INFO = "aes-256-gcm".getBytes(StandardCharsets.UTF_8);
    private static final ConcurrentHashMap<String, ECPoint> KEY_CACHE = new ConcurrentHashMap<>();

    private TransportCrypto() {}

    static JSONObject request(String base, String path, String method, Object body, String token) throws Exception {
        String clean = String.valueOf(base == null ? "" : base).replaceAll("/+$", "");
        try {
            JSONObject r = requestOnce(clean, path, method, body, token);
            String err = r.optJSONObject("data") == null ? "" : r.optJSONObject("data").optString("error", "");
            if (r.optInt("status", 0) == 400 && err.contains("加密请求校验失败")) {
                KEY_CACHE.remove(clean);
                return requestOnce(clean, path, method, body, token);
            }
            return r;
        } catch (Exception e) {
            if (e.getMessage() != null && e.getMessage().contains("加密响应校验失败")) {
                KEY_CACHE.remove(clean);
                return requestOnce(clean, path, method, body, token);
            }
            throw e;
        }
    }

    private static JSONObject requestOnce(String base, String path, String method, Object body, String token) throws Exception {
        ECPoint serverPoint = serverKey(base);
        ECParameterSpec params = ecParams();
        KeyPairGenerator gen = KeyPairGenerator.getInstance("EC");
        gen.initialize(params, new SecureRandom());
        KeyPair pair = gen.generateKeyPair();
        ECPoint clientPoint = ((java.security.interfaces.ECPublicKey) pair.getPublic()).getW();
        PublicKey serverPub = KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(serverPoint, params));
        KeyAgreement ka = KeyAgreement.getInstance("ECDH");
        ka.init(pair.getPrivate());
        ka.doPhase(serverPub, true);
        byte[] secret = ka.generateSecret();
        byte[] aesKey = hkdf(secret);

        String aad = method + " " + path;
        String plain = body == null ? "{}" : body.toString();
        byte[] nonce = new byte[12];
        new SecureRandom().nextBytes(nonce);
        byte[] encrypted = aes(true, aesKey, nonce, aad, plain.getBytes(StandardCharsets.UTF_8));
        String pointText = b64u(fixed32(clientPoint.getAffineX())) + "." + b64u(fixed32(clientPoint.getAffineY()));

        JSONObject env = new JSONObject();
        env.put("v", 1);
        env.put("p", pointText);
        env.put("n", b64u(nonce));
        env.put("d", b64u(encrypted));

        if (token != null && !token.isEmpty()) {
            byte[] authNonce = new byte[12];
            new SecureRandom().nextBytes(authNonce);
            byte[] authData = aes(true, aesKey, authNonce, aad + " auth", token.getBytes(StandardCharsets.UTF_8));
            JSONObject authEnv = new JSONObject();
            authEnv.put("v", 1);
            authEnv.put("n", b64u(authNonce));
            authEnv.put("d", b64u(authData));
            env.put("t", authEnv);
        }

        URL url = new URL(base + path);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod(method == null || method.isEmpty() ? "GET" : method);
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(20000);
        conn.setRequestProperty("Content-Type", "application/json");
        conn.setRequestProperty("X-Yunshu-Crypto", "v1");
        String httpMethod = method == null || method.isEmpty() ? "GET" : method;
        if ("GET".equals(httpMethod) || "HEAD".equals(httpMethod)) {
            conn.setRequestProperty("X-Yunshu-Payload", b64u(env.toString().getBytes(StandardCharsets.UTF_8)));
        } else {
            conn.setDoOutput(true);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(env.toString().getBytes(StandardCharsets.UTF_8));
                os.flush();
            }
        }

        int status = conn.getResponseCode();
        InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        byte[] bytes = is == null ? new byte[0] : readAll(is);
        String text = new String(bytes, StandardCharsets.UTF_8);

        JSONObject out = new JSONObject();
        out.put("status", status);
        if (text.isEmpty()) {
            out.put("data", JSONObject.NULL);
            return out;
        }
        JSONObject parsed = new JSONObject(text);
        if (parsed.optInt("v", 0) == 1 && parsed.has("n") && parsed.has("d")) {
            byte[] raw = aes(false, aesKey, unb64u(parsed.getString("n")), aad, unb64u(parsed.getString("d")));
            String decoded = new String(raw, StandardCharsets.UTF_8);
            out.put("data", decoded.trim().startsWith("[") ? new JSONArray(decoded) : new JSONObject(decoded));
        } else {
            out.put("data", parsed);
        }
        return out;
    }

    private static ECPoint serverKey(String base) throws Exception {
        ECPoint cached = KEY_CACHE.get(base);
        if (cached != null) return cached;
        URL url = new URL(base + "/api/crypto/public-key");
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(15000);
        int status = conn.getResponseCode();
        InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        String text = new String(readAll(is), StandardCharsets.UTF_8);
        JSONObject data = new JSONObject(text);
        if (status != 200 || data.optInt("v", 0) != 1) throw new Exception("同步服务加密公钥读取失败");
        ECPoint point = new ECPoint(new java.math.BigInteger(1, unb64u(data.getString("x"))),
                new java.math.BigInteger(1, unb64u(data.getString("y"))));
        KEY_CACHE.put(base, point);
        return point;
    }

    private static ECParameterSpec ecParams() throws Exception {
        AlgorithmParameters ap = AlgorithmParameters.getInstance("EC");
        ap.init(new ECGenParameterSpec(CURVE));
        return ap.getParameterSpec(ECParameterSpec.class);
    }

    private static byte[] hkdf(byte[] ikm) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(SALT, "HmacSHA256"));
        byte[] prk = mac.doFinal(ikm);
        mac.init(new SecretKeySpec(prk, "HmacSHA256"));
        byte[] input = new byte[INFO.length + 1];
        System.arraycopy(INFO, 0, input, 0, INFO.length);
        input[INFO.length] = 1;
        return Arrays.copyOf(mac.doFinal(input), 32);
    }

    private static byte[] aes(boolean encrypt, byte[] key, byte[] nonce, String aad, byte[] input) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        GCMParameterSpec spec = new GCMParameterSpec(128, nonce);
        if (encrypt) c.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), spec);
        else c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), spec);
        c.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
        return c.doFinal(input);
    }

    private static byte[] fixed32(java.math.BigInteger n) {
        byte[] raw = n.toByteArray();
        if (raw.length == 32) return raw;
        byte[] out = new byte[32];
        if (raw.length > 32) System.arraycopy(raw, raw.length - 32, out, 0, 32);
        else System.arraycopy(raw, 0, out, 32 - raw.length, raw.length);
        return out;
    }

    private static byte[] readAll(InputStream is) throws Exception {
        if (is == null) return new byte[0];
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
        is.close();
        return bos.toByteArray();
    }

    private static String b64u(byte[] raw) {
        return Base64.encodeToString(raw, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
    }

    private static byte[] unb64u(String raw) {
        return Base64.decode(raw, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
    }
}
