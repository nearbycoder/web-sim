// Compile only Probe*.class into the test DEX. All the other declarations
// below are compile-time signatures. The unmodified library supplies their
// implementations at runtime. The test Activity is never added to an APK.
package okhttp3;

import android.app.Activity;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Bundle;
import android.os.NetworkOnMainThreadException;
import android.view.View;
import android.widget.Button;
import java.io.*;
import java.net.*;
import java.util.List;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.*;

public class Probe extends Activity implements Runnable, Callback, Interceptor,
        HostnameVerifier, Dns, View.OnClickListener {
    public static class Async extends Probe {}
    public static class Sync extends Probe {}
    public static class Stream extends Probe {}
    public static class Guard extends Probe {}
    public static class Main extends Probe {}
    public static class Timeout extends Probe {}
    public static class CancelBefore extends Probe {}
    public static class NoDns extends Probe {}
    public static class NoVerifier extends Probe {}
    public static class NoPins extends Probe {}
    public static class NoNetworkInterceptor extends Probe {}
    public static class NoRedirectPolicy extends Probe {}
    public static class NoHead extends Probe {}
    public static class NoHttp extends Probe {}
    public static class NoHost extends Probe {}
    public static class NoAuthorization extends Probe {}
    public static class NoEncoding extends Probe {}
    public static class NoDuplicate extends Probe {}
    public static class NoOverflow extends Probe {}
    public static class Batch extends Probe {}
    public static class ObservedBatch extends Batch {
        int available, lost;
        public void onCreate(Bundle state) {
            super.onCreate(state);
            getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(
                new ConnectivityManager.NetworkCallback() {
                    public void onAvailable(Network network) { available++; }
                    public void onLost(Network network) { lost++; }
                });
        }
        public void onFailure(Call current, IOException error) {
            super.onFailure(current,error);
            if (lost!=1) throw new AssertionError("Missing network loss notification");
            display.setText(available+"/"+lost+"/"+failed);
        }
    }
    public static class RepeatingBatch extends Batch {
        public void onFailure(Call current, IOException error) { display.post(this); }
        public void run() { display.post(this); }
    }

    Button display;
    Call call;
    OkHttpClient client;
    int before, after, finished, failed;

    public void onCreate(Bundle state) {
        super.onCreate(state);
        display = new Button(this);
        display.setAllCaps(false);
        display.setText("cancel");
        display.setOnClickListener(this);
        setContentView(display);
        OkHttpClient.Builder builder = new OkHttpClient.Builder().addInterceptor(this);
        if (this instanceof NoDns) builder.dns(this);
        if (this instanceof NoVerifier) builder.hostnameVerifier(this);
        if (this instanceof NoPins) builder.certificatePinner(new CertificatePinner.Builder()
            .add("example.test","sha256/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=").build());
        if (this instanceof NoNetworkInterceptor) builder.addNetworkInterceptor(this);
        if (this instanceof NoRedirectPolicy) builder.followRedirects(false);
        if (this instanceof Timeout) builder.callTimeout(250,TimeUnit.MILLISECONDS);
        client = builder.build();
        if (this instanceof Batch) {
            display.setText("start");
            return;
        }
        Request.Builder request = new Request.Builder().url(this instanceof NoHttp ?
            "http://example.test/forbidden" : "https://example.test/path?a=1#section");
        if (this instanceof NoHead) request.head();
        if (this instanceof NoDuplicate) request.addHeader("X-List","one").addHeader("X-List","two");
        if (this instanceof NoHost) request.header("Host","example.test");
        if (this instanceof NoAuthorization) request.header("Authorization","blocked");
        if (this instanceof NoEncoding) request.header("Accept-Encoding","gzip");
        if (this instanceof NoOverflow) for (int i=0; i<33; i++) request.header("X-"+i,"x");
        call = client.newCall(request.build());
        if (this instanceof CancelBefore) call.cancel();
        if (this instanceof Sync || this instanceof Stream) new Thread(this).start();
        else if (this instanceof Main) run();
        else call.enqueue(this);
    }

    public void run() {
        try { onResponse(call,call.execute()); }
        catch (IOException e) { onFailure(call,e); }
        catch (NetworkOnMainThreadException expected) { display.setText("main"); }
    }
    public void onClick(View v) {
        if (this instanceof Batch && call==null) {
            display.setText("cancel");
            for (int i=0; i<9; i++) {
                call = client.newCall(new Request.Builder().url("https://host"+i+".test/"+i).build());
                call.enqueue(this);
            }
        } else call.cancel();
    }
    public Response intercept(Interceptor.Chain chain) throws IOException {
        before++;
        Response response = chain.proceed(chain.request().newBuilder()
            .header("X-Guest","from-interceptor").build());
        after++;
        if (this instanceof Guard) {
            response.close();
            throw new IOException("guest rejected response");
        }
        return response;
    }
    public List<InetAddress> lookup(String host) { throw new AssertionError("unexpected DNS call"); }
    public boolean verify(String host,SSLSession session) { throw new AssertionError("unexpected custom trust"); }
    public void onFailure(Call current, IOException error) {
        failed++;
        if (this instanceof Batch) display.setText(finished+"/"+failed);
        else display.setText("failure/"+failed+"/"+current.isCanceled()+"/"+
            (error instanceof SocketTimeoutException ? "deadline" :
             error instanceof SSLException ? "tls" : error.getMessage()));
    }
    public void onResponse(Call current,Response response) throws IOException {
        finished++;
        if (this instanceof Batch) {
            response.close();
            display.setText(finished+"/"+failed);
            return;
        }
        if (current!=call || !call.isExecuted() || call.isCanceled()) throw new AssertionError("wrong call");
        if (this instanceof Stream) {
            InputStream source = response.body().byteStream();
            int count = 0;
            int n;
            byte[] buffer = new byte[8192];
            while ((n = source.read(buffer)) != -1) {
                if (n==0 || buffer[0]!=(byte)count || buffer[n-1]!=(byte)(count+n-1)) throw new IOException("content");
                count += n;
            }
            source.close();
            display.setText("stream/"+count);
        } else {
            String body = response.body().string();
            display.setText(before+"/"+after+"/"+finished+"/"+response.code()+"/"+
                response.header("x-sample")+"/"+body);
        }
        response.close();
    }
}

