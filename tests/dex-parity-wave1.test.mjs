import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { rootCertificates } from 'node:tls'
import { strToU8, zipSync } from 'fflate'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { openDex } from '../runtime/android/dex.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { listAssets, readAsset } from '../runtime/android/package.mjs'
import { pack, unpack } from '../runtime/http-protocol.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

function compilePackages(files, minApi = 31) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || resolve('.work/android-sdk')
  const java = process.env.JAVA_HOME || (existsSync('.work/jdk/bin/javac') ? resolve('.work/jdk') : '')
  const tools = join(sdk, 'build-tools/35.0.0')
  const jar = join(sdk, 'platforms/android-35/android.jar')
  const env = { ...process.env, ANDROID_HOME: sdk }
  if (java) { env.JAVA_HOME = java; env.PATH = join(java, 'bin') + ':' + env.PATH }
  const dir = mkdtempSync(join(tmpdir(), 'web-sim-dex-pkg-'))
  try {
    const paths = []
    for (const [rel, src] of Object.entries(files)) {
      const full = join(dir, rel)
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, src)
      paths.push(full)
    }
    execFileSync('javac', ['-encoding', 'UTF-8', '-Xlint:-options', '-g:none', '-source', '8', '-target', '8',
      '-bootclasspath', join(tools, 'core-lambda-stubs.jar') + ':' + jar, '-d', dir, ...paths], { env })
    const classes = readdirSync(dir, { recursive: true }).filter(p => p.endsWith('.class')).map(p => join(dir, p))
    execFileSync(join(tools, 'd8'), ['--release', '--min-api', String(minApi), '--lib', jar, '--output', dir, ...classes], { env })
    return new Uint8Array(readFileSync(join(dir, 'classes.dex')))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

// ---------------------------------------------------------------------------
// 1. AssetManager.open() & AssetManager.list()
// ---------------------------------------------------------------------------
const assetProbeSource = `
import android.app.Activity;
import android.content.res.AssetManager;
import android.os.Bundle;
import android.widget.TextView;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FileNotFoundException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

class AssetProbe extends Activity {
    static String join(String[] items) {
        StringBuilder b = new StringBuilder("[");
        for (int i = 0; i < items.length; i++) {
            if (i > 0) b.append(", ");
            b.append(items[i]);
        }
        return b.append(']').toString();
    }
    static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
        in.close();
        return out.toByteArray();
    }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        StringBuilder sb = new StringBuilder();
        try {
            AssetManager am = getAssets();
            InputStream cfgIn = am.open("config.json");
            boolean isBais = cfgIn instanceof ByteArrayInputStream;
            String cfg = new String(readAll(cfgIn), StandardCharsets.UTF_8);

            InputStream binIn = am.open("nested/sub/data.bin", AssetManager.ACCESS_BUFFER);
            byte[] bin = readAll(binIn);
            boolean binOk = bin.length == 4 && bin[0] == 10 && bin[1] == 20 && bin[2] == 30 && bin[3] == 40;

            InputStream bigIn = am.open("big.bin");
            int bigTotal = 0;
            byte[] chunk = new byte[8192];
            int r;
            byte first = -1, last = -1;
            while ((r = bigIn.read(chunk)) != -1) {
                if (bigTotal == 0 && r > 0) first = chunk[0];
                last = chunk[r - 1];
                bigTotal += r;
            }
            bigIn.close();
            boolean bigOk = bigTotal == 300000 && first == 42 && last == 99;

            boolean missingThrew = false;
            try { am.open("absent.txt"); }
            catch (FileNotFoundException e) { missingThrew = true; }

            boolean traversalThrew = false;
            try { am.open("../META-INF/MANIFEST.MF"); }
            catch (FileNotFoundException e) { traversalThrew = true; }

            String rootList = join(am.list(""));
            String nestedList = join(am.list("nested"));
            String subList = join(am.list("nested/sub"));
            String emptyList = join(am.list("does-not-exist"));

            sb.append(isBais).append('|').append(cfg).append('|')
              .append(binOk).append('|').append(bigOk).append('|')
              .append(missingThrew).append('|').append(traversalThrew).append('|')
              .append(rootList).append('|').append(nestedList).append('|')
              .append(subList).append('|').append(emptyList);
        } catch (Exception e) {
            sb.append("ERR:").append(e.getClass().getSimpleName()).append(':').append(e.getMessage());
        }
        TextView tv = new TextView(this);
        tv.setText(sb.toString());
        setContentView(tv);
    }
}
`

let assetDex
test('AssetManager.open() and list() expose real APK assets with bounds and traversal guards', sdkTest, t => {
  const big = new Uint8Array(300000)
  big[0] = 42
  big[big.length - 1] = 99
  const archive = zipSync({
    'META-INF/MANIFEST.MF': strToU8('Manifest-Version: 1.0\n'),
    'assets/config.json': strToU8('{"mode":"demo"}'),
    'assets/nested/zeta.txt': strToU8('z'),
    'assets/nested/alpha.txt': strToU8('a'),
    'assets/nested/sub/data.bin': Uint8Array.of(10, 20, 30, 40),
    'assets/big.bin': big,
  })
  assert.deepEqual(listAssets(archive, ''), ['big.bin', 'config.json', 'nested'])
  assert.deepEqual(listAssets(archive, 'nested'), ['alpha.txt', 'sub', 'zeta.txt'])
  assert.equal(readAsset(archive, '../META-INF/MANIFEST.MF'), undefined)
  assert.equal(readAsset(archive, '/config.json'), undefined)

  const labels = []
  const guest = openDex(assetDex ??= compileJava(assetProbeSource, 31), {
    android: { activity: 'AssetProbe', target: 35 }, bundle: 'example.assets', title: 'Assets',
  }, {
    measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {},
  }, undefined, undefined, undefined, {
    assetFile: path => readAsset(archive, path),
    assetList: path => listAssets(archive, path),
  })
  t.after(() => guest.close())
  guest.configure(phone, false)
  guest.render()
  assert.deepEqual(labels, [
    'true|{"mode":"demo"}|true|true|true|true|[big.bin, config.json, nested]|[alpha.txt, sub, zeta.txt]|[data.bin]|[]',
  ])

  const cosmosPath = '.work/pages-studio/desktop-qa/Cosmos.apk'
  if (existsSync(cosmosPath)) {
    const cosmos = new Uint8Array(readFileSync(cosmosPath))
    const logos = listAssets(cosmos, 'logos')
    assert.ok(logos.includes('github.svg') && logos.includes('slack.svg'))
    const catalog = readAsset(cosmos, 'mcp-catalog.json')
    assert.ok(catalog && catalog.byteLength > 1000)
    const mermaid = readAsset(cosmos, 'mermaid/mermaid.min.js')
    assert.ok(mermaid && mermaid.byteLength > 1_000_000)
  }
})

