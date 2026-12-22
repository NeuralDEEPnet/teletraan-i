// The gate alone in a program of its own, which says what it sees.
import { mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { openGate } from "../src/gate.ts"; const gate = await openGate(); const certificates = join(mkdtempSync(join(tmpdir(), "gate-")), "all.pem"); writeFileSync(certificates, gate.authorities); console.log(JSON.stringify({ port: gate.port, certificates })); setInterval(() => {}, 1000);