interface Call {
    void enqueue(Callback callback);
    Response execute() throws IOException;
    void cancel();
    boolean isCanceled();
    boolean isExecuted();
}
interface Callback {
    void onFailure(Call call, IOException error);
    void onResponse(Call call,Response response) throws IOException;
}
interface Interceptor {
    interface Chain { Request request(); Response proceed(Request request) throws IOException; }
    Response intercept(Chain chain) throws IOException;
}
interface Dns { List<InetAddress> lookup(String host); }
class CertificatePinner {
    static class Builder {
        native Builder add(String host,String... pins);
        native CertificatePinner build();
    }
}
class OkHttpClient {
    native Call newCall(Request request);
    static class Builder {
        native Builder addInterceptor(Interceptor interceptor);
        native Builder addNetworkInterceptor(Interceptor interceptor);
        native Builder dns(Dns resolver);
        native Builder hostnameVerifier(HostnameVerifier verifier);
        native Builder certificatePinner(CertificatePinner pinner);
        native Builder followRedirects(boolean enabled);
        native Builder callTimeout(long duration,TimeUnit unit);
        native OkHttpClient build();
    }
}
class Request {
    native Builder newBuilder();
    static class Builder {
        native Builder url(String url);
        native Builder head();
        native Builder header(String name,String value);
        native Builder addHeader(String name,String value);
        native Request build();
    }
}
class Response {
    native ResponseBody body();
    native int code();
    native String header(String name);
    native void close();
}
class ResponseBody {
    native String string() throws IOException;
    native InputStream byteStream();
}