// ---------------------------------------------------------------------------
// 2. OkHttp Full HTTP Methods, Redirects & Policy Relaxation
// ---------------------------------------------------------------------------
const okHttpHarnessSource = `
package kotlin.collections;
import java.util.*;
public class EmptySet extends AbstractSet<Object> {
    public static final EmptySet INSTANCE = new EmptySet();
    public Iterator<Object> iterator() { return Collections.emptyIterator(); }
    public int size() { return 0; }
}
`
const okHttpEmptyListSource = `
package kotlin.collections;
import java.util.*;
public class EmptyList extends AbstractList<Object> {
    public static final EmptyList INSTANCE = new EmptyList();
    public Object get(int i) { throw new IndexOutOfBoundsException(); }
    public int size() { return 0; }
}
`
const okioSource = `
package okio;
import java.io.*;
public interface Source extends Closeable { void close() throws IOException; }
`
const okioBufferedSource = `
package okio;
import java.io.*;
public interface BufferedSource extends Source {
    InputStream inputStream();
}
`
const okioBufferedSink = `
package okio;
import java.io.*;
public interface BufferedSink extends Closeable {
    BufferedSink writeUtf8(String s) throws IOException;
    BufferedSink write(byte[] b) throws IOException;
}
`
const okioBufferSource = `
package okio;
import java.io.*;
public class Buffer implements BufferedSink {
    private final ByteArrayOutputStream out = new ByteArrayOutputStream();
    public Buffer() {}
    public BufferedSink writeUtf8(String s) throws IOException {
        out.write(s.getBytes("UTF-8"));
        return this;
    }
    public BufferedSink write(byte[] b) throws IOException {
        out.write(b);
        return this;
    }
    public byte[] readByteArray() { return out.toByteArray(); }
    public void close() {}
}
`
const okioInputStreamSource = `
package okio;
import java.io.*;
public class InputStreamSource implements Source {
    public final InputStream input;
    public InputStreamSource(InputStream input) { this.input = input; }
    public void close() throws IOException { input.close(); }
}
`
const okioRealBufferedSource = `
package okio;
import java.io.*;
public class RealBufferedSource implements BufferedSource {
    public final InputStreamSource source;
    public RealBufferedSource(Source s) { this.source = (InputStreamSource) s; }
    public InputStream inputStream() { return source.input; }
    public void close() throws IOException { source.close(); }
}
`
const okioOkioSource = `
package okio;
import java.io.*;
public final class Okio {
    public static Source source(InputStream in) { return new InputStreamSource(in); }
    public static BufferedSource buffer(Source s) { return new RealBufferedSource(s); }
}
`
const okioTimeoutSource = `
package okio;
public class Timeout {
    public long timeoutNanos = 0;
    public boolean hasDeadline = false;
}
`
const okioAsyncTimeoutSource = `
package okio;
public class AsyncTimeout extends Timeout {
    public int state = 0;
    public long timeoutAt = 0;
}
`
const okHttpCoreSource = `
package okhttp3;
import java.io.*;
import java.net.*;
import java.security.cert.X509Certificate;
import java.util.*;
import javax.net.SocketFactory;
import javax.net.ssl.*;
import kotlin.collections.EmptyList;
import kotlin.collections.EmptySet;
import okhttp3.internal.connection.RealCall;
import okhttp3.internal.proxy.NullProxySelector;
import okhttp3.internal.tls.*;

public interface Interceptor {
    interface Chain {
        Request request();
        Response proceed(Request request) throws IOException;
    }
    Response intercept(Chain chain) throws IOException;
}
`
const okHttpTypesSource = `
package okhttp3;
import java.io.*;
import java.net.*;
import java.security.cert.X509Certificate;
import java.util.*;
import javax.net.SocketFactory;
import javax.net.ssl.*;
import kotlin.collections.EmptyList;
import kotlin.collections.EmptySet;
import okhttp3.internal.connection.*;
import okhttp3.internal.http.*;
import okhttp3.internal.proxy.NullProxySelector;
import okhttp3.internal.tls.*;
import okio.BufferedSink;
import okio.BufferedSource;

public enum Protocol { HTTP_1_1 }
`
const okHttpTrailersSource = `
package okhttp3;
public interface TrailersSource {
    TrailersSource EMPTY = new TrailersSource() {};
}
`
const okHttpDnsSource = `
package okhttp3;
public interface Dns {
    Dns SYSTEM = new Dns() {};
}
`
const okHttpAuthenticatorSource = `
package okhttp3;
public interface Authenticator {
    Authenticator NONE = new Authenticator() {};
}
`
const okHttpCookieJarSource = `
package okhttp3;
public interface CookieJar {
    CookieJar NO_COOKIES = new CookieJar() {};
}
`
const okHttpEventListenerSource = `
package okhttp3;
public class EventListener {
    public static final EventListener NONE = new EventListener();
}
`
const okHttpHandshakeSource = `
package okhttp3;
public final class Handshake {}
`
const okHttpHeadersSource = `
package okhttp3;
public final class Headers {
    public final String[] namesAndValues;
    public Headers(String[] namesAndValues) { this.namesAndValues = namesAndValues; }
    public String get(String name) {
        for (int i = namesAndValues.length - 2; i >= 0; i -= 2) {
            if (name.equalsIgnoreCase(namesAndValues[i])) return namesAndValues[i + 1];
        }
        return null;
    }
}
`
const okHttpUrlSource = `
package okhttp3;
public final class HttpUrl {
    public final String url;
    public final String scheme;
    public final String username = "";
    public final String password = "";
    public HttpUrl(String url) {
        this.url = url;
        int colon = url.indexOf(':');
        this.scheme = colon > 0 ? url.substring(0, colon) : "";
    }
    public String host() {
        int s = url.indexOf("://") + 3;
        int e = url.indexOf('/', s);
        return e > s ? url.substring(s, e) : url.substring(s);
    }
    public String toString() { return url; }
}
`
const okHttpRequestBodySource = `
package okhttp3;
import java.io.IOException;
import okio.BufferedSink;
public abstract class RequestBody {
    public abstract String contentType();
    public long contentLength() { return -1; }
    public abstract void writeTo(BufferedSink sink) throws IOException;
    public static RequestBody create(final String mediaType, final String text) {
        return new RequestBody() {
            public String contentType() { return mediaType; }
            public long contentLength() { return text.length(); }
            public void writeTo(BufferedSink sink) throws IOException { sink.writeUtf8(text); }
        };
    }
}
`
const okHttpRequestSource = `
package okhttp3;
import java.util.*;
public final class Request {
    public final HttpUrl url;
    public final String method;
    public final Headers headers;
    public final RequestBody body;
    public Request(HttpUrl url, String method, Headers headers, RequestBody body) {
        this.url = url; this.method = method; this.headers = headers; this.body = body;
    }
    public Builder newBuilder() { return new Builder(this); }
    public static class Builder {
        HttpUrl url;
        String method = "GET";
        RequestBody body;
        final List<String> hdrs = new ArrayList<>();
        public Builder() {}
        public Builder(Request r) {
            this.url = r.url; this.method = r.method; this.body = r.body;
            for (String s : r.headers.namesAndValues) hdrs.add(s);
        }
        public Builder url(String u) { this.url = new HttpUrl(u); return this; }
        public Builder method(String m, RequestBody b) { this.method = m; this.body = b; return this; }
        public Builder header(String k, String v) { hdrs.add(k); hdrs.add(v); return this; }
        public Request build() {
            return new Request(url, method, new Headers(hdrs.toArray(new String[0])), body);
        }
    }
}
`
const okHttpResponseBodySource = `
package okhttp3;
import java.io.*;
import okio.BufferedSource;
public abstract class ResponseBody implements Closeable {
    public abstract BufferedSource source();
    public String string() throws IOException {
        InputStream in = source().inputStream();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[1024];
        int n;
        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
        in.close();
        return new String(out.toByteArray(), "UTF-8");
    }
    public void close() throws IOException { source().close(); }
}
`
const okHttpResponseSource = `
package okhttp3;
import okhttp3.internal.connection.Exchange;
public final class Response {
    public final Request request;
    public final Protocol protocol;
    public final String message;
    public final int code;
    public final Handshake handshake;
    public final Headers headers;
    public final ResponseBody body;
    public Response(Request request, Protocol protocol, String message, int code,
                    Handshake handshake, Headers headers, ResponseBody body,
                    okio.Socket socket, Response networkResponse, Response cacheResponse,
                    Response priorResponse, long sentRequestAtMillis, long receivedResponseAtMillis,
                    Exchange exchange, TrailersSource trailersSource) {
        this.request = request; this.protocol = protocol; this.message = message;
        this.code = code; this.handshake = handshake; this.headers = headers; this.body = body;
    }
}
`
const okioSocketSource = `
package okio;
public interface Socket {}
`
const okHttpCertPinnerSource = `
package okhttp3;
import java.util.*;
import kotlin.collections.EmptySet;
import okhttp3.internal.tls.CertificateChainCleaner;
public final class CertificatePinner {
    public static final CertificatePinner DEFAULT = new CertificatePinner(EmptySet.INSTANCE, null);
    public final Set<Object> pins;
    public final CertificateChainCleaner certificateChainCleaner;
    public CertificatePinner(Set<Object> pins, CertificateChainCleaner cleaner) {
        this.pins = pins; this.certificateChainCleaner = cleaner;
    }
}
`
const okHttpInternalTlsSource = `
package okhttp3.internal.tls;
import javax.net.ssl.*;
public final class OkHostnameVerifier implements HostnameVerifier {
    public static final OkHostnameVerifier INSTANCE = new OkHostnameVerifier();
    public boolean verify(String host, SSLSession session) { return true; }
}
`
const okHttpChainCleanerSource = `
package okhttp3.internal.tls;
public abstract class CertificateChainCleaner {}
`
const okHttpTrustRootIndexSource = `
package okhttp3.internal.tls;
public interface TrustRootIndex {}
`
const okHttpBasicTrustRootIndexSource = `
package okhttp3.internal.tls;
import java.security.cert.X509Certificate;
import java.util.*;
import javax.security.auth.x500.X500Principal;
public final class BasicTrustRootIndex implements TrustRootIndex {
    public final Map<X500Principal, Set<X509Certificate>> subjectToCaCerts = new LinkedHashMap<>();
    public BasicTrustRootIndex(X509Certificate[] certs) {
        for (X509Certificate cert : certs) {
            Set<X509Certificate> s = new LinkedHashSet<>();
            s.add(cert);
            subjectToCaCerts.put(cert.getSubjectX500Principal(), s);
        }
    }
}
`
const okHttpBasicCleanerSource = `
package okhttp3.internal.tls;
public final class BasicCertificateChainCleaner extends CertificateChainCleaner {
    public final TrustRootIndex trustRootIndex;
    public BasicCertificateChainCleaner(TrustRootIndex idx) { this.trustRootIndex = idx; }
}
`
const okHttpProxySource = `
package okhttp3.internal.proxy;
import java.io.IOException;
import java.net.*;
import java.util.*;
public final class NullProxySelector extends ProxySelector {
    public static final NullProxySelector INSTANCE = new NullProxySelector();
    public List<Proxy> select(URI uri) { return Collections.singletonList(Proxy.NO_PROXY); }
    public void connectFailed(URI uri, SocketAddress sa, IOException ioe) {}
}
`
const okHttpExchangeSource = `
package okhttp3.internal.connection;
public final class Exchange {}
`
const kotlinIntrinsicsSource = `
package kotlin.jvm.internal;
public final class Intrinsics {
    public static void checkNotNullParameter(Object v, String name) {}
}
`
const okHttpCacheStubSource = `
package okhttp3;
public final class Cache {}
`
const okHttpConnectionPoolStubSource = `
package okhttp3;
public final class ConnectionPool {}
`
const okHttpConnectInterceptorSource = `
package okhttp3.internal.connection;
import java.io.IOException;
import kotlin.jvm.internal.Intrinsics;
import okhttp3.*;
import okhttp3.internal.http.RealInterceptorChain;
public final class ConnectInterceptor implements Interceptor {
    public static final ConnectInterceptor INSTANCE = new ConnectInterceptor();
    public Response intercept(Chain chain) throws IOException {
        Intrinsics.checkNotNullParameter(chain, "chain");
        RealInterceptorChain real = (RealInterceptorChain) chain;
        Exchange ex = real.getCall$okhttp().initExchange$okhttp(real);
        RealInterceptorChain copied = RealInterceptorChain.copy$okhttp$default(
            real, 0, ex, null, 0, 0, 0, null, null, null, null, null, null, null,
            null, null, null, false, null, null, null, null, 2097149, null);
        return copied.proceed(real.getRequest$okhttp());
    }
}
`
const okHttpRealCallSource = `
package okhttp3.internal.connection;
import java.io.IOException;
import java.util.*;
import okhttp3.*;
import okhttp3.internal.cache.CacheInterceptor;
import okhttp3.internal.http.*;
import okio.AsyncTimeout;
public final class RealCall {
    public static final class timeout$1 extends AsyncTimeout {}
    public final OkHttpClient client;
    public final Request originalRequest;
    public final boolean forWebSocket = false;
    public final okhttp3.EventListener eventListener;
    public final timeout$1 timeout = new timeout$1();
    public volatile boolean canceled = false;
    public RealCall(OkHttpClient client, Request req) {
        this.client = client; this.originalRequest = req; this.eventListener = client.eventListener;
    }
    public Response execute() throws IOException {
        List<Interceptor> list = new ArrayList<>();
        list.add(new RetryAndFollowUpInterceptor());
        list.add(new BridgeInterceptor());
        list.add(new CacheInterceptor());
        list.add(ConnectInterceptor.INSTANCE);
        list.add(CallServerInterceptor.INSTANCE);
        RealInterceptorChain chain = new RealInterceptorChain(this, list, 0, originalRequest, client);
        return chain.proceed(originalRequest);
    }
    public void cancel() { canceled = true; }
    public Exchange initExchange$okhttp(RealInterceptorChain chain) { return null; }
}
`
const okHttpCacheInterceptorSource = `
package okhttp3.internal.cache;
import java.io.IOException;
import okhttp3.*;
public final class CacheInterceptor implements Interceptor {
    public Response intercept(Chain chain) throws IOException { return chain.proceed(chain.request()); }
}
`
const okHttpRetryInterceptorSource = `
package okhttp3.internal.http;
import java.io.IOException;
import okhttp3.*;
public final class RetryAndFollowUpInterceptor implements Interceptor {
    public Response intercept(Chain chain) throws IOException { return chain.proceed(chain.request()); }
}
`
const okHttpBridgeInterceptorSource = `
package okhttp3.internal.http;
import java.io.IOException;
import okhttp3.*;
public final class BridgeInterceptor implements Interceptor {
    public Response intercept(Chain chain) throws IOException {
        Request user = chain.request();
        Request.Builder b = user.newBuilder();
        if (user.body != null) {
            if (user.body.contentType() != null) b.header("Content-Type", user.body.contentType());
            long len = user.body.contentLength();
            if (len != -1) b.header("Content-Length", Long.toString(len));
            else b.header("Transfer-Encoding", "chunked");
        }
        b.header("Host", user.url.host());
        b.header("Connection", "Keep-Alive");
        b.header("Accept-Encoding", "gzip");
        return chain.proceed(b.build());
    }
}
`
const okHttpCallServerInterceptorSource = `
package okhttp3.internal.http;
import java.io.IOException;
import okhttp3.*;
public final class CallServerInterceptor implements Interceptor {
    public static final CallServerInterceptor INSTANCE = new CallServerInterceptor();
    public Response intercept(Chain chain) throws IOException { throw new IOException("unreachable"); }
}
`
const okHttpRealResponseBodySource = `
package okhttp3.internal.http;
import okhttp3.ResponseBody;
import okio.BufferedSource;
public final class RealResponseBody extends ResponseBody {
    public final String contentType;
    public final long contentLength;
    public final BufferedSource source;
    public RealResponseBody(String contentType, long contentLength, BufferedSource source) {
        this.contentType = contentType; this.contentLength = contentLength; this.source = source;
    }
    public BufferedSource source() { return source; }
}
`
const okHttpChainSource = `
package okhttp3.internal.http;
import java.io.IOException;
import java.net.*;
import java.util.*;
import javax.net.SocketFactory;
import javax.net.ssl.*;
import okhttp3.*;
import okhttp3.internal.connection.*;
import okhttp3.internal.tls.*;
public final class RealInterceptorChain implements Interceptor.Chain {
    public final RealCall call;
    public final List<Interceptor> interceptors;
    public final int index;
    public final Request request;
    public final Exchange exchange = null;
    public final int connectTimeoutMillis = 10000;
    public final int readTimeoutMillis = 10000;
    public final Proxy proxy;
    public final ProxySelector proxySelector;
    public final Dns dns;
    public final SocketFactory socketFactory;
    public final SSLSocketFactory sslSocketFactoryOrNull;
    public final X509TrustManager x509TrustManagerOrNull;
    public final HostnameVerifier hostnameVerifier;
    public final CertificatePinner certificatePinner;
    public final CertificateChainCleaner certificateChainCleaner;
    public final okhttp3.Authenticator authenticator;
    public final okhttp3.Authenticator proxyAuthenticator;
    public final CookieJar cookieJar;
    public RealInterceptorChain(RealCall call, List<Interceptor> interceptors, int index, Request request, OkHttpClient c) {
        this.call = call; this.interceptors = interceptors; this.index = index; this.request = request;
        this.proxy = c.proxy; this.proxySelector = c.proxySelector; this.dns = c.dns;
        this.socketFactory = c.socketFactory; this.sslSocketFactoryOrNull = c.sslSocketFactoryOrNull;
        this.x509TrustManagerOrNull = c.x509TrustManager; this.hostnameVerifier = c.hostnameVerifier;
        this.certificatePinner = c.certificatePinner; this.certificateChainCleaner = c.certificateChainCleaner;
        this.authenticator = c.authenticator; this.proxyAuthenticator = c.proxyAuthenticator;
        this.cookieJar = c.cookieJar;
    }
    public Request request() { return request; }
    public RealCall getCall$okhttp() { return call; }
    public Request getRequest$okhttp() { return request; }
    public static RealInterceptorChain copy$okhttp$default(
            RealInterceptorChain self, int idx, Exchange ex, Request req, int cto, int rto, int wto,
            okhttp3.Authenticator auth, Cache cache, CertificatePinner pinner, ConnectionPool pool,
            CookieJar jar, Dns dns, HostnameVerifier hv, Proxy proxy, okhttp3.Authenticator pauth,
            ProxySelector ps, boolean retry, SocketFactory sf, SSLSocketFactory ssf,
            X509TrustManager tm, CertificateChainCleaner ccc, int mask, Object marker) {
        return self;
    }
    public Response proceed(Request req) throws IOException {
        RealInterceptorChain next = new RealInterceptorChain(call, interceptors, index + 1, req, call.client);
        Interceptor interceptor = interceptors.get(index);
        return interceptor.intercept(next);
    }
}
`
const okHttpClientSource = `
package okhttp3;
import java.net.*;
import java.security.KeyStore;
import java.security.cert.X509Certificate;
import java.util.*;
import javax.net.SocketFactory;
import javax.net.ssl.*;
import kotlin.collections.EmptyList;
import kotlin.collections.EmptySet;
import okhttp3.internal.connection.RealCall;
import okhttp3.internal.proxy.NullProxySelector;
import okhttp3.internal.tls.*;

public class OkHttpClient {
    public static final List<Protocol> DEFAULT_PROTOCOLS = Collections.singletonList(Protocol.HTTP_1_1);
    public static final List<Object> DEFAULT_CONNECTION_SPECS = Collections.singletonList("TLS");
    public List<Interceptor> networkInterceptors = (List) EmptyList.INSTANCE;
    public boolean followRedirects = true;
    public boolean followSslRedirects = true;
    public List<Protocol> protocols = DEFAULT_PROTOCOLS;
    public List<Object> connectionSpecs = DEFAULT_CONNECTION_SPECS;
    public Proxy proxy = null;
    public ProxySelector proxySelector = NullProxySelector.INSTANCE;
    public Dns dns = Dns.SYSTEM;
    public SocketFactory socketFactory = SocketFactory.getDefault();
    public SSLSocketFactory sslSocketFactoryOrNull;
    public X509TrustManager x509TrustManager;
    public HostnameVerifier hostnameVerifier = OkHostnameVerifier.INSTANCE;
    public CertificateChainCleaner certificateChainCleaner;
    public CertificatePinner certificatePinner;
    public Authenticator authenticator = Authenticator.NONE;
    public Authenticator proxyAuthenticator = Authenticator.NONE;
    public CookieJar cookieJar = CookieJar.NO_COOKIES;
    public EventListener eventListener = EventListener.NONE;

    public OkHttpClient() {
        try {
            TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
            tmf.init((KeyStore) null);
            x509TrustManager = (X509TrustManager) tmf.getTrustManagers()[0];
            SSLContext ctx = SSLContext.getInstance("TLS");
            ctx.init(null, new TrustManager[]{ x509TrustManager }, null);
            sslSocketFactoryOrNull = ctx.getSocketFactory();
            certificateChainCleaner = new BasicCertificateChainCleaner(new BasicTrustRootIndex(x509TrustManager.getAcceptedIssuers()));
            certificatePinner = new CertificatePinner(EmptySet.INSTANCE, certificateChainCleaner);
        } catch (Exception e) { throw new RuntimeException(e); }
    }
    public RealCall newCall(Request req) { return new RealCall(this, req); }
}
`
const okHttpActivitySource = `
package okhttp3;
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;
import java.io.IOException;
import java.util.*;
import javax.net.ssl.*;

public class OkHttpWave1Probe extends Activity {
    public static class MethodsAndPolicy extends OkHttpWave1Probe {}
    public static class Redirect extends OkHttpWave1Probe {}
    public static class BadPins extends OkHttpWave1Probe {}
    public static class BadVerifier extends OkHttpWave1Probe {}

    TextView view;
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        view = new TextView(this);
        view.setText("pending");
        setContentView(view);
        final OkHttpClient client = new OkHttpClient();
        if (this instanceof MethodsAndPolicy) {
            // Relaxed non-security policies must all be accepted!
            client.followRedirects = false;
            client.followSslRedirects = false;
            client.authenticator = new Authenticator() {};
            client.cookieJar = new CookieJar() {};
            client.eventListener = new EventListener() {};
        }
        if (this instanceof BadPins) {
            Set<Object> pins = new HashSet<>();
            pins.add("sha256/pin");
            client.certificatePinner = new CertificatePinner(pins, client.certificateChainCleaner);
        }
        if (this instanceof BadVerifier) {
            client.hostnameVerifier = new HostnameVerifier() {
                public boolean verify(String h, SSLSession s) { return true; }
            };
        }
        final OkHttpWave1Probe self = this;
        new Thread(new Runnable() {
            public void run() {
                try {
                    if (self instanceof MethodsAndPolicy) {
                        StringBuilder out = new StringBuilder();
                        String[] methods = {"POST", "PUT", "PATCH", "DELETE", "HEAD"};
                        for (int i = 0; i < methods.length; i++) {
                            String m = methods[i];
                            RequestBody body = m.equals("HEAD") ? null : RequestBody.create("application/json", "{\\"m\\":\\"" + m + "\\"}");
                            Request req = new Request.Builder().url("https://api.example.test/" + m.toLowerCase()).method(m, body).build();
                            Response resp = client.newCall(req).execute();
                            if (i > 0) out.append(',');
                            out.append(m).append(':').append(resp.code).append(':').append(resp.body.string());
                        }
                        view.setText(out.toString());
                    } else if (self instanceof Redirect) {
                        Request req = new Request.Builder().url("https://start.example.test/old").build();
                        Response resp = client.newCall(req).execute();
                        view.setText(resp.code + "|" + resp.request.url.toString() + "|" + resp.body.string());
                    } else {
                        Request req = new Request.Builder().url("https://secure.example.test/check").build();
                        client.newCall(req).execute();
                        view.setText("unexpected");
                    }
                } catch (IOException e) {
                    view.setText("IO:" + e.getMessage());
                }
            }
        }).start();
    }
}
`

