// Who imports a changed file, in the languages beside JavaScript (lib/blast.ts has that one and the walk itself): Python,
// Go, Ruby, Java and Kotlin, C#, PHP and Rust. Like JavaScript's, read with regular expressions rather than parsed.
//
// Most of these don't import a file: they import a package or a namespace, or name a class that's found by its name. So
// what's looked for is what the changed file declares (its module, its namespace and types), and a file that brings that in
// and says its name counts. A file that only works through one of them, and never names it, isn't seen.
import { posix } from "node:path";
import { escapeRegex } from "./util.ts";

export interface Repo {
  // Every tracked file, and the changed ones the checkout no longer has.
  known: Set<string>;
  // A file's text: the checkout's, or a deleted one's as it was. Empty when it can't be read.
  text: (file: string) => string;
  // The tracked files with one of `names` in them, among those with one of `extensions`.
  grep: (names: string[], extensions: string[]) => string[];
}
export interface Language {
  extensions: string[];
  // A file's text without its comments, which name things they don't use.
  code: (text: string) => string;
  // For some changed files: what an importer of one has in its text, and whether a file that has it is one.
  look: (files: string[]) => { names: string[]; imports: (file: string, code: string) => boolean };
  // The files a file imports, in a language that names files (Python).
  targets?: (file: string, code: string) => Set<string>;
  // Whether a file only passes on what others have, so that what imports it counts at its level.
  barrel: (file: string, code: string) => boolean;
}

const folderOf = (file: string): string => (posix.dirname(file) === "." ? "" : posix.dirname(file));
const under = (folder: string, path: string): string => (folder ? `${folder}/${path}` : path);
const baseOf = (file: string): string => posix.basename(file, posix.extname(file));
// A folder and each one above it, up to the checkout's top ("").
const upFrom = (folder: string): string[] => (folder ? [folder, ...upFrom(folderOf(folder))] : [""]);
const all = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].map((match) => match[1] ?? "").filter(Boolean);
const list = (text: string): string[] =>
  text
    .split(",")
    .map((each) => each.trim())
    .filter(Boolean);
// `name` as a word of its own, not a part of another or of a longer path.
const says = (code: string, name: string, before = "\\w", after = "\\w"): boolean =>
  code.includes(name) && new RegExp(`(?<![${before}])${escapeRegex(name)}(?![${after}])`).test(code);
const without =
  (comments: RegExp) =>
  (text: string): string =>
    text.replace(comments, (_: string, literal: string | undefined) => literal ?? " ");
