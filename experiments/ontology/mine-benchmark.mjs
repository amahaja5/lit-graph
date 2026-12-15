import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { XMLParser } from "fast-xml-parser";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const FIXTURES_DIR = path.join(ROOT, "tests/fixtures");

const ONTOLOGIES = JSON.parse(
  fs.readFileSync(path.join(ROOT, "lib/papers/ontologies.json"), "utf8"),
);
const CURATED_DEV = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, "ontology-benchmark.json"), "utf8"),
);
const CURATED_TEST = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, "ontology-benchmark-test.json"), "utf8"),
);

const ARXIV_MAP = new Map(ONTOLOGIES.arxiv.map((c) => [c.code, c]));
const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanTitle(raw) {
  return String(raw || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\$[^$]+\$/g, " ")
    .replace(/\\[a-zA-Z]+/g, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^["'\s]+|["'.\s]+$/g, "")
    .trim();
}

function isGoodTopicTitle(title) {
  if (!title || title.length < 28 || title.length > 140) return false;
  if (/[^a-zA-Z0-9\s\-:,()/'&+]/.test(title)) return false;
  const words = title.split(/\s+/);
  if (words.length < 5 || words.length > 18) return false;
  if (/^(erratum|corrigendum|comment on|reply to|response to|editorial|retraction|correction)\b/i.test(title)) {
    return false;
  }
  return true;
}

function deterministicBucket(key) {
  const hex = crypto.createHash("sha256").update(String(key)).digest("hex").slice(0, 8);
  return parseInt(hex, 16) / 0xffffffff;
}

// ============================================================================
// 1. Mine Real-World arXiv Papers with Authoritative Category Labels
// ============================================================================
const ARXIV_TARGETS = [
  { cat: "cs.LG", group: "cs", count: 8 },
  { cat: "cs.CL", group: "cs", count: 8 },
  { cat: "cs.CV", group: "cs", count: 8 },
  { cat: "cs.CR", group: "cs", count: 8 },
  { cat: "cs.DB", group: "cs", count: 7 },
  { cat: "cs.DC", group: "cs", count: 7 },
  { cat: "cs.RO", group: "cs", count: 7 },
  { cat: "cs.IR", group: "cs", count: 7 },
  { cat: "cs.PL", group: "cs", count: 7 },
  { cat: "cs.GT", group: "cs", count: 7, allowEcon: true },
  { cat: "astro-ph.EP", group: "physics_math", count: 7 },
  { cat: "astro-ph.CO", group: "physics_math", count: 7 },
  { cat: "cond-mat.supr-con", group: "physics_math", count: 7 },
  { cat: "cond-mat.mtrl-sci", group: "physics_math", count: 7 },
  { cat: "quant-ph", group: "physics_math", count: 8 },
  { cat: "hep-th", group: "physics_math", count: 7 },
  { cat: "math.AG", group: "physics_math", count: 7 },
  { cat: "math.OC", group: "physics_math", count: 7 },
  { cat: "stat.ME", group: "physics_math", count: 7 },
  { cat: "stat.ML", group: "physics_math", count: 7 },
  { cat: "q-bio.BM", group: "biomed", count: 7 },
  { cat: "q-bio.GN", group: "biomed", count: 7 },
  { cat: "q-bio.NC", group: "biomed", count: 7 },
  { cat: "econ.TH", group: "economics", count: 7, isEcon: true },
  { cat: "econ.EM", group: "economics", count: 7, isEcon: true },
  { cat: "q-fin.PM", group: "economics", count: 6, isEcon: true },
];

async function mineArxiv() {
  const cases = [];
  const seen = new Set();

  for (const target of ARXIV_TARGETS) {
    const url = `https://export.arxiv.org/api/query?search_query=cat:${encodeURIComponent(target.cat)}&start=5&max_results=${target.count * 3}&sortBy=submittedDate&sortOrder=descending`;
    const res = await fetch(url);
    if (!res.ok) {
      console.warn(`arXiv ${target.cat} HTTP ${res.status}`);
      await sleep(1000);
      continue;
    }
    const xml = await res.text();
    const parsed = xmlParser.parse(xml);
    const rawEntries = parsed?.feed?.entry;
    const entries = Array.isArray(rawEntries) ? rawEntries : rawEntries ? [rawEntries] : [];

    let added = 0;
    for (const entry of entries) {
      if (added >= target.count) break;
      const idUrl = String(entry?.id || "");
      const m = idUrl.match(/arxiv\.org\/abs\/([^?\s]+)/i);
      if (!m) continue;
      const arxivId = m[1].replace(/v\d+$/i, "");
      if (seen.has(arxivId)) continue;

      const title = cleanTitle(entry?.title);
      if (!isGoodTopicTitle(title)) continue;

      const rawCats = entry?.category;
      const catList = (Array.isArray(rawCats) ? rawCats : rawCats ? [rawCats] : [])
        .map((c) => String(c?.["@_term"] || "").trim())
        .filter((code) => ARXIV_MAP.has(code));
      if (!catList.length) continue;

      // Skip papers whose titles cross into biomed if we're labeling usePubmed=false
      const lowerTitle = title.toLowerCase();
      const hasBioWord = /\b(clinical|patient|medical|disease|cancer|tumor|brain|protein|cell|gene|genomic|drug|hospital|health|biological|neuro|epidemic|covid|virus|mri|ct scan|radiology|pathology)\b/.test(lowerTitle);
      const hasEconWord = /\b(econom|market|auction|financ|stock|portfolio|price|pricing|wage|labor|trade|tax|monetary|inflation|firm|bank|credit|incentive|mechanism design)\b/.test(lowerTitle);

      const isBioCat = catList.some((c) => c.startsWith("q-bio."));
      const isEconCat = catList.some((c) => c.startsWith("econ.") || c.startsWith("q-fin."));

      if (!isBioCat && hasBioWord) continue;
      if (!isEconCat && !target.allowEcon && hasEconWord) continue;

      const s2Set = new Set(catList.map((c) => ARXIV_MAP.get(c)?.s2Field).filter(Boolean));
      if (target.cat.startsWith("stat.")) {
        s2Set.add("Mathematics");
        s2Set.add("Computer Science");
      }
      if (target.cat === "cond-mat.mtrl-sci") s2Set.add("Materials Science");
      if (isBioCat) {
        s2Set.add("Biology");
        s2Set.add("Medicine");
      }

      const expected = {
        s2FieldsAny: [...s2Set],
        arxivAny: [...new Set(catList)],
        usePubmed: isBioCat,
      };
      if (!isEconCat && !target.allowEcon) expected.forbidEcon = true;

      seen.add(arxivId);
      cases.push({
        id: `mined-arxiv-${arxivId.replace(/[^a-zA-Z0-9]/g, "_")}`,
        group: target.group,
        source: "arxiv",
        paperId: `ARXIV:${arxivId}`,
        query: title,
        expected,
      });
      added += 1;
    }
    process.stdout.write(`  arXiv ${target.cat}: +${added}\n`);
    await sleep(600);
  }
  return cases;
}

// ============================================================================
// 2. Mine Real-World PubMed Papers with Authoritative NLM MeSH Branches
// ============================================================================
const PUBMED_TARGETS = [
  { code: "C04", term: "Neoplasms", s2: ["Medicine", "Biology"], extraMesh: ["E02", "G12", "C15", "E01"], count: 9 },
  { code: "C14", term: "Cardiovascular Diseases", s2: ["Medicine"], extraMesh: ["E01", "E02", "E04", "C23"], count: 9 },
  { code: "C10", term: "Nervous System Diseases", s2: ["Medicine", "Biology", "Psychology"], extraMesh: ["F03", "E01", "E02", "A08"], count: 8 },
  { code: "C08", term: "Respiratory Tract Diseases", s2: ["Medicine"], extraMesh: ["C01", "C02", "C20", "E02"], count: 8 },
  { code: "C01", term: "Bacterial Infections", s2: ["Medicine", "Biology"], extraMesh: ["B03", "D27", "E02", "C23"], count: 8 },
  { code: "C02", term: "Virus Diseases", s2: ["Medicine", "Biology"], extraMesh: ["B04", "D20", "G12", "E02"], count: 8 },
  { code: "C18", term: "Nutritional and Metabolic Diseases", s2: ["Medicine", "Biology"], extraMesh: ["C19", "G07", "D27", "E02"], count: 8 },
  { code: "F03", term: "Mental Disorders", s2: ["Medicine", "Psychology"], extraMesh: ["F01", "F04", "E02", "D27"], count: 8 },
  { code: "G05", term: "Genetic Phenomena", s2: ["Biology", "Medicine"], extraMesh: ["D13", "E05", "C16", "G02"], count: 8 },
  { code: "G12", term: "Immune System Phenomena", s2: ["Biology", "Medicine"], extraMesh: ["C20", "D12", "D20", "E02"], count: 8 },
  { code: "D12", term: "Amino Acids, Peptides, and Proteins", s2: ["Biology", "Chemistry", "Medicine"], extraMesh: ["G02", "E05", "D08"], count: 8 },
  { code: "C20", term: "Immune System Diseases", s2: ["Medicine", "Biology"], extraMesh: ["G12", "E02", "D27"], count: 8 },
];

async function minePubmed() {
  const cases = [];
  const seen = new Set();

  for (const target of PUBMED_TARGETS) {
    const q = `${target.term}[MeSH Major Topic] AND english[la] AND 2022:2026[dp]`;
    const searchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=${encodeURIComponent(q)}&retmax=${target.count * 3}&retmode=json`;
    const sRes = await fetch(searchUrl);
    if (!sRes.ok) {
      console.warn(`PubMed esearch ${target.code} HTTP ${sRes.status}`);
      await sleep(800);
      continue;
    }
    const sJson = await sRes.json();
    const pmids = (sJson?.esearchresult?.idlist || []).filter((id) => !seen.has(id));
    if (!pmids.length) continue;

    await sleep(400);
    const fetchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${pmids.join(",")}&retmode=xml`;
    const fRes = await fetch(fetchUrl);
    if (!fRes.ok) {
      await sleep(800);
      continue;
    }
    const xml = await fRes.text();
    const parsed = xmlParser.parse(xml);
    const rawArticles = parsed?.PubmedArticleSet?.PubmedArticle;
    const articles = Array.isArray(rawArticles) ? rawArticles : rawArticles ? [rawArticles] : [];

    let added = 0;
    for (const art of articles) {
      if (added >= target.count) break;
      const pmid = String(art?.MedlineCitation?.PMID?.["#text"] ?? art?.MedlineCitation?.PMID ?? "").trim();
      if (!pmid || seen.has(pmid)) continue;
      const rawTitle = art?.MedlineCitation?.Article?.ArticleTitle;
      const titleText = typeof rawTitle === "string" ? rawTitle : rawTitle?.["#text"] || "";
      const title = cleanTitle(titleText);
      if (!isGoodTopicTitle(title)) continue;
      if (/\b(econom|cost[- ]effective|insurance|pricing|market|policy)\b/i.test(title)) continue;

      seen.add(pmid);
      cases.push({
        id: `mined-pmid-${pmid}`,
        group: "biomed",
        source: "pubmed",
        paperId: `PMID:${pmid}`,
        query: title,
        expected: {
          s2FieldsAny: target.s2,
          meshAny: [target.code, ...target.extraMesh],
          usePubmed: true,
          forbidEcon: true,
        },
      });
      added += 1;
    }
    process.stdout.write(`  PubMed ${target.code} (${target.term}): +${added}\n`);
    await sleep(500);
  }
  return cases;
}

// ============================================================================
// 3. Mine Real-World NBER Working Papers with Authoritative Program Labels
// ============================================================================
const NBER_TARGETS = [
  { facet: "programs:Asset Pricing", program: "Asset Pricing", extraNber: ["Corporate Finance", "Behavioral Finance"], jel: ["G1", "G0", "G2", "G4"], count: 8 },
  { facet: "programs:Corporate Finance", program: "Corporate Finance", extraNber: ["Asset Pricing", "Industrial Organization"], jel: ["G3", "G2", "G1", "L2"], count: 8 },
  { facet: "programs:Monetary Economics", program: "Monetary Economics", extraNber: ["Economic Fluctuations and Growth", "International Finance and Macroeconomics"], jel: ["E3", "E4", "E5", "E6"], count: 8 },
  { facet: "programs:Labor Studies", program: "Labor Studies", extraNber: ["Economics of Education", "Public Economics", "Children and Families"], jel: ["J0", "J1", "J2", "J3", "J4", "J6"], count: 8 },
  { facet: "programs:Public Economics", program: "Public Economics", extraNber: ["Political Economy", "Labor Studies", "Urban Economics"], jel: ["H0", "H1", "H2", "H3", "H4", "H5", "H6", "H7", "H8"], count: 8 },
  { facet: "programs:International Trade and Investment", program: "International Trade and Investment", extraNber: ["International Finance and Macroeconomics", "Industrial Organization"], jel: ["F1", "F2", "F6"], count: 8 },
  { facet: "programs:International Finance and Macroeconomics", program: "International Finance and Macroeconomics", extraNber: ["Monetary Economics", "International Trade and Investment"], jel: ["F3", "F4", "E4", "E5"], count: 7 },
  { facet: "programs:Industrial Organization", program: "Industrial Organization", extraNber: ["Market Design", "Productivity, Innovation, and Entrepreneurship"], jel: ["L1", "L2", "L4", "L5", "L6", "L8", "D4"], count: 8 },
  { facet: "programs:Development Economics", program: "Development Economics", extraNber: ["Political Economy", "Labor Studies", "Public Economics"], jel: ["O1", "O2", "O3", "O4", "I2", "I3"], count: 7 },
  { facet: "programs:Environment and Energy Economics", program: "Environment and Energy Economics", extraNber: ["Public Economics", "Industrial Organization"], jel: ["Q4", "Q5", "Q2", "Q3"], count: 8 },
  { facet: "programs:Economics of Education", program: "Economics of Education", extraNber: ["Labor Studies", "Children and Families", "Public Economics"], jel: ["I2", "J2", "J1"], count: 7 },
  { facet: "programs:Political Economy", program: "Political Economy", extraNber: ["Public Economics", "Development Economics", "Law and Economics"], jel: ["D7", "P1", "H1", "K4"], count: 7 },
  { facet: "groups:Market Design", program: "Market Design", extraNber: ["Industrial Organization", "Public Economics"], jel: ["D4", "C7", "D8", "L1"], count: 7 },
  { facet: "groups:Household Finance", program: "Household Finance", extraNber: ["Asset Pricing", "Behavioral Finance", "Public Economics"], jel: ["G5", "D1", "G2", "R2"], count: 7 },
];

async function mineNber() {
  const cases = [];
  const seen = new Set();

  for (const target of NBER_TARGETS) {
    const url = `https://www.nber.org/api/v1/working_page_listing/contentType/working_paper/_/_/search?page=1&perPage=35&facet=${encodeURIComponent(target.facet)}`;
    const res = await fetch(url);
    if (!res.ok) {
      console.warn(`NBER ${target.program} HTTP ${res.status}`);
      await sleep(500);
      continue;
    }
    const json = await res.json();
    const results = json?.results || [];

    let added = 0;
    for (const item of results) {
      if (added >= target.count) break;
      const wpId = String(item?.url || item?.id || "").split("/").pop();
      if (!wpId || seen.has(wpId)) continue;
      const title = cleanTitle(item?.title);
      if (!isGoodTopicTitle(title)) continue;
      if (/\b(health|hospital|patient|medical|mortality|disease|covid|vaccine|drug|mental|clinic|insurance)\b/i.test(title)) {
        continue; // avoid health-econ ambiguity when setting usePubmed=false
      }

      seen.add(wpId);
      cases.push({
        id: `mined-nber-${wpId}`,
        group: "economics",
        source: "nber",
        paperId: `NBER:${wpId}`,
        query: title,
        expected: {
          s2FieldsAny: ["Economics", "Business", "Political Science", "Environmental Science"],
          nberAny: [target.program, ...target.extraNber],
          jelPrefixAny: target.jel,
          usePubmed: false,
        },
      });
      added += 1;
    }
    process.stdout.write(`  NBER ${target.program}: +${added}\n`);
    await sleep(300);
  }
  return cases;
}

async function main() {
  console.log("Mining authoritative real-world benchmark queries...");
  const arxivCases = await mineArxiv();
  const pubmedCases = await minePubmed();
  const nberCases = await mineNber();

  const allMined = [...arxivCases, ...pubmedCases, ...nberCases];

  // Deduplicate by normalized title so no paper appears in both splits or duplicates curated queries
  const existingTitles = new Set([
    ...CURATED_DEV.cases.map((c) => c.query.toLowerCase()),
    ...CURATED_TEST.cases.map((c) => c.query.toLowerCase()),
  ]);
  const deduped = [];
  for (const c of allMined) {
    const key = c.query.toLowerCase();
    if (existingTitles.has(key)) continue;
    existingTitles.add(key);
    deduped.push(c);
  }

  // Deterministic 40% dev / 60% test stratified split by paperId hash (zero overlap)
  const minedDev = [];
  const minedTest = [];
  for (const c of deduped) {
    if (deterministicBucket(c.paperId) < 0.4) minedDev.push(c);
    else minedTest.push(c);
  }

  const nowIso = new Date().toISOString();
  const largeDev = {
    version: 2,
    split: "large-dev",
    nowYear: 2026,
    generatedAt: nowIso,
    description: "Combined curated dev split (30) + real-world ground-truth papers mined from arXiv, PubMed (MeSH), and NBER APIs.",
    cases: [...CURATED_DEV.cases, ...minedDev],
  };

  const largeTest = {
    version: 2,
    split: "large-test",
    nowYear: 2026,
    generatedAt: nowIso,
    description: "Combined curated blind held-out test split (50, incl. polysemy traps) + real-world ground-truth papers mined from arXiv, PubMed (MeSH), and NBER APIs (zero paperId/title overlap with large-dev).",
    cases: [...CURATED_TEST.cases, ...minedTest],
  };

  const devOut = path.join(FIXTURES_DIR, "ontology-benchmark-large-dev.json");
  const testOut = path.join(FIXTURES_DIR, "ontology-benchmark-large-test.json");
  fs.writeFileSync(devOut, `${JSON.stringify(largeDev, null, 2)}\n`);
  fs.writeFileSync(testOut, `${JSON.stringify(largeTest, null, 2)}\n`);

  console.log(`\nMined total: ${deduped.length} (arXiv=${arxivCases.length}, PubMed=${pubmedCases.length}, NBER=${nberCases.length})`);
  console.log(`Wrote ${devOut}: ${largeDev.cases.length} queries (30 curated + ${minedDev.length} mined)`);
  console.log(`Wrote ${testOut}: ${largeTest.cases.length} queries (50 curated + ${minedTest.length} mined)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
