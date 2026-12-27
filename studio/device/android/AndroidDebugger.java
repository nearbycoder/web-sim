import com.sun.jdi.*;
import com.sun.jdi.connect.AttachingConnector;
import com.sun.jdi.event.*;
import com.sun.jdi.request.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.LinkedBlockingQueue;

/**
 * Small JDI adapter for an already running ART VM. Only the event loop
 * manipulates the VM. The input thread also detaches us if Studio goes away.
 */
public final class AndroidDebugger {
    private record Point(String path, int line) {}
    private final List<Point> points = new ArrayList<>();
    private final Set<Point> bound = new HashSet<>();
    private final Set<Location> installed = new HashSet<>();
    private final Set<String> packages = new HashSet<>();
    private final Set<String> classes = new HashSet<>();
    private final LinkedBlockingQueue<String> commands = new LinkedBlockingQueue<>();
    private final VirtualMachine vm;
    private final EventRequestManager requests;
    private final String app;
    private ThreadReference paused;
    private StepRequest step;

    public static void main(String[] args) {
        try {
            AttachingConnector connector = Bootstrap.virtualMachineManager().attachingConnectors().stream()
                .filter(c -> c.name().equals("com.sun.jdi.SocketAttach")).findFirst().orElseThrow();
            var options = connector.defaultArguments();
            options.get("hostname").setValue("127.0.0.1");
            options.get("port").setValue(args[0]);
            options.get("timeout").setValue("8000");
            VirtualMachine vm = connector.attach(options);
            try {
                new AndroidDebugger(vm, args).run();
            } catch (VMDisconnectedException disconnected) {
                // The application exited or the device went away.
            } finally {
                // Dispose releases debugger suspensions without terminating the app.
                try { vm.dispose(); } catch (VMDisconnectedException ignored) {}
            }
        } catch (Exception e) {
            send("error", "Android debugging failed (" + e + "). Check the debuggable build and close any other debugger.");
        }
    }

    private AndroidDebugger(VirtualMachine vm, String[] args) {
        this.vm = vm;
        requests = vm.eventRequestManager();
        app = args[1];
        packages.add(app + ".");
        for (int i = 2; i < args.length; i += 2) {
            String path = args[i];
            points.add(new Point(path, Integer.parseInt(args[i + 1])));
            int slash = path.lastIndexOf('/');
            String name = path.substring(slash + 1, path.lastIndexOf('.'));
            classes.add(name);
            if (path.endsWith(".kt")) classes.add(name + "Kt");
            if (slash >= 0) {
                String dir = path.substring(0, slash).replaceFirst("^.*(?:java|kotlin)/", "");
                if (dir.contains("/")) packages.add(dir.replace('/', '.') + ".");
            }
        }
    }

    private void run() throws Exception {
        Thread.ofPlatform().daemon().start(() -> {
            try (var input = new BufferedReader(new InputStreamReader(System.in))) {
                String action;
                while ((action = input.readLine()) != null) commands.add(action);
            } catch (IOException ignored) {
                // The parent closed the input pipe.
            } finally {
                commands.add("stop");
            }
        });
        if (!points.isEmpty()) install();
        int pending = points.size() - bound.size();
        String message = "Attached to " + app + ".";
        if (!points.isEmpty()) message += " " + bound.size() + (bound.size() == 1 ? " breakpoint set." : " breakpoints set.");
        if (pending > 0) message += " " + pending + " pending. Check the class has loaded and the line contains executable code.";
        send("ready", message);
        while (true) {
            String action;
            while ((action = commands.poll()) != null) {
                switch (action) {
                    case "stop" -> { return; }
                    case "pause" -> { if (paused == null) pause(); }
                    case "step", "resume" -> { if (paused != null) resume(action.equals("step")); }
                }
            }
            EventSet events = vm.eventQueue().remove(50);
            if (events == null) continue;
            LocatableEvent hit = null;
            for (Event event : events) {
                if (event instanceof VMDisconnectEvent || event instanceof VMDeathEvent) return;
                if (event instanceof ClassPrepareEvent prepared) bind(prepared.referenceType());
                if (event instanceof BreakpointEvent breakpoint) hit = breakpoint;
                if (event instanceof StepEvent next && hit == null) hit = next;
            }
            if (hit != null && paused == null) {
                stopped(hit.thread(), hit instanceof BreakpointEvent ? "Breakpoint" : "Step");
            } else {
                events.resume();
            }
        }
    }

    private void install() {
        vm.suspend();
        try {
            // Subscribe before walking loaded types so a lazy class cannot race
            // the initial scan. Include nested classes from the same source file.
            for (String prefix : packages) {
                ClassPrepareRequest prepare = requests.createClassPrepareRequest();
                prepare.addClassFilter(prefix + "*");
                prepare.setSuspendPolicy(EventRequest.SUSPEND_ALL);
                prepare.enable();
            }
            for (ReferenceType type : vm.allClasses()) {
                String name = type.name();
                String simple = name.substring(name.lastIndexOf('.') + 1);
                int nested = simple.indexOf('$');
                if ((packages.stream().anyMatch(name::startsWith)
                        || classes.contains(nested < 0 ? simple : simple.substring(0, nested))) && type.isPrepared())
                    bind(type);
            }
        } finally {
            vm.resume();
        }
    }