const C_LIKE = without(/("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g);
const never = (): boolean => false;

// --- Python ---------------------------------------------------------------------------------------------------------

const PY_IMPORT = /(?:^|[;:])[ \t]*import[ \t]+([^\n;]+)/gm;
const PY_FROM = /(?:^|[;:])[ \t]*from[ \t]+(\.*)[ \t]*([\w.]*)[ \t]+import[ \t]*(\([^)]*\)|[^\n;]+)/gm;
// A module named in words, to a call that takes it from there: patch("shop.billing.total"), include("shop.urls").
const PY_NAMED = /\b(?:patch|import_module|include|setattr)\(\s*["']([\w.]+)["']/g;
function python({ known }: Repo): Language {
  // The file a dotted name is, from a folder it may start in.
  const moduleAt = (path: string): string | undefined => [`${path}.py`, `${path}/__init__.py`, `${path}.pyi`].find((file) => known.has(file));
  // Where a file's absolute imports start: the first folder above it that isn't a package, those above that, and src/.
  const roots = (file: string): string[] => {
    const above = upFrom(folderOf(file));
    const first = above.findIndex((folder) => !known.has(under(folder, "__init__.py")));
    return [...above.slice(Math.max(first, 0)).flatMap((folder) => [folder, under(folder, "src")]), ...packages];
  };
  // Where the repository's own packages are: a monorepo's import each other once they're installed.
  const packages = [
    ...new Set(
      [...known]
        .filter((file) => baseOf(file) === "__init__" && folderOf(file) !== "")
        .map((file) => folderOf(folderOf(file)))
        .filter((folder) => !known.has(under(folder, "__init__.py")))
    ),
  ].sort();
  const targets = (file: string, code: string): Set<string> => {
    const found = new Set<string>();
    const add = (starts: string[], dotted: string, names: string[]): void => {
      const path = dotted.replaceAll(".", "/");
      for (const start of starts) {
        const at = path ? under(start, path) : start;
        // from a import b: a's own b, or the module a/b.
        const modules = names.map((name) => moduleAt(under(at, name)));
        const own = moduleAt(at);
        const hits = [...modules.filter((each) => each !== undefined), ...(own && (!names.length || modules.includes(undefined)) ? [own] : [])];
        for (const hit of hits) found.add(hit);
        if (hits.length) return;
      }
    };
    for (const names of all(code, PY_IMPORT)) for (const name of list(names)) add(roots(file), name.split(/\s+as\s+/)[0] ?? "", []);
    for (const [, dots = "", dotted = "", names = ""] of code.matchAll(PY_FROM)) {
      const starts = dots ? [upFrom(folderOf(file))[dots.length - 1]].filter((folder) => folder !== undefined) : roots(file);
      add(
        starts,
        dotted,
        list(names.replace(/[()\n\\]/g, " ")).map((name) => name.split(/\s+as\s+/)[0]?.trim() ?? "")
      );
    }
    for (const dotted of all(code, PY_NAMED))
      for (let parts = dotted.split("."), before = found.size; parts.length && found.size === before; parts = parts.slice(0, -1))
        add(roots(file), parts.join("."), []);
    return found;
  };
  return {
    extensions: [".py", ".pyi"],
    code: (text) =>
      without(/("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|#[^\n]*/g)(text)
        .replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, '""')
        .replace(/\\\n/g, " "),
    targets,
    look: (files) => {
      const wanted = new Set(files);
      return {
        names: files.flatMap((file) => (baseOf(file) === "__init__" ? [posix.basename(folderOf(file)), "from ."] : [baseOf(file)])),
        imports: (file, code) => [...targets(file, code)].some((target) => wanted.has(target)),
      };
    },
    barrel: (file, code) =>
      baseOf(file) === "__init__" &&
      /\bimport\b/.test(code) &&
      /^[\s;]*$/.test(
        code
          .replace(PY_FROM, "")
          .replace(PY_IMPORT, "")
          .replace(/^__all__\s*(?:\+?=|:[^=\n]*=)\s*(?:\[[^\]]*\]|\([^)]*\))/gm, "")
          .replace(/^\s*(?:""|"[^"\n]*")\s*$/gm, "")
      ),
  };
}

// --- Go -------------------------------------------------------------------------------------------------------------

function go({ known, text }: Repo): Language {
  const modules = [...known]
    .filter((file) => posix.basename(file) === "go.mod")
    .map((file) => ({ folder: folderOf(file), path: /^module\s+"?([^\s"]+)/m.exec(text(file))?.[1] ?? "" }))
    .filter((module) => module.path);
  // What a folder is imported as: its module's path, then its own from there.
  const importPath = (folder: string): string | null => {
    const module = upFrom(folder).flatMap((above) => modules.find((each) => each.folder === above) ?? [])[0];
    return module ? posix.join(module.path, folder.slice(module.folder.length)) : null;
  };
  const code = C_LIKE;
  return {
    extensions: [".go"],
    code,
    look: (files) => {
      const declared = files.map((file) => {
        const own = code(text(file));
        const grouped = all(own, /^(?:type|var|const)\s*\(([\s\S]*?)^\)/gm).flatMap((group) => all(group, /^\t(\w+(?:\s*,\s*\w+)*)/gm));
        const names = [
          ...all(own, /^func\s+(\w+)/gm),
          ...all(own, /^type\s+(\w+)/gm),
          ...[...all(own, /^(?:var|const)\s+(\w+(?:\s*,\s*\w+)*)/gm), ...grouped].flatMap(list),
        ];
        return {
          folder: folderOf(file),
          names: names.filter((name) => !["_", "init", "main"].includes(name)),
          methods: all(own, /^func\s*\([^)]*\)\s*(\w+)/gm).map((name) => `.${name}`),
          // A test's helpers are its own package's alone.
          path: file.endsWith("_test.go") ? null : importPath(folderOf(file)),
        };
      });
      return {
        names: declared.flatMap((one) => [...one.names, ...one.methods, ...(one.path ? [`"${one.path}"`] : [])]),
        imports: (file, source) =>
          declared.some(
            (one) =>
              // Files of one package use each other without an import.
              (folderOf(file) === one.folder &&
                (one.names.some((name) => says(source, name)) || one.methods.some((name) => says(source, name, "", "\\w")))) ||
              (one.path !== null && new RegExp(`^\\s*(?:import\\s+)?(?:[\\w.]+\\s+)?"${escapeRegex(one.path)}"`, "m").test(source))
          ),
      };
    },
    barrel: never,
  };
}

