// Who imports a changed file in the languages beside JavaScript (lib/blast-languages.ts), each on a small made-up
// repository. Every file is there for one way of importing, or one way of looking like it.
import { baseTeam, commit, git, makeRepo } from "./helpers.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { blastRadius } from "../lib/blast.ts";
import { loadTeam } from "../lib/config.ts";

function radius(files: Record<string, string>, change: Record<string, string> | string, maxSources?: number) {
  const dir = makeRepo(baseTeam(), files);
  git(dir, "checkout", "-q", "-b", "feature");
  if (typeof change === "string") {
    git(dir, "rm", "-q", change);
    git(dir, "commit", "-q", "-m", "gone");
  } else commit(dir, change, "feature");
  return blastRadius(dir, { base: "a6g/next", every: true, ...(maxSources ? { maxSources } : {}) });
}

test("Python: absolute, relative, src/ and beside a script; a package's __init__.py that only imports isn't a level", () => {
  const files = {
    "src/shop/__init__.py": "",
    "src/shop/billing/__init__.py": '"""Billing."""\nfrom .invoice import (\n    Invoice,\n    total as sum_of,\n)\n\n__all__ = ["Invoice"]\n',
    "src/shop/billing/invoice.py": "class Invoice: ...\ndef total(): ...\n",
    "src/shop/billing/tax.py": "from . import invoice\nRATE = 1\n",
    "src/shop/report.py": "import os, shop.billing.invoice as inv\n",
    "src/shop/through.py": "from shop.billing import Invoice\n",
    "src/shop/up.py": "from ..other import invoice\nfrom .billing.invoice import total\n",
    "src/shop/second.py": "from shop.report import x\n",
    "src/shop/third.py": "from shop.second import x\n",
    "src/shop/words.py": '# from shop.billing.invoice import Invoice\n"""\nimport shop.billing.invoice\n"""\ninvoice = "shop.billing.invoice"\n',
    "src/shop/other_package.py": "from stripe.invoice import Invoice\n",
    "tests/test_invoice.py": "from shop.billing.invoice import Invoice\n",
    "tests/test_total.py": "def test_x(): ...\n",
    "tools/helper.py": "",
  };
  const found = radius(files, { "src/shop/billing/invoice.py": "class Invoice: ...\n" });
  assert.deepEqual(found.importers, [
    "src/shop/billing/__init__.py",
    "src/shop/billing/tax.py",
    "src/shop/report.py",
    "src/shop/second.py",
    "src/shop/through.py",
    "src/shop/up.py",
    "tests/test_invoice.py",
  ]);
  assert.deepEqual(found.tests, ["tests/test_invoice.py"]);
  // A file the change deletes still has the importers it leaves broken.
  assert.deepEqual(
    radius({ "tools/helper.py": "x = 1\n", "tools/run.py": "import helper\n", "app/run.py": "import helper\n" }, "tools/helper.py").importers,
    ["tools/run.py"]
  );
  // A test nothing imports it from is found by its name.
  assert.deepEqual(radius({ "a/pay.py": "", "tests/test_pay.py": "def test_it(): ...\n" }, { "a/pay.py": "x = 1\n" }).tests, ["tests/test_pay.py"]);
});

test("Go: the packages that import its package, and the files of its own that use what it declares", () => {
  const files = {
    "go.mod": "module acme.dev/shop\n\ngo 1.25\n",
    "billing/invoice.go":
      "package billing\n\n// Other is elsewhere.\ntype Invoice struct{}\n\nvar (\n\tRate = 1\n)\n\nfunc (i *Invoice) Total() int { return 0 }\n",
    "billing/tax.go": "package billing\n\nfunc tax() int { return Rate }\n",
    "billing/method.go": "package billing\n\nfunc m(x any) { y.Total() }\n",
    "billing/apart.go": "package billing\n\n// Uses no Invoice.\nfunc InvoiceNumber() {}\n",
    "billing/invoice_test.go": "package billing\n\nfunc TestIt(t *testing.T) { _ = Invoice{} }\n",
    "web/page.go": 'package web\n\nimport (\n\t"fmt"\n\n\tb "acme.dev/shop/billing"\n)\n',
    "cmd/main.go": 'package main\n\nimport "acme.dev/shop/web"\n',
    "cmd/deep/main.go": 'package main\n\nimport "acme.dev/shop/billing/sub"\n',
    "far/far.go": 'package far\n\nvar s = "see acme.dev/shop/billing" // Invoice\n',
  };
  const found = radius(files, { "billing/invoice.go": files["billing/invoice.go"].replace("return 0", "return 1") });
  assert.deepEqual(found.importers, ["billing/invoice_test.go", "billing/method.go", "billing/tax.go", "cmd/main.go", "web/page.go"]);
  assert.deepEqual(found.tests, ["billing/invoice_test.go"]);
  // No package can import a test's helpers.
  assert.deepEqual(radius(files, { "billing/invoice_test.go": "package billing\n" }).importers, []);
});

