// CalPIP's Pesticide Use Report query (calpip.cdpr.ca.gov: pick criteria by category, then Format Output) as DuckDB SQL
// over one data build. The build is summed to geo x month x use type x method x site x product x AI, so every result
// is what CalPIP calls a summary ("Summarize the Data"); columns that need single applications can't be produced.
// `pnpm calpip-check` runs CalPIP's own exported queries through this and compares them row by row.

export type ReportType = "AG" | "NON-AG" | "Both";
export type Selections = {
  years: string[];
  counties: string[]; // DPR county codes as the data has them: '1' .. '58'
  comtrs: string[];
  zips: string[];
  sites: string[];
  products: string[];
  chemicals: string[];
  reportType: ReportType;
  columns: string[]; // CalPIP output columns, in output order
  sortBy: string[];
};

// CalPIP's output columns, in its Format Output order: SQL over the summed cells, or why the data can't produce one
export const COLUMNS: Record<string, string> = {
  YEAR: "monthyear[1:4]",
  DATE: "",
  COUNTY_NAME: "upper(replace(c.Name, ' County', ''))",
  COMTRS: "comtrs",
  SITE_NAME: "s.site_name",
  PRODUCT_NAME: "p.product_name",
  POUNDS_PRODUCT_APPLIED: "prd",
  CHEMICAL_NAME: "if(chem_code = '0', null, ch.chem_name)",
  POUNDS_CHEMICAL_APPLIED: "chm",
  AMOUNT_TREATED: "",
  UNIT_TREATED: "",
  AERIAL_GROUND_INDICATOR: "aerial_ground",
  AERIAL_GROUND_DESCRIPTION:
    "case aerial_ground when 'A' then 'AERIAL' when 'G' then 'GROUND' when 'F' then 'FUM' when 'O' then 'OTHER' else 'UNKNOWN' end",
  AG_NONAG: "usetype",
  AMOUNT_PLANTED: "",
  AMOUNT_PRODUCT_APPLIED: "",
  APPLICATION_MONTH: "upper(monthname((monthyear || '-01')::date))",
  CHEMICAL_CODE: "nullif(chem_code, '0')",
  COUNTY_CODE: "lpad(county_cd, 2, '0')",
  GROWER_ID: "",
  LICENSE_NUMBER: "",
  MONTH_IN_YEAR: "monthyear[6:7]::int::varchar",
  OUTLIER: "",
  PERMITTING_COUNTY_NAME: "",
  PERMIT_NUMBER: "",
  PERMIT_YEAR: "",
  PLANTING_SEQUENCE: "",
  PRODUCT_CHEMICAL_PERCENT: "",
  PRODUCT_NUMBER: "prodno",
  QUALIFY_CODE: "",
  REGISTRATION_NUMBER: "",
  SITE_CODE: "site_code",
  SITE_LOCATION_ID: "",
  UNITS_PRODUCT_APPLIED: "",
  UNIT_PLANTED: "",
  UNIT_PLANTED_DESCRIPTION: "",
  UNIT_PRODUCT_APPLIED: "",
  UNIT_TREATED_DESCRIPTION: "",
  USE_NUMBER: "",
};
export const supported = (col: string) => COLUMNS[col] !== "";
// CalPIP's defaults, less DATE, AMOUNT_TREATED and UNIT_TREATED
export const DEFAULT_COLUMNS = ["YEAR", "COUNTY_NAME", "COMTRS", "SITE_NAME", "PRODUCT_NAME", "POUNDS_PRODUCT_APPLIED",
  "CHEMICAL_NAME", "POUNDS_CHEMICAL_APPLIED", "AERIAL_GROUND_INDICATOR"];
export const DEFAULT_SORT = ["YEAR", "COUNTY_NAME", "SITE_NAME", "PRODUCT_NAME", "CHEMICAL_NAME"];
// summed, and renamed in the output the way CalPIP names them in its summaries
const SUMS: Record<string, string> = { POUNDS_PRODUCT_APPLIED: "SUM_LBS_PRODUCT", POUNDS_CHEMICAL_APPLIED: "SUM_LBS_CHEMICAL" };
export const outputName = (col: string) => SUMS[col] ?? col;

