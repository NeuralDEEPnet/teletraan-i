# Starts the installed app on a Mac, ends it at every moment of its start, and looks closer when it stays.
import re, os, subprocess, time, signal, shutil, sys
home = os.environ["HOME"]; steps = home + "/steps.log"; name = "Teletraan I.app/Contents/MacOS/Electron"; binary = home + "/Applications/" + name
def out(command, limit=25):
    try: return subprocess.run(command, shell=True, capture_output=True, text=True, timeout=limit).stdout
    except Exception as e: return str(e)
there = lambda: subprocess.run(["pgrep", "-f", name], capture_output=True, text=True).stdout.split()
offset = int(sys.argv[1]) * 0.013; began = time.time(); bad = 0; shown = 0; i = 0
busy = [subprocess.Popen(["sh", "-c", "while :; do :; done"]) for _ in range(3 if sys.argv[1] != "1" else 2)]
while time.time() - began < 480 and bad < 3:
    delay = (i * 0.04) % 2.4 + offset + (4 if sys.argv[1] == "3" else 0); i += 1
    shutil.rmtree(home + "/Library/Application Support/Teletraan I", ignore_errors=True); open(steps, "w").close()
    p = subprocess.Popen([binary, "."], stdout=subprocess.DEVNULL, stderr=open(home + "/err.log", "w"), env={**os.environ, "TELETRAAN_FROM_TERMINAL": "1"}, start_new_session=True)
    time.sleep(delay); p.send_signal(signal.SIGTERM); t = time.time(); looked = ""
    try: code = p.wait(5)
    except subprocess.TimeoutExpired:
        looked = out(f"sudo sample {p.pid} 1 -mayDie")
        try: code = p.wait(15)
        except subprocess.TimeoutExpired: code = None
    text = open(steps).read(); last = [l for l in open(steps).read().split("\n") if l and "alive" not in l]
    print(f"== {delay:.2f}: {'STAYS' if code is None else f'ended {code}'} after {time.time() - t:.1f} s, {len(last)} steps, last: {last[-1] if last else ''}", flush=True)
    if "UNCAUGHT" in text: print(text, flush=True)
    if looked and (code is None or shown < 3):
        shown += 1; main = looked.split("Thread_")
        for part in main[1:]:
            lines = part.split("\n"); names = [re.sub(r"^[\s+!:|]*\d+ ", "", l.split("  (in ")[0])[:80] for l in lines[1:] if "  (in " in l]
            print("   ", lines[0][:60], "|", " < ".join(names[::-1][:16]), flush=True)
    if code is None:
        bad += 1
        print(open(steps).read(), open(home + "/err.log").read()[-2000:], flush=True)
        p.send_signal(signal.SIGTERM); time.sleep(3); print("after a second SIGTERM:", p.poll(), open(steps).read()[-400:], flush=True)
        p.kill(); p.wait()
    time.sleep(.2)
    for one in there(): print("left behind", one); os.kill(int(one), signal.SIGKILL)
for b in busy: b.kill()