test("Ruby: require_relative, require from lib/, and a Rails class by the name its path gives it", () => {
  const files = {
    "app/models/billing/invoice.rb": "module Billing\n  class Invoice\n  end\nend\n",
    "app/models/billing/line.rb": "module Billing\n  class Line\n    def of = Invoice.new\n  end\nend\n",
    "app/controllers/bills_controller.rb": "class BillsController\n  def index = Billing::Invoice.all\nend\n",
    "app/controllers/other_controller.rb": "class OtherController\n  # Billing::Invoice\n  def index = Invoice.all + Shop::Billing::Invoice.all\nend\n",
    "spec/models/billing/invoice_spec.rb": 'require "rails_helper"\nRSpec.describe Billing::Invoice do\nend\n',
  };
  const found = radius(files, { "app/models/billing/invoice.rb": "module Billing\n  class Invoice\n    X = 1\n  end\nend\n" });
  assert.deepEqual(found.importers, ["app/controllers/bills_controller.rb", "app/models/billing/line.rb", "spec/models/billing/invoice_spec.rb"]);
  assert.deepEqual(found.tests, ["spec/models/billing/invoice_spec.rb"]);
  const gem = {
    "lib/acme.rb": 'require "acme/api_client"\nrequire_relative "acme/other"\n',
    "lib/acme/api_client.rb": "module Acme\n  class APIClient\n  end\nend\n",
    "lib/acme/other.rb": "module Acme\n  class Other\n  end\nend\n",
    "bin/run.rb": 'require "acme"\n',
    "lib/acme/near.rb": 'require_relative "./api_client"\n',
    "lib/acme/user.rb": "module Acme\n  X = APIClient\nend\n",
  };
  assert.deepEqual(radius(gem, { "lib/acme/api_client.rb": "module Acme\n  class APIClient\n    Y = 1\n  end\nend\n" }).importers, [
    "bin/run.rb",
    "lib/acme.rb",
    "lib/acme/near.rb",
    "lib/acme/user.rb",
  ]);
});

test("Java and Kotlin: an import, a wildcard with the name, the same package, and a Kotlin file's own functions", () => {
  const java = "src/main/java/dev/acme/";
  const files = {
    [`${java}billing/Invoice.java`]: "package dev.acme.billing;\n\npublic final class Invoice {\n  static class Line {}\n}\n",
    [`${java}billing/Tax.java`]: "package dev.acme.billing;\nclass Tax { Invoice of; }\n",
    [`${java}billing/Apart.java`]: "package dev.acme.billing;\n/* Invoice */ class Apart { Invoices all; }\n",
    [`${java}web/Page.java`]: "package dev.acme.web;\nimport dev.acme.billing.Invoice;\npublic class Page {}\n",
    [`${java}web/Wild.java`]: "package dev.acme.web;\nimport dev.acme.billing.*;\nclass Wild { Invoice i; }\n",
    [`${java}web/Unused.java`]: "package dev.acme.web;\nimport dev.acme.billing.*;\nclass Unused {}\n",
    [`${java}web/Other.java`]: "package dev.acme.web;\nimport com.other.Invoice;\nclass Other { Invoice i; }\n",
    [`${java}web/Next.kt`]: "package dev.acme.app\nimport dev.acme.web.Page\nfun next(p: Page) = p\n",
    "src/test/java/dev/acme/billing/InvoiceTest.java": "package dev.acme.billing;\nclass InvoiceTest { }\n",
  };
  const found = radius(files, { [`${java}billing/Invoice.java`]: "package dev.acme.billing;\n\npublic final class Invoice {}\n" });
  assert.deepEqual(found.importers, [`${java}billing/Tax.java`, `${java}web/Next.kt`, `${java}web/Page.java`, `${java}web/Wild.java`]);
  assert.deepEqual(found.tests, ["src/test/java/dev/acme/billing/InvoiceTest.java"], "by its name");
  // Gone, it's read as it was: what it declared is what its importers are left naming.
  assert.deepEqual(radius(files, `${java}billing/Invoice.java`).importers, found.importers);
  const kotlin = {
    "a/Money.kt": "package acme.money\n\ninternal fun String.toCents(): Int = 1\nval RATE = 1\n",
    "b/Use.kt": "package acme.use\nimport acme.money.toCents\n",
    "b/Use.java": "package acme.use;\nimport static acme.money.MoneyKt.toCents;\nclass Use {}\n",
    "b/No.kt": "package acme.use\nval toCents = 1\n",
  };
  // Use.kt and Use.java import it; No.kt is in their package and says none of their names.
  assert.deepEqual(radius(kotlin, { "a/Money.kt": "package acme.money\n\ninternal fun String.toCents(): Int = 2\n" }).importers, [
    "b/Use.java",
    "b/Use.kt",
  ]);
});

