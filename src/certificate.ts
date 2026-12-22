import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from "node:crypto";

// Node can read certificates but not make them, so this writes one in DER: a type, a length, and the content.
const der = (type: number, ...parts: Uint8Array[]): Buffer => {
  const content = Buffer.concat(parts);
  const { length } = content;
  const size = length < 128 ? [length] : length < 256 ? [0x81, length] : [0x82, length >> 8, length & 255];
  return Buffer.concat([Buffer.from([type, ...size]), content]);
};
const list = (...parts: Uint8Array[]) => der(0x30, ...parts);
const id = (hex: string) => der(0x06, Buffer.from(hex, "hex"));
const yes = der(0x01, Buffer.from([255]));

const ecdsaWithSha256 = list(id("2a8648ce3d040302"));
const nameOf = (text: string) => list(der(0x31, list(id("550403"), der(0x0c, Buffer.from(text)))));
/** As YYMMDDHHMMSSZ. */
const time = (days: number) => der(0x17, Buffer.from(new Date(Date.now() + days * 86_400_000).toISOString().replace(/^\d\d|\D|\d{3}Z$/g, "") + "Z"));
const extension = (hex: string, content: Uint8Array, isCritical = false) => list(id(hex), ...(isCritical ? [yes] : []), der(0x04, content));

const encoded = (key: KeyObject) => key.export({ type: "spki", format: "der" });
const fingerprint = (key: KeyObject) => createHash("sha256").update(encoded(key)).digest().subarray(0, 20);

function write(subject: string, key: KeyObject, issuer: string, issuerKey: KeyObject, extensions: Buffer[]): string {
  const content = list(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([1]), randomBytes(15)),
    ecdsaWithSha256,
    nameOf(issuer),
    list(time(-1), time(365)),
    nameOf(subject),
    encoded(key),
    der(0xa3, list(...extensions)),
  );
  return new X509Certificate(list(content, ecdsaWithSha256, der(0x03, Buffer.from([0]), sign("sha256", content, issuerKey)))).toString();
}

/**
 * Makes a certificate for these hosts and the authority behind it, as PEM. Nobody can ever make another one with that
 * authority, because its key is not kept.
 */
export function certify(hosts: string[]): { key: string; certificate: string; authority: string } {
  const [root, leaf] = [0, 1].map(() => generateKeyPairSync("ec", { namedCurve: "P-256" })) as [Pair, Pair];
  const issuer = "Teletraan I package gate";
  const authority = write(issuer, root.publicKey, issuer, root.privateKey, [
    extension("551d13", list(yes), true), // It is an authority,
    extension("551d0f", Buffer.from([3, 2, 1, 6]), true), // and only that.
    extension("551d0e", der(0x04, fingerprint(root.publicKey))),
  ]);
  const certificate = write(hosts[0]!, leaf.publicKey, issuer, root.privateKey, [
    extension("551d13", list(), true),
    extension("551d0f", Buffer.from([3, 2, 7, 128]), true), // For signatures,
    extension("551d25", list(id("2b06010505070301"))), // by a server,
    extension("551d11", list(...hosts.map((host) => der(0x82, Buffer.from(host))))), // with these names.
    extension("551d0e", der(0x04, fingerprint(leaf.publicKey))),
    extension("551d23", list(der(0x80, fingerprint(root.publicKey)))),
  ]);
  return { key: leaf.privateKey.export({ type: "pkcs8", format: "pem" }).toString(), certificate, authority };
}

type Pair = { publicKey: KeyObject; privateKey: KeyObject };
