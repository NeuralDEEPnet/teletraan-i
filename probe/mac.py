# How the command line ends on a Mac when its window is closed.
import os, pty, sys, time, subprocess, tempfile, signal
root = os.getcwd(); node = subprocess.check_output(["which", "node"], text=True).strip()
def go(label, preload, fix):
    home = tempfile.mkdtemp(); repo = os.path.join(home, "things"); os.mkdir(repo); open(os.path.join(repo, "a.txt"), "w").write("a\n")
    log = os.path.join(home, "log.txt"); pre = os.path.join(home, "pre.mjs")
    open(pre, "w").write(f"""
import {{ appendFileSync }} from "node:fs"; import {{ once }} from "node:events";
const start = Date.now(); const log = (...x) => appendFileSync({log!r}, `${{Date.now() - start}} ${{x.join(" ")}}\\n`);
process.on("SIGHUP", () => log("SIGHUP")); process.on("exit", (code) => log("exit", code)); process.on("uncaughtExceptionMonitor", (e) => log("uncaught", e.stack));
for (const e of ["end", "close", "error"]) process.stdin.on(e, (x) => log("stdin", e, x?.message ?? ""));
process.stdout.on("error", (x) => log("stdout error", x.message));
setInterval(() => log("alive", process.getActiveResourcesInfo().join(" ")), 1000).unref();
""" + (f"""
import {{ inTurn }} from {("file://" + root + "/src/store.ts")!r}; import {{ setTimeout as sleep }} from "node:timers/promises";
void inTurn("here", async () => {{ await once(process, "SIGHUP"); log("begun"); await sleep(2000); log("written"); }});""" if preload else ""))
    env = {**os.environ, "HOME": home, "TERM": "xterm"}
    pid, window = pty.fork()
    if pid == 0: os.execve(node, [node, "--no-warnings", "--import", "file://" + pre, os.path.join(root, "src/cli.ts"), "--repo", repo], env)
    said = b""; t = time.time()
    while b"/help" not in said:
        try: said += os.read(window, 65536)
        except OSError as e: print(label, "read failed", e, said[-300:]); break
    print(f"== {label}: greeted after {time.time() - t:.1f} s", flush=True)
    if fix == "drain":
        end = time.time() + 6
        import select
        while time.time() < end:
            if select.select([window], [], [], 0.2)[0]: said += os.read(window, 65536)
    closer = time.time()
    if fix == "thread":
        import threading; threading.Thread(target=os.close, args=(window,), daemon=True).start()
    else: os.close(window)
    print(f"   close took {time.time() - closer:.2f} s", flush=True)
    gone = None
    for i in range(150):
        p, status = os.waitpid(pid, os.WNOHANG)
        if p: gone = (time.time() - closer, os.waitstatus_to_exitcode(status)); break
        time.sleep(0.1)
    print("   ended:", gone, flush=True)
    if not gone:
        subprocess.run("ps -axo pid,ppid,pgid,sess,tpgid,stat,wchan,command | grep -vE '/System|/usr/libexec|/usr/sbin' | tail -40 | cut -c1-200", shell=True); subprocess.run(["sample", str(pid), "1", "-mayDie"], timeout=30)
        subprocess.run(["lsof", "-p", str(pid), "-a", "-d", "0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25"]); os.kill(pid, signal.SIGKILL); os.waitpid(pid, 0)
    print("   " + open(log).read().replace("\n", "\n   "), flush=True)
for label, preload, fix in [("plain, closed at once", False, ""), ("plain, closed later", False, "drain"), ("with a merge underway", True, ""), ("with a merge underway, closed later", True, "drain")]: go(label, preload, fix)