test("C#: using, a global using in its project, a namespace above, a qualified name, and a Razor component", () => {
  const files = {
    "Shop/Shop.csproj": '<Project><ItemGroup><Using Include="Acme.Rates" /></ItemGroup></Project>',
    "Shop/Billing/Invoice.cs": "namespace Acme.Billing;\n\npublic sealed record Invoice(int Total);\n",
    "Shop/Rates/Rate.cs": "namespace Acme.Rates\n{\n    public class Rate { }\n}\n",
    "Shop/Billing/Late/Fee.cs": "namespace Acme.Billing.Late;\nclass Fee { Invoice? of; }\n",
    "Shop/Web/Page.cs": "using Acme.Billing;\nnamespace Acme.Web;\nclass Page { Invoice? i; }\n",
    "Shop/Web/Full.cs": "namespace Acme.Web;\nclass Full { Acme.Billing.Invoice? i; }\n",
    "Shop/Web/Not.cs": "using Other.Billing;\nnamespace Acme.Web;\nclass Not { Invoice? i; }\n",
    "Shop/Web/Rated.cs": "namespace Acme.Web;\nclass Rated { Rate? r; }\n",
    "Else/Rated.cs": "namespace Acme.Else;\nclass Rated2 { Rate? r; }\n",
    "Shop.Tests/InvoiceTests.cs": "using Acme.Billing;\nclass InvoiceTests { Invoice? i; }\n",
    "Shop/Parts/Badge.razor": "<b>@Text</b>\n",
    "Shop/Parts/Home.razor": '<Badge Text="x" />\n',
  };
  const found = radius(files, { "Shop/Billing/Invoice.cs": "namespace Acme.Billing;\n\npublic sealed record Invoice(long Total);\n" });
  assert.deepEqual(found.importers, ["Shop.Tests/InvoiceTests.cs", "Shop/Billing/Late/Fee.cs", "Shop/Web/Full.cs", "Shop/Web/Page.cs"]);
  assert.deepEqual(found.tests, ["Shop.Tests/InvoiceTests.cs"]);
  assert.deepEqual(radius(files, { "Shop/Rates/Rate.cs": "namespace Acme.Rates\n{\n    public class Rate { int x; }\n}\n" }).importers, [
    "Shop/Web/Rated.cs",
  ]);
  assert.deepEqual(radius(files, { "Shop/Parts/Badge.razor": "<i>@Text</i>\n" }).importers, ["Shop/Parts/Home.razor"]);
});

