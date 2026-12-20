import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

// javac and D8 build guest activities. No JDK networking code is executed.
const source = String.raw`
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;
import java.io.*;
import java.net.*;
import java.util.concurrent.*;
import java.util.concurrent.locks.LockSupport;
import javax.net.*;

abstract class Screen extends Activity {
    TextView label;
    InetAddress ip;
    ServerSocket server;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        label = new TextView(this);
        setContentView(label);
        show("waiting");
        start(() -> {
            ip = InetAddress.getByName("127.0.0.1");
            run();
        });
    }
    interface Task { void run() throws Exception; }
    abstract void run() throws Exception;
    void start(Task task) {
        new Thread(() -> {
            try { task.run(); }
            catch (Exception ex) { show("unexpected " + ex.getMessage()); }
        }).start();
    }
    void show(String text) { label.setText(text); }
    void require(boolean pass) { if (!pass) throw new AssertionError("guest check"); }
    void listen(int port) throws IOException {
        server = ServerSocketFactory.getDefault().createServerSocket();
        require(!server.isBound());
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(ip,port),1);
        require(server.isBound() && server.getReuseAddress() && server.getLocalPort() != 0);
    }
}
class Addresses extends Screen {
    void run() throws Exception {
        InetAddress[] ips = InetAddress.getAllByName("localhost");
        require(ips.length == 1 && ips[0].isLoopbackAddress() && !ips[0].isAnyLocalAddress());
        byte[] bytes = ip.getAddress();
        require(bytes.length == 4 && bytes[0] == 127 && bytes[3] == 1);
        bytes[0] = 1;
        require(ip.getAddress()[0] == 127 && ip.getHostAddress().equals("127.0.0.1"));
        require(ip.equals(InetAddress.getLoopbackAddress()));
        int rejected = 0;
        for (String name : new String[]{"127.1", "localhost.", "127.0.0.2", "::1", "0.0.0.0", "localhost.invalid", "127.0.0.1 "}) {
            try { InetAddress.getByName(name); }
            catch (UnknownHostException e) { rejected++; }
        }
        InetSocketAddress other = new InetSocketAddress("invalid.example",42);
        require(other.isUnresolved());
        try { new Socket().connect(other); } catch (UnknownHostException e) { rejected++; }
        try { new ServerSocket().bind(other); } catch (BindException e) { rejected++; }
        try { new InetSocketAddress(ip,65536); } catch (IllegalArgumentException e) { rejected++; }
        show("denied " + rejected);
    }
}
class Duplex extends Screen {
    void run() throws Exception {
        listen(0);
        final int port = server.getLocalPort();
        start(() -> {
            Socket client = SocketFactory.getDefault().createSocket();
            client.connect(new InetSocketAddress("localhost",port),50);
            require(client.isConnected() && client.getPort() == port);
            InputStream in = client.getInputStream();
            OutputStream out = client.getOutputStream();
            out.write(new byte[]{99, 1,-2,3,99},1,3);
            out.write(255);
            out.flush();
            client.shutdownOutput();
            require(client.isOutputShutdown());
            int a = in.read();
            int b = in.read();
            int c = in.read();
            require(a == 7 && b == 254 && c == -1);
            in.close();
            require(client.isClosed());
            show("duplex");
        });
        // accept() must not consume a preexisting LockSupport permit.
        LockSupport.unpark(Thread.currentThread());
        Socket peer = server.accept();
        LockSupport.park();
        require(peer.getLocalPort() == port && peer.getPort() != port);
        require(((InetSocketAddress)peer.getRemoteSocketAddress()).getAddress().isLoopbackAddress());
        server.close();
        InputStream in = peer.getInputStream();
        byte[] data = new byte[8];
        require(in.available() == 4 && in.read(data,3,0) == 0);
        require(in.read(data,1,3) == 3 && data[1] == 1 && data[2] == -2 && data[3] == 3);
        require(in.read() == 255 && in.read() == -1);
        peer.getOutputStream().write(new byte[]{7,data[2]});
        ((Closeable)peer).close();
    }
}
class Attach extends Screen {
    boolean resumed;
    public void onResume() { super.onResume(); resumed=true; }
    void run() throws Exception {
        listen(0);
        int port=server.getLocalPort();
        start(() -> new Socket(ip,port).close());
        server.accept().close();
        server.close();
        show(resumed ? "resumed" : "early");
    }
}
class Synchronous extends Screen {
    Thread main;
    public void onCreate(Bundle state) {
        main=Thread.currentThread();
        super.onCreate(state);
        LockSupport.park();
        show("unblocked");
    }
    void run() throws Exception {
        listen(0);
        int port=server.getLocalPort();
        start(() -> new Socket(ip,port).close());
        server.accept().close();
        server.close();
        LockSupport.unpark(main);
    }
}
class Bounds extends Screen {
    void run() throws Exception {
        listen(0);
        int port = server.getLocalPort();
        int caught = 0;
        try { new ServerSocket(port,1,ip); } catch (BindException expected) { caught++; }
        Socket socket = new Socket(ip,port);
        try { new Socket(ip,port); } catch (ConnectException expected) { caught++; }
        Socket peer = server.accept();
        byte[] data = new byte[65536];
        data[0] = 42; data[65535] = 1;
        OutputStream out = socket.getOutputStream();
        InputStream in = peer.getInputStream();
        try { out.write(data,-1,2); } catch (IndexOutOfBoundsException expected) { caught++; }
        out.write(data);
        try { out.write(1); } catch (SocketException expected) { caught++; }
        require(in.available() == 65536);
        require(in.read(data,0,65535) == 65535);
        out.write(new byte[]{2,3});
        require(in.read(data) == 3 && data[0] == 1 && data[1] == 2 && data[2] == 3);
        peer.shutdownInput();
        try { out.write(1); } catch (IOException expected) { caught++; }
        socket.close();
        peer.close();
        server.close();
        for (int i = 0; i < 24; i++) {
            ServerSocket s = new ServerSocket(port,1,ip);
            Socket c = new Socket(ip,port);
            s.close();
            require(c.getInputStream().read() == -1);
            c.close();
        }
        show("bounds " + caught);
    }
}
class Timed extends Screen {
    void run() throws Exception {
        listen(0);
        server.setSoTimeout(25);
        try { server.accept(); }
        catch (SocketTimeoutException expected) {
            Socket socket = new Socket(ip,server.getLocalPort());
            Socket peer = server.accept();
            socket.setSoTimeout(20);
            try { socket.getInputStream().read(); }
            catch (InterruptedIOException timed) { show("timed"); }
            socket.close(); peer.close(); server.close();
        }
    }
}
class Closed extends Screen {
    void run() throws Exception {
        listen(0);
        start(() -> server.close());
        try { server.accept(); }
        catch (SocketException expected) { show("closed"); }
    }
}
class Producer extends Screen {
    void run() throws Exception {
        BlockingQueue<String> q = new LinkedBlockingDeque<>();
        CountDownLatch done = new CountDownLatch(2);
        start(() -> {
            q.add("first");
            q.offer("second");
            done.countDown();
        });
        LockSupport.unpark(Thread.currentThread());
        require("first".equals(q.poll(200,TimeUnit.MILLISECONDS)));
        LockSupport.park();
        require("second".equals(q.take()) && done.getCount() == 1);
        start(() -> done.countDown());
        done.await();
        require(done.await(0,TimeUnit.SECONDS) && done.getCount() == 0);
        Thread running = Thread.currentThread();
        start(() -> running.interrupt());
        try { q.take(); }
        catch (InterruptedException expected) {
            require(!running.isInterrupted());
            show("producer");
        }
    }
}
class Expire extends Screen {
    void run() throws Exception {
        LinkedBlockingDeque<String> q = new LinkedBlockingDeque<>();
        CountDownLatch latch = new CountDownLatch(1);
        require(q.pollLast(1001,TimeUnit.MICROSECONDS) == null);
        require(!latch.await(8,TimeUnit.MILLISECONDS));
        start(() -> { q.addFirst("a"); q.addLast("b"); });
        require("b".equals(q.takeLast()) && "a".equals(q.takeFirst()));
        show("expired");
    }
}
class Cleartext extends Screen {
    void run() throws Exception {
        android.security.NetworkSecurityPolicy policy = android.security.NetworkSecurityPolicy.getInstance();
        require(!policy.isCleartextTrafficPermitted() && !policy.isCleartextTrafficPermitted("localhost.invalid"));
        show((policy.isCleartextTrafficPermitted("localhost") ? "name" : "-")
            + "/" + (policy.isCleartextTrafficPermitted("127.0.0.1") ? "ip" : "-"));
    }
}
class Listen extends Screen {
    void run() throws Exception {
        try { listen(41583); }
        catch (SecurityException denied) { show("denied"); return; }
        show("listening");
        server.accept();
    }
}
class Connect extends Screen {
    void run() throws Exception {
        try { new Socket(ip,41583); }
        catch (SecurityException denied) { show("denied"); }
        catch (ConnectException refused) { show("refused"); }
    }
}
`