let okHttpDex
function compileOkHttpSuite() {
  return okHttpDex ??= compilePackages({
    'kotlin/collections/EmptySet.java': okHttpHarnessSource,
    'kotlin/collections/EmptyList.java': okHttpEmptyListSource,
    'kotlin/jvm/internal/Intrinsics.java': kotlinIntrinsicsSource,
    'okhttp3/Cache.java': okHttpCacheStubSource,
    'okhttp3/ConnectionPool.java': okHttpConnectionPoolStubSource,
    'okio/Source.java': okioSource,
    'okio/BufferedSource.java': okioBufferedSource,
    'okio/BufferedSink.java': okioBufferedSink,
    'okio/Buffer.java': okioBufferSource,
    'okio/InputStreamSource.java': okioInputStreamSource,
    'okio/RealBufferedSource.java': okioRealBufferedSource,
    'okio/Okio.java': okioOkioSource,
    'okio/Timeout.java': okioTimeoutSource,
    'okio/AsyncTimeout.java': okioAsyncTimeoutSource,
    'okio/Socket.java': okioSocketSource,
    'okhttp3/Interceptor.java': okHttpCoreSource,
    'okhttp3/Protocol.java': okHttpTypesSource,
    'okhttp3/TrailersSource.java': okHttpTrailersSource,
    'okhttp3/Dns.java': okHttpDnsSource,
    'okhttp3/Authenticator.java': okHttpAuthenticatorSource,
    'okhttp3/CookieJar.java': okHttpCookieJarSource,
    'okhttp3/EventListener.java': okHttpEventListenerSource,
    'okhttp3/Handshake.java': okHttpHandshakeSource,
    'okhttp3/Headers.java': okHttpHeadersSource,
    'okhttp3/HttpUrl.java': okHttpUrlSource,
    'okhttp3/RequestBody.java': okHttpRequestBodySource,
    'okhttp3/Request.java': okHttpRequestSource,
    'okhttp3/ResponseBody.java': okHttpResponseBodySource,
    'okhttp3/Response.java': okHttpResponseSource,
    'okhttp3/CertificatePinner.java': okHttpCertPinnerSource,
    'okhttp3/internal/tls/OkHostnameVerifier.java': okHttpInternalTlsSource,
    'okhttp3/internal/tls/CertificateChainCleaner.java': okHttpChainCleanerSource,
    'okhttp3/internal/tls/TrustRootIndex.java': okHttpTrustRootIndexSource,
    'okhttp3/internal/tls/BasicTrustRootIndex.java': okHttpBasicTrustRootIndexSource,
    'okhttp3/internal/tls/BasicCertificateChainCleaner.java': okHttpBasicCleanerSource,
    'okhttp3/internal/proxy/NullProxySelector.java': okHttpProxySource,
    'okhttp3/internal/connection/Exchange.java': okHttpExchangeSource,
    'okhttp3/internal/connection/ConnectInterceptor.java': okHttpConnectInterceptorSource,
    'okhttp3/internal/connection/RealCall.java': okHttpRealCallSource,
    'okhttp3/internal/cache/CacheInterceptor.java': okHttpCacheInterceptorSource,
    'okhttp3/internal/http/RetryAndFollowUpInterceptor.java': okHttpRetryInterceptorSource,
    'okhttp3/internal/http/BridgeInterceptor.java': okHttpBridgeInterceptorSource,
    'okhttp3/internal/http/CallServerInterceptor.java': okHttpCallServerInterceptorSource,
    'okhttp3/internal/http/RealResponseBody.java': okHttpRealResponseBodySource,
    'okhttp3/internal/http/RealInterceptorChain.java': okHttpChainSource,
    'okhttp3/OkHttpClient.java': okHttpClientSource,
    'okhttp3/OkHttpWave1Probe.java': okHttpActivitySource,
  }, 31)
}