test("PHP: use, a group, a namespace above, the same namespace, a full name, and an included file", () => {
  const files = {
    "app/Billing/Invoice.php": "<?php\nnamespace App\\Billing;\n\nfinal class Invoice {}\n",
    "app/Billing/Tax.php": "<?php\nnamespace App\\Billing;\nclass Tax { public Invoice $of; }\n",
    "app/Billing/Apart.php": "<?php\nnamespace App\\Billing;\n// Invoice\nclass Apart { public $Invoice; }\n",
    "app/Web/Page.php": "<?php\nnamespace App\\Web;\nuse App\\Billing\\Invoice;\nclass Page {}\n",
    "app/Web/Group.php": "<?php\nnamespace App\\Web;\nuse App\\Billing\\{Tax, Invoice as Bill};\nclass Group {}\n",
    "app/Web/Above.php": "<?php\nnamespace App\\Web;\nuse App\\Billing;\nclass Above { public Billing\\Invoice $i; }\n",
    "app/Web/Full.php": "<?php\nnamespace App\\Web;\nclass Full { public \\App\\Billing\\Invoice $i; }\n",
    "app/Web/Other.php": "<?php\nnamespace App\\Web;\nuse Else\\Invoice;\nclass Other { public Invoice $i; }\n",
    "tests/InvoiceTest.php": "<?php\nclass InvoiceTest {}\n",
    "old/lib.php": "<?php\nfunction money() {}\n",
    "old/index.php": "<?php\nrequire_once __DIR__ . '/lib.php';\n",
    "old/deep/lib.php": "<?php\nrequire 'other.php';\n",
  };
  const found = radius(files, { "app/Billing/Invoice.php": "<?php\nnamespace App\\Billing;\n\nfinal class Invoice { public $x; }\n" });
  assert.deepEqual(found.importers, ["app/Billing/Tax.php", "app/Web/Above.php", "app/Web/Full.php", "app/Web/Group.php", "app/Web/Page.php"]);
  assert.deepEqual(found.tests, ["tests/InvoiceTest.php"]);
  assert.deepEqual(radius(files, { "old/lib.php": "<?php\nfunction money() { return 1; }\n" }).importers, ["old/index.php"]);
});

test("Rust: use trees, crate and super paths, a module's parent, another crate, and a lib.rs that only passes on", () => {
  const files = {
    "core/Cargo.toml": '[package]\nname = "acme-core"\nversion = "1.0.0"\n',
    "core/src/lib.rs": "//! The core.\n#![allow(dead_code)]\npub mod billing;\npub mod report;\nmod apart;\npub use billing::invoice::Invoice;\n",
    "core/src/billing/mod.rs": "pub mod invoice;\npub mod tax;\n",
    "core/src/billing/invoice.rs": "pub struct Invoice;\n",
    "core/src/billing/tax.rs": "use super::invoice::Invoice;\npub fn tax(_: Invoice) {}\n",
    "core/src/report.rs": "use crate::{apart, billing::{invoice::{self, Invoice}, tax}};\n",
    "core/src/apart.rs": "// use crate::billing::invoice::Invoice;\npub fn invoice() {}\n",
    "app/Cargo.toml": '[package]\nname = "acme-app"\n\n[dependencies]\nacme-core = { path = "../core" }\n',
    "app/src/main.rs": "fn main() { acme_core::billing::invoice::Invoice; }\n",
    "app/tests/it.rs": "use acme_core::Invoice;\n",
    "app/src/other.rs": "use acme_core::report::x;\n",
  };
  const found = radius(files, { "core/src/billing/invoice.rs": "pub struct Invoice(u8);\n" });
  // lib.rs passes Invoice on, so what imports it from there is at its level; other.rs imports report, which imports it.
  assert.deepEqual(found.importers, [
    "app/src/main.rs",
    "app/src/other.rs",
    "app/tests/it.rs",
    "core/src/billing/mod.rs",
    "core/src/billing/tax.rs",
    "core/src/lib.rs",
    "core/src/report.rs",
  ]);
  // A file's own tests module is the file: super there is no other.
  const own = {
    "Cargo.toml": '[package]\nname = "one"\n',
    "src/lib.rs": "pub mod a;\npub fn f() {}\n",
    "src/a.rs": "pub fn g() {}\n#[cfg(test)]\nmod tests {\n    use super::g;\n}\n",
  };
  assert.deepEqual(radius(own, { "src/lib.rs": "pub mod a;\npub fn f() { }\npub fn h() {}\n" }).importers, []);
});

