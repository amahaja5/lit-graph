import { getS2Client, getTypeSafeClient } from "../../lib/setup.js";
import { createSearchHandler } from "../../lib/papers/searchHandler.js";

export default function handler(req, res) {
  const { action, ...query } = req.query || {};
  return createSearchHandler({
    client: getS2Client(),
    typesafeClient: getTypeSafeClient(),
  })(req, res, action, query);
}
