// Runs the queries behind the CalPIP exports in public/groundtruth/csv_records through src/utils/calpip.ts (the
// ?page=calpip query tool) and compares the two row by row, joined on every column that isn't pounds.
//   pnpm calpip-check                  # the live build named in <bucket>/manifest.json
//   pnpm calpip-check /path/to/r2      # a local build
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Papa from "papaparse";
import { DuckDBInstance } from "@duckdb/node-api";
import { DATA_HOST } from "../src/manifest";
import { LOOKUPS, calpipQuery, lookupTable, type Selections } from "../src/utils/calpip";

type Case = { name: string; file: string; sel: Partial<Selections>; tolerance?: number };
const ag = (y: number, more: Partial<Selections> = {}): Partial<Selections> => ({ years: [String(y)], reportType: "AG", ...more });
const CASES: Case[] = [
  ...[
    [2017, "115945"], [2018, "115947"], [2019, "115949"], [2020, "120010"],
    [2021, "120013"], [2022, "120015"], [2023, "120018"], [2024, "120020"],
  ].map(([y, f]) => ({ name: `${y} all use, by county`, file: `242098686069715_261201${f}`, sel: { years: [String(y)] } })),
  { name: "2024 ag, by county", file: "242098686069715_261201120023", sel: ag(2024) },
  { name: "2024 non-ag, by county", file: "242098686069715_261201120027", sel: { years: ["2024"], reportType: "NON-AG" } },
  { name: "2024 Sacramento alfalfa, section x AI", file: "242098686069715_261201120032", sel: ag(2024, { sites: ["23001"], counties: ["34"] }) },
  { name: "2024 1,3-D, by section", file: "242098686069715_261201120037", sel: ag(2024, { chemicals: ["573"] }) },
  { name: "2024 1,3-D, by county", file: "242098686069715_261201120042", sel: ag(2024, { chemicals: ["573"] }) },
  // CalPIP 2026.01 rounds each record's AI lbs to a whole pound; abamectin is applied in ounces (Validation page)
  { name: "2024 abamectin, by county", file: "242098686069715_261201120047", sel: ag(2024, { chemicals: ["2254"] }), tolerance: 0.15 },
  // pulled before DPR's 2026.01 refresh of 2019-2023, so they drift; 2023 non-ag product lbs by 2.4%
  { name: "2020 ag, by county", file: "12495048391211_241206085403", sel: ag(2020) },
  { name: "2020 Sacramento mineral oil", file: "12489387854613_241206083511", sel: ag(2020, { counties: ["34"], chemicals: ["401"] }) },
  { name: "2023 non-ag, by county", file: "140488361239316_260313130447", sel: { years: ["2023"], reportType: "NON-AG" }, tolerance: 0.03 },
];

const host = (process.env.VITE_DATA_URL || DATA_HOST).replace(/\/$/, "");
const base = process.argv[2] ?? `${host}/${(await (await fetch(`${host}/manifest.json`)).json()).version}`;
const conn = await (await DuckDBInstance.create()).connect();
if (base.startsWith("http")) await conn.run("install httpfs; load httpfs");
const tmp = mkdtempSync(join(tmpdir(), "calpip-"));
for (const name of LOOKUPS) {
  const path = `${base}/lookup/${name}.json`;
  const rows = base.startsWith("http") ? await (await fetch(path)).json() : JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(join(tmp, `${name}.csv`), Papa.unparse(rows));
  await conn.run(lookupTable(name, join(tmp, `${name}.csv`)));
}
console.log(`data: ${base}\n`);
const pct = (a: number, b: number) => `${a >= b ? "+" : ""}${((a - b) / b * 100).toFixed(2)}%`.padStart(8);

let failures = 0;
for (const c of CASES) {
  const file = new URL(`../public/groundtruth/csv_records/${c.file}.txt`, import.meta.url).pathname;
  const header = readFileSync(file, "utf8").split("\n")[0].trim().split("\t");
  const tc = header.find((h) => /LBS_CHEMICAL|CHEMICAL_APPLIED/.test(h))!;
  const tp = header.find((h) => /LBS_PRODUCT|PRODUCT_APPLIED/.test(h))!;
  // detail exports (one row per record) get summed to their other columns, as CalPIP's "Summarize the Data" does
  const keys = header.filter((h) => ![tc, tp, "ADJUVANT", "USE_NUMBER"].includes(h));
  const sel: Selections = {
    years: [], counties: [], comtrs: [], zips: [], sites: [], products: [], chemicals: [], reportType: "Both",
    columns: [...keys, "POUNDS_CHEMICAL_APPLIED", "POUNDS_PRODUCT_APPLIED"], sortBy: [], ...c.sel,
  };
  const k = ["ADJUVANT", ...keys].map((h) => `coalesce("${h}"::varchar, '') "${h}"`).join(", ");
  const r = (await conn.runAndReadAll(`with
      o as (select ${k}, SUM_LBS_CHEMICAL chm, SUM_LBS_PRODUCT prd, true here from (${calpipQuery(sel, base)})),
      t as (select ${k}, sum("${tc}"::double) chm, sum("${tp}"::double) prd, true here
            from read_csv('${file}', delim='\\t', header=true, all_varchar=true, nullstr=['N/A', '']) group by all),
      j as (select concat_ws(' ', ${["ADJUVANT", ...keys].map((h) => `"${h}"`).join(", ")}) k, o.chm oc, t.chm tc, o.prd op, t.prd tp, o.here ours, t.here calpip
            from o full join t using (${["ADJUVANT", ...keys].map((h) => `"${h}"`).join(", ")}))
    select count(*) n, count(*) filter (where calpip is null) only_ours, count(*) filter (where ours is null) only_calpip,
      sum(oc) oc, sum(tc) tc, sum(op) op, sum(tp) tp, pow(corr(op, tp), 2) r2,
      coalesce(sum(coalesce(op, tp)) filter (where ours is null or calpip is null), 0) unmatched_lbs,
      string_agg(k || ': ' || coalesce(op, tp, 0), ', ') filter (where ours is null or calpip is null) unmatched
    from j`)).getRowObjectsJS()[0] as Record<string, number>;
  const tol = c.tolerance ?? 0.01;
  // CalPIP has a few records that are neither adjuvant nor not (ADJUVANT blank, a few lbs a year); here they're adjuvant
  const ok = Math.abs(r.oc / r.tc - 1) <= tol && Math.abs(r.op / r.tp - 1) <= tol
    && (r.n < 3 || r.r2 >= 0.99) && r.unmatched_lbs <= Math.max(10, 1e-5 * r.tp);
  failures += ok ? 0 : 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${c.name.padEnd(40)} ${String(r.n).padStart(5)} rows (${r.only_ours} only ours, ` +
    `${r.only_calpip} only CalPIP)  AI ${pct(r.oc, r.tc)}  product ${pct(r.op, r.tp)}  r² ${r.r2?.toFixed(4)}` +
    (r.unmatched ? `\n     unmatched (key: product lbs): ${String(r.unmatched).slice(0, 300)}` : ""));
}
console.log(failures ? `\n${failures} of ${CASES.length} differ` : `\nall ${CASES.length} match CalPIP`);
process.exit(failures ? 1 : 0);
