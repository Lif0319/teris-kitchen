/**
 * レシピ画像URLのリンク切れ（404・削除済み動画サムネ等）自動検査スクリプト
 * - 週1回 GitHub Actions から実行し、結果を Google Sheets「実行ログ」と Step Summary に記録
 */

import fs from "node:fs/promises";
import path from "node:path";
import { isSheetsConfigured, appendExecutionLogs } from "./sheets_sync.mjs";

const RECIPES_PATH = path.resolve("./recipes.json");

function getTodayJst() {
  const now = new Date();
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

async function checkImageUrl(url) {
  try {
    let res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(8000) });
    if (res.status === 405 || res.status === 403) {
      res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(8000) });
    }
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, status: err?.message || "FETCH_ERROR" };
  }
}

async function main() {
  const raw = await fs.readFile(RECIPES_PATH, "utf-8");
  const recipes = JSON.parse(raw);
  const targets = recipes.filter((r) => r?.image_url);

  const broken = [];
  let recipesUpdated = false;
  const CONCURRENCY = 8;
  for (let i = 0; i < targets.length; i += CONCURRENCY) {
    const chunk = targets.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      chunk.map(async (r) => {
        const res = await checkImageUrl(r.image_url);
        return { recipe: r, ...res };
      })
    );
    for (const item of results) {
      if (!item.ok) {
        const prevStreak = Number(item.recipe.broken_streak || 0);
        const nextStreak = prevStreak + 1;
        item.recipe.broken_streak = nextStreak;
        // 2回連続404等で初めて非表示フラグを立てる（一時障害による誤除外を防止）
        if (nextStreak >= 2 && !item.recipe.broken) {
          item.recipe.broken = true;
        }
        recipesUpdated = true;
        broken.push({
          id: item.recipe.id,
          title: item.recipe.title,
          status: item.status,
          streak: nextStreak,
          url: item.recipe.image_url,
        });
      } else if (item.recipe.broken_streak || item.recipe.broken) {
        delete item.recipe.broken_streak;
        delete item.recipe.broken;
        recipesUpdated = true;
      }
    }
  }

  if (recipesUpdated) {
    await fs.writeFile(RECIPES_PATH, JSON.stringify(recipes, null, 2) + "\n", "utf-8");
  }

  const today = getTodayJst();
  const status = broken.length > 0 ? "WARNING" : "SUCCESS";
  const summaryIds = broken.slice(0, 10).map((b) => `${b.id}(${b.status})`).join(", ");
  const message =
    broken.length > 0
      ? `${targets.length}件中 ${broken.length}件リンク切れ: ${summaryIds}`
      : `全${targets.length}件の画像URLが正常`;

  console.log(`[${status}] ${message}`);

  if (isSheetsConfigured()) {
    try {
      await appendExecutionLogs([
        {
          date: today,
          source: "リンク切れチェック",
          status,
          added_count: broken.length,
          message,
        },
      ]);
      console.log("Google Sheets 実行ログへ記録しました");
    } catch (err) {
      console.warn("Sheets ログ記録エラー:", err.message);
    }
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      `### リンク切れチェック結果 (${today})`,
      `- 検査数: **${targets.length}件** / リンク切れ: **${broken.length}件**`,
      ...broken.map((b) => `- ⚠️ \`${b.id}\` ${b.title} (${b.status})`),
    ];
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n", "utf-8").catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
