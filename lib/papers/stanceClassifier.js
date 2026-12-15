const MAX_CANDIDATES = 20;
const MAX_BATCH_BYTES = 20_000;
const MAX_CONTEXT_CHARS = 420;
const MAX_SEED_ABSTRACT_CHARS = 600;

export const STANCE_CRITERIA = Object.freeze({
  challenges_or_rebuts: "The citing passage challenges, critiques, contradicts, or reports limitations or failures of the focus paper.",
  modifies_method: "The citing passage adopts, adapts, improves upon, or replaces the focus paper's method, model, or estimator.",
  replicates_or_audits: "The citing passage explicitly replicates, reproduces, audits, or empirically tests the focus paper's findings.",
  extends_domain: "The citing passage applies the focus paper's idea to a new domain, modality, dataset, or discipline.",
  background_mention: "The citing passage is a routine background citation, survey mention, or neutral acknowledgment.",
});

export function packStanceBatches(seed, candidates, { maxBytes = MAX_BATCH_BYTES } = {}) {
  const cleanSeed = {
    title: String(seed?.title || "").trim().slice(0, 220),
    abstract: String(seed?.abstract || "").trim().slice(0, MAX_SEED_ABSTRACT_CHARS),
  };

  const eligible = [];
  const seen = new Set();
  for (const raw of Array.isArray(candidates) ? candidates : []) {
    if (eligible.length >= MAX_CANDIDATES) break;
    const paperId = typeof raw?.paperId === "string" ? raw.paperId.trim() : "";
    if (!paperId || seen.has(paperId)) continue;
    const contexts = (Array.isArray(raw?.contexts) ? raw.contexts : [])
      .filter((c) => typeof c === "string" && c.trim())
      .slice(0, 2)
      .map((c) => c.trim().slice(0, MAX_CONTEXT_CHARS));
    if (!contexts.length) continue;
    seen.add(paperId);
    eligible.push({
      paperId,
      title: String(raw?.title || "").trim().slice(0, 180),
      contexts,
    });
  }

  const batches = [];
  let current = [];

  function buildPayload(items) {
    const state = {
      focus_paper: cleanSeed,
      citing_papers: Object.fromEntries(
        items.map((item, idx) => [`p${idx}`, { title: item.title, contexts: item.contexts }]),
      ),
    };
    const questions = Object.fromEntries(
      items.map((item, idx) => [
        `p${idx}`,
        {
          type: "choice",
          question: `How does citing paper p${idx} relate to focus_paper based on its citation contexts?`,
          criteria: STANCE_CRITERIA,
        },
      ]),
    );
    return { state, questions };
  }

  for (const item of eligible) {
    const next = [...current, item];
    const bytes = Buffer.byteLength(JSON.stringify(buildPayload(next)));
    if (bytes > maxBytes && current.length > 0) {
      batches.push({ items: current, ...buildPayload(current) });
      current = [item];
    } else if (bytes <= maxBytes) {
      current = next;
    }
  }
  if (current.length > 0) {
    batches.push({ items: current, ...buildPayload(current) });
  }

  return batches;
}

export async function classifyCitationStances({ seed, candidates, client, signal } = {}) {
  if (!client?.configured) {
    return { configured: false, model: null, stances: {} };
  }

  const batches = packStanceBatches(seed, candidates);
  if (!batches.length) {
    return { configured: true, model: client.model || null, stances: {} };
  }

  const stances = {};
  let model = client.model || null;

  for (const batch of batches) {
    const result = await client.evaluate({
      state: batch.state,
      questions: batch.questions,
      signal,
      rubricVersion: "stance-v1",
    });
    if (result?.model) model = result.model;
    for (let i = 0; i < batch.items.length; i += 1) {
      const answer = result?.answers?.[`p${i}`];
      if (!answer || typeof answer.choice !== "string") continue;
      stances[batch.items[i].paperId] = {
        stance: answer.choice,
        confidence: Number(answer.confidence) || 0,
        probabilities: answer.probabilities || {},
      };
    }
  }

  return { configured: true, model, stances };
}