test("what an importer of an ordinary app never says by the file's own name", () => {
  const invoice = "class Invoice < ApplicationRecord\n  class NotPaid < StandardError; end\nend\n";
  const rails = {
    "app/models/invoice.rb": invoice,
    "app/controllers/a_controller.rb": "class AController < X\n  rescue_from Invoice::NotPaid, with: :x\nend\n",
    "app/controllers/b_controller.rb": "class BController < X\n  rescue_from Invoice::Elsewhere\nend\n",
    "app/models/customer.rb": "class Customer < ApplicationRecord\n  has_many :invoices\nend\n",
    "app/views/a.html.erb": "<% Invoice.all.each do |i| %><% end %>\n",
  };
  assert.deepEqual(radius(rails, { "app/models/invoice.rb": `${invoice}\n` }).importers, [
    "app/controllers/a_controller.rb",
    "app/models/customer.rb",
    "app/views/a.html.erb",
  ]);
  const model = "<?php\nnamespace App\\Models;\nclass Invoice extends Model {}\n";
  const laravel = {
    "app/Models/Invoice.php": model,
    "config/x.php": "<?php\nreturn ['m' => App\\Models\\Invoice::class, 'n' => App\\Models\\InvoiceLine::class];\n",
    "config/y.php": "<?php\nreturn ['n' => App\\Models\\InvoiceLine::class, 'o' => Other\\App\\Models\\Invoice::class];\n",
    "resources/views/a.blade.php": "@foreach (App\\Models\\Invoice::all() as $i) @endforeach\n",
  };
  assert.deepEqual(radius(laravel, { "app/Models/Invoice.php": `${model}\n` }).importers, ["config/x.php", "resources/views/a.blade.php"]);
  const extension = "namespace Acme.Core;\npublic static class Ext { public static int Total(this Order o) => 1; }\n";
  const dotnet = {
    "Core/Ext.cs": extension,
    "Api/U.cs": "using Acme.Core;\nnamespace Acme.Api;\nclass U { int F(Order o) => o.Total(); }\n",
    "Api/V.cs": "namespace Acme.Api;\nclass V { int F(Order o) => o.Total(); }\n",
  };
  assert.deepEqual(radius(dotnet, { "Core/Ext.cs": `${extension}\n` }).importers, ["Api/U.cs"]);
  const monorepo = {
    "packages/core/src/core/__init__.py": "",
    "packages/core/src/core/money.py": "def add(): ...\n",
    "services/api/src/api/__init__.py": "",
    "services/api/src/api/main.py": "from core.money import add\n",
    "services/api/tests/test_main.py": '@patch("core.money.add")\ndef test_x(m): ...\n',
  };
  assert.deepEqual(radius(monorepo, { "packages/core/src/core/money.py": "x = 1\n" }).importers, [
    "services/api/src/api/main.py",
    "services/api/tests/test_main.py",
  ]);
});

test("a team that hasn't asked for them hears of JavaScript's importers alone, as it always has", () => {
  const files = {
    "web/a.ts": "export const a = 1;\n",
    "web/b.ts": 'import { a } from "./a";\n',
    "api/pay.py": "x = 1\n",
    "api/run.py": "import pay\n",
    "api/tests/test_pay.py": "def test_x(): ...\n",
  };
  const dir = makeRepo(baseTeam(), files);
  git(dir, "checkout", "-q", "-b", "feature");
  commit(dir, { "web/a.ts": "export const a = 2;\n", "api/pay.py": "x = 2\n" }, "feature");
  const [{ importers, tests }, asked] = [blastRadius(dir, { base: "a6g/next" }), blastRadius(dir, { base: "a6g/next", every: true })];
  assert.deepEqual([importers, tests], [["web/b.ts"], []]);
  assert.deepEqual([asked.importers, asked.tests], [["api/run.py", "web/b.ts"], ["api/tests/test_pay.py"]]);
  assert.equal(loadTeam(dir).blast, undefined);
  assert.equal(loadTeam(makeRepo({ ...baseTeam(), blast: "all" })).blast, "all");
  assert.throws(() => loadTeam(makeRepo({ ...baseTeam(), blast: "some" } as never)), /blast: "all" .*, or left out/);
});

test("a repository of two languages is read in each, within one limit", () => {
  const files = {
    "web/a.ts": "export const a = 1;\n",
    "web/b.ts": 'import { a } from "./a";\n',
    "api/pay.py": "x = 1\n",
    "api/run.py": "import pay\n",
    "api/also.py": "from pay import x\n",
  };
  const change = { "web/a.ts": "export const a = 2;\n", "api/pay.py": "x = 2\n" };
  const found = radius(files, change);
  assert.deepEqual([found.importers, found.truncated], [["api/also.py", "api/run.py", "web/b.ts"], false]);
  assert.equal(radius(files, change, 2).truncated, true);
});
