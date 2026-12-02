import React from "react";
import Papa from "papaparse";
import { Alert, Box, Button, CircularProgress, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import { getDb, query } from "../utils/db";
import { DATA_URL, END_YEAR, START_YEAR, VERSION } from "../manifest";
import {
  COLUMNS, DEFAULT_COLUMNS, DEFAULT_SORT, LOOKUPS, calpipQuery, lookupTable, outputName, supported,
  type ReportType, type Selections,
} from "../utils/calpip";

// CalPIP's Pesticide Use Report query (https://calpip.cdpr.ca.gov/main.cfm), step for step: pick criteria by
// category from the navigation menu, check My Selections, choose columns in Format Output, Submit Query.
// It runs in the browser on the Explorer's data instead of being emailed. ?page=calpip

type Option = { value: string; label: string; disabled?: boolean };
type Lookups = Record<(typeof LOOKUPS)[number], Record<string, string>[]>;
type Page = "year" | "county" | "comtrs" | "zip" | "site" | "product" | "chemical" | "reptype" | "format" | "selections" | "results";
type Result = { cols: string[]; rows: Record<string, unknown>[]; ms: number };

const MAX_ROWS = 500_000; // ponytail: rows are held in memory to build the files; stream them if this gets in the way
const initial = (): Selections => ({
  years: [String(END_YEAR)], counties: [], comtrs: [], zips: [], sites: [], products: [], chemicals: [],
  reportType: "Both", columns: DEFAULT_COLUMNS, sortBy: DEFAULT_SORT,
});
const pad = (code: string) => code.padStart(2, "0");
const YEARS = Array.from({ length: END_YEAR - START_YEAR + 1 }, (_, i) => String(END_YEAR - i));
const NAV: [string, [Page, string][]][] = [
  ["Date", [["year", "Year"]]],
  ["Location", [["county", "County"], ["comtrs", "COMTRS"], ["zip", "Zip Code"]]],
  ["Site/Crop", [["site", "Name Search"]]],
  ["Product", [["product", "Name Search"]]],
  ["Chemical", [["chemical", "Name Search"]]],
  ["Other Criteria", [["reptype", "Ag/NonAg"]]],
];
const REPORT_TYPES: [ReportType, string, string][] = [
  ["AG", "Ag Only", "Ag records only."],
  ["NON-AG", "NonAg Only", "NonAg records only."],
  ["Both", "Both", "Ag and NonAg records."],
];

let lookupsLoaded: Promise<void> | undefined;
const loadLookups = (lk: Lookups) =>
  (lookupsLoaded ??= (async () => {
    const db = await getDb();
    for (const name of LOOKUPS) {
      await db.registerFileText(`lookup_${name}.csv`, Papa.unparse(lk[name]));
      await query(lookupTable(name, `lookup_${name}.csv`));
    }
  })().catch((e) => {
    lookupsLoaded = undefined;
    throw e;
  }));

// CalPIP prints N/A for an adjuvant's chemical name, code and pounds
const cell = (col: string, v: unknown) => (v == null ? (/CHEMICAL/.test(col) ? "N/A" : "") : String(v));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const save = (name: string, text: string, type: string) => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

const btn = { textTransform: "none", mr: 1, mb: 1 } as const;
const listbox: React.CSSProperties = { width: "100%", maxWidth: "40rem", display: "block", margin: "0.5rem 0", fontSize: "0.85rem" };

// CalPIP's selection widget: search, Add All / Add Selected, then a Selected Items list with Remove All / Remove Selected
const PickList: React.FC<{
  name: string;
  options: Option[];
  selected: string[];
  onChange: (v: string[]) => void;
  letters?: boolean;
}> = ({ name, options, selected, onChange, letters }) => {
  const [search, setSearch] = React.useState("");
  const [filter, setFilter] = React.useState<{ text?: string; letter?: string }>({});
  const avail = React.useRef<HTMLSelectElement>(null);
  const chosen = React.useRef<HTMLSelectElement>(null);
  const labels = React.useMemo(() => new Map(options.map((o) => [o.value, o.label])), [options]);
  const shown = React.useMemo(() => {
    const has = new Set(selected);
    const text = filter.text?.toUpperCase();
    const l = filter.letter;
    return options.filter(
      (o) =>
        !has.has(o.value) &&
        (!text || o.label.toUpperCase().includes(text)) &&
        (!l || (l === "Misc" ? !/^[a-z]/i.test(o.label) : o.label.toUpperCase().startsWith(l)))
    );
  }, [options, selected, filter]);
  // memoized: the product list is ~14,000 options
  const optionEls = React.useMemo(
    () => shown.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>),
    [shown]
  );
  const picked = (ref: React.RefObject<HTMLSelectElement>) => [...(ref.current?.selectedOptions ?? [])].map((o) => o.value);
  return (
    <Box sx={{ my: 2 }}>
      {letters && (
        <Box sx={{ mb: 1, fontSize: "0.85rem" }}>
          Click to Display Available {name} by Letter:{" "}
          {[..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", "Misc", "All"].map((l) => (
            <button key={l} type="button" onClick={() => setFilter(l === "All" ? {} : { letter: l })} style={{ margin: 1 }}>
              {l}
            </button>
          ))}
        </Box>
      )}
      <Typography component="h2" variant="subtitle1" fontWeight="bold">Available {name}</Typography>
      <form onSubmit={(e) => (e.preventDefault(), setFilter({ text: search }))}>
        <input aria-label={`Search for ${name}`} placeholder="Search..." value={search} onChange={(e) => setSearch(e.target.value)} />{" "}
        <button type="submit">Search</button>{" "}
        <button type="button" onClick={() => (setSearch(""), setFilter({}))}>Clear Search</button>{" "}
        <strong style={{ fontSize: "0.85rem" }}>{shown.length.toLocaleString()} items displayed</strong>{" "}
        <button type="button" onClick={() => onChange([...selected, ...shown.filter((o) => !o.disabled).map((o) => o.value)])}>Add All</button>{" "}
        <button type="button" onClick={() => onChange([...selected, ...picked(avail)])}>Add Selected</button>
      </form>
      <select multiple size={12} ref={avail} aria-label={`List of ${name}`} style={listbox}
        onDoubleClick={() => onChange([...selected, ...picked(avail)])}>
        {optionEls}
      </select>
      <Box sx={{ fontSize: "0.85rem" }}>
        Selected Items: <strong>{selected.length} items selected</strong>{" "}
        <button type="button" onClick={() => onChange([])}>Remove All</button>{" "}
        <button type="button" onClick={() => { const drop = new Set(picked(chosen)); onChange(selected.filter((v) => !drop.has(v))); }}>
          Remove Selected
        </button>
      </Box>
      <select multiple size={Math.min(8, Math.max(3, selected.length))} ref={chosen} aria-label={`Selected ${name}`} style={listbox}>
        {selected.map((v) => <option key={v} value={v}>{labels.get(v) ?? v}</option>)}
      </select>
    </Box>
  );
};

