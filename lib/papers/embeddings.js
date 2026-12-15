const MAX_BATCH_IDS = 250;

export function encodeUnitVectorInt8(vector) {
  if (!Array.isArray(vector) || vector.length === 0) return null;
  let normSq = 0;
  for (let i = 0; i < vector.length; i += 1) {
    const v = Number(vector[i]);
    if (!Number.isFinite(v)) return null;
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  if (!Number.isFinite(norm) || norm <= 0) return null;

  const quantized = new Int8Array(vector.length);
  for (let i = 0; i < vector.length; i += 1) {
    const unit = Math.max(-1, Math.min(1, Number(vector[i]) / norm));
    quantized[i] = Math.round(unit * 127);
  }
  return Buffer.from(quantized.buffer, quantized.byteOffset, quantized.byteLength).toString("base64");
}

export async function fetchCompactEmbeddings(s2Client, paperIds, { maxIds = MAX_BATCH_IDS } = {}) {
  const uniqueIds = [
    ...new Set(
      (Array.isArray(paperIds) ? paperIds : [])
        .map((id) => String(id || "").trim())
        .filter(Boolean),
    ),
  ].slice(0, Math.max(1, Math.min(MAX_BATCH_IDS, maxIds)));

  if (!uniqueIds.length) {
    return { model: null, dims: 0, count: 0, missingCount: 0, vectors: {} };
  }

  const rows = await s2Client.getPapersBatch(uniqueIds, {
    fields: "paperId,embedding.specter_v2",
  });

  const vectors = {};
  let model = null;
  let dims = 0;
  let count = 0;

  for (const row of Array.isArray(rows) ? rows : []) {
    const id = typeof row?.paperId === "string" ? row.paperId.trim() : "";
    const rawVec = row?.embedding?.vector;
    if (!id || !Array.isArray(rawVec) || rawVec.length === 0) continue;
    const encoded = encodeUnitVectorInt8(rawVec);
    if (!encoded) continue;
    vectors[id] = encoded;
    if (!model && typeof row.embedding?.model === "string") model = row.embedding.model;
    if (!dims) dims = rawVec.length;
    count += 1;
  }

  return {
    model,
    dims,
    count,
    missingCount: Math.max(0, uniqueIds.length - count),
    vectors,
  };
}
