import assert from "node:assert/strict";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { toolFolders } from "../src/reach.ts";
import { putFiles, setup } from "./setup.ts";

test("a program on the PATH opens what belongs to it, and not the person's folder around it", (t) => {
  const { home } = setup(t);
  const program = process.platform === "win32" ? "go.exe" : "go";
  putFiles(home, { [`sdk/go/bin/${program}`]: "", "sdk/go/src/runtime/a.go": "", "ruby/bin/ruby": "", "ruby/lib/set.rb": "", [`Documents/bin/${program}`]: "", "Documents/plan.txt": "", ".cargo/config.toml": "", ".cargo/credentials.toml": "" });
  const onPath = ["sdk/go/bin", "ruby/bin", "Documents/bin", "gone/bin"].map((folder) => join(home, folder));
  const open = toolFolders({ HOME: home, USERPROFILE: home, PATH: [...onPath, "relative"].join(delimiter) });
  assert.deepEqual(open.toSorted(), [".cargo/config.toml", "Documents/bin", "ruby/bin", "ruby/lib", "sdk/go", "sdk/go/bin"].map((path) => join(home, path)));
});
