import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { parseResearchDescriptor } from "../../lib/papers/ontologyParser.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const SPLITS = {
  dev: path.join(ROOT, "tests/fixtures/ontology-benchmark.json"),
  test: path.join(ROOT, "tests/fixtures/ontology-benchmark-test.json"),
};

export function loadSplit(splitName = "dev") {
  const filePath = SPLITS[splitName];
  if (!filePath) throw new Error(`Unknown split: ${splitName}`);
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export async function evaluateOntologyParser(parserFn = parseResearchDescriptor, { split = "dev" } = {}) {
  const benchmark = loadSplit(split);
  const nowYear = benchmark.nowYear;
  const counts = {
    s2Field: { hit: 0, total: 0 },
    arxiv: { hit: 0, total: 0 },
    jel: { hit: 0, total: 0, fp: 0, nonEconTotal: 0 },
    nber: { hit: 0, total: 0, fp: 0, nonEconTotal: 0 },
    mesh: { hit: 0, total: 0 },
    pubmed: { tp: 0, fp: 0, tn: 0, fn: 0 },
    style: { hit: 0, total: 0 },
    yearRange: { hit: 0, total: 0 },
  };
  const failures = [];
  const latenciesMs = [];

  for (const c of benchmark.cases) {
    const t0 = performance.now();
    const pred = await parserFn(c.query, { nowYear });
    latenciesMs.push(performance.now() - t0);

    const exp = c.expected;
    const caseErrors = [];

    if (exp.s2FieldsAny?.length) {
      counts.s2Field.total += 1;
      const ok = pred.s2Fields.some((f) => exp.s2FieldsAny.includes(f));
      if (ok) counts.s2Field.hit += 1;
      else caseErrors.push(`s2Fields: got [${pred.s2Fields.join(", ")}], expected any of [${exp.s2FieldsAny.join(", ")}]`);
    }

    if (exp.arxivAny?.length) {
      counts.arxiv.total += 1;
      const predCodes = pred.arxivCategories.map((x) => x.code);
      const ok = predCodes.some((code) => exp.arxivAny.includes(code));
      if (ok) counts.arxiv.hit += 1;
      else caseErrors.push(`arxiv: got [${predCodes.join(", ")}], expected any of [${exp.arxivAny.join(", ")}]`);
    }

    if (exp.jelPrefixAny?.length) {
      counts.jel.total += 1;
      const predCodes = pred.jelCodes.map((x) => x.code);
      const ok = predCodes.some((code) => exp.jelPrefixAny.some((prefix) => code.startsWith(prefix)));
      if (ok) counts.jel.hit += 1;
      else caseErrors.push(`jel: got [${predCodes.join(", ")}], expected prefix in [${exp.jelPrefixAny.join(", ")}]`);
    } else {
      counts.jel.nonEconTotal += 1;
      if (pred.jelCodes.length > 0) {
        counts.jel.fp += 1;
        caseErrors.push(`jel FP: unexpectedly emitted [${pred.jelCodes.map((x) => x.code).join(", ")}]`);
      }
    }

    if (exp.nberAny?.length) {
      counts.nber.total += 1;
      const predNames = pred.nberPrograms.map((x) => x.name);
      const ok = predNames.some((n) => exp.nberAny.includes(n));
      if (ok) counts.nber.hit += 1;
      else caseErrors.push(`nber: got [${predNames.join(", ")}], expected any of [${exp.nberAny.join(", ")}]`);
    } else if (!exp.jelPrefixAny?.length) {
      counts.nber.nonEconTotal += 1;
      if (pred.nberPrograms.length > 0) {
        counts.nber.fp += 1;
        caseErrors.push(`nber FP: unexpectedly emitted [${pred.nberPrograms.map((x) => x.name).join(", ")}]`);
      }
    }

    if (exp.meshAny?.length) {
      counts.mesh.total += 1;
      const predCodes = pred.meshBranches.map((x) => x.code);
      const ok = predCodes.some((code) => exp.meshAny.includes(code));
      if (ok) counts.mesh.hit += 1;
      else caseErrors.push(`mesh: got [${predCodes.join(", ")}], expected any of [${exp.meshAny.join(", ")}]`);
    }

    if (typeof exp.usePubmed === "boolean") {
      if (exp.usePubmed && pred.usePubmed) counts.pubmed.tp += 1;
      else if (exp.usePubmed && !pred.usePubmed) {
        counts.pubmed.fn += 1;
        caseErrors.push("pubmed FN: expected usePubmed=true, got false");
      } else if (!exp.usePubmed && pred.usePubmed) {
        counts.pubmed.fp += 1;
        caseErrors.push(`pubmed FP: expected usePubmed=false, got true (mesh=[${pred.meshBranches.map((m) => m.code + ":" + m.label).join(", ")}])`);
      } else {
        counts.pubmed.tn += 1;
      }
    }

    counts.style.total += 1;
    if (pred.style === exp.style) counts.style.hit += 1;
    else caseErrors.push(`style: got "${pred.style}", expected "${exp.style}"`);

    counts.yearRange.total += 1;
    const yrOk = JSON.stringify(pred.yearRange) === JSON.stringify(exp.yearRange);
    if (yrOk) counts.yearRange.hit += 1;
    else caseErrors.push(`yearRange: got ${JSON.stringify(pred.yearRange)}, expected ${JSON.stringify(exp.yearRange)}`);

    if (caseErrors.length) {
      failures.push({ id: c.id, group: c.group, query: c.query, errors: caseErrors });
    }
  }

  const rate = (a, b) => (b ? a / b : 1);
  const pubPrec = counts.pubmed.tp + counts.pubmed.fp ? counts.pubmed.tp / (counts.pubmed.tp + counts.pubmed.fp) : 1;
  const pubRec = counts.pubmed.tp + counts.pubmed.fn ? counts.pubmed.tp / (counts.pubmed.tp + counts.pubmed.fn) : 1;
  const pubF1 = pubPrec + pubRec ? (2 * pubPrec * pubRec) / (pubPrec + pubRec) : 0;
  const pubFpr = counts.pubmed.fp + counts.pubmed.tn ? counts.pubmed.fp / (counts.pubmed.fp + counts.pubmed.tn) : 0;
  const econFpRate = counts.jel.nonEconTotal ? counts.jel.fp / counts.jel.nonEconTotal : 0;

  const sortedLat = [...latenciesMs].sort((a, b) => a - b);
  const medianLatencyMs = sortedLat.length ? sortedLat[Math.floor(sortedLat.length / 2)] : 0;

  // Macro composite across the 6 core ontology tasks (excluding trivial style/year)
  const ontologyMacro = (
    rate(counts.s2Field.hit, counts.s2Field.total) +
    rate(counts.arxiv.hit, counts.arxiv.total) +
    rate(counts.jel.hit, counts.jel.total) +
    rate(counts.nber.hit, counts.nber.total) +
    rate(counts.mesh.hit, counts.mesh.total) +
    pubF1
  ) / 6;

  return {
    split,
    totalCases: benchmark.cases.length,
    perfectCases: benchmark.cases.length - failures.length,
    ontologyMacro,
    metrics: {
      s2FieldHit: rate(counts.s2Field.hit, counts.s2Field.total),
      arxivHit: rate(counts.arxiv.hit, counts.arxiv.total),
      jelHit: rate(counts.jel.hit, counts.jel.total),
      jelNonEconFpr: econFpRate,
      nberHit: rate(counts.nber.hit, counts.nber.total),
      meshHit: rate(counts.mesh.hit, counts.mesh.total),
      pubmedF1: pubF1,
      pubmedFpr: pubFpr,
      styleAcc: rate(counts.style.hit, counts.style.total),
      yearAcc: rate(counts.yearRange.hit, counts.yearRange.total),
      medianLatencyMs,
    },
    counts,
    failures,
  };
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const splitArg = process.argv.find((a) => a.startsWith("--split="))?.split("=")[1] || "dev";
  const jsonMode = process.argv.includes("--json");
  const report = await evaluateOntologyParser(parseResearchDescriptor, { split: splitArg });

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const pct = (x) => `${(x * 100).toFixed(1)}%`;
    const frac = (a, b) => `${pct(b ? a / b : 1)} (${a}/${b})`;
    console.log(`\nOntology Benchmark [${report.split.toUpperCase()}] (${report.totalCases} queries)`);
    console.log("=".repeat(68));
    console.log(`Macro Ontology Score : ${pct(report.ontologyMacro)}`);
    console.log(`Strict All-Pass Rate : ${frac(report.perfectCases, report.totalCases)}`);
    console.log(`S2 Field Hit@3       : ${frac(report.counts.s2Field.hit, report.counts.s2Field.total)}`);
    console.log(`arXiv Category Hit@3 : ${frac(report.counts.arxiv.hit, report.counts.arxiv.total)}`);
    console.log(`JEL Prefix Hit@3     : ${frac(report.counts.jel.hit, report.counts.jel.total)}  (non-econ FP: ${report.counts.jel.fp}/${report.counts.jel.nonEconTotal})`);
    console.log(`NBER Program Hit@2   : ${frac(report.counts.nber.hit, report.counts.nber.total)}  (non-econ FP: ${report.counts.nber.fp}/${report.counts.nber.nonEconTotal})`);
    console.log(`MeSH Branch Hit@2    : ${frac(report.counts.mesh.hit, report.counts.mesh.total)}`);
    console.log(`PubMed Routing F1    : ${pct(report.metrics.pubmedF1)}  (TP=${report.counts.pubmed.tp} FN=${report.counts.pubmed.fn} | TN=${report.counts.pubmed.tn} FP=${report.counts.pubmed.fp}, FPR=${pct(report.metrics.pubmedFpr)})`);
    console.log(`Style Accuracy       : ${frac(report.counts.style.hit, report.counts.style.total)}`);
    console.log(`Year Range Accuracy  : ${frac(report.counts.yearRange.hit, report.counts.yearRange.total)}`);
    console.log(`Median Latency       : ${report.metrics.medianLatencyMs.toFixed(2)} ms/query`);
    if (report.failures.length) {
      console.log(`\nFailures (${report.failures.length}/${report.totalCases}):`);
      for (const f of report.failures) {
        console.log(`  [${f.id}] (${f.group}) "${f.query}"`);
        for (const err of f.errors) console.log(`    - ${err}`);
      }
    }
  }
}