async function runOkHttpProbe(t, activity, handler) {
  const labels = [], actions = [], seen = []
  const update = fn => actions.push(fn)
  const guest = openDex(compileOkHttpSuite(), {
    bundle: 'example.okhttp', title: 'OkHttp', android: {
      activity: 'okhttp3.OkHttpWave1Probe$' + activity, target: 35,
      internet: true, permissions: ['android.permission.INTERNET'], networkSecurityConfig: false,
    },
  }, {
    measure: (s, n) => s.length * n / 2, box() {}, control() {}, label: s => labels.push(s),
  }, undefined, {
    profile: 'offline', update,
    issuers: publicIssuers(rootCertificates).map(v => Buffer.from(v, 'base64')),
    store: { async load() { return { cookies: [] } }, async save() {} },
    async fetcher(_path, init) {
      const packet = unpack(init.body)
      seen.push(packet)
      return handler(packet)
    },
  }, undefined, { update })
  t.after(() => guest.close())
  guest.connectivity(true, true)
  guest.configure(phone, false)
  for (let i = 0; i < 60; i++) {
    await setImmediate()
    for (const fn of actions.splice(0)) fn()
    if (guest.wakeDelay() === 1) guest.wake()
    labels.length = 0
    guest.render()
    if (labels[0] && labels[0] !== 'pending') break
  }
  return { label: labels.join(''), seen }
}

