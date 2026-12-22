# Starts the installed app on a Mac as a person would, ends it like a system that shuts down, and looks closer when it stays.
import os, subprocess, time, signal, glob, shutil
home = os.environ["HOME"]; steps = home + "/steps.log"
def out(command, limit=25):
    try: return subprocess.run(command, shell=True, capture_output=True, text=True, timeout=limit).stdout
    except Exception as e: return str(e)
there = lambda: subprocess.run(["pgrep", "-f", "Teletraan I.app/Contents/MacOS/Electron"], capture_output=True, text=True).stdout.split()
bad = 0
for i in range(int(os.environ.get("ROUNDS", "14"))):
    shutil.rmtree(home + "/Library/Application Support/Teletraan I", ignore_errors=True)
    if i % 2 == 0: shutil.rmtree(home + "/.teletraan", ignore_errors=True)
    open(steps, "w").close()
    t = time.time(); subprocess.run(["teletraan", "app", "."], timeout=30); shown = time.time() - t
    time.sleep([0, 0, .3, .6, 1, 2, 4][i % 7])
    pid = there()
    t = time.time(); subprocess.run(["pkill", "-f", "Teletraan I.app/Contents/MacOS/Electron"])
    while there() and time.time() - t < 30: time.sleep(.2)
    left = there()
    print(f"== round {i}: started in {shown:.1f} s, was {pid}, {'STAYS' if left else 'ended'} after {time.time() - t:.1f} s", flush=True)
    if left:
        bad += 1
        print(open(steps).read(), flush=True); print(open(home + "/.teletraan/app.log").read()[-2000:], flush=True)
        print(out("ps -axo pid,ppid,pgid,stat,etime,command | grep -v '/System\\|/usr/libexec\\|/usr/sbin' | tail -30 | cut -c1-220"), flush=True)
        for one in left[:1]: print(out(f"sudo sample {one} 1 -mayDie")[:9000], flush=True)
        for one in left: os.kill(int(one), signal.SIGKILL)
        time.sleep(1)
        if bad == 2: break
    elif i < 2: print(open(steps).read(), flush=True)