const prebuilt = process.env.WEB_SIM_TEST_LOCAL_SOCKET_DEX
const options = prebuilt ? {} : sdkTest
let dex
function open(t,activity,allow=true,network) {
  dex ??= prebuilt ? readFileSync(prebuilt) : compileJava(source)
  const labels = []
  const guest = openDex(dex,{
    android:{activity,target:35,permissions:allow ? ['android.permission.INTERNET'] : []},
    bundle:'example.loopback',title:'Sockets',
  },{
    measure:(s,z)=>s.length*z/2,box(){},control(){},label:s=>labels.push(s),
  },undefined,network)
  t.after(()=>guest.close())
  guest.connectivity(false,false)
  guest.configure(phone,false)
  return {guest,draw(){ labels.length=0; guest.render(); return labels.join(' ') }}
}

test('guest address lookup accepts only the local IPv4 name and literal',options,t=>{
  assert.equal(open(t,'Addresses').draw(),'denied 10')
})
test('a parked guest listener and client exchange bytes and EOF while offline',options,t=>{
  assert.equal(open(t,'Duplex').draw(),'duplex')
})
test('socket workers wait for the first window unless the main thread needs them',options,t=>{
  assert.equal(open(t,'Attach').draw(),'resumed')
  assert.equal(open(t,'Synchronous').draw(),'unblocked')
})
test('guest socket bounds, FIFO wrap, pending close and port reuse',options,t=>{
  assert.equal(open(t,'Bounds').draw(),'bounds 5')
})
test('guest server close unblocks accept',options,t=>{
  assert.equal(open(t,'Closed').draw(),'closed')
})
test('guest accept and read deadlines use the worker scheduler',options,t=>{
  let now=1000
  t.mock.method(performance,'now',()=>now)
  const {guest,draw}=open(t,'Timed')
  assert.equal(draw(),'waiting')
  assert.equal(guest.wakeDelay(),25)
  now+=25
  assert.equal(guest.wake(),true)
  assert.equal(guest.wakeDelay(),20)
  now+=20
  assert.equal(guest.wake(),true)
  assert.equal(draw(),'timed')
  assert.equal(guest.wakeDelay(),0)
})
test('guest sockets require INTERNET and ports never cross VM boundaries',options,t=>{
  const first=open(t,'Listen')
  assert.equal(first.draw(),'listening')
  assert.equal(open(t,'Connect').draw(),'refused')
  assert.equal(open(t,'Listen',false).draw(),'denied')
  assert.equal(open(t,'Connect',false).draw(),'denied')
  assert.equal(first.draw(),'listening')
})

