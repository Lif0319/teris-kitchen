/**
 * 初期データ一括投入スクリプト（楽天レシピAPI カテゴリ巡回 + Gemini整形 + Sheets同期）
 * 使い方: RAKUTEN_APP_ID=... GEMINI_API_KEY=... node scripts/seed_rakuten.mjs
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fetchRakutenRecipes } from "./fetch_rakuten.mjs";
import { normalizeExternalRecipeWithGemini } from "./normalize_gemini.mjs";
import {
  isSheetsConfigured,
  readLedgerRecipes,
  appendLedgerRecipes,
  appendExecutionLogs,
} from "./sheets_sync.mjs";

const RECIPES_PATH = path.resolve("./recipes.json");
const CATEGORY_IDS = ["30", "31", "32", "14", "15", "16", "17", "18", "20", "21", "22", "23"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getTodayJst() {
  const now = new Date();
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

async function main() {
  if (!process.env.RAKUTEN_APP_ID || !process.env.GEMINI_API_KEY) {
    console.error("RAKUTEN_APP_ID と GEMINI_API_KEY の両方が必要です。");
    process.exit(1);
  }

  const today = getTodayJst();
  let base = [];
  try {
    base = JSON.parse(await fs.readFile(RECIPES_PATH, "utf-8"));
  } catch {
    base = [];
  }

  let sheetsToken = null;
  if (isSheetsConfigured()) {
    const ledger = await readLedgerRecipes();
    sheetsToken = ledger.token;
    if (ledger.recipes.length > 0) base = ledger.recipes;
  }

  const seenIds = new Set(base.map((r) => r.id));
  const seenUrls = new Set(base.map((r) => r.source_url).filter(Boolean));
  const added = [];

  for (const catId of CATEGORY_IDS) {
    const res = await fetchRakutenRecipes({ categoryId: catId, limit: 4 });
    if (res.status !== "SUCCESS") {
      console.warn(`カテゴリ ${catId} スキップ: ${res.message}`);
      await sleep(1200);
      continue;
    }

    for (const raw of res.items) {
      if (seenIds.has(raw.raw_id) || (raw.source_url && seenUrls.has(raw.source_url))) continue;
      try {
        const normalized = await normalizeExternalRecipeWithGemini(raw, { date: today });
        seenIds.add(normalized.id);
        if (normalized.source_url) seenUrls.add(normalized.source_url);
        added.push(normalized);
        console.log(`+ [${catId}] ${normalized.title}`);
      } catch (err) {
        console.warn(`整形失敗 (${raw.raw_id}): ${err.message}`);
      }
      await sleep(800);
    }
    await sleep(1200);
  }

  const merged = [...added, ...base];
  await fs.writeFile(RECIPES_PATH, JSON.stringify(merged, null, 2) + "\n", "utf-8");
  console.log(`初期投入完了: 今回追加 ${added.length}件 / 合計 ${merged.length}件`);

  if (isSheetsConfigured()) {
    if (added.length > 0) await appendLedgerRecipes(added, sheetsToken);
    await appendExecutionLogs(
      [{ date: today, source: "初期一括投入(楽天)", status: "SUCCESS", added_count: added.length, message: `${CATEGORY_IDS.length}カテゴリ巡回` }],
      sheetsToken
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
