/**
 * てりずキッチン 毎日自動取得・同期スクリプト
 * - モジュール分離（楽天レシピ / YouTube / AI生成）で1つのAPIが落ちても他を継続
 * - Googleスプレッドシート連携時は台帳から同期＆「実行ログ」タブへ記録
 * - 重複（id / source_url）を排除して recipes.json を更新
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fetchRakutenRecipes } from "./scripts/fetch_rakuten.mjs";
import { fetchYouTubeRecipes } from "./scripts/fetch_youtube.mjs";
import {
  normalizeExternalRecipeWithGemini,
  generateDailyAiRecipe,
} from "./scripts/normalize_gemini.mjs";
import {
  isSheetsConfigured,
  readLedgerRecipes,
  appendLedgerRecipes,
  appendExecutionLogs,
} from "./scripts/sheets_sync.mjs";

const RECIPES_PATH = path.resolve("./recipes.json");
const NG_LIST_PATH = path.resolve("./scripts/ng_list.json");

async function loadNgList() {
  try {
    const raw = JSON.parse(await fs.readFile(NG_LIST_PATH, "utf-8"));
    return {
      videoIds: new Set(Array.isArray(raw?.videoIds) ? raw.videoIds : []),
      channelIds: new Set(Array.isArray(raw?.channelIds) ? raw.channelIds : []),
    };
  } catch {
    return { videoIds: new Set(), channelIds: new Set() };
  }
}

function getTodayJst() {
  const now = new Date();
  const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return jst.toISOString().slice(0, 10);
}

function normalizeTitleCore(title) {
  return String(title || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/(基本の|簡単|絶品|究極|至高|シン・|やみつき|とろとろ|おうちで|本格|時短|の作り方|レシピ)/g, "")
    .replace(/[\s\u3000・!！?？【】「」()（）]/g, "")
    .replace(/^お(?=[あ-ん一-龯])/, "");
}

function isSimilarTitle(titleA, titleB) {
  const a = normalizeTitleCore(titleA);
  const b = normalizeTitleCore(titleB);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a))) return true;
  const bigrams = (s) => {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const ba = bigrams(a);
  const bb = bigrams(b);
  if (ba.size === 0 || bb.size === 0) return false;
  let inter = 0;
  for (const g of ba) if (bb.has(g)) inter++;
  const jaccard = inter / (ba.size + bb.size - inter);
  return jaccard >= 0.7;
}

function deduplicateRecipes(recipes) {
  const seenIds = new Set();
  const seenUrls = new Set();
  const result = [];

  for (const r of recipes) {
    if (!r || !r.id) continue;
    if (seenIds.has(r.id)) continue;
    if (r.source_url && seenUrls.has(r.source_url)) continue;

    seenIds.add(r.id);
    if (r.source_url) seenUrls.add(r.source_url);
    result.push(r);
  }
  return result;
}

async function loadLocalRecipes() {
  try {
    const raw = await fs.readFile(RECIPES_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function main() {
  const today = getTodayJst();
  const logs = [];
  let sheetsToken = null;

  // 1. 既存レシピの読み込み（recipes.jsonを完全な正とし、台帳IDは再取得防止にのみ利用）
  const ngList = await loadNgList();
  let baseRecipes = (await loadLocalRecipes()).filter(
    (r) => r && r.source !== "TheMealDB" && !ngList.videoIds.has(r.id)
  );
  const ledgerOnlyIds = new Set();
  const ledgerOnlyUrls = new Set();
  let sheetsReadOk = false;
  if (isSheetsConfigured()) {
    try {
      const ledger = await readLedgerRecipes();
      sheetsToken = ledger.token;
      sheetsReadOk = true;
      for (const lr of ledger.recipes) {
        if (lr?.id) ledgerOnlyIds.add(lr.id);
        if (lr?.source_url) ledgerOnlyUrls.add(lr.source_url);
      }
      console.log(`Google Sheets 台帳読み込み: ${ledger.recipes.length}件（ローカル優先・書き戻し無効）`);
    } catch (err) {
      console.error("Sheets 読み込み失敗（ローカルのみで継続）:", err.message);
      logs.push({
        date: today,
        source: "Sheets同期",
        status: "FAILED",
        added_count: 0,
        message: err.message,
      });
    }
  }

  const existingIds = new Set([
    ...baseRecipes.map((r) => r.id),
    ...ledgerOnlyIds,
    ...ngList.videoIds,
  ]);
  const existingUrls = new Set([
    ...baseRecipes.map((r) => r.source_url).filter(Boolean),
    ...ledgerOnlyUrls,
  ]);
  const existingTitles = baseRecipes.map((r) => r.title).filter(Boolean);
  const newlyAdded = [];

  // 2. 各ソースから独立して取得（TheMealDBは日本の家庭料理方針に基づき停止）
  const externalResults = await Promise.all([
    fetchRakutenRecipes({ limit: 2 }),
    fetchYouTubeRecipes({ limit: 4, excludeIds: existingIds }),
  ]);

  for (const res of externalResults) {
    if (res.status !== "SUCCESS") {
      logs.push({
        date: today,
        source: res.source,
        status: res.status,
        added_count: 0,
        message: res.message,
      });
      continue;
    }

    let addedForSource = 0;
    let similarSkipped = 0;
    const errors = [];

    for (const rawItem of res.items) {
      if (existingIds.has(rawItem.raw_id)) continue;
      if (rawItem.source_url && existingUrls.has(rawItem.source_url)) continue;

      try {
        const normalized = await normalizeExternalRecipeWithGemini(rawItem, { date: today });
        if (!normalized.image_url) continue;
        if (existingTitles.some((t) => isSimilarTitle(t, normalized.title))) {
          console.log(`類似タイトルをスキップ: ${normalized.title}`);
          similarSkipped++;
          continue;
        }
        existingIds.add(normalized.id);
        if (normalized.source_url) existingUrls.add(normalized.source_url);
        existingTitles.push(normalized.title);
        newlyAdded.push(normalized);
        addedForSource++;
      } catch (err) {
        errors.push(`${rawItem.raw_id}: ${err.message}`);
      }
    }

    const baseMsg = errors.length > 0 ? errors.join(" / ") : res.message;
    const finalMsg = similarSkipped > 0 ? `${baseMsg} / 類似重複:${similarSkipped}` : baseMsg;

    logs.push({
      date: today,
      source: res.source,
      status: errors.length > 0 && addedForSource === 0 ? "FAILED" : "SUCCESS",
      added_count: addedForSource,
      message: finalMsg,
    });
  }

  // 3. AI生成（写真なしのAI単体生成はデフォルトOFF。必要な場合のみ ENABLE_AI_RECIPE=true で有効化）
  const shouldGenerateAi =
    process.env.ENABLE_AI_RECIPE === "true" && Boolean(process.env.GEMINI_API_KEY);

  if (shouldGenerateAi) {
    const aiRes = await generateDailyAiRecipe({
      existingTitles: baseRecipes.map((r) => r.title),
      date: today,
    });
    let aiAdded = 0;
    for (const item of aiRes.items) {
      if (!existingIds.has(item.id)) {
        existingIds.add(item.id);
        newlyAdded.push(item);
        aiAdded++;
      }
    }
    logs.push({
      date: today,
      source: aiRes.source,
      status: aiRes.status,
      added_count: aiAdded,
      message: aiRes.message,
    });
  } else {
    logs.push({
      date: today,
      source: "AI生成",
      status: "SKIPPED",
      added_count: 0,
      message: "GEMINI_API_KEY 未設定または無効",
    });
  }

  // 4. recipes.json 書き出し（写真があるレシピのみ保持・新着順）
  const merged = deduplicateRecipes([...newlyAdded, ...baseRecipes])
    .filter((r) => Boolean(r.image_url && String(r.image_url).startsWith("https://")))
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  await fs.writeFile(RECIPES_PATH, JSON.stringify(merged, null, 2) + "\n", "utf-8");
  console.log(`recipes.json 更新完了: 合計 ${merged.length}件（今回追加 ${newlyAdded.length}件）`);

  // 5. Google Sheets 台帳・実行ログ追記
  if (isSheetsConfigured()) {
    try {
      if (newlyAdded.length > 0) {
        await appendLedgerRecipes(newlyAdded, sheetsToken);
      }
      await appendExecutionLogs(logs, sheetsToken);
      console.log("Google Sheets 台帳・実行ログを更新しました");
    } catch (err) {
      console.error("Google Sheets 書き込みエラー:", err.message);
    }
  }

  console.table(logs);

  // GitHub Actions Step Summary への出力（失敗時の早期検知用）
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = logs
      .map((l) => {
        const cleanMsg = String(l.message ?? "").replace(/[\r\n|]+/g, " ").slice(0, 140);
        return `| ${l.date} | ${l.source} | ${l.status} | ${l.added_count} | ${cleanMsg} |`;
      })
      .join("\n");
    const summary = `### てりずキッチン 自動更新ログ\n\n合計レシピ数: **${merged.length}件**（今回追加: **${newlyAdded.length}件** / Sheets同期: ${sheetsReadOk ? "ON" : "OFF"}）\n\n| 日付 | ソース | ステータス | 追加数 | メッセージ |\n| --- | --- | --- | --- | --- |\n${rows}\n`;
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, summary, "utf-8").catch(() => {});
  }
}

main().catch((err) => {
  console.error("致命的エラー:", err);
  process.exitCode = 1;
});
