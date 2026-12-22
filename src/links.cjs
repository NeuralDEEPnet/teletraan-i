// A container of Windows refuses junctions, the kind of link that npm, pnpm and Yarn make between packages. Links to
// folders work there, so this has Node make those. It runs at the start of any version of Node that a project uses.
const fs = require("fs");

const { symlink, symlinkSync, promises } = fs;
const promised = promises.symlink;
const kind = (type) => (type === "junction" ? "dir" : type);

fs.symlink = (target, path, type, ...rest) => symlink(target, path, kind(type), ...rest);
fs.symlinkSync = (target, path, type) => symlinkSync(target, path, kind(type));
promises.symlink = (target, path, type) => promised(target, path, kind(type));
require("module").syncBuiltinESMExports();
