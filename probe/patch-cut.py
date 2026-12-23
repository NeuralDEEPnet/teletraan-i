def edit(p, pairs):
    s = open(p, encoding="utf8").read()
    for a, b in pairs:
        assert s.count(a) == 1, (p, s.count(a), a); s = s.replace(a, b)
    open(p, "w", encoding="utf8", newline="\n").write(s)
edit("test/disturbed.test.ts", [
('''      await ended;
    };
    return { ended, cut };''', '''      await ended;
      console.log("CUT", child.pid, isWindows ? spawnSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \\"name='git.exe'\\" | ForEach-Object { \\"$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)\\" }"]).stdout.toString().split(/\\r?\\n/).filter((line) => /update-ref/.test(line)).join(" ; ") : "");
    };
    return { ended, cut };'''),
('''    const third = await createWorkspace(folder, "plover-1", join(folder, "../copies"));
''', '''    const store = second.commonDir;
    const show = (when: string) => console.log("STORE", when, readdirSync(store).join(" "), "|", git(store, "for-each-ref", "--format=%(refname) %(objectname:short) %(subject)").replaceAll("\\n", ", "), "|", readdirSync(store).filter((name) => /^(work|kept)-/.test(name)).map((name) => readdirSync(join(store, name)).join(" ")).join(" + "));
    show("before");
    const third = await createWorkspace(folder, "plover-1", join(folder, "../copies"));
    show("after");
'''),
])
edit("src/bring.ts", [("    await restore().catch(async () => lost.push(", "    await restore().catch(async (error) => (console.log('LOST', name, error?.stack), lost.push("), 
("`${name}, a link to ${await contentOf(project.store, now.blob)}` : name));", "`${name}, a link to ${await contentOf(project.store, now.blob)}` : name)));")])
