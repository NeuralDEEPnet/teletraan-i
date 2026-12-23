def edit(p, pairs):
    s = open(p, encoding="utf8").read()
    for a, b in pairs:
        assert s.count(a) == 1, (p, s.count(a), a); s = s.replace(a, b)
    open(p, "w", encoding="utf8", newline="\n").write(s)
edit("test/disturbed.test.ts", [
('''      await ended;
    };
    return { ended, cut };''', '''      await ended;
      if (isWindows) console.log("CUT", spawnSync("powershell", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "name='git.exe'" | Where-Object { $_.CommandLine -like '*${folder.split("\\\\").at(-2)}*' } | ForEach-Object { "LEFT $($_.ProcessId) $($_.ParentProcessId) $((Get-Date) - $_.CreationDate) $($_.CommandLine.Substring($_.CommandLine.Length - 150))" }`]).stdout.toString().replaceAll("\\r\\n", " ; "));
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
