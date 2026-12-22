// The gate alone in a program of its own, which says what it sees.
import { openGate } from "../src/gate.ts"; const gate = await openGate(); console.log(JSON.stringify({ port: gate.port, certificates: gate.certificates }));
