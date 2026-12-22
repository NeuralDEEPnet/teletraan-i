p = "test/app.test.ts"; s = open(p, encoding="utf8").read()
old = '''await again.locator(".next button", { hasText: "Carry on with: Renew the page" }).click();'''
assert s.count(old) == 1
s = s.replace(old, '''await again.locator(".next button", { hasText: "Carry on with: Renew the page" }).click({ timeout: 8000 }).catch(async (error) => {
      const { readdirSync } = await import("node:fs");
      console.log("PAGE", JSON.stringify(await again.locator("body").innerText()));
      for (const name of readdirSync(join(home, ".teletraan"), { recursive: true }) as string[]) if (/json/.test(name) && !/node_modules/.test(name)) console.log("FILE", name, readFileSync(join(home, ".teletraan", name), "utf8").slice(-1500));
      await again.waitForTimeout(6000);
      console.log("LATER", JSON.stringify(await again.locator(".next").innerText().catch(String)));
      throw error;
    });''').replace('const { start, repo } = await open(t, "hang");', 'const { start, repo, home } = await open(t, "hang");')
open(p, "w", encoding="utf8", newline="\\n" if False else "\n").write(s)