// --- Ruby -----------------------------------------------------------------------------------------------------------

const RB_REQUIRE = /(?<![\w.:])(require_relative|require|load|autoload\s*\(?\s*:\w+\s*,)\s*\(?\s*["']([^"'\n]+)["']\)?/g;
function ruby({ text }: Repo): Language {
  const code = without(/("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|^=begin[\s\S]*?^=end[^\n]*|#(?!\{)[^\n]*/gm);
  // The constant a file is expected to hold, by where it is (app/models/billing/invoice.rb is Billing::Invoice), spelled
  // as the file itself spells it (ApiKey or APIKey).
  const constant = (file: string): string[] => {
    const path = /(?:^|\/)(?:app\/[^/]+\/(?:concerns\/)?|lib\/)(.+)\.rb$/.exec(file)?.[1];
    if (!path) return [];
    const declared = all(code(text(file)), /\b(?:class|module)\s+([\w:]+)/g).flatMap((name) => name.split("::"));
    return path.split("/").map((part) => {
      const plain = part.replaceAll("_", "");
      return declared.find((name) => name.toLowerCase() === plain) ?? part.replace(/(?:^|_)([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
    });
  };
  // Said, and not only opened (module Acme) or gone through to another's
  // (Acme::Other), unless the file itself holds that one (Invoice::NotPaid).
  const uses = (source: string, name: string, held: string[]): boolean =>
    source.includes(name) &&
    new RegExp(
      `(?<![\\w:])(?<!\\b(?:module|class)\\s+)${escapeRegex(name)}(?!\\w)(?!::${held.length ? `(?!(?:${held.map(escapeRegex).join("|")})\\b)` : ""}[A-Z]\\w*[a-z])`
    ).test(source);
  // A model as another names it: has_many :invoices, belongs_to :invoice.
  const associated = (file: string): string[] => {
    const one = /(?:^|\/)app\/models\/(?:.*\/)?(\w+)\.rb$/.exec(file)?.[1];
    return one ? [one, `${one}s`, `${one}es`, one.replace(/y$/, "ies")] : [];
  };
  return {
    extensions: [".rb", ".rake", ".ru", ".erb"],
    code,
    look: (files) => {
      const wanted = files.map((file) => ({
        file: file.replace(/\.rb$/, ""),
        constant: constant(file),
        holds: all(code(text(file)), /\b(?:(?:class|module)\s+(?=\w+)|(?=\w+\s*=\s*(?:Class|Struct|Data)\b))(\w+)/g),
        models: associated(file),
      }));
      return {
        names: wanted.flatMap((one) => [posix.basename(one.file), one.constant.at(-1) ?? "", ...one.models.map((name) => `:${name}`)]),
        imports: (file, source) => {
          const required = [...source.matchAll(RB_REQUIRE)].map(([, how = "", path = ""]) => ({
            near: how === "require_relative" || path.startsWith("."),
            path: path.replace(/\.rb$/, ""),
          }));
          const open = new Set(all(source, /\b(?:class|module)\s+([\w:]+)/g).flatMap((name) => name.split("::")));
          return wanted.some(
            (one) =>
              required.some(({ near, path }) =>
                near
                  ? posix.join(folderOf(file), path) === one.file
                  : one.file === path ||
                    ["lib", "spec", "test"].some((folder) => one.file === `${folder}/${path}` || one.file.endsWith(`/${folder}/${path}`))
              ) ||
              // Billing::Invoice in full, or Invoice inside module Billing.
              one.constant.some(
                (_, from) => one.constant.slice(0, from).every((name) => open.has(name)) && uses(source, one.constant.slice(from).join("::"), one.holds)
              ) ||
              (one.models.length > 0 &&
                new RegExp(`\\b(?:has_many|has_one|belongs_to|has_and_belongs_to_many)\\s*\\(?\\s*:(?:${one.models.join("|")})\\b`).test(source))
          );
        },
      };
    },
    // lib/acme.rb, which only requires the files of lib/acme/.
    barrel: (_, source) => /\brequire/.test(source) && /^\s*$/.test(source.replace(RB_REQUIRE, "")),
  };
}

// --- Java and Kotlin ------------------------------------------------------------------------------------------------

function jvm({ text }: Repo): Language {
  const packageOf = (code: string): string => /^\s*package\s+([\w.]+)/m.exec(code)?.[1] ?? "";
  return {
    extensions: [".java", ".kt", ".kts"],
    code: C_LIKE,
    look: (files) => {
      const wanted = files.map((file) => {
        const own = C_LIKE(text(file));
        // What's declared at the file's own level: neither language indents it.
        const types = all(own, /^(?:[\w@().,"= ]*\s)?(?:class|interface|enum|record|object)\s+(\w+)/gm);
        const loose = posix.extname(file) === ".java" ? [] : all(own, /^(?:\w+\s+)*(?:fun|val|var|typealias)\s+(?:<[^>\n]*>\s*)?(?:[\w<>?, ]+\.)?(\w+)/gm);
        // Java sees a Kotlin file's own functions as a class named after the file.
        return { in: packageOf(own), names: [...new Set([...types, ...loose, ...(loose.length ? [`${baseOf(file)}Kt`] : [])])] };
      });
      return {
        names: wanted.flatMap((one) => one.names),
        imports: (_, code) => {
          const here = packageOf(code);
          return wanted.some((one) => {
            const inReach = here === one.in || (one.in !== "" && new RegExp(`^\\s*import\\s+${escapeRegex(one.in)}\\.\\*`, "m").test(code));
            return one.names.some((name) => (inReach && says(code, name)) || (one.in !== "" && says(code, `${one.in}.${name}`, "\\w.")));
          });
        },
      };
    },
    barrel: never,
  };
}

// --- C# -------------------------------------------------------------------------------------------------------------

const USING = /^\s*(?:@|(?:global\s+)?)using\s+(?:static\s+)?(?:\w+\s*=\s*)?([\w.]+)/gm;
function csharp({ known, text, grep }: Repo): Language {
  const code = C_LIKE;
  const spaces = (source: string): string[] => all(source, /^\s*@?namespace\s+([\w.]+)/gm);
  // What a whole project uses: global usings, those in the project file, and a folder of Razor pages' _Imports.
  let shared: { folder: string; uses: string[] }[] | null = null;
  const projects = new Set([...known].filter((file) => file.endsWith(".csproj")).map(folderOf));
  const usedAcross = (): { folder: string; uses: string[] }[] =>
    (shared ??= [
      ...grep(["global using"], [".cs"]).map((file) => ({
        folder: upFrom(folderOf(file)).find((folder) => projects.has(folder)) ?? folderOf(file),
        uses: all(code(text(file)), /^\s*global\s+using\s+(?:static\s+)?([\w.]+)/gm),
      })),
      ...[...known]
        .filter((file) => file.endsWith(".csproj"))
        .map((file) => ({ folder: folderOf(file), uses: all(text(file), /<Using\s+Include="([\w.]+)"/g) })),
      ...[...known]
        .filter((file) => /(^|\/)_(?:Imports\.razor|ViewImports\.cshtml)$/.test(file))
        .map((file) => ({ folder: folderOf(file), uses: all(text(file), USING) })),
    ]);
  return {
    extensions: [".cs", ".razor", ".cshtml"],
    code,
    look: (files) => {
      const wanted = files.map((file) => {
        const own = code(text(file));
        const types = all(own, /\b(?:class|struct|interface|enum|record(?:\s+(?:class|struct))?)\s+(\w+)/g);
        // A Razor component is a type of its file's name, in a namespace worked out from its folder: its name is enough.
        const page = posix.extname(file) !== ".cs";
        return {
          // Called on what they extend, and never by their class's name: order.Total().
          methods: all(own, /\bstatic\s+[\w<>[\],.?\s]+?\s(\w+)\s*(?:<[^>]*>)?\(\s*this\s/g).map((name) => `.${name}`),
          in: page ? [] : spaces(own),
          names: [...new Set([...types, ...all(own, /\bdelegate\s+[\w<>[\],.? ]+\s(\w+)\s*(?:<[^>]*>)?\(/g), ...(page ? [baseOf(file)] : [])])],
        };
      });
      return {
        names: wanted.flatMap((one) => [...one.names, ...one.methods]),
        imports: (file, source) => {
          const [here, above] = [spaces(source), upFrom(folderOf(file))];
          let uses: Set<string> | null = null;
          const used = (): Set<string> =>
            (uses ??= new Set([...all(source, USING), ...usedAcross().flatMap((each) => (above.includes(each.folder) ? each.uses : []))]));
          return wanted.some((one) =>
            [...one.names, ...one.methods].some(
              (name) =>
                says(source, name, name.startsWith(".") ? "" : "\\w") &&
                (!one.in.length ||
                  one.in.some(
                    (space) => here.some((mine) => `${mine}.`.startsWith(`${space}.`)) || used().has(space) || says(source, `${space}.${name}`, "\\w.")
                  ))
            )
          );
        },
      };
    },
    barrel: never,
  };
}

// --- PHP ------------------------------------------------------------------------------------------------------------

function php({ text }: Repo): Language {
  const code = without(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\/\/[^\n]*|#(?!\[)[^\n]*|\/\*[\s\S]*?\*\//g);
  const spaceOf = (source: string): string => /^\s*(?:<\?php\s+)?namespace\s+([\w\\]+)/m.exec(source)?.[1] ?? "";
  // What a file's use statements bring in, by the name it has there: use A\B; use A\B as C; use A\{B, C as D};
  const brought = (source: string): Map<string, string> => {
    const found = new Map<string, string>();
    for (const [, start = "", group, plain = ""] of source.matchAll(
      /^\s*use\s+(?:function\s+|const\s+)?(?:([\w\\]+)\\\{([^}]*)\}|([\w\\]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w\\]+(?:\s+as\s+\w+)?)*))\s*;/gm
    ))
      for (const each of list(group ?? plain)) {
        const [path = "", as] = each.replace(/^(?:function|const)\s+/, "").split(/\s+as\s+/);
        const full = `${group === undefined ? "" : `${start}\\`}${path}`.replace(/^\\/, "");
        found.set(as ?? full.split("\\").at(-1) ?? "", full);
      }
    return found;
  };
  return {
    extensions: [".php"],
    code,
    look: (files) => {
      const wanted = files.map((file) => {
        const own = code(text(file));
        return { file, in: spaceOf(own), names: all(own, /^\s*(?:(?:abstract|final|readonly)\s+)*(?:class|interface|trait|enum|function)\s+&?(\w+)/gm) };
      });
      return {
        names: wanted.flatMap((one) => [...one.names, posix.basename(one.file)]),
        imports: (file, source) => {
          const [here, uses] = [spaceOf(source), brought(source)];
          // The paths it includes, from its own folder or the top.
          const included = [...source.matchAll(/\b(?:require|include)(?:_once)?\b[^;"']*["']([^"'\n]+)["']/g)].flatMap(([, path = ""]) => {
            const plain = path.replace(/^\/+/, "");
            return [posix.join(folderOf(file), plain), posix.normalize(plain)];
          });
          return wanted.some(
            (one) =>
              included.includes(one.file) ||
              one.names.some((name) => {
                const full = one.in ? `${one.in}\\${name}` : name;
                if (says(source, `\\${full}`, "\\w", "\\w\\\\") || (here === one.in && says(source, name, "\\w$>:\\\\"))) return true;
                // In full, from a file in no namespace of its own: a config file, a Blade view.
                if (!here && one.in && says(source, full, "\\w\\\\", "\\w\\\\")) return true;
                // Through a use of it, or of a namespace above it: use App\Models; … Models\Invoice.
                return [...uses].some(
                  ([as, path]) => path === full || (full.startsWith(`${path}\\`) && says(source, `${as}${full.slice(path.length)}`, "\\w\\\\"))
                );
              })
          );
        },
      };
    },
    barrel: never,
  };
}

// --- Rust -----------------------------------------------------------------------------------------------------------

// A use's tree, as each path in it: a::{b, c::{self, d}} is a::b, a::c and a::c::d.
function usePaths(tree: string): string[][] {
  const text = tree
    .trim()
    .replace(/\s+as\s+\w+$/, "")
    .replace(/^::/, "");
  const open = text.indexOf("{");
  if (open === -1)
    return [
      text
        .split("::")
        .map((part) => part.trim())
        .filter((part) => part && part !== "*"),
    ];
  const start = text
    .slice(0, open)
    .split("::")
    .map((part) => part.trim())
    .filter(Boolean);
  const parts: string[] = [];
  let [depth, from] = [0, open + 1];
  for (let at = open + 1; at < text.length; at++) {
    const char = text[at];
    if (char === "{") depth++;
    if ((char === "," && depth === 0) || (char === "}" && depth-- === 0)) {
      parts.push(text.slice(from, at));
      from = at + 1;
      if (char === "}") break;
    }
  }
  return parts.filter((part) => part.trim()).flatMap((part) => usePaths(part).map((path) => [...start, ...(path[0] === "self" ? path.slice(1) : path)]));
}
const RS_USE = /(?<!\w)(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);/g;
const RS_MOD = /(?<!\w)(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/g;
function rust({ known, text }: Repo): Language {
  const code = without(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g);
  const crates = [...known]
    .filter((file) => posix.basename(file) === "Cargo.toml")
    .flatMap((file) => {
      const manifest = text(file);
      const name = /^\[lib\][^[]*?^name\s*=\s*"([^"]+)"/ms.exec(manifest)?.[1] ?? /^\[package\][^[]*?^name\s*=\s*"([^"]+)"/ms.exec(manifest)?.[1];
      return name ? [{ name: name.replaceAll("-", "_"), src: under(folderOf(file), "src") }] : [];
    });
  // The file a module is, or null.
  const fileOf = (src: string, path: string[]): string | null =>
    (path.length ? [`${src}/${path.join("/")}.rs`, `${src}/${path.join("/")}/mod.rs`] : [`${src}/lib.rs`, `${src}/main.rs`]).find((file) =>
      known.has(file)
    ) ?? null;
  // Where a file is in its crate. One under tests/ or examples/ is a crate of its own.
  const placeOf = (file: string): { src: string; path: string[] } | null => {
    const crate = crates.find((each) => file.startsWith(`${each.src}/`));
    if (!crate) return null;
    const path = file
      .slice(crate.src.length + 1)
      .replace(/\.rs$/, "")
      .split("/");
    return { src: crate.src, path: ["mod", "lib", "main"].includes(path.at(-1) ?? "") ? path.slice(0, -1) : path };
  };
  const targets = (file: string, source: string): Set<string> => {
    const found = new Set<string>();
    const place = placeOf(file);
    const add = (path: string[], inTests: boolean): void => {
      let [src, from, rest] = [place?.src ?? "", place?.path ?? [], path];
      const first = path[0] ?? "";
      if (first === "crate" || first === "self" || first === "super") {
        if (!place) return;
        from = first === "crate" ? [] : from;
        rest = path.slice(first === "super" ? 0 : 1);
        // In a file's own tests module, super is the file.
        if (first === "super" && inTests) rest = rest.slice(1);
        for (; rest[0] === "super"; rest = rest.slice(1)) from = from.slice(0, -1);
      } else if (!place || !fileOf(src, [...from, first])) {
        const crate = crates.find((each) => each.name === first);
        if (!crate) return;
        [src, from, rest] = [crate.src, [], path.slice(1)];
      }
      // As much of the path as is a file: the rest is what it takes from it.
      for (let to = rest.length; to >= 0; to--) {
        const hit = fileOf(src, [...from, ...rest.slice(0, to)]);
        if (hit) return void found.add(hit);
      }
    };
    const tests = source.search(/#\[cfg\(test\)\]\s*mod\s+\w+\s*\{/);
    const names = ["crate", "super", "self", ...crates.map((crate) => crate.name)].join("|");
    for (const match of source.matchAll(RS_USE)) for (const path of usePaths(match[1] ?? "")) add(path, tests !== -1 && match.index > tests);
    for (const match of source.matchAll(new RegExp(`(?<![\\w:])(?:${names})(?:::\\w+)+`, "g")))
      add(match[0].split("::"), tests !== -1 && match.index > tests);
    if (place) for (const name of all(source, RS_MOD)) add(["self", name], false);
    return found;
  };
  return {
    extensions: [".rs"],
    code,
    look: (files) => {
      const wanted = new Set(files);
      return {
        names: files.flatMap((file) => {
          const base = baseOf(file);
          if (base === "mod") return [posix.basename(folderOf(file)), "super::"];
          return base === "lib" || base === "main"
            ? ["crate::", "super::", ...crates.filter((crate) => crate.src === folderOf(file)).map((crate) => crate.name)]
            : [base, "super::"];
        }),
        imports: (file, source) => [...targets(file, source)].some((target) => wanted.has(target)),
      };
    },
    // A lib.rs or a mod.rs that only names its modules and passes their things on.
    barrel: (_, source) =>
      /\buse\b/.test(source) &&
      /^\s*$/.test(
        source
          .replace(/#!?\[[^\]]*\]/g, "")
          .replace(RS_USE, "")
          .replace(RS_MOD, "")
      ),
  };
}

// The languages `files` are in. Each reads what it needs of the repository (its modules, its crates) once.
const LANGUAGES: [RegExp, (repo: Repo) => Language][] = [
  [/\.pyi?$/, python],
  [/\.go$/, go],
  [/\.(?:rb|rake|ru)$/, ruby],
  [/\.(?:java|kts?)$/, jvm],
  [/\.(?:cs|razor|cshtml)$/, csharp],
  [/\.php$/, php],
  [/\.rs$/, rust],
];
export const languagesOf = (files: string[], repo: Repo): Language[] =>
  LANGUAGES.filter(([extension]) => files.some((file) => extension.test(file))).map(([, language]) => language(repo));
