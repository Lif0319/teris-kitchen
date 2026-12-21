/**
 * Gemini API 整形・生成モジュール
 * - 外部API（楽天レシピ / YouTube）のバラバラなデータを15列統一フォーマットへ整形
 * - 既存レシピと重複しない新着AIレシピ生成にも対応
 */

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const ALLOWED_CATEGORIES = ["主菜", "副菜", "汁物", "ご飯・麺", "スイーツ", "時短"];
const ALLOWED_TAGS = ["フライパンだけ", "レンジだけ", "火を使わない"];

function toHalfWidthNumbers(str) {
  return String(str ?? "").replace(/[０-９．]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  );
}

function sanitizeRecipeObject(obj, { date, fallbackId, fallbackSource, raw = {} }) {
  const category = ALLOWED_CATEGORIES.includes(obj?.category) ? obj.category : "主菜";
  const timeNum = Number(toHalfWidthNumbers(obj?.time));
  const time = Number.isFinite(timeNum) && timeNum > 0 ? Math.round(timeNum) : 15;

  const ingredients = Array.isArray(obj?.ingredients)
    ? obj.ingredients
        .map((i) => ({
          name: toHalfWidthNumbers(String(i?.name ?? "").trim()),
          amount: toHalfWidthNumbers(String(i?.amount ?? "").trim()),
        }))
        .filter((i) => i.name)
    : [];

  const steps = Array.isArray(obj?.steps)
    ? obj.steps
        .map((s) =>
          toHalfWidthNumbers(String(s ?? "").replace(/^(\d+[.)．]|[①-⑳])\s*/, "").trim())
        )
        .filter(Boolean)
    : [];

  const tags = Array.isArray(obj?.tags)
    ? obj.tags.map((t) => String(t).trim()).filter((t) => ALLOWED_TAGS.includes(t))
    : [];

  const desc = toHalfWidthNumbers(String(obj?.desc ?? "").trim()).replace(/。+$/, "");

  return {
    id: String(raw.raw_id || fallbackId).trim(),
    date,
    source: String(raw.source || fallbackSource).trim(),
    title: toHalfWidthNumbers(String(obj?.title || raw.title || "家庭料理レシピ").trim()),
    desc,
    category,
    time,
    image_url: String(raw.image_url || "").startsWith("https://") ? raw.image_url : "",
    video_url: String(raw.video_url || "").startsWith("https://") ? raw.video_url : "",
    source_url: String(raw.source_url || "").startsWith("https://") ? raw.source_url : "",
    ingredients,
    steps,
    tips: toHalfWidthNumbers(String(obj?.tips ?? "").trim()),
    emoji: String(obj?.emoji ?? "🍳").trim() || "🍳",
    tags,
  };
}

async function callGeminiJson(prompt, apiKey) {
  const url = `${GEMINI_ENDPOINT}?key=${encodeURIComponent(apiKey)}`;
  let lastErr;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.4,
            responseMimeType: "application/json",
          },
        }),
        signal: AbortSignal.timeout(30000),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => "");
        const err = new Error(`Gemini API HTTP ${res.status}: ${body.slice(0, 200)}`);
        if ((res.status === 503 || res.status === 429) && attempt === 1) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 2500));
          continue;
        }
        throw err;
      }

      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) {
        throw new Error("Gemini API レスポンスが空です");
      }
      return JSON.parse(text);
    } catch (err) {
      lastErr = err;
      if (attempt === 1) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
    }
  }
  throw lastErr;
}

export async function normalizeExternalRecipeWithGemini(rawItem, { date, apiKey = process.env.GEMINI_API_KEY } = {}) {
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY 未設定");
  }

  const prompt = `あなたは日本の家庭料理レシピのデータ整形担当です。
以下の入力データを、指定のJSON形式1オブジェクトに正規化してください。

【ルール】
- title: 【簡単】【絶品】等の装飾・絵文字・チャンネル名を除いたシンプルな料理名
- desc: 句点「。」なしの30文字前後の一言説明
- category: "${ALLOWED_CATEGORIES.join('" / "')}" のいずれか1つ
- time: 調理時間の目安（半角整数のみ、単位なし）
- ingredients: 2人分想定の [{"name":"材料名","amount":"分量"}] 配列（数字は半角）。合わせ調味料・タレ・下味など複数調味料をまとめて加える場合は、材料名の先頭に "[A] 醤油" のようにグループ記号（[A], [B] 等）を付けること
- steps: 先頭番号を除いた手順文字列の配列（2〜5ステップ）。「調味料を加えて」のようにぼかさず、グループ記号を付けた場合は「[A]を加えて」「[A]を混ぜて」のように具体的に記載すること
- tips: 20〜60文字程度の簡潔なコツ（なければ空文字）
- emoji: 料理を表す絵文字1文字
- tags: "${ALLOWED_TAGS.join('" / "')}" のうち該当するものだけの配列（該当なしなら []）

【入力データ】
${JSON.stringify(rawItem, null, 2)}`;

  const parsed = await callGeminiJson(prompt, apiKey);
  return sanitizeRecipeObject(parsed, {
    date,
    fallbackId: rawItem.raw_id,
    fallbackSource: rawItem.source,
    raw: rawItem,
  });
}

export async function generateDailyAiRecipe({
  existingTitles = [],
  date,
  apiKey = process.env.GEMINI_API_KEY,
} = {}) {
  if (!apiKey) {
    return { source: "AI生成", status: "SKIPPED", items: [], message: "GEMINI_API_KEY 未設定" };
  }

  try {
    const recentTitles = existingTitles.slice(0, 40).join("、");
    const prompt = `あなたは「てりずキッチン」のレシピ考案担当です。
日本の家庭で作りやすい日常料理を1品考案し、以下のJSON形式で出力してください。

【重複回避】以下の既存レシピと被らないメニューにしてください：
${recentTitles || "なし"}

【出力JSON形式（1オブジェクト）】
{
  "title": "シンプルな料理名（装飾記号なし）",
  "desc": "句点なしの30文字前後の一言説明",
  "category": "${ALLOWED_CATEGORIES.join(" または ")}",
  "time": 15,
  "ingredients": [{"name": "材料名", "amount": "分量"}],
  "steps": ["手順1", "手順2", "手順3"],
  "tips": "20〜60文字程度のワンポイント",
  "emoji": "🍲",
  "tags": ["${ALLOWED_TAGS.join(" または ")}（該当なければ空配列）"]
}`;

    const parsed = await callGeminiJson(prompt, apiKey);
    const id = `ai_${date.replace(/-/g, "")}_${Math.random().toString(36).slice(2, 6)}`;
    const recipe = sanitizeRecipeObject(parsed, {
      date,
      fallbackId: id,
      fallbackSource: "AI生成",
      raw: { raw_id: id, source: "AI生成" },
    });

    return {
      source: "AI生成",
      status: "SUCCESS",
      items: [recipe],
      message: `「${recipe.title}」を生成`,
    };
  } catch (err) {
    return {
      source: "AI生成",
      status: "FAILED",
      items: [],
      message: err?.message || "AI生成エラー",
    };
  }
}
