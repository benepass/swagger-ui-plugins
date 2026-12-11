"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const vm = require("node:vm");
const esbuild = require("esbuild");
const React = require("react");
const Im = require("immutable");

const PKG_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(PKG_DIR, "..", "..");

// Reference outputs recorded against css.escape@1.5.1 prior to removal.
const ESCAPE_TABLE = [
  { input: "", expected: "" },
  { input: null, expected: "" },
  { input: undefined, expected: "" },
  { input: 123, expected: "" },
  { input: "pet", expected: "pet" },
  { input: "operations-tag", expected: "operations-tag" },
  { input: "User Accounts", expected: "User_Accounts" },
  {
    input: "  leading and trailing spaces  ",
    expected: "leading_and_trailing_spaces",
  },
  { input: "multi   space\ttag", expected: "multi___space_tag" },
  { input: "123tag", expected: "\\31 23tag" },
  { input: "0", expected: "\\30 " },
  { input: "-1abc", expected: "-\\31 abc" },
  { input: "-", expected: "\\-" },
  { input: "--custom-var", expected: "--custom-var" },
  { input: "v1.2/users:list", expected: "v1\\.2\\/users\\:list" },
  { input: "Benefits | Schedules", expected: "Benefits_\\|_Schedules" },
  { input: "Benefits:Schedules", expected: "Benefits\\:Schedules" },
  { input: "café", expected: "café" },
  { input: "日本語タグ", expected: "日本語タグ" },
  { input: "🚀 Launch:v2", expected: "🚀_Launch\\:v2" },
  { input: "a#b.c[d]=e", expected: "a\\#b\\.c\\[d\\]\\=e" },
  { input: "foo\\bar\"baz'qux", expected: "foo\\\\bar\\\"baz\\'qux" },
];

function loadUtilsModule(cssGlobal) {
  const utilsPath = path.join(PKG_DIR, "src", "Utils.js");
  const source = fs.readFileSync(utilsPath, "utf8");
  const transformed = esbuild.transformSync(source, {
    loader: "js",
    format: "cjs",
    sourcefile: utilsPath,
  });

  const mod = { exports: {} };
  const context = vm.createContext({
    module: mod,
    exports: mod.exports,
    require,
    CSS: cssGlobal,
    URL,
  });
  vm.runInContext(transformed.code, context, { filename: utilsPath });
  return mod.exports;
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    "/usr/local/bin/google-chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  return candidates.find((bin) => fs.existsSync(bin)) || null;
}

function runNativeBrowserEscapeTable(chromeBin, cases) {
  return new Promise((resolve, reject) => {
    const utilsPath = path.join(PKG_DIR, "src", "Utils.js");
    const source = fs.readFileSync(utilsPath, "utf8");
    const transformed = esbuild.transformSync(source, {
      loader: "js",
      format: "cjs",
      sourcefile: utilsPath,
    });

    const html = `<!doctype html>
<html>
<head><meta charset="utf-8"></head>
<body>
<pre id="result"></pre>
<script>
const exports = {};
const module = { exports };
const require = (id) => {
  if (id === "@braintree/sanitize-url") return { sanitizeUrl: (u) => u };
  throw new Error("Unexpected require: " + id);
};
${transformed.code}
const cases = ${JSON.stringify(cases.map((c) => c.input))};
const actual = cases.map((input) => module.exports.escapeDeepLinkPath(input));
document.getElementById("result").textContent = JSON.stringify(actual);
</script>
</body>
</html>`;

    const server = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    });

    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      const url = `http://127.0.0.1:${port}/`;
      const child = spawn(
        chromeBin,
        [
          "--headless",
          "--no-sandbox",
          "--disable-gpu",
          "--disable-dev-shm-usage",
          "--disable-crash-reporter",
          "--dump-dom",
          url,
        ],
        { stdio: ["ignore", "pipe", "pipe"] }
      );

      let stdout = "";
      let settled = false;
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          child.kill("SIGKILL");
        } catch {}
        server.close(() => {
          if (err) reject(err);
          else resolve(value);
        });
      };

      const timer = setTimeout(() => {
        finish(new Error("Timed out waiting for headless Chrome DOM output"));
      }, 10000);

      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
        const match = stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/);
        if (match) {
          const decoded = match[1]
            .replace(/&quot;/g, '"')
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&amp;/g, "&");
          try {
            finish(null, JSON.parse(decoded));
          } catch (parseErr) {
            finish(parseErr);
          }
        }
      });

      child.on("error", (err) => finish(err));
      child.on("exit", (code) => {
        if (!settled) {
          finish(new Error(`Chrome exited (${code}) before producing result`));
        }
      });
    });
  });
}