test('a blocking deque and latch let the producer run and preserve interrupt semantics',options,t=>{
  assert.equal(open(t,'Producer').draw(),'producer')
})
test('timed queue polls and latch waits expire once against the original deadline',options,t=>{
  let now=1000
  t.mock.method(performance,'now',()=>now)
  const {guest,draw}=open(t,'Expire')
  assert.equal(guest.wakeDelay(),2)
  now+=2
  assert.equal(guest.wake(),true)
  assert.equal(guest.wakeDelay(),8)
  now+=8
  assert.equal(guest.wake(),true)
  assert.equal(draw(),'expired')
  assert.equal(guest.wakeDelay(),0)
})
test('cleartext policy requires verified exact names and INTERNET',options,t=>{
  for (const [mask,result] of [[0,'-/-'],[1,'name/-'],[2,'-/ip'],[3,'name/ip'],[4,'-/-']]) {
    assert.equal(open(t,'Cleartext',true,{verifiedBaseConfig:true,localHttp:mask}).draw(),result)
  }
  assert.equal(open(t,'Cleartext',true,{verifiedBaseConfig:false,localHttp:3}).draw(),'-/-')
  assert.equal(open(t,'Cleartext',false,{verifiedBaseConfig:true,localHttp:3}).draw(),'-/-')
})
