"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const vm = require("node:vm");
const babel = require("@babel/core");
const React = require("react");
const Im = require("immutable");

const PKG_DIR = path.resolve(__dirname, "..");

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
  const transformed = babel.transformSync(source, {
    filename: utilsPath,
    presets: [["@babel/preset-env", { modules: "commonjs" }]],
    configFile: false,
    babelrc: false,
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
    const transformed = babel.transformSync(source, {
      filename: utilsPath,
      presets: [["@babel/preset-env", { modules: "commonjs" }]],
      configFile: false,
      babelrc: false,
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

  describe("prop-types and react-immutable-proptypes removal", () => {
    it("removes dropped dependencies from package.json and babel.config.js", () => {
      const pkg = JSON.parse(
        fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8")
      );
      const babelCfg = fs.readFileSync(
        path.join(PKG_DIR, "babel.config.js"),
        "utf8"
      );

      for (const dep of [
        "css.escape",
        "prop-types",
        "react-immutable-proptypes",
      ]) {
        assert.equal(pkg.dependencies[dep], undefined, `${dep} still in dependencies`);
      }
      assert.equal(
        pkg.devDependencies["babel-plugin-transform-react-remove-prop-types"],
        undefined
      );
      assert.equal(babelCfg.includes("transform-react-remove-prop-types"), false);
    });

    it("excludes dropped modules from built bundles", () => {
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
        ]) {
          assert.equal(
            content.includes(forbidden),
            false,
            `${path.relative(PKG_DIR, bundlePath)} still references ${forbidden}`
          );
        }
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
  });
});