function collectElements(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectElements(item, out);
    return out;
  }
  out.push(node);
  if (node.props && node.props.children) {
    collectElements(node.props.children, out);
  }
  return out;
}

describe("swagger-ui-plugin-hierarchical-tags", () => {
  describe("CSS.escape migration", () => {
    it("removes css.escape import and delegates escapeDeepLinkPath to native CSS.escape", () => {
      const utilsSource = fs.readFileSync(
        path.join(PKG_DIR, "src", "Utils.js"),
        "utf8"
      );
      assert.equal(utilsSource.includes("css.escape"), false);
      assert.equal(utilsSource.includes("CSS.escape("), true);

      const calls = [];
      const utils = loadUtilsModule({
        escape(value) {
          calls.push(value);
          return `escaped:${value}`;
        },
      });

      assert.equal(utils.escapeDeepLinkPath("User Accounts"), "escaped:User_Accounts");
      assert.equal(utils.escapeDeepLinkPath("  123 tag  "), "escaped:123_tag");
      assert.equal(utils.escapeDeepLinkPath("🚀 Launch:v2"), "escaped:🚀_Launch:v2");
      assert.equal(utils.escapeDeepLinkPath(null), "escaped:");
      assert.deepEqual(calls, ["User_Accounts", "123_tag", "🚀_Launch:v2", ""]);
    });

    it("matches css.escape@1.5.1 output in native browser CSS.escape across fixed tag names", async (t) => {
      const chromeBin = findChromeBinary();
      if (!chromeBin) {
        t.skip("Chrome/Chromium binary not available in this environment");
        return;
      }

      const actualOutputs = await runNativeBrowserEscapeTable(
        chromeBin,
        ESCAPE_TABLE
      );
      assert.equal(actualOutputs.length, ESCAPE_TABLE.length);

      for (let i = 0; i < ESCAPE_TABLE.length; i++) {
        const { input, expected } = ESCAPE_TABLE[i];
        assert.equal(
          actualOutputs[i],
          expected,
          `Mismatch for input ${JSON.stringify(input)}`
        );
      }
    });
  });

  describe("toolchain and dependency cleanup", () => {
    it("removes dropped dependencies, webpack/babel/lerna configs, and makes React a peerDependency", () => {
      const rootPkg = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")
      );
      const pkg = JSON.parse(
        fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8")
      );

      assert.equal(fs.existsSync(path.join(REPO_ROOT, "lerna.json")), false);
      assert.equal(
        fs.existsSync(path.join(REPO_ROOT, "package-lock.json")),
        false
      );
      for (const name of Object.keys({
        ...rootPkg.dependencies,
        ...rootPkg.devDependencies,
      })) {
        assert.equal(
          name === "lerna" || name.includes("babel"),
          false,
          `root package.json still declares ${name}`
        );
      }

      for (const dep of [
        "css.escape",
        "prop-types",
        "react-immutable-proptypes",
        "react",
      ]) {
        assert.equal(
          pkg.dependencies[dep],
          undefined,
          `${dep} still in dependencies`
        );
      }

      assert.ok(pkg.peerDependencies && pkg.peerDependencies.react);
      assert.ok(pkg.devDependencies && pkg.devDependencies.esbuild);
      for (const name of Object.keys(pkg.devDependencies)) {
        assert.equal(
          name.includes("babel") || name.includes("webpack"),
          false,
          `devDependencies still declares ${name}`
        );
      }

      for (const removedFile of [
        "webpack.config.js",
        "babel.config.js",
        ".babelrc",
        path.join("scripts", "build.sh"),
      ]) {
        assert.equal(
          fs.existsSync(path.join(PKG_DIR, removedFile)),
          false,
          `${removedFile} should be removed`
        );
      }
    });

    it("excludes dropped modules and legacy bundler wrappers from built bundles and keeps React external", () => {
      const bundlePaths = [
        path.join(PKG_DIR, "example", "plugin.js"),
        path.join(PKG_DIR, "build", "index.js"),
      ].filter((p) => fs.existsSync(p));

      assert.ok(bundlePaths.length > 0, "Expected at least one built bundle");

      for (const bundlePath of bundlePaths) {
        const content = fs.readFileSync(bundlePath, "utf8");
        for (const forbidden of [
          "css.escape",
          "prop-types",
          "react-immutable-proptypes",
          "ImPropTypes",
          "webpackUniversalModuleDefinition",
          "__webpack_require__",
          "@babel/runtime",
        ]) {
          assert.equal(
            content.includes(forbidden),
            false,
            `${path.relative(PKG_DIR, bundlePath)} still references ${forbidden}`
          );
        }
        assert.equal(
          content.includes('require("react")'),
          true,
          `${path.relative(PKG_DIR, bundlePath)} should keep react external`
        );
      }
    });
  });

  describe("plugin export and render smoke test", () => {
    it("exports plugin structure without propTypes and renders hierarchical tags", () => {
      const bundlePath = fs.existsSync(path.join(PKG_DIR, "build", "index.js"))
        ? path.join(PKG_DIR, "build", "index.js")
        : path.join(PKG_DIR, "example", "plugin.js");

      const loaded = require(bundlePath);
      const pluginFactory = loaded.default || loaded;
      assert.equal(typeof pluginFactory, "function");

      const plugin = pluginFactory();
      const { HierarchicalOperations, HierarchicalOperationTag, operations } =
        plugin.components;
      const OperationWrapperFactory = plugin.wrapComponents.operation;

      assert.equal(operations, HierarchicalOperations);
      assert.equal(HierarchicalOperations.propTypes, undefined);
      assert.equal(HierarchicalOperationTag.propTypes, undefined);

      const DummyOri = () => null;
      const readyToScrollCalls = [];
      const showCalls = [];
      const layoutActions = {
        show: (key, shown) => showCalls.push([key, shown]),
        readyToScroll: (key, ref) => readyToScrollCalls.push([key, ref]),
        scrollToElement: () => {},
        clearScrollTo: () => {},
      };
      const layoutSelectors = {
        currentFilter: () => false,
        isShown: () => true,
        getScrollToKey: () => null,
      };
      const WrappedOperation = OperationWrapperFactory(DummyOri, {
        layoutSelectors,
        layoutActions,
      });
      assert.equal(WrappedOperation.propTypes, undefined);

      const prevCSS = globalThis.CSS;
      // Deterministic CSS.escape stub matching our verified cases for Node render test.
      const lookup = new Map(
        ESCAPE_TABLE.filter((r) => typeof r.input === "string").map((r) => [
          r.input.trim().replace(/\s/g, "_"),
          r.expected,
        ])
      );
      globalThis.CSS = {
        escape: (s) => lookup.get(s) ?? s,
      };

      const taggedOps = Im.fromJS({
        "Benefits | Schedules": {
          tagDetails: { description: "Benefit schedules" },
          operations: [{ path: "/schedules", method: "get" }],
        },
        "123tag": {
          tagDetails: { description: "Numeric tag" },
          operations: [{ path: "/numeric", method: "post" }],
        },
        "🚀 Launch:v2": {
          tagDetails: { description: "Unicode tag" },
          operations: [{ path: "/launch", method: "get" }],
        },
      });

      const stubComponent = (name) => {
        const Comp = (props) => React.createElement("stub", { name, ...props });
        Comp.displayName = name;
        return Comp;
      };

      const getComponent = (name) => {
        if (name === "HierarchicalOperationTag") return HierarchicalOperationTag;
        return stubComponent(name);
      };

      const sharedProps = {
        specSelectors: {
          taggedOperations: () => taggedOps,
          url: () => "https://example.com/openapi.json",
          isOAS3: () => true,
        },
        specActions: {},
        oas3Actions: {},
        oas3Selectors: { selectedServer: () => "" },
        layoutSelectors,
        layoutActions,
        authActions: {},
        authSelectors: {},
        getConfigs: () => ({
          docExpansion: "list",
          deepLinking: true,
          hierarchicalTagSeparator: "|",
        }),
        getComponent,
        fn: { opsFilter: (ops) => ops },
      };

      try {
        const opsInstance = new HierarchicalOperations(sharedProps);
        const rootTagElement = opsInstance.render();
        assert.equal(rootTagElement.type, HierarchicalOperationTag);
        assert.equal(rootTagElement.props.isRoot, true);
        assert.deepEqual(Object.keys(rootTagElement.props.childTags), [
          "Benefits",
          "123tag",
          "🚀 Launch:v2",
        ]);
        assert.deepEqual(
          Object.keys(rootTagElement.props.childTags.Benefits.childTags),
          ["Schedules"]
        );

        const rootInstance = new HierarchicalOperationTag(rootTagElement.props);
        const topLevelWrapper = rootInstance.render();
        const topLevelTagEls = collectElements(topLevelWrapper).filter(
          (el) => el.type === HierarchicalOperationTag
        );
        assert.equal(topLevelTagEls.length, 3);

        // Render each top-level tag (and nested child tag under Benefits) and inspect escaped IDs.
        const renderedH4s = [];
        const renderTagTree = (tagEl) => {
          const inst = new HierarchicalOperationTag(tagEl.props);
          const tree = inst.render();
          for (const el of collectElements(tree)) {
            if (el.type === "h4") renderedH4s.push(el);
            if (el.type === HierarchicalOperationTag) renderTagTree(el);
          }
        };
        for (const el of topLevelTagEls) renderTagTree(el);

        const idByTag = Object.fromEntries(
          renderedH4s.map((h4) => [h4.props["data-tag"], h4.props.id])
        );
        assert.deepEqual(idByTag, {
          Benefits: "operations-tag-Benefits",
          "Benefits _ Schedules": "operations-tag-Benefits___Schedules",
          "123tag": "operations-tag-\\31 23tag",
          "🚀 Launch:v2": "operations-tag-🚀_Launch\\:v2",
        });

        // Clicking a tag header toggles its layout visibility.
        renderedH4s[0].props.onClick();
        assert.equal(showCalls.length, 1);
        assert.deepEqual(showCalls[0], [["operations-tag", "Benefits"], false]);

        // Smoke test OperationWrapper onLoad registration.
        const wrappedInstance = new WrappedOperation({
          operation: Im.fromJS({ tag: "Benefits", operationId: "listSchedules" }),
        });
        const wrappedTree = wrappedInstance.render();
        assert.equal(wrappedTree.type, "span");
        wrappedInstance.onLoad({ nodeType: 1 });
        assert.equal(readyToScrollCalls.length, 1);
        assert.deepEqual(readyToScrollCalls[0][0], [
          "operations",
          "Benefits",
          "listSchedules",
        ]);
      } finally {
        if (prevCSS === undefined) delete globalThis.CSS;
        else globalThis.CSS = prevCSS;
      }
    });

    it("loads as a browser script global using window.React without CommonJS globals", () => {
      const bundlePath = path.join(PKG_DIR, "example", "plugin.js");
      const code = fs.readFileSync(bundlePath, "utf8");
      const browserGlobal = { React };
      browserGlobal.globalThis = browserGlobal;
      browserGlobal.window = browserGlobal;

      vm.runInNewContext(code, browserGlobal, { filename: bundlePath });

      assert.equal(typeof browserGlobal.HierarchicalTagsPlugin, "function");
      const plugin = browserGlobal.HierarchicalTagsPlugin();
      assert.equal(typeof plugin.components.HierarchicalOperations, "function");
      assert.equal(typeof plugin.components.HierarchicalOperationTag, "function");
      assert.equal(typeof plugin.wrapComponents.operation, "function");
    });

    it("renders the full pet-store tag hierarchy identically to the webpack production baseline", () => {
      const bundlePath = fs.existsSync(path.join(PKG_DIR, "build", "index.js"))
        ? path.join(PKG_DIR, "build", "index.js")
        : path.join(PKG_DIR, "example", "plugin.js");

      const loaded = require(bundlePath);
      const pluginFactory = loaded.default || loaded;
      const { HierarchicalOperations, HierarchicalOperationTag } =
        pluginFactory().components;

      const petStore = JSON.parse(
        fs.readFileSync(path.join(PKG_DIR, "example", "pet-store.json"), "utf8")
      );
      const tagDetailsByName = new Map(
        (petStore.tags || []).map((t) => [t.name, t])
      );
      const opsByTag = {};
      for (const [opPath, methods] of Object.entries(petStore.paths || {})) {
        for (const [method, op] of Object.entries(methods)) {
          for (const tag of op.tags || ["default"]) {
            if (!opsByTag[tag]) {
              opsByTag[tag] = {
                tagDetails: tagDetailsByName.get(tag) || {},
                operations: [],
              };
            }
            opsByTag[tag].operations.push({ path: opPath, method, operation: op });
          }
        }
      }

      const renderToHtml = (node) => {
        if (node == null || typeof node === "boolean") return "";
        if (typeof node === "string" || typeof node === "number") {
          return String(node);
        }
        if (Array.isArray(node)) return node.map(renderToHtml).join("");
        if (typeof node === "object" && node.type) {
          if (typeof node.type === "function") {
            if (node.type.prototype && node.type.prototype.isReactComponent) {
              return renderToHtml(new node.type(node.props).render());
            }
            return renderToHtml(node.type(node.props));
          }
          const attrs = Object.entries(node.props || {})
            .filter(
              ([k, v]) =>
                k !== "children" &&
                v !== undefined &&
                v !== null &&
                typeof v !== "function"
            )
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => {
              if (Im.isImmutable(v)) v = JSON.stringify(v.toJS());
              else if (typeof v === "object") v = JSON.stringify(v);
              return `${k}=${JSON.stringify(String(v))}`;
            })
            .join(" ");
          const inner = renderToHtml(node.props ? node.props.children : null);
          return `<${node.type}${attrs ? " " + attrs : ""}>${inner}</${node.type}>`;
        }
        return String(node);
      };

      const stubComponent = (name) => {
        const Comp = (props) => React.createElement("stub-" + name, props);
        Comp.displayName = name;
        return Comp;
      };
      const getComponent = (name) =>
        name === "HierarchicalOperationTag"
          ? HierarchicalOperationTag
          : stubComponent(name);

      const prevCSS = globalThis.CSS;
      globalThis.CSS = {
        escape: (s) => String(s).replace(/([^a-zA-Z0-9_-])/g, "\\$1"),
      };

      try {
        const renderTree = (docExpansion) => {
          const opsInstance = new HierarchicalOperations({
            specSelectors: {
              taggedOperations: () => Im.fromJS(opsByTag),
              url: () => "https://docs.benepass.com/openapi.json",
              isOAS3: () => true,
            },
            oas3Selectors: { selectedServer: () => "https://api.benepass.com" },
            layoutSelectors: {
              currentFilter: () => false,
              isShown: () => docExpansion !== "none",
              getScrollToKey: () => null,
            },
            layoutActions: {
              show: () => {},
              readyToScroll: () => {},
              scrollToElement: () => {},
              clearScrollTo: () => {},
            },
            getConfigs: () => ({
              docExpansion,
              deepLinking: true,
              hierarchicalTagSeparator: "|",
            }),
            getComponent,
            fn: { opsFilter: (ops) => ops },
          });
          return renderToHtml(opsInstance.render());
        };

        const listHtml = renderTree("list");
        const noneHtml = renderTree("none");
        assert.ok(listHtml.includes("hierarchical-operation-tags"));
        assert.ok(noneHtml.includes("hierarchical-operation-tags"));
        // Baselines verified byte-for-byte against the prior webpack 4 production bundle.
        assert.equal(
          crypto.createHash("sha256").update(listHtml).digest("hex"),
          "3c4babf092ddd4d2c7b58e9aacf12e7c3ffc78caf636e7c85db2ab3a9f21586c"
        );
        assert.equal(
          crypto.createHash("sha256").update(noneHtml).digest("hex"),
          "6af294d419efd0852fd6ab86f910fea6dc2164a804e07344ca861ac2565b8411"
        );
      } finally {
        if (prevCSS === undefined) delete globalThis.CSS;
        else globalThis.CSS = prevCSS;
      }
    });
  });
});
