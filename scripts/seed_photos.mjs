/**
 * 写真付きレシピ一括投入スクリプト（YouTube多ジャンル + TheMealDB + 楽天レシピ）
 * 楽天が503で落ちている時でも、YouTubeとTheMealDBだけで一気に写真付きレシピを増やせます
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fetchRakutenRecipes } from "./fetch_rakuten.mjs";
import { fetchYouTubeRecipes } from "./fetch_youtube.mjs";
import { fetchTheMealDBRecipes } from "./fetch_themealdb.mjs";
import { normalizeExternalRecipeWithGemini } from "./normalize_gemini.mjs";
import {
  isSheetsConfigured,
  readLedgerRecipes,
  appendLedgerRecipes,
  appendExecutionLogs,
} from "./sheets_sync.mjs";

const RECIPES_PATH = path.resolve("./recipes.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const YT_QUERIES = [
  "簡単 主菜 豚肉 鶏肉 レシピ",
  "簡単 副菜 野菜 おかず レシピ",
  "簡単 味噌汁 スープ 汁物 レシピ",
  "簡単 丼 麺 パスタ ご飯 レシピ",
  "フライパンだけ 時短 レシピ",
  "レンジだけ 簡単 おかず レシピ",
  "和食 家庭料理 定番 レシピ",
  "簡単 スイーツ お菓子 レシピ",
];

function getTodayJst() {
  const now = new Date();
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

async function main() {
  if (!process.env.GEMINI_API_KEY) {
    console.error("GEMINI_API_KEY が必要です");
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
    try {
      const ledger = await readLedgerRecipes();
      sheetsToken = ledger.token;
      if (ledger.recipes.length > 0) base = ledger.recipes;
    } catch (err) {
      console.warn("Sheets 読み込み失敗:", err.message);
    }
  }

  const seenIds = new Set(base.map((r) => r.id));
  const seenUrls = new Set(base.map((r) => r.source_url).filter(Boolean));
  const rawPool = [];

  // 1. YouTube 多ジャンル取得
  for (const q of YT_QUERIES) {
    const res = await fetchYouTubeRecipes({ query: q, limit: 3 });
    if (res.status === "SUCCESS") rawPool.push(...res.items);
    await sleep(300);
  }

  // 2. TheMealDB（キー不要・写真付き）
  const mealRes = await fetchTheMealDBRecipes({ count: 2 });
  if (mealRes.status === "SUCCESS") rawPool.push(...mealRes.items);

  // 3. 楽天レシピ（キーがある場合のみ）
  const rakutenRes = await fetchRakutenRecipes({ limit: 4 });
  if (rakutenRes.status === "SUCCESS") rawPool.push(...rakutenRes.items);

  const added = [];
  for (const raw of rawPool) {
    if (seenIds.has(raw.raw_id) || (raw.source_url && seenUrls.has(raw.source_url))) continue;
    try {
      const normalized = await normalizeExternalRecipeWithGemini(raw, { date: today });
      if (!normalized.image_url) continue;
      seenIds.add(normalized.id);
      if (normalized.source_url) seenUrls.add(normalized.source_url);
      added.push(normalized);
      console.log(`+ [${normalized.source}] ${normalized.title}`);
    } catch (err) {
      console.warn(`整形スキップ (${raw.raw_id}): ${err.message}`);
    }
    await sleep(500);
  }

  const merged = [...added, ...base]
    .filter((r) => Boolean(r.image_url && String(r.image_url).startsWith("https://")))
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));

  await fs.writeFile(RECIPES_PATH, JSON.stringify(merged, null, 2) + "\n", "utf-8");
  console.log(`一括投入完了: 今回追加 ${added.length}件 / 合計 ${merged.length}件`);

  if (isSheetsConfigured()) {
    try {
      if (added.length > 0) await appendLedgerRecipes(added, sheetsToken);
      await appendExecutionLogs(
        [{ date: today, source: "写真レシピ一括投入", status: "SUCCESS", added_count: added.length, message: `YouTube+TheMealDB等から${added.length}件追加` }],
        sheetsToken
      );
    } catch (err) {
      console.warn("Sheets 書き込みエラー:", err.message);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
