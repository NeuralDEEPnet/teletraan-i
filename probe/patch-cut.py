def edit(p, pairs):
    s = open(p, encoding="utf8").read()
    for a, b in pairs:
        assert s.count(a) == 1, (p, s.count(a), a); s = s.replace(a, b)
    open(p, "w", encoding="utf8", newline="\n").write(s)
edit("test/disturbed.test.ts", [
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

edit("src/bring.ts", [
("  if ((await halfDone()).length === 0) return undefined;\n", "  console.log('MEND', basename(top), basename(store), (await halfDone()).join(' '), (await readdir(store).catch((error) => [String(error)])).length);\n  if ((await halfDone()).length === 0) return undefined;\n"),
("      const plan = isOver ? undefined : await readPlan(work).catch(() => undefined);\n", "      const plan = isOver ? undefined : await readPlan(work).catch((error) => void console.log('NO PLAN', String(error)));\n      console.log('MEND', name, isOver, plan?.after, await gitIn(project, ['for-each-ref', '--format=%(refname) %(objectname) %(subject)']).then((text) => text.replaceAll('\\n', ', '), String), await gitIn(project, ['merge-base', '--is-ancestor', plan?.after ?? 'x', own]).then(() => 'IS IN', (error) => 'is not in ' + String(error).slice(0, 200)));\n"),
("        }).catch(() => {});\n        const { saved, lost }", "        }).catch((error) => console.log('COPY OUT', String(error)));\n        const { saved, lost }"),
])
