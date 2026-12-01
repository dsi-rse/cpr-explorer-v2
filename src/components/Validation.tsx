import React from "react";
import {
  Box,
  CircularProgress,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import { getDb, query } from "../utils/db";
import { mapQuery, type Geo, type Params } from "../utils/queries";
import { DATA_URL } from "../manifest";

// Live check of the explorer's numbers against CalPIP query exports in public/groundtruth/csv_records.
// Each comparison runs the same map query the explorer runs, in the browser, against the current data.
type Comparison = {
  name: string;
  file: string; // CalPIP export id
  geo: Geo;
  params: Params;
  truthCols: [string, string]; // CalPIP [AI lbs, product lbs]
  join?: [string, string]; // [explorer key, CalPIP key] for per-area r²
  tolerance?: number; // max |total difference|, default 1%
};

const COUNTY_COLS: [string, string] = ["SUM_LBS_CHEMICAL", "SUM_LBS_PRODUCT"];
const SECTION_COLS: [string, string] = ["POUNDS_CHEMICAL_APPLIED", "POUNDS_PRODUCT_APPLIED"];
// DPR county codes are the counties in alphabetical order, as are California's odd FIPS codes
const BY_COUNTY: [string, string] = [`(right("FIPS", 3)::int + 1) // 2`, "COUNTY_CODE::int"];
const BY_SECTION: [string, string] = ["comtrs", "COMTRS"];
const year = (y: number) => ({ start: `${y}-01`, end: `${y}-12` });
const statewide2024 = (geo: Geo, name: string, tolerance?: number): Comparison => ({
  name: `2024 ag, statewide total by ${name}`,
  file: "242098686069715_261201120023",
  geo,
  params: { ...year(2024), usetype: "AG" },
  truthCols: COUNTY_COLS,
  tolerance,
});
// CalPIP Version 2026.01 exports, pulled 2026-12-01: one all-use county summary per year
const ALL_USE: [number, string][] = [
  [2017, "242098686069715_261201115945"], [2018, "242098686069715_261201115947"], [2019, "242098686069715_261201115949"],
  [2020, "242098686069715_261201120010"], [2021, "242098686069715_261201120013"], [2022, "242098686069715_261201120015"],
  [2023, "242098686069715_261201120018"], [2024, "242098686069715_261201120020"],
];

const COMPARISONS: Comparison[] = [
  ...ALL_USE.map(([y, file]): Comparison => ({ name: `${y} all use, by county`, file, geo: "county", params: { ...year(y), usetype: "*" }, truthCols: COUNTY_COLS, join: BY_COUNTY })),
  { name: "2024 ag, by county", file: "242098686069715_261201120023", geo: "county", params: { ...year(2024), usetype: "AG" }, truthCols: COUNTY_COLS, join: BY_COUNTY },
  { name: "2024 non-ag, by county", file: "242098686069715_261201120027", geo: "county", params: { ...year(2024), usetype: "NON-AG" }, truthCols: COUNTY_COLS, join: BY_COUNTY },
  { name: "2023 non-ag, by county", file: "140488361239316_260313130447", geo: "county", params: { ...year(2023), usetype: "NON-AG" }, truthCols: COUNTY_COLS, join: BY_COUNTY },
  { name: "2020 ag, by county", file: "12495048391211_241206085403", geo: "county", params: { ...year(2020), usetype: "AG" }, truthCols: COUNTY_COLS, join: BY_COUNTY },
  statewide2024("tract", "census tract"),
  statewide2024("school", "school district"),
  // some sections fall in no ZCTA, so zip totals run 2-3% low by construction (2024: 2.6% AI, 3.0% product)
  statewide2024("zip", "ZCTA", 0.035),
  statewide2024("township", "township"),
  statewide2024("section", "section"),
  { name: "2024 Sacramento alfalfa (ag), by section", file: "242098686069715_261201120032", geo: "section", params: { ...year(2024), usetype: "AG", site: "23001", county: "34" }, truthCols: SECTION_COLS, join: BY_SECTION },
  { name: "2020 Sacramento alfalfa (ag), by section", file: "12472378904908_241206074829", geo: "section", params: { ...year(2020), usetype: "AG", site: "23001", county: "34" }, truthCols: SECTION_COLS, join: BY_SECTION },
  { name: "2023 Sacramento alfalfa (ag), by section", file: "142340312794115_260318072125", geo: "section", params: { ...year(2023), usetype: "AG", site: "23001", county: "34" }, truthCols: SECTION_COLS, join: BY_SECTION },
  { name: "2020 Sacramento mineral oil (ag)", file: "12489387854613_241206083511", geo: "county", params: { ...year(2020), usetype: "AG", county: "34", chemical: "401" }, truthCols: COUNTY_COLS },
  { name: "2024 1,3-dichloropropene (ag), by section", file: "242098686069715_261201120037", geo: "section", params: { ...year(2024), usetype: "AG", chemical: "573" }, truthCols: COUNTY_COLS, join: BY_SECTION },
  { name: "2024 1,3-dichloropropene (ag), by county", file: "242098686069715_261201120042", geo: "county", params: { ...year(2024), usetype: "AG", chemical: "573" }, truthCols: COUNTY_COLS, join: BY_COUNTY },
  // applied in small amounts, so CalPIP's whole-pound rounding shows: active ingredient differs on purpose (Known differences)
  { name: "2024 abamectin (ag), by county", file: "242098686069715_261201120047", geo: "county", params: { ...year(2024), usetype: "AG", chemical: "2254" }, truthCols: COUNTY_COLS, join: BY_COUNTY },
];

const truthUrl = (file: string) => `${import.meta.env.BASE_URL}groundtruth/csv_records/${file}.txt`;

type Result = {
  ours_chm: number | null;
  ours_prd: number | null;
  truth_chm: number;
  truth_prd: number;
  r2_chm: number | null;
  r2_prd: number | null;
  ms: number;
};

const runComparison = async (c: Comparison): Promise<Result> => {
  const t0 = performance.now();
  const res = await fetch(truthUrl(c.file));
  if (!res.ok) throw new Error(`${truthUrl(c.file)}: ${res.status}`);
  await (await getDb()).registerFileText(`${c.file}.txt`, await res.text());
  const [tc, tp] = c.truthCols;
  // no join key: joining on null matches nothing, so r² comes back null
  const [ourKey, truthKey] = c.join ?? ["null", "null"];
  const [row] = await query(`with
    o as (select ${ourKey} k, lbs_chm_used chm, lbs_prd_used prd from (${mapQuery(c.geo, c.params, DATA_URL)})),
    t as (select ${truthKey} k, sum(${tc})::double chm, sum(${tp})::double prd
          from read_csv('${c.file}.txt', delim='\\t', nullstr=['N/A', ''], header=true) group by k),
    j as (select o.chm oc, t.chm tc, o.prd op, t.prd tp from o join t using (k))
    select (select sum(chm) from o) ours_chm, (select sum(prd) from o) ours_prd,
      (select sum(chm) from t) truth_chm, (select sum(prd) from t) truth_prd,
      (select pow(corr(oc, tc), 2) from j) r2_chm, (select pow(corr(op, tp), 2) from j) r2_prd`);
  return { ...(row as Omit<Result, "ms">), ms: performance.now() - t0 };
};

// null when the data has no use for the query, e.g. a CalPIP year the published build doesn't include yet
const lbs = (v: number | null) => (v == null ? "–" : v.toLocaleString(undefined, { maximumFractionDigits: 0 }));
const pct = (v: number) => `${v > 0 ? "+" : ""}${(v * 100).toFixed(2)}%`;

export const Validation: React.FC = () => {
  const [results, setResults] = React.useState<Record<string, Result | Error>>({});

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      // one at a time: the DuckDB worker runs queries serially anyway, and rows fill in as they finish
      for (const c of COMPARISONS) {
        const result = await runComparison(c).catch((e: Error) => e);
        if (cancelled) return;
        setResults((r) => ({ ...r, [c.name]: result }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Box sx={{ background: "white", p: 3, maxWidth: "75rem", mx: "auto" }}>
      <Typography component="h1" variant="h5" fontWeight="bold" gutterBottom>
        Data validation: Explorer vs. CalPIP
      </Typography>
      <Typography variant="body1" component="p" sx={{ fontSize: "0.9rem" }} gutterBottom>
        Each row re-runs an Explorer query in your browser, against the data the Explorer serves now, and compares it
        with a query exported from DPR's{" "}
        <a target="_blank" href="https://calpip.cdpr.ca.gov/main.cfm">
          California Pesticide Information Portal (CalPIP)
        </a>
        . Difference is (Explorer − CalPIP) / CalPIP over all areas. r² compares the per-area values where the
        CalPIP export has an area key.
      </Typography>
      <Typography variant="body2" component="p" color="text.secondary" gutterBottom>
        Data: <code>{DATA_URL}</code>
      </Typography>

      <Table size="small" sx={{ mt: 2 }}>
        <TableHead>
          <TableRow>
            <TableCell>Comparison</TableCell>
            <TableCell>Pounds</TableCell>
            <TableCell align="right">Explorer</TableCell>
            <TableCell align="right">CalPIP</TableCell>
            <TableCell align="right">Difference</TableCell>
            <TableCell align="right">r²</TableCell>
            <TableCell>Result</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {COMPARISONS.map((c) => {
            const r = results[c.name];
            const label = (
              <TableCell rowSpan={2} sx={{ verticalAlign: "top" }}>
                <strong>{c.name}</strong>
                <br />
                <Typography variant="caption" color="text.secondary">
                  <a href={truthUrl(c.file)} target="_blank">
                    CalPIP export {c.file}
                  </a>
                  {r && !(r instanceof Error) && ` · ${Math.round(r.ms)} ms`}
                </Typography>
              </TableCell>
            );
            if (!r || r instanceof Error)
              return (
                <TableRow key={c.name}>
                  {React.cloneElement(label, { rowSpan: 1 })}
                  <TableCell colSpan={6}>
                    {r ? <Typography color="error">{r.message}</Typography> : <CircularProgress size="1rem" />}
                  </TableCell>
                </TableRow>
              );
            return (["chm", "prd"] as const).map((m, i) => {
              const [ours, truth, r2] = [r[`ours_${m}`], r[`truth_${m}`], r[`r2_${m}`]];
              const diff = ((ours ?? 0) - truth) / truth;
              const ok = Math.abs(diff) <= (c.tolerance ?? 0.01) && (r2 == null || r2 >= 0.9);
              return (
                <TableRow key={c.name + m}>
                  {i === 0 && label}
                  <TableCell>{m === "chm" ? "Active ingredient" : "Product"}</TableCell>
                  <TableCell align="right">{lbs(ours)}</TableCell>
                  <TableCell align="right">{lbs(truth)}</TableCell>
                  <TableCell align="right">{pct(diff)}</TableCell>
                  <TableCell align="right">{r2 == null ? "–" : r2.toFixed(4)}</TableCell>
                  <TableCell sx={{ color: ok ? "success.main" : "error.main", fontWeight: "bold" }}>
                    {ok ? "Match" : "Differs"}
                  </TableCell>
                </TableRow>
              );
            });
          })}
        </TableBody>
      </Table>

      <Typography component="h2" variant="h6" fontWeight="bold" sx={{ mt: 3 }}>
        Known differences
      </Typography>
      <Typography variant="body1" component="div" sx={{ fontSize: "0.9rem" }}>
        <ul>
          <li>
            A match is a total within 1% (3.5% for ZCTAs) and, where per-area values exist, r² of at least 0.9.
          </li>
          <li>
            Since its 2024 data update (Version 2026.01), CalPIP rounds each record's active-ingredient pounds to a whole
            pound, and its summaries add up those rounded values. The Explorer uses the exact value, product pounds times
            the percent active ingredient, which matches every earlier CalPIP export. Totals barely move (CalPIP runs about
            0.05% lower statewide), but chemicals applied in small amounts differ: 2024 abamectin is about 11% above
            CalPIP.
          </li>
          <li>
            CalPIP's query tool collapses active-ingredient rows within one application when they have identical pounds
            and percent (for example propiconazole and tebuconazole in WOLMAN E), so it undercounts product pounds for
            some multi-AI products. The Explorer counts each product application once, in full; this is why Mendocino
            County product pounds run about 21% above CalPIP. Rounding makes identical pounds common, so in the 2026.01
            summaries without a chemical column CalPIP also runs about 0.1% low on active ingredient and 0.25–0.8% low on
            product.
          </li>
          <li>
            The 2020 exports and the 2023 non-ag and Sacramento alfalfa exports predate DPR's 2026.01 refresh of
            2019–2023, so expect small drift on those rows.
          </li>
          <li>ZCTA totals run 2–3% low by construction: some sections fall in no ZCTA.</li>
        </ul>
      </Typography>
    </Box>
  );
};