// lookup/<name>.json, loaded as a table from a CSV copy (the browser's DuckDB has no JSON extension)
export const LOOKUPS = ["counties", "sites", "products", "chemicals"] as const;
export const lookupTable = (name: string, csvPath: string) =>
  `create or replace table lookup_${name} as from read_csv('${csvPath}', header=true, all_varchar=true, delim=',', quote='"', escape='"')`;

const list = (v: string[]) => v.map((x) => `'${x.replace(/'/g, "''")}'`).join(", ");

const source = (s: Selections, base: string) => {
  const use = (geo: string) => `'${base}/use/${geo}.parquet'`;
  const sections = s.comtrs.length > 0 || s.columns.includes("COMTRS");
  if (s.zips.length) {
    // ponytail: zip use is split from sections by area share, so there's no section to filter or show
    if (sections) throw new Error("Zip Code can't be combined with COMTRS: the Explorer splits each section's use across zip codes by area.");
    return `select *, null::varchar comtrs from ${use("zip")} where geo in (${list(s.zips)})`;
  }
  if (!sections) return `select *, null::varchar comtrs from ${use("county")}`;
  // the section table is ag only; non-ag use comes from the county table, without a section, unless sections are picked
  if (s.comtrs.length) return `select *, geo comtrs from ${use("section")} where geo in (${list(s.comtrs)})`;
  const ag = `select *, geo comtrs from ${use("section")}`;
  return s.reportType === "AG" ? ag : `${ag} union all select *, null::varchar comtrs from ${use("county")} where usetype = 'NON-AG'`;
};

export const calpipQuery = (s: Selections, base: string) => {
  const cols = s.columns.filter(supported);
  if (!s.years.length) throw new Error("Select a year.");
  const w = [
    // the range lets DuckDB skip row groups: the files are sorted by month
    `monthyear between '${s.years.reduce((a, b) => (a < b ? a : b))}-01' and '${s.years.reduce((a, b) => (a > b ? a : b))}-12'`,
    `monthyear[1:4] in (${list(s.years)})`,
  ];
  if (s.counties.length) w.push(`county_cd in (${list(s.counties)})`);
  if (s.sites.length) w.push(`site_code in (${list(s.sites)})`);
  if (s.products.length) w.push(`prodno in (${list(s.products)})`);
  if (s.chemicals.length) w.push(`chem_code in (${list(s.chemicals)})`);
  if (s.reportType !== "Both") w.push(`usetype = '${s.reportType}'`);
  // adjuvant records have no chemical code. A cell's product lbs repeat on each of its AI rows, so unless the output
  // splits by chemical, collapse each cell to one row first (max), counting each product use once.
  const byChem = cols.includes("CHEMICAL_NAME") || cols.includes("CHEMICAL_CODE");
  const keys = cols.filter((c) => !(c in SUMS));
  const out = cols.map((c) =>
    c in SUMS ? `round(${c === "POUNDS_CHEMICAL_APPLIED" ? "if(adj, null, chm)" : "prd"}, 4) "${SUMS[c]}"` : `"${c}"`
  );
  const sort = [...new Set([...s.sortBy.filter((c) => cols.includes(c)), ...cols])].map((c) => `"${outputName(c)}"`);
  return `with cells as (
      select geo, comtrs, county_cd, monthyear, usetype, aerial_ground, site_code, prodno, chem_code = '0' adj,
        ${byChem ? "chem_code," : ""} sum(chm) chm, max(prd) prd
      from (${source(s, base)}) where ${w.join(" and ")} group by all
    ), summed as (
      select adj, ${keys.map((c) => `${COLUMNS[c]} "${c}", `).join("")} sum(chm) chm, sum(prd) prd
      from cells
        left join lookup_counties c on c.CountyCode = cells.county_cd
        left join lookup_sites s using (site_code)
        left join lookup_products p on p.product_code = cells.prodno
        ${byChem ? "left join lookup_chemicals ch using (chem_code)" : ""}
      group by all
    )
    select ${[`if(adj, 'YES', 'NO') "ADJUVANT"`, ...out].join(", ")}
    from summed order by ${[...sort, '"ADJUVANT"'].join(", ")}`;
};