    private String source(ReferenceType type) {
        String file;
        try { file = type.sourceName(); }
        catch (AbsentInformationException missing) { return ""; }
        String name = type.name();
        String qualified = name.substring(0, name.lastIndexOf('.') + 1).replace('.', '/') + file;
        for (Point point : points) {
            String path = point.path;
            if (path.equals(qualified) || path.endsWith("/" + qualified) || qualified.endsWith("/" + path)
                    || path.equals("android/" + file))
                return path;
        }
        return file;
    }

    private void bind(ReferenceType type) {
        // A project source can share a basename with a framework class.
        if (type.classLoader() == null) return;
        String file = source(type);
        for (Point point : points) {
            if (!file.equals(point.path)) continue;
            try {
                for (Location location : type.locationsOfLine(point.line)) {
                    if (!installed.add(location)) continue;
                    BreakpointRequest request = requests.createBreakpointRequest(location);
                    request.setSuspendPolicy(EventRequest.SUSPEND_ALL);
                    request.enable();
                    bound.add(point);
                }
            } catch (AbsentInformationException missing) {
                send("log", "No line information for " + file + ". Build with debug metadata.");
            }
        }
    }

    private void pause() throws IncompatibleThreadStateException {
        vm.suspend();
        List<ThreadReference> threads = vm.allThreads();
        ThreadReference main = threads.stream().filter(t -> t.name().equals("main")).findFirst()
            .orElseGet(threads::getFirst);
        stopped(main, "Paused");
    }

    private void resume(boolean next) {
        if (next) {
            step = requests.createStepRequest(paused, StepRequest.STEP_LINE, StepRequest.STEP_OVER);
            step.addCountFilter(1);
            step.setSuspendPolicy(EventRequest.SUSPEND_ALL);
            step.enable();
        }
        paused = null;
        vm.resume();
        send("running", next ? "Stepping over" : "Running");
    }

    private void stopped(ThreadReference thread, String reason) throws IncompatibleThreadStateException {
        if (step != null) {
            requests.deleteEventRequest(step);
            step = null;
        }
        paused = thread;
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("type", "paused");
        event.put("message", reason + " on " + thread.name());
        event.put("thread", thread.name());
        event.put("threads", vm.allThreads().stream().limit(128).map(ThreadReference::name).toList());
        List<String> stack = new ArrayList<>();
        Map<String, String> locals = new LinkedHashMap<>();
        int depth = Math.min(32, thread.frameCount());
        if (depth > 0) {
            List<StackFrame> frames = thread.frames(0, depth);
            for (StackFrame frame : frames) {
                Location loc = frame.location();
                String file = source(loc.declaringType());
                String method = loc.declaringType().name() + "." + loc.method().name();
                String position = loc.method().isNative() ? "native" : file;
                if (loc.lineNumber() > 0) position += ":" + loc.lineNumber();
                stack.add(position.isEmpty() ? method : method + " (" + position + ")");
            }
            StackFrame top = frames.getFirst();
            Location loc = top.location();
            String file = source(loc.declaringType());
            if (!file.isEmpty() && loc.lineNumber() > 0) {
                event.put("path", file);
                event.put("line", loc.lineNumber());
            }
            if (!loc.method().isNative()) {
                try {
                    ObjectReference receiver = top.thisObject();
                    if (receiver != null) locals.put("this", display(receiver));
                    for (LocalVariable var : top.visibleVariables()) {
                        if (locals.size() >= 128) break;
                        try { locals.put(var.name(), display(top.getValue(var))); }
                        catch (InternalException | ObjectCollectedException unavailable) {
                            locals.put(var.name(), "<unavailable>");
                        }
                    }
                } catch (AbsentInformationException missing) {
                    send("log", "Local names are unavailable in this frame. Build with debug metadata.");
                }
            }
        }
        event.put("stack", stack);
        event.put("locals", locals);
        System.out.println(json(event));
    }

    // Inspect mirrors only. Never invoke application methods (even toString)
    // while the process is stopped.
    private static String display(Value value) {
        if (value instanceof StringReference string) {
            String text = string.value();
            return json(text.length() > 512 ? text.substring(0, 512) + "…" : text);
        }
        if (value instanceof ArrayReference array) return array.referenceType().name() + " length=" + array.length();
        if (value instanceof ObjectReference obj) return obj.referenceType().name() + "@" + Long.toHexString(obj.uniqueID());
        return String.valueOf(value);
    }

    private static void send(String type, String message) {
        System.out.println(json(Map.of("type", type, "message", message)));
    }

    // One JSON record per line, including for app strings and thread names
    // containing quotes, tabs, line breaks or other control characters.
    private static String json(Object value) {
        if (value instanceof Number) return value.toString();
        if (value instanceof Map<?, ?> map) {
            var out = new StringJoiner(",", "{", "}");
            map.forEach((k, v) -> out.add(json(k) + ":" + json(v)));
            return out.toString();
        }
        if (value instanceof List<?> list) {
            var out = new StringJoiner(",", "[", "]");
            list.forEach(item -> out.add(json(item)));
            return out.toString();
        }
        var out = new StringBuilder("\"");
        for (char c : value.toString().toCharArray()) {
            if (c == '"' || c == '\\') out.append('\\').append(c);
            else if (c < ' ' || Character.isSurrogate(c)) out.append(String.format("\\u%04x", (int)c));
            else out.append(c);
        }
        return out.append('"').toString();
    }
}
