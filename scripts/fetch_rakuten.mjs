/**
 * 楽天レシピAPI 取得モジュール
 * 取得失敗・キー未設定時も他モジュールを止めないよう結果をオブジェクトで返す
 */

const RAKUTEN_RANKING_URL =
  "https://app.rakuten.co.jp/services/api/Recipe/CategoryRanking/20170426";

// 人気カテゴリ例（10:肉, 11:魚, 12:野菜, 30:定番肉料理, 31:定番魚料理, 32:定番野菜料理）
const DEFAULT_CATEGORIES = ["30", "31", "32", "14", "17"];

export async function fetchRakutenRecipes({
  appId = process.env.RAKUTEN_APP_ID,
  categoryId,
  limit = 2,
} = {}) {
  if (!appId) {
    return { source: "楽天レシピ", status: "SKIPPED", items: [], message: "RAKUTEN_APP_ID 未設定" };
  }

  try {
    const targetCat =
      categoryId ||
      DEFAULT_CATEGORIES[Math.floor(Math.random() * DEFAULT_CATEGORIES.length)];

    const url = new URL(RAKUTEN_RANKING_URL);
    url.searchParams.set("applicationId", appId);
    url.searchParams.set("categoryId", targetCat);
    url.searchParams.set("formatVersion", "2");

    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      throw new Error(`Rakuten API HTTP ${res.status}`);
    }
    const data = await res.json();
    const list = Array.isArray(data?.result) ? data.result : [];

    const items = list.slice(0, limit).map((item) => ({
      raw_id: `rakuten_${item.recipeId}`,
      source: "楽天レシピ",
      title: String(item.recipeTitle ?? "").trim(),
      desc: String(item.recipeDescription ?? "").trim(),
      time_hint: String(item.recipeIndication ?? ""),
      image_url: String(item.foodImageUrl ?? "").trim(),
      video_url: "",
      source_url: String(item.recipeUrl ?? "").trim(),
      ingredients_raw: Array.isArray(item.recipeMaterial)
        ? item.recipeMaterial
        : [],
      steps_raw: [],
    }));

    return {
      source: "楽天レシピ",
      status: "SUCCESS",
      items,
      message: `カテゴリ ${targetCat} から ${items.length}件取得`,
    };
  } catch (err) {
    return {
      source: "楽天レシピ",
      status: "FAILED",
      items: [],
      message: err?.message || "楽天レシピ取得エラー",
    };
  }
}