test('OkHttp supports POST/PUT/PATCH/DELETE/HEAD with RequestBody and relaxes non-security policies', sdkTest, async t => {
  const { label, seen } = await runOkHttpProbe(t, 'MethodsAndPolicy', packet => {
    const bodyText = packet.body ? new TextDecoder().decode(packet.body) : ''
    const respText = packet.method === 'HEAD' ? '' : `${packet.method}:${bodyText}`
    return new Response(pack({ status: 200, headers: { 'content-type': 'text/plain' } }, Buffer.from(respText)))
  })
  assert.equal(seen.length, 5)
  assert.deepEqual(seen.map(p => p.method), ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
  assert.equal(seen[0].headers['content-type'], 'application/json')
  assert.equal(new TextDecoder().decode(seen[0].body), '{"m":"POST"}')
  assert.equal(seen[4].body?.length ?? 0, 0)
  assert.equal(label, 'POST:200:POST:{"m":"POST"},PUT:200:PUT:{"m":"PUT"},PATCH:200:PATCH:{"m":"PATCH"},DELETE:200:DELETE:{"m":"DELETE"},HEAD:200:')
})

test('OkHttp populates Response.request with the final redirected URL', sdkTest, async t => {
  const { label, seen } = await runOkHttpProbe(t, 'Redirect', packet => {
    if (packet.url === 'https://start.example.test/old') {
      return new Response(pack({
        status: 302,
        headers: { location: 'https://final.example.test/landed?ok=1' },
      }, Buffer.alloc(0)))
    }
    return new Response(pack({
      status: 200,
      headers: { 'content-type': 'text/plain' },
    }, Buffer.from('arrived')))
  })
  assert.equal(seen.length, 2)
  assert.equal(seen[1].url, 'https://final.example.test/landed?ok=1')
  assert.equal(label, '200|https://final.example.test/landed?ok=1|arrived')
})

test('OkHttp keeps security guards blocking custom CertificatePinner and HostnameVerifier', sdkTest, async t => {
  await assert.rejects(() => runOkHttpProbe(t, 'BadPins', () => { throw new Error('must not send') }), /certificate pins/)
  await assert.rejects(() => runOkHttpProbe(t, 'BadVerifier', () => { throw new Error('must not send') }), /hostname verifier/)
})

// ---------------------------------------------------------------------------
// 3. android.util.Base64 Full Flag Support
// ---------------------------------------------------------------------------
const base64Source = `
import android.app.Activity;
import android.os.Bundle;
import android.util.Base64;
import android.widget.TextView;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

class Base64Probe extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        StringBuilder out = new StringBuilder();
        byte[] sample = "WebSim?/>+Base64!".getBytes(StandardCharsets.UTF_8);

        // DEFAULT (0) with trailing LF and wrapping at 76 columns
        String def = Base64.encodeToString(sample, Base64.DEFAULT);
        boolean defOk = def.endsWith("\\n") && !def.endsWith("\\r\\n") &&
            Arrays.equals(Base64.decode(def, Base64.DEFAULT), sample);

        // Empty input with DEFAULT has no trailing newline
        boolean emptyOk = "".equals(Base64.encodeToString(new byte[0], Base64.DEFAULT));

        // 70 bytes -> 96 base64 chars -> wraps at col 76 with LF or CRLF
        byte[] longIn = new byte[70];
        for (int i = 0; i < 70; i++) longIn[i] = (byte) (i * 3 + 1);
        String wrappedLf = Base64.encodeToString(longIn, Base64.DEFAULT);
        String wrappedCrlf = Base64.encodeToString(longIn, Base64.CRLF);
        boolean wrapOk = wrappedLf.indexOf('\\n') == 76 && wrappedLf.endsWith("\\n") &&
            wrappedCrlf.indexOf("\\r\\n") == 76 && wrappedCrlf.endsWith("\\r\\n") &&
            Arrays.equals(Base64.decode(wrappedLf, Base64.DEFAULT), longIn) &&
            Arrays.equals(Base64.decode(wrappedCrlf, Base64.DEFAULT), longIn);

        // NO_WRAP | NO_PADDING | URL_SAFE
        int combo = Base64.NO_WRAP | Base64.NO_PADDING | Base64.URL_SAFE;
        String urlSafe = Base64.encodeToString(sample, combo);
        boolean urlOk = !urlSafe.contains("=") && !urlSafe.contains("+") && !urlSafe.contains("/") && !urlSafe.contains("\\n") &&
            (urlSafe.contains("-") || urlSafe.contains("_")) &&
            Arrays.equals(Base64.decode(urlSafe, Base64.URL_SAFE), sample) &&
            Arrays.equals(Base64.decode(" " + urlSafe + "\\r\\n\\t", Base64.URL_SAFE), sample);

        // encode(byte[], offset, len, flags) and decode(byte[], offset, len, flags)
        byte[] encodedBytes = Base64.encode(sample, 2, 7, Base64.NO_WRAP | Base64.NO_PADDING);
        byte[] decodedSlice = Base64.decode(encodedBytes, 0, encodedBytes.length, Base64.DEFAULT);
        boolean sliceOk = "bSim?/>".equals(new String(decodedSlice, StandardCharsets.UTF_8));

        // Invalid input and invalid flags throw IllegalArgumentException
        boolean badInput = false;
        try { Base64.decode("abc!", Base64.DEFAULT); } catch (IllegalArgumentException e) { badInput = true; }
        boolean badFlags = false;
        try { Base64.encodeToString(sample, 32); } catch (IllegalArgumentException e) { badFlags = true; }

        out.append(defOk).append(':').append(emptyOk).append(':').append(wrapOk).append(':')
           .append(urlOk).append(':').append(sliceOk).append(':').append(badInput).append(':').append(badFlags);
        TextView tv = new TextView(this);
        tv.setText(out.toString());
        setContentView(tv);
    }
}
`

let base64Dex
test('android.util.Base64 supports DEFAULT, NO_PADDING, NO_WRAP, CRLF, URL_SAFE and combinations', sdkTest, t => {
  const labels = []
  const guest = openDex(base64Dex ??= compileJava(base64Source, 31), {
    android: { activity: 'Base64Probe', target: 35 }, bundle: 'example.b64', title: 'Base64',
  }, {
    measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {},
  })
  t.after(() => guest.close())
  guest.configure(phone, false)
  guest.render()
  assert.deepEqual(labels, ['true:true:true:true:true:true:true'])
})

// ---------------------------------------------------------------------------
// 4. SQLite Capacity Expansion (>256 KiB DB, 160 KiB BLOB, 16,000 cells)
// ---------------------------------------------------------------------------
const sqliteCapSource = `
import android.app.Activity;
import android.database.Cursor;
import android.database.sqlite.SQLiteBlobTooBigException;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteStatement;
import android.os.Bundle;
import android.widget.TextView;

class SqliteCap extends Activity {
    public static class Write extends SqliteCap {}
    public static class Read extends SqliteCap {}

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        final TextView tv = new TextView(this);
        final boolean writing = this instanceof Write;
        setContentView(new TextView(this) {
            @Override protected void onAttachedToWindow() {
                super.onAttachedToWindow();
                setText(writing ? writeDb() : readDb());
            }
        });
    }
    String writeDb() {
        SQLiteDatabase db = openOrCreateDatabase("big.db", 0, null);
        long maxSz = db.getMaximumSize();
        if (maxSz < 4000000L) return "small-max:" + maxSz;
        db.execSQL("CREATE TABLE blobs(id INTEGER PRIMARY KEY, data BLOB)");
        byte[] blob = new byte[160000];
        blob[0] = 7; blob[blob.length - 1] = 119;
        SQLiteStatement ins = db.compileStatement("INSERT INTO blobs VALUES(?, ?)");
        // 4 x 160 KB = 640 KB (> legacy 256 KiB FS_BYTES cap!)
        db.beginTransaction();
        for (int i = 0; i < 4; i++) {
            ins.clearBindings();
            ins.bindLong(1, i);
            ins.bindBlob(2, blob);
            ins.executeInsert();
        }
        db.setTransactionSuccessful();
        db.endTransaction();
        ins.close();
        // > 256 KiB single blob must still throw SQLiteBlobTooBigException
        boolean rejected = false;
        try { db.rawQuery("SELECT zeroblob(262145)", null).getCount(); }
        catch (SQLiteBlobTooBigException expected) { rejected = true; }
        // 4,000 rows x 4 columns = 16,000 cells (> legacy 8,192 SQL_MAX_CELLS!)
        Cursor c = db.rawQuery(
            "WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<4000) " +
            "SELECT n, n+1, n+2, n+3 FROM seq", null);
        int rowCount = c.getCount();
        c.moveToLast();
        int lastVal = c.getInt(3);
        c.close();
        db.close();
        return (rejected && rowCount == 4000 && lastVal == 4003) ? "wrote-ok" : "fail";
    }
    String readDb() {
        SQLiteDatabase db = openOrCreateDatabase("big.db", 0, null);
        Cursor c = db.rawQuery("SELECT id, data FROM blobs ORDER BY id", null);
        int count = c.getCount();
        boolean bytesOk = count == 4;
        while (c.moveToNext()) {
            byte[] b = c.getBlob(1);
            if (b.length != 160000 || b[0] != 7 || b[b.length - 1] != 119) bytesOk = false;
        }
        c.close();
        db.close();
        return bytesOk ? "read-ok" : "bad-read:" + count;
    }
}
`

let sqliteCapDex
test('SQLite persists >256 KiB databases, handles 160 KiB blobs and 16,000-cell cursors', sdkTest, t => {
  sqliteCapDex ??= compileJava(sqliteCapSource, 31)
  let saved
  const prefs = {
    get snapshot() { return saved },
    save(bytes) { saved = bytes.slice() },
    invalid() { assert.fail('Unexpected invalid preference snapshot') },
  }
  function launch(activity) {
    const labels = []
    const guest = openDex(sqliteCapDex, {
      android: { activity: 'SqliteCap$' + activity, target: 35 }, bundle: 'example.sqlcap', title: 'SqlCap',
    }, {
      measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {},
    }, undefined, undefined, prefs)
    guest.configure(phone, false)
    guest.render()
    guest.destroy()
    guest.close()
    return labels.join('')
  }
  assert.equal(launch('Write'), 'wrote-ok')
  assert.ok(saved && saved.byteLength > 600_000, 'Expected serialized snapshot > 600 KiB')
  assert.equal(launch('Read'), 'read-ok')
})

// ---------------------------------------------------------------------------
// 5. Canvas Graphics & Shaders Parity (DashPathEffect, SweepGradient,
//    BitmapShader, Shader.setLocalMatrix, Canvas.saveLayer)
// ---------------------------------------------------------------------------
const canvasParitySource = `
import android.app.Activity;
import android.graphics.*;
import android.os.Bundle;
import android.view.View;

class CanvasParityProbe extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(new View(this) {
            @Override protected void onDraw(Canvas c) {
                // 1. DashPathEffect on all draw primitives
                Paint dash = new Paint();
                dash.setStyle(Paint.Style.STROKE);
                dash.setStrokeWidth(2f);
                dash.setColor(0xFF112233);
                dash.setPathEffect(new DashPathEffect(new float[]{6f, 4f}, 2f));
                Path path = new Path();
                path.moveTo(0, 0); path.lineTo(20, 20);
                c.drawPath(path, dash);
                c.drawRect(0, 0, 20, 10, dash);
                c.drawRoundRect(0, 0, 20, 10, 4, 4, dash);
                c.drawOval(0, 0, 20, 10, dash);
                c.drawArc(0, 0, 20, 10, 0, 90, false, dash);
                c.drawCircle(10, 10, 8, dash);
                // Line with shader + dash
                dash.setShader(new LinearGradient(0, 0, 10, 0, 0xFFFF0000, 0xFF0000FF, Shader.TileMode.CLAMP));
                c.drawLine(0, 5, 15, 5, dash);

                // 2. SweepGradient + setLocalMatrix
                Paint sweepPaint = new Paint();
                SweepGradient sg = new SweepGradient(30f, 40f, new int[]{0xFFFF0000, 0xFF00FF00, 0xFF0000FF}, new float[]{0f, 0.5f, 1f});
                Matrix sm = new Matrix();
                sm.setTranslate(5f, 10f);
                sg.setLocalMatrix(sm);
                sweepPaint.setShader(sg);
                c.drawRect(0, 0, 60, 60, sweepPaint);

                // 3. BitmapShader + setLocalMatrix
                Bitmap bmp = Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888);
                Paint bmpPaint = new Paint();
                BitmapShader bs = new BitmapShader(bmp, Shader.TileMode.REPEAT, Shader.TileMode.CLAMP);
                Matrix bm = new Matrix();
                bm.setScale(2f, 2f);
                bs.setLocalMatrix(bm);
                bmpPaint.setShader(bs);
                bmpPaint.setAlpha(128);
                c.drawRect(0, 0, 40, 40, bmpPaint);

                // 4. Isolated saveLayer with Paint alpha + BlendMode / PorterDuffXfermode
                Paint layerPaint = new Paint();
                layerPaint.setAlpha(200);
                layerPaint.setBlendMode(BlendMode.SRC_OVER);
                int saved = c.saveLayer(0f, 0f, 50f, 50f, layerPaint);
                Paint content = new Paint();
                content.setColor(0xFFFF0000);
                c.drawRect(0, 0, 50, 50, content);
                Paint mask = new Paint();
                mask.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.DST_IN));
                c.drawCircle(25, 25, 15, mask);
                c.restoreToCount(saved);
            }
        });
    }
}
`

let canvasParityDex
test('Canvas emits DashPathEffect on all primitives, SweepGradient, BitmapShader, localMatrix and saveLayer', sdkTest, t => {
  const ops = []
  const guest = openDex(canvasParityDex ??= compileJava(canvasParitySource, 31), {
    android: { activity: 'CanvasParityProbe', target: 35 }, bundle: 'example.canvas', title: 'CanvasParity',
  }, {
    measure: (s, n) => s.length * n / 2, box() {}, label() {}, control() {},
    raster() {},
    batch(w, f, start, end) {
      for (let i = start; i < end; ) {
        const h0 = w[i], code = h0 & 255, cells = (h0 >>> 8) & 255
        const p = i + 2
        if (code === 62) ops.push({ code, count: w[p] & 255, offset: f[p + 1], intervals: [f[p + 2], f[p + 3]] })
        else if (code === 63) ops.push({ code, matrix: [f[p], f[p + 1], f[p + 2], f[p + 3], f[p + 4], f[p + 5]] })
        else if (code === 27) ops.push({ code, kind: w[p + 4] & 255, count: (w[p + 4] >>> 8) & 15, alpha: w[p + 5] & 255, x: f[p], y: f[p + 1], tx: w[p + 2], ty: w[p + 3] })
        else if (code === 64) ops.push({ code, bounds: [f[p], f[p + 1], f[p + 2], f[p + 3]], alpha: w[p + 4] & 255, blend: (w[p + 4] >>> 8) & 255 })
        else if (code === 65) ops.push({ code })
        i += 2 + cells * 2
      }
    },
    operation() {},
  })
  t.after(() => guest.close())
  guest.configure(phone, false)
  guest.render()

  const dashes = ops.filter(o => o.code === 62)
  assert.equal(dashes.length, 7, 'Expected DashPathEffect op 62 for all 7 primitives')
  for (const d of dashes) {
    assert.equal(d.count, 2)
    assert.equal(d.offset, 2)
    assert.deepEqual(d.intervals, [6, 4])
  }

  const sweep = ops.find(o => o.code === 27 && o.kind === 3)
  assert.ok(sweep, 'Expected SweepGradient op 27 kind 3')
  assert.equal(sweep.count, 3)
  assert.equal(sweep.x, 30)
  assert.equal(sweep.y, 40)

  const bmpShader = ops.find(o => o.code === 27 && o.kind === 4)
  assert.ok(bmpShader, 'Expected BitmapShader op 27 kind 4')
  assert.equal(bmpShader.tx, 1) // REPEAT
  assert.equal(bmpShader.ty, 0) // CLAMP
  assert.equal(bmpShader.alpha, 128)

  const matrices = ops.filter(o => o.code === 63)
  assert.equal(matrices.length, 2, 'Expected localMatrix op 63 for SweepGradient and BitmapShader')
  assert.deepEqual(matrices[0].matrix, [1, 0, 0, 1, 5, 10])
  assert.deepEqual(matrices[1].matrix, [2, 0, 0, 2, 0, 0])

  const layerBegin = ops.find(o => o.code === 64)
  const layerEnd = ops.find(o => o.code === 65)
  assert.ok(layerBegin && layerEnd, 'Expected saveLayer begin (64) and end (65)')
  assert.deepEqual(layerBegin.bounds, [0, 0, 50, 50])
  assert.equal(layerBegin.alpha, 200)
  assert.equal(layerBegin.blend, 3) // SRC_OVER
})

// ---------------------------------------------------------------------------
// 6. KeyEvent, Hardware Key Dispatch, Wheel Scroll & EdgeEffect Smooth Decay
// ---------------------------------------------------------------------------
const inputAndEdgeSource = `
import android.app.Activity;
import android.graphics.Canvas;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.widget.EdgeEffect;
import android.widget.TextView;

class InputEdgeProbe extends Activity {
    TextView tv;
    StringBuilder log = new StringBuilder();
    float scrollDeltaY = 0f;
    float lastY = -1f;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        tv = new TextView(this) {
            @Override public boolean onTouchEvent(MotionEvent ev) {
                if (ev.getActionMasked() == MotionEvent.ACTION_DOWN) {
                    lastY = ev.getY();
                    return true;
                }
                if (ev.getActionMasked() == MotionEvent.ACTION_MOVE) {
                    scrollDeltaY += ev.getY() - lastY;
                    lastY = ev.getY();
                    updateLabel();
                    return true;
                }
                return true;
            }
        };
        tv.setFocusable(true);
        tv.setOnKeyListener(new View.OnKeyListener() {
            @Override public boolean onKey(View v, int keyCode, KeyEvent event) {
                if (keyCode == KeyEvent.KEYCODE_TAB) {
                    log.append("L:").append(event.getAction()).append(':').append(keyCode).append(';');
                    updateLabel();
                    return true;
                }
                return false;
            }
        });
        setContentView(tv);
        updateLabel();
    }

    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getKeyCode() == KeyEvent.KEYCODE_ENTER && event.isCtrlPressed()) {
            log.append("D:ctrl-enter;");
            updateLabel();
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override public boolean onKeyDown(int keyCode, KeyEvent event) {
        log.append("AD:").append(keyCode).append(':').append(event.isShiftPressed()).append(';');
        updateLabel();
        return keyCode == KeyEvent.KEYCODE_DPAD_DOWN || keyCode == KeyEvent.KEYCODE_SPACE;
    }

    @Override public boolean onKeyUp(int keyCode, KeyEvent event) {
        log.append("AU:").append(keyCode).append(';');
        updateLabel();
        return keyCode == KeyEvent.KEYCODE_SPACE;
    }

    void updateLabel() {
        tv.setText(log.toString() + "|dy=" + Math.round(scrollDeltaY));
    }
}

class EdgeDecayProbe extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        EdgeEffect e = new EdgeEffect(this);
        e.onPullDistance(0.8f, 0.5f);
        e.onRelease();
        float d0 = e.getDistance();
        boolean notDoneAfterRelease = !e.isFinished() && d0 > 0.7f;
        Canvas dummy = new Canvas();
        boolean drew1 = e.draw(dummy);
        float d1 = e.getDistance();
        boolean drew2 = e.draw(dummy);
        float d2 = e.getDistance();
        for (int i = 0; i < 40; i++) e.draw(dummy);
        boolean finishedAfterDecay = e.isFinished() && e.getDistance() == 0f;

        // onAbsorb also decays smoothly rather than snapping immediately to 0
        e.onAbsorb(4000);
        float a0 = e.getDistance();
        boolean absorbActive = !e.isFinished() && a0 >= 0.4f;
        e.draw(dummy);
        float a1 = e.getDistance();
        for (int i = 0; i < 40; i++) e.draw(dummy);
        boolean absorbFinished = e.isFinished() && e.getDistance() == 0f;

        TextView tv = new TextView(this);
        tv.setText(notDoneAfterRelease + ":" + (drew1 && drew2 && d1 < d0 && d2 < d1) + ":" +
            finishedAfterDecay + ":" + absorbActive + ":" + (a1 < a0) + ":" + absorbFinished);
        setContentView(tv);
    }
}
`

let inputEdgeDex
test('EdgeEffect onRelease and onAbsorb decay smoothly across frames instead of snapping to zero', sdkTest, t => {
  const labels = []
  const guest = openDex(inputEdgeDex ??= compileJava(inputAndEdgeSource, 31), {
    android: { activity: 'EdgeDecayProbe', target: 35 }, bundle: 'example.edge', title: 'Edge',
  }, {
    measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {},
  })
  t.after(() => guest.close())
  guest.configure(phone, false)
  guest.render()
  assert.deepEqual(labels, ['true:true:true:true:true:true'])
})

test('KeyEvent and hardware key dispatch propagate through dispatchKeyEvent, OnKeyListener, onKeyDown and onKeyUp', sdkTest, t => {
  const labels = []
  const guest = openDex(inputEdgeDex ??= compileJava(inputAndEdgeSource, 31), {
    android: { activity: 'InputEdgeProbe', target: 35 }, bundle: 'example.keys', title: 'Keys',
  }, {
    measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {},
  })
  t.after(() => guest.close())
  guest.configure(phone, false)

  // Ctrl+Enter intercepted in Activity.dispatchKeyEvent
  assert.equal(guest.keyEvent(0, 66, 4096), true)
  // Tab intercepted in View.OnKeyListener
  assert.equal(guest.keyEvent(0, 61, 0), true)
  // Shift+DPAD_DOWN falls through super.dispatchKeyEvent -> Activity.onKeyDown
  assert.equal(guest.keyEvent(0, 20, 1), true)
  // Space down + up
  assert.equal(guest.keyEvent(0, 62, 0), true)
  assert.equal(guest.keyEvent(1, 62, 0), true)

  labels.length = 0
  guest.render()
  assert.deepEqual(labels, ['D:ctrl-enter;L:0:61;AD:20:true;AD:62:false;AU:62;|dy=0'])
})

test('dexActivity.scroll() and dexActivity.key() drive scrolling, hardware keys and Canvas2D shaders/dash/saveLayer', sdkTest, t => {
  const { outputFiles } = buildSync({ entryPoints: ['web/dex.ts'], bundle: true, format: 'iife', globalName: 'ui', write: false })
  const calls = []
  const makeCtx = () => {
    const ctx = {
      canvas: null,
      font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, miterLimit: 10,
      lineCap: 'butt', lineJoin: 'miter', textAlign: 'left', textBaseline: 'alphabetic',
      direction: 'ltr', globalAlpha: 1, globalCompositeOperation: 'source-over',
      shadowColor: 'transparent', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
      imageSmoothingEnabled: true, lineDashOffset: 0,
      save() {}, restore() {}, beginPath() {}, rect() {}, roundRect() {}, arc() {}, ellipse() {},
      moveTo() {}, lineTo() {}, closePath() {}, clip() {}, fill() {}, stroke() { calls.push(['stroke', ctx._dash, ctx.lineDashOffset]) },
      fillRect() {}, clearRect() {}, fillText() {}, strokeText() {}, drawImage() { calls.push(['drawImage', ctx.globalAlpha, ctx.globalCompositeOperation]) },
      setTransform() {}, resetTransform() {}, transform() {}, translate() {}, scale() {},
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      measureText: s => ({ width: s.length * 8, fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }),
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {},
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      _dash: [],
      setLineDash(arr) { ctx._dash = [...arr]; if (arr.length) calls.push(['setLineDash', [...arr]]) },
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      createConicGradient(a, x, y) { calls.push(['conic', a, x, y]); return { addColorStop() {} } },
      createPattern(_src, rep) {
        const p = { setTransform(m) { calls.push(['patTransform', m.a, m.d]) } }
        calls.push(['pattern', rep])
        return p
      },
    }
    return ctx
  }
  const makeCanvas = () => {
    const ctx = makeCtx()
    const el = {
      width: 0, height: 0, style: {},
      setAttribute() {}, remove() {}, getContext: () => ctx,
    }
    ctx.canvas = el
    return el
  }
  class MockPath2D { moveTo() {} lineTo() {} quadraticCurveTo() {} bezierCurveTo() {} closePath() {} rect() {} addPath() {} }
  class MockDOMMatrix {
    constructor(m = [1, 0, 0, 1, 0, 0]) {
      this.a = m[0]; this.b = m[1]; this.c = m[2]; this.d = m[3]; this.e = m[4]; this.f = m[5]
    }
  }
  const realm = {
    queueMicrotask, performance, TextEncoder, TextDecoder, setTimeout, clearTimeout,
    Path2D: MockPath2D, DOMMatrix: MockDOMMatrix, crypto,
    document: { createElement: () => makeCanvas(), fonts: { add() {}, delete() {} } },
  }
  const { dexActivity } = runInNewContext(outputFiles[0].text + ';ui', realm)

  const mount = { append() {} }
  // 1) Exercise Canvas2D dash, conic gradient, pattern + setTransform, and saveLayer compositing via dexActivity
  const canvasSession = dexActivity({
    app: { id: 'a', version: '1', title: 'CanvasParity', bundle: 'example.canvas', source: '', engine: 'android', targets: ['android'],
      android: { activity: 'CanvasParityProbe', permissions: [], target: 35, dexCount: 1, nativeLibraries: 0, compose: false, unity: false, requiresSplits: false } },
    mount, device: { id: 'pixel-7' }, display: phone, muted: true, dark: false,
    ready() {}, frame() {}, source() {}, error(e) { throw new Error(e) }, notice() {}, home() {},
    request() {}, post() {}, log() {},
  }, canvasParityDex ??= compileJava(canvasParitySource, 31))
  t.after(() => canvasSession.dispose())
  assert.ok(calls.some(c => c[0] === 'setLineDash' && c[1][0] === 6 && c[1][1] === 4), 'Expected setLineDash([6,4])')
  assert.ok(calls.some(c => c[0] === 'conic' && c[2] === 35 && c[3] === 50), 'Expected SweepGradient with localMatrix translate(5,10) -> (35,50)')
  assert.ok(calls.some(c => c[0] === 'pattern' && c[1] === 'repeat-x'), 'Expected BitmapShader REPEAT/CLAMP -> repeat-x')
  assert.ok(calls.some(c => c[0] === 'patTransform' && c[1] === 2 && c[2] === 2), 'Expected BitmapShader localMatrix scale(2,2)')
  assert.ok(calls.some(c => c[0] === 'drawImage' && Math.abs(c[1] - 200 / 255) < 0.01), 'Expected saveLayer offscreen composite with alpha 200/255')

  // 2) Exercise wheel scroll() and hardware key() via dexActivity
  const inputSession = dexActivity({
    app: { id: 'b', version: '1', title: 'InputEdge', bundle: 'example.keys', source: '', engine: 'android', targets: ['android'],
      android: { activity: 'InputEdgeProbe', permissions: [], target: 35, dexCount: 1, nativeLibraries: 0, compose: false, unity: false, requiresSplits: false } },
    mount, device: { id: 'pixel-7' }, display: phone, muted: true, dark: false,
    ready() {}, frame() {}, source() {}, error(e) { throw new Error(e) }, notice() {}, home() {},
    request() {}, post() {}, log() {},
  }, inputEdgeDex ??= compileJava(inputAndEdgeSource, 31))
  t.after(() => inputSession.dispose())

  inputSession.key('Tab', false)
  inputSession.key('Space', false)
  inputSession.key('Space', true)
  inputSession.scroll(40, 0, { x: phone.px / 2, y: phone.py / 2 })
  const inspected = inputSession.inspect().text.join('')
  assert.ok(inspected.includes('L:0:61;AD:62:false;AU:62;'), 'Expected hardware key events in guest UI: ' + inspected)
  assert.match(inspected, /\|dy=-\d+/, 'Expected wheel scroll(dy=40) to drag touch upward (negative dy): ' + inspected)
})
