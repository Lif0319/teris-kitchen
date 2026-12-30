/**
 * 写真付きレシピ一括投入スクリプト（YouTube 14ジャンル×最大3本 ＋ TheMealDB ＋ 楽天）
 * 類似タイトル重複チェック付きで、1回の実行で30〜40件前後の人気家庭料理を追加可能
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fetchRakutenRecipes } from "./fetch_rakuten.mjs";
import { fetchYouTubeRecipes } from "./fetch_youtube.mjs";
import { normalizeExternalRecipeWithGemini } from "./normalize_gemini.mjs";
import {
  isSheetsConfigured,
  readLedgerRecipes,
  appendLedgerRecipes,
  appendExecutionLogs,
} from "./sheets_sync.mjs";

const RECIPES_PATH = path.resolve("./recipes.json");
const NG_LIST_PATH = path.resolve("./scripts/ng_list.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const YT_QUERIES = [
  "クラシル 豚肉 簡単 レシピ",
  "クラシル 鶏肉 簡単 レシピ",
  "DELISH KITCHEN 簡単 副菜 レシピ",
  "リュウジ 簡単 おかず レシピ",
  "コウケンテツ 定番 家庭料理 レシピ",
  "簡単 魚 鮭 サバ レシピ 作り方",
  "簡単 豆腐 厚揚げ おかず レシピ",
  "簡単 卵 料理 節約 レシピ",
  "簡単 キャベツ もやし 副菜 レシピ",
  "簡単 パスタ うどん 麺 レシピ",
  "簡単 丼 チャーハン ご飯 レシピ",
  "簡単 スープ 汁物 レシピ",
  "フライパンだけ 時短 10分 レシピ",
  "簡単 スイーツ お菓子 作り方",
  "簡単 牛肉 おかず レシピ 作り方",
  "簡単 ひき肉 節約 おかず レシピ",
  "簡単 大根 白菜 煮物 レシピ",
  "簡単 じゃがいも 玉ねぎ おかず レシピ",
  "簡単 なす ピーマン 炒め物 レシピ",
  "簡単 きのこ しめじ えのき レシピ",
  "簡単 ぶり たら 魚 煮付け レシピ",
  "簡単 エビ イカ 魚介 レシピ",
  "簡単 カレー シチュー 定番 レシピ",
  "簡単 グラタン ドリア レシピ",
  "簡単 餃子 シュウマイ 中華 レシピ",
  "簡単 唐揚げ とんかつ 揚げ物 レシピ",
  "簡単 焼きそば 焼きうどん レシピ",
  "簡単 ラーメン そうめん アレンジ レシピ",
  "簡単 オムライス オムレツ レシピ",
  "簡単 おにぎり 混ぜご飯 レシピ",
  "簡単 サラダ ポテトサラダ レシピ",
  "簡単 きんぴら ひじき 和食 副菜",
  "簡単 ほうれん草 小松菜 おひたし 和え物",
  "簡単 中華スープ 卵スープ レシピ",
  "簡単 ポタージュ ミネストローネ スープ",
  "レンジだけ 5分 時短 おかず レシピ",
  "火を使わない 簡単 おつまみ 副菜",
  "お弁当 簡単 作り置き おかず レシピ",
  "簡単 プリン ゼリー チーズケーキ",
  "簡単 ホットケーキ クッキー スイーツ",
];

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
  return inter / (ba.size + bb.size - inter) >= 0.7;
}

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
  const ngList = await loadNgList();
  let base = [];
  try {
    base = JSON.parse(await fs.readFile(RECIPES_PATH, "utf-8"));
  } catch {
    base = [];
  }
  base = base.filter((r) => r && r.source !== "TheMealDB" && !ngList.videoIds.has(r.id));

  const ledgerOnlyIds = new Set();
  const ledgerOnlyUrls = new Set();
  let sheetsToken = null;
  if (isSheetsConfigured()) {
    try {
      const ledger = await readLedgerRecipes();
      sheetsToken = ledger.token;
      for (const lr of ledger.recipes) {
        if (lr?.id) ledgerOnlyIds.add(lr.id);
        if (lr?.source_url) ledgerOnlyUrls.add(lr.source_url);
      }
    } catch (err) {
      console.warn("Sheets 読み込み失敗:", err.message);
    }
  }

  const seenIds = new Set([
    ...base.map((r) => r.id),
    ...ledgerOnlyIds,
    ...ngList.videoIds,
  ]);
  const seenUrls = new Set([
    ...base.map((r) => r.source_url).filter(Boolean),
    ...ledgerOnlyUrls,
  ]);
  const seenTitles = base.map((r) => r.title).filter(Boolean);
  const rawPool = [];

  const MAX_ADD_PER_RUN = Number(process.env.MAX_ADD_PER_RUN || 200);
  const shuffledQueries = [...YT_QUERIES].sort(() => Math.random() - 0.5);

  // 1. YouTube 多ジャンル一括取得（各ジャンル人気上位15本まで、最大240候補集まったら整形へ）
  for (const q of shuffledQueries) {
    if (rawPool.length >= MAX_ADD_PER_RUN + 40) break;
    const res = await fetchYouTubeRecipes({
      query: q,
      perQueryLimit: 15,
      excludeIds: seenIds,
    });
    if (res.status === "SUCCESS") {
      for (const item of res.items) {
        seenIds.add(item.raw_id);
        rawPool.push(item);
      }
    }
    await sleep(250);
  }

  // 2. 楽天レシピ（キーがある場合のみ）※TheMealDBは日本の家庭料理方針に基づき停止
  const rakutenRes = await fetchRakutenRecipes({ limit: 4 });
  if (rakutenRes.status === "SUCCESS") rawPool.push(...rakutenRes.items);

  const added = [];
  let similarSkipped = 0;
  for (const raw of rawPool) {
    if (added.length >= MAX_ADD_PER_RUN) break;
    if (raw.source_url && seenUrls.has(raw.source_url)) continue;
    try {
      const normalized = await normalizeExternalRecipeWithGemini(raw, { date: today });
      if (!normalized.image_url) continue;
      if (seenTitles.some((t) => isSimilarTitle(t, normalized.title))) {
        similarSkipped++;
        continue;
      }
      if (normalized.source_url) seenUrls.add(normalized.source_url);
      seenTitles.push(normalized.title);
      added.push(normalized);
      console.log(`+ [${normalized.source}] ${normalized.title}`);
    } catch (err) {
      console.warn(`整形スキップ (${raw.raw_id}): ${err.message}`);
    }
    await sleep(350);
  }

  const merged = [...added, ...base]
    .filter((r) => Boolean(r.image_url && String(r.image_url).startsWith("https://")))
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));

  await fs.writeFile(RECIPES_PATH, JSON.stringify(merged, null, 2) + "\n", "utf-8");
  console.log(`一括投入完了: 今回追加 ${added.length}件 / 類似スキップ ${similarSkipped}件 / 合計 ${merged.length}件`);

  if (isSheetsConfigured()) {
    try {
      if (added.length > 0) await appendLedgerRecipes(added, sheetsToken);
      await appendExecutionLogs(
        [{
          date: today,
          source: "写真レシピ一括投入",
          status: "SUCCESS",
          added_count: added.length,
          message: `${YT_QUERIES.length}ジャンル巡回 / 追加:${added.length}件 / 類似重複スキップ:${similarSkipped}件`,
        }],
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