const Help: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Typography variant="body2" component="div" sx={{ "& li": { mb: 0.5 } }}>{children}</Typography>
);

export const CalpipQuery: React.FC = () => {
  const [sel, setSel] = React.useState(initial);
  const [page, setPage] = React.useState<Page>("selections");
  const [lk, setLk] = React.useState<Lookups>();
  const [sections, setSections] = React.useState<Option[]>([]);
  const [zips, setZips] = React.useState<Option[]>();
  const [fileTypes, setFileTypes] = React.useState({ txt: true, htm: true });
  const [result, setResult] = React.useState<Result | Error>();
  const set = (patch: Partial<Selections>) => setSel((s) => ({ ...s, ...patch }));

  React.useEffect(() => {
    Promise.all(LOOKUPS.map((n) => fetch(`${DATA_URL}/lookup/${n}.json`).then((r) => r.json())))
      .then((rs) => setLk(Object.fromEntries(LOOKUPS.map((n, i) => [n, rs[i]])) as Lookups))
      .catch((e) => setResult(e));
  }, []);
  // like CalPIP, the section list follows the selected counties
  React.useEffect(() => {
    if (!sel.counties.length) return setSections([]);
    query(`select geo from '${DATA_URL}/geo/section.parquet' where geo[1:2] in (${sel.counties.map((c) => `'${pad(c)}'`).join(", ")}) order by geo`)
      .then((rows) => setSections(rows.map((r) => ({ value: String(r.geo), label: String(r.geo) }))))
      .catch((e) => setResult(e));
  }, [sel.counties]);
  React.useEffect(() => {
    if (page === "zip" && !zips)
      query(`select geo from '${DATA_URL}/geo/zip.parquet' order by geo`)
        .then((rows) => setZips(rows.map((r) => ({ value: String(r.geo), label: String(r.geo) }))))
        .catch((e) => setResult(e));
  }, [page, zips]);

  const opts = React.useMemo(() => {
    const o = (rows: Record<string, string>[] = [], value: string, label: (r: Record<string, string>) => string) =>
      rows.map((r) => ({ value: r[value], label: label(r) }));
    return {
      counties: o(lk?.counties, "CountyCode", (r) => `${pad(r.CountyCode)} ${r.Name.replace(/ County$/, "")}`),
      sites: o(lk?.sites, "site_code", (r) => r.site_name.trim()),
      products: o(lk?.products, "product_code", (r) => `${r.product_name} (${r.product_code})`),
      chemicals: o(lk?.chemicals, "chem_code", (r) => r.chem_name),
      columns: Object.keys(COLUMNS).map((c) => ({ value: c, label: supported(c) ? c : `${c} (not in the Explorer's data)`, disabled: !supported(c) })),
    };
  }, [lk]);
  const label = (o: Option[], values: string[]) => {
    const m = new Map(o.map((x) => [x.value, x.label]));
    return values.map((v) => m.get(v) ?? v);
  };

  const submit = async () => {
    setPage("results");
    setResult(undefined);
    const t0 = performance.now();
    try {
      await loadLookups(lk!);
      const rows = await query(`${calpipQuery(sel, DATA_URL)} limit ${MAX_ROWS + 1}`);
      if (rows.length > MAX_ROWS)
        throw new Error(`The query returns more than ${MAX_ROWS.toLocaleString()} rows. Add criteria, or remove output columns, to narrow it.`);
      setResult({ cols: ["ADJUVANT", ...sel.columns.filter(supported).map(outputName)], rows, ms: performance.now() - t0 });
    } catch (e) {
      setResult(e as Error);
    }
  };

  const footer = (
    <Box sx={{ mt: 3 }}>
      <Typography variant="body2" fontWeight="bold" gutterBottom>
        To continue selecting query criteria, click on another category in the CalPIP Navigation Menu.
      </Typography>
      {page === "format" && (
        <Button variant="outlined" size="small" sx={btn} onClick={() => (set({ columns: DEFAULT_COLUMNS, sortBy: DEFAULT_SORT }), setFileTypes({ txt: true, htm: true }))}>
          Reset Page
        </Button>
      )}
      <Button variant="outlined" size="small" sx={btn} onClick={() => setPage("selections")}>My Selections</Button>
      <Button variant="outlined" size="small" sx={btn} onClick={() => (setSel(initial()), setResult(undefined), setPage("selections"))}>Start Over</Button>
      {(page === "format" || page === "selections") && (
        <Button variant="contained" size="small" sx={btn} disabled={!lk} onClick={submit}>Submit Query</Button>
      )}
    </Box>
  );

  const selections = (
    <Box component="dl" sx={{ fontSize: "0.9rem", "& dt": { fontWeight: "bold", mt: 1 }, "& dd": { ml: 2 } }}>
      <dt>Date - Year ({sel.years.length})</dt>
      <dd>{sel.years.join(", ") || "Nothing selected"}</dd>
      <dt>Location - County ({sel.counties.length})</dt>
      <dd>{label(opts.counties, sel.counties).join(", ") || "Nothing selected - Default to Statewide (All associated counties)"}</dd>
      <dt>Location - MTR/Section ({sel.comtrs.length})</dt>
      <dd>{sel.comtrs.join(", ") || "Nothing selected - Default to areas associated with other locations selected."}</dd>
      <dt>Location - Zip Code ({sel.zips.length})</dt>
      <dd>{sel.zips.join(", ") || "Nothing selected - Default to areas associated with other locations selected."}</dd>
      <dt>Site/Crop ({sel.sites.length})</dt>
      <dd>{label(opts.sites, sel.sites).join(", ") || "Nothing selected - Default to all associated with current selection."}</dd>
      <dt>Products ({sel.products.length})</dt>
      <dd>{label(opts.products, sel.products).join(", ") || "Nothing selected - Default to all available to current selection."}</dd>
      <dt>Chemicals ({sel.chemicals.length})</dt>
      <dd>{label(opts.chemicals, sel.chemicals).join(", ") || "Nothing Selected - Default to all currently associated or available."}</dd>
      <dt>Other Criteria</dt>
      <dd>{REPORT_TYPES.find(([v]) => v === sel.reportType)![2]}</dd>
      <dt>Output By:</dt>
      <dd>{["ADJUVANT", ...sel.columns.filter(supported)].join(" , ")}</dd>
      <dt>Group By:</dt>
      <dd>{["ADJUVANT", ...sel.columns.filter((c) => supported(c) && !c.startsWith("POUNDS_"))].join(" , ")}</dd>
      <dt>Sum By:</dt>
      <dd>{sel.columns.filter((c) => c.startsWith("POUNDS_")).join(" , ") || "Nothing Summarized"}</dd>
      <dt>Sort By:</dt>
      <dd>{sel.sortBy.filter((c) => sel.columns.includes(c)).join(" , ") || "Output column order"}</dd>
    </Box>
  );

  const pages: Record<Page, [string, React.ReactNode]> = {
    year: [
      "Select a Year",
      <>
        <Help>Default selection: the most recent year of data. Click a year in the Available Years menu; hold Ctrl or Shift to select more than one (CalPIP allows one per query).</Help>
        <Box sx={{ mt: 2, fontSize: "0.9rem" }}>Available Years ({YEARS.length}):</Box>
        <select multiple size={YEARS.length} aria-label="select box to select available years" style={{ ...listbox, maxWidth: "8rem" }}
          value={sel.years} onChange={(e) => set({ years: [...e.target.selectedOptions].map((o) => o.value) })}>
          {YEARS.map((y) => <option key={y}>{y}</option>)}
        </select>
        <strong>Year Selected: {sel.years.join(", ") || "none"}</strong>
      </>,
    ],
    county: [
      "Select County",
      <>
        <Help>Default selection: Statewide. Search or scroll, highlight counties (Shift or Ctrl for several) and click Add Selected.</Help>
        <PickList name="Counties" options={opts.counties} selected={sel.counties} onChange={(counties) => set({ counties })} />
      </>,
    ],
    comtrs: [
      "Select COMTRS",
      sel.counties.length ? (
        <>
          <Help>Sections (County, Meridian, Township, Range, Section) in the counties you selected. Selecting sections returns ag use only.</Help>
          <PickList name="Sections" options={sections} selected={sel.comtrs} onChange={(comtrs) => set({ comtrs })} />
        </>
      ) : (
        <Help>To populate the section menu on the COMTRS page, first select at least one County.</Help>
      ),
    ],
    zip: [
      "Select Zip Code",
      <>
        <Help>Note: returns agricultural pesticide use reports only. The Explorer assigns each section's use to zip codes by area share, so zip codes can't be combined with COMTRS.</Help>
        {zips ? <PickList name="Zip Codes" options={zips} selected={sel.zips} onChange={(z) => set({ zips: z })} /> : <CircularProgress size="1rem" />}
      </>,
    ],
    site: [
      "Select Site/Crop/Commodities",
      <>
        <Help>Default selection: all sites/crops.</Help>
        <PickList name="Sites/Crops" letters options={opts.sites} selected={sel.sites} onChange={(sites) => set({ sites })} />
      </>,
    ],
    product: [
      "Select Products",
      <>
        <Help>Default selection: all products. Search by product name or DPR product number.</Help>
        <PickList name="Products" options={opts.products} selected={sel.products} onChange={(products) => set({ products })} />
      </>,
    ],
    chemical: [
      "Select Chemical / Active Ingredients",
      <>
        <Help>Default selection: all chemicals. Note: selecting chemicals leaves out adjuvants, as in CalPIP.</Help>
        <PickList name="Chemicals" letters options={opts.chemicals} selected={sel.chemicals} onChange={(chemicals) => set({ chemicals })} />
      </>,
    ],
    reptype: [
      "Reporting Type",
      <>
        {REPORT_TYPES.map(([v, l]) => (
          <Box key={v} component="label" sx={{ display: "block", fontSize: "0.9rem" }}>
            <input type="radio" name="ifag" value={v} checked={sel.reportType === v} onChange={() => set({ reportType: v })} /> {l}
          </Box>
        ))}
        <Help>Defaults to "Both" if no selection is made. Section and zip code use is ag only.</Help>
      </>,
    ],
    format: [
      "Format Output",
      <>
        <Help>Default selection: CalPIP's default columns, less DATE, AMOUNT_TREATED and UNIT_TREATED, which need individual records.</Help>
        <PickList name="Data Columns" options={opts.columns} selected={sel.columns} onChange={(columns) => set({ columns })} />
        <Typography component="h2" variant="subtitle1" fontWeight="bold">Summarize Data</Typography>
        <label style={{ fontSize: "0.9rem" }}>
          <input type="checkbox" checked disabled /> Summarize the Data
        </label>
        <Help>
          Always on: the Explorer's data is summed by month, site, product and chemical, so it has no individual records.
          Pounds are summed over the other columns you choose, and ADJUVANT is always included, as in CalPIP.
        </Help>
        <Typography component="h2" variant="subtitle1" fontWeight="bold" sx={{ mt: 2 }}>Sort-By Columns</Typography>
        <Help>Without Sort-By columns, rows sort by the output columns in order.</Help>
        <PickList name="Sort-By Columns" options={opts.columns.filter((c) => sel.columns.includes(c.value) && !c.disabled)}
          selected={sel.sortBy.filter((c) => sel.columns.includes(c))} onChange={(sortBy) => set({ sortBy })} />
        <Typography component="h2" variant="subtitle1" fontWeight="bold">Output File Format/Type</Typography>
        {(["txt", "htm"] as const).map((t) => (
          <label key={t} style={{ fontSize: "0.9rem", marginRight: "1rem" }}>
            <input type="checkbox" checked={fileTypes[t]} onChange={(e) => setFileTypes((f) => ({ ...f, [t]: e.target.checked }))} />{" "}
            {t === "txt" ? "Tab-delimited text (default)" : "HTML table"}
          </label>
        ))}
      </>,
    ],
    selections: [
      "My Selections",
      <>
        <Help>You have selected the following query criteria:</Help>
        {selections}
        <Typography component="h2" variant="subtitle1" fontWeight="bold" sx={{ mt: 2 }}>Differences from CalPIP</Typography>
        <Help>
          <ul>
            <li>Results are always summaries, by month at the finest. Columns that need individual records (DATE, acres, grower, permit, license and use numbers) aren't available.</li>
            <li>Active-ingredient pounds are product pounds times percent active ingredient. Since 2026.01 CalPIP rounds each record to a whole pound, so chemicals used in small amounts can differ by 10% or more.</li>
            <li>Each product application is counted once. CalPIP merges a product's active ingredients when their pounds are identical, so its product pounds run 0.2–0.8% lower.</li>
            <li>Sections and zip codes cover ag use only. Non-ag use shows a blank COMTRS. Zip codes get each section's use by area share and can't be combined with COMTRS.</li>
            <li>Site names are the Explorer's short names (ALFALFA, not ALFALFA (FORAGE - FODDER) (ALFALFA HAY)). Products are searched by name or DPR product number, not EPA registration number.</li>
            <li>Years {START_YEAR}–{END_YEAR}, more than one per query if you like.</li>
          </ul>
        </Help>
      </>,
    ],
    results: ["Query Results", <Results result={result} fileTypes={fileTypes} criteria={selections} />],
  };
  const [title, body] = pages[page];
  const count: Partial<Record<Page, number>> = {
    year: sel.years.length, county: sel.counties.length, comtrs: sel.comtrs.length, zip: sel.zips.length,
    site: sel.sites.length, product: sel.products.length, chemical: sel.chemicals.length,
  };
  const link = (p: Page, text: string) => (
    <Box component="button" type="button" onClick={() => setPage(p)}
      sx={{ display: "block", border: 0, background: "none", cursor: "pointer", p: "2px 0 2px 1rem", color: "primary.main", font: "inherit",
        fontWeight: page === p ? "bold" : "normal", textDecoration: "underline", fontSize: "0.9rem", textAlign: "left" }}>
      {text}{count[p] ? ` (${count[p]})` : ""}
    </Box>
  );

  return (
    <Box sx={{
      background: "white", minHeight: "100vh", fontFamily: (t) => t.typography.fontFamily,
      // index.css styles every button dark: CalPIP's are plain form buttons
      "& main button:not(.MuiButton-root)": { background: "#f0f0f0", color: "#222", border: "1px solid #999", p: "1px 8px", fontSize: "0.8rem", fontWeight: "normal" },
    }}>
      <Box sx={{ background: "#046b99", color: "white", px: 3, py: 1.5 }}>
        <Typography fontSize="0.8rem">California Pesticide Information Portal (CalPIP) query, on the Pesticide Data Explorer's data</Typography>
        <Typography fontWeight="bold">Query Pesticide Use Report</Typography>
      </Box>
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 3, p: 3 }}>
        <Box component="nav" aria-label="CalPIP Navigation Menu" sx={{ width: "13rem", flexShrink: 0 }}>
          {link("selections", "My Selections")}
          <Box sx={{ fontSize: "0.8rem", mt: 1 }}>Selected Data Source</Box>
          <Box sx={{ fontWeight: "bold", fontSize: "0.9rem" }}>Pesticide Use Report</Box>
          <Box sx={{ fontSize: "0.8rem", mt: 1 }}>Search by Data Category</Box>
          {NAV.map(([group, items]) => (
            <Box key={group} sx={{ mt: 1 }}>
              <Box sx={{ fontWeight: "bold", fontSize: "0.9rem" }}>{group}</Box>
              {items.map(([p, text]) => <React.Fragment key={p}>{link(p, text)}</React.Fragment>)}
            </Box>
          ))}
          <Box sx={{ mt: 2 }}>{link("format", "Format Output")}</Box>
        </Box>
        <Box component="main" sx={{ flex: 1, minWidth: "18rem" }}>
          <Typography component="h1" variant="h5" fontWeight="bold" gutterBottom>{title}</Typography>
          {!lk && !(result instanceof Error) && <CircularProgress size="1rem" />}
          {body}
          {footer}
          <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 3 }}>
            Data version {VERSION} ({START_YEAR}–{END_YEAR}). How it compares with CalPIP: <a href="?page=validation">data validation</a>.
          </Typography>
        </Box>
      </Box>
    </Box>
  );
};

