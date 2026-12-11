import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outFile = path.join(__dirname, "build", "index.js");
const exampleFile = path.join(__dirname, "example", "plugin.js");

const banner = `(function(root, factory) {
  if (typeof module === "object" && typeof exports === "object") {
    module.exports = factory(require("react"));
  } else if (typeof define === "function" && define.amd) {
    define(["react"], factory);
  } else {
    var mod = factory(root.React);
    root.HierarchicalTagsPlugin = mod && mod.default ? mod.default : mod;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(__external_react__) {
  var require = function(id) {
    if (id === "react") return __external_react__;
    throw new Error("Cannot find module '" + id + "'");
  };
  var exports = {};
  var module = { exports: exports };`;

const footer = `  return module.exports;
});`;

esbuild.buildSync({
  entryPoints: [path.join(__dirname, "src", "index.jsx")],
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "es2020",
  jsx: "transform",
  minify: true,
  external: ["react"],
  banner: { js: banner },
  footer: { js: footer },
  outfile: outFile,
});

fs.copyFileSync(outFile, exampleFile);
