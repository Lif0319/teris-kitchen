/**
 * TheMealDB API 取得モジュール（APIキー不要・無料・高画質写真＆YouTube動画URL付き）
 */

const MEALDB_RANDOM_URL = "https://www.themealdb.com/api/json/v1/1/random.php";

export async function fetchTheMealDBRecipes({ count = 4 } = {}) {
  const items = [];
  const seen = new Set();

  try {
    for (let i = 0; i < count; i++) {
      const res = await fetch(MEALDB_RANDOM_URL, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) continue;
      const data = await res.json();
      const m = data?.meals?.[0];
      if (!m || !m.idMeal || seen.has(m.idMeal)) continue;
      if (!m.strMealThumb || !m.strMealThumb.startsWith("https://")) continue;

      seen.add(m.idMeal);
      const ingredients = [];
      for (let k = 1; k <= 20; k++) {
        const name = String(m[`strIngredient${k}`] ?? "").trim();
        const measure = String(m[`strMeasure${k}`] ?? "").trim();
        if (name) ingredients.push(measure ? `${name}: ${measure}` : name);
      }

      items.push({
        raw_id: `mealdb_${m.idMeal}`,
        source: "TheMealDB",
        title: String(m.strMeal ?? "").trim(),
        desc: `${m.strArea || ""} ${m.strCategory || ""} ${String(m.strInstructions || "").slice(0, 350)}`.trim(),
        time_hint: "",
        image_url: m.strMealThumb.trim(),
        video_url: String(m.strYoutube ?? "").startsWith("https://") ? m.strYoutube.trim() : "",
        source_url: String(m.strSource ?? "").startsWith("https://")
          ? m.strSource.trim()
          : `https://www.themealdb.com/meal/${m.idMeal}`,
        ingredients_raw: ingredients,
        steps_raw: String(m.strInstructions ?? "").split(/\r?\n/).filter(Boolean),
      });
    }

    return {
      source: "TheMealDB",
      status: "SUCCESS",
      items,
      message: `${items.length}件取得`,
    };
  } catch (err) {
    return {
      source: "TheMealDB",
      status: "FAILED",
      items: [],
      message: err?.message || "TheMealDB取得エラー",
    };
  }
}