const Results: React.FC<{ result?: Result | Error; fileTypes: { txt: boolean; htm: boolean }; criteria: React.ReactNode }> = ({ result, fileTypes, criteria }) => {
  if (!result) return <Box><CircularProgress size="1rem" /> Running the query in your browser…</Box>;
  if (result instanceof Error) return <Alert severity="error">{result.message}</Alert>;
  const { cols, rows, ms } = result;
  const name = `pur_query_${new Date().toISOString().slice(0, 19).replace(/\D/g, "")}`;
  const lines = () => rows.map((r) => cols.map((c) => cell(c, r[c])));
  return (
    <>
      <Typography gutterBottom>
        {rows.length.toLocaleString()} rows in {(ms / 1000).toFixed(1)} s.{" "}
        {fileTypes.txt && (
          <Button size="small" variant="contained" sx={btn} disabled={!rows.length}
            onClick={() => save(`${name}.txt`, [cols, ...lines()].map((l) => l.join("\t")).join("\n"), "text/tab-separated-values")}>
            Download tab-delimited text
          </Button>
        )}
        {fileTypes.htm && (
          <Button size="small" variant="outlined" sx={btn} disabled={!rows.length}
            onClick={() => save(`${name}.htm`, `<!doctype html><meta charset="utf-8"><title>${name}</title><table border="1">\n<tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr>\n${lines().map((l) => `<tr>${l.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("\n")}\n</table>`, "text/html")}>
            Download HTML table
          </Button>
        )}
      </Typography>
      <details>
        <summary style={{ cursor: "pointer", fontSize: "0.9rem" }}>Query criteria</summary>
        {criteria}
      </details>
      {rows.length > 0 && (
        <Box sx={{ overflowX: "auto", mt: 2 }}>
          <Typography variant="body2" color="text.secondary">First {Math.min(100, rows.length)} rows:</Typography>
          <Table size="small">
            <TableHead>
              <TableRow>{cols.map((c) => <TableCell key={c}>{c}</TableCell>)}</TableRow>
            </TableHead>
            <TableBody>
              {rows.slice(0, 100).map((r, i) => (
                <TableRow key={i}>{cols.map((c) => <TableCell key={c}>{cell(c, r[c])}</TableCell>)}</TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
    </>
  );
};
