/**
 * Google Sheets API v4 同期モジュール（外部npm依存なし・node:crypto JWT使用）
 * - 「シート1」（15列: A〜O）から既存台帳を読み込み
 * - 新規レシピを「シート1」に追記
 * - 「実行ログ」タブ（5列: date, source, status, added_count, message）に結果を記録
 */

import crypto from "node:crypto";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SHEETS_BASE = "https://sheets.googleapis.com/v4/spreadsheets";
const SCOPE = "https://www.googleapis.com/auth/spreadsheets";

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

async function getAccessToken(serviceAccountJson) {
  const creds =
    typeof serviceAccountJson === "string"
      ? JSON.parse(serviceAccountJson)
      : serviceAccountJson;

  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: creds.client_email,
      scope: SCOPE,
      aud: TOKEN_URL,
      exp: now + 3600,
      iat: now,
    })
  );

  const signingInput = `${header}.${payload}`;
  const sign = crypto.createSign("RSA-SHA256");
  sign.update(signingInput);
  sign.end();
  const signature = sign
    .sign(creds.private_key, "base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

  const assertion = `${signingInput}.${signature}`;
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Google OAuth HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  const data = await res.json();
  return data.access_token;
}

function getSpreadsheetId() {
  const raw = String(process.env.GOOGLE_SPREADSHEET_ID || "").trim();
  const match = raw.match(/\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : raw;
}

export function isSheetsConfigured() {
  return Boolean(getSpreadsheetId() && process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
}

function rowToRecipe(row) {
  const [
    id = "",
    date = "",
    source = "AI生成",
    title = "",
    desc = "",
    category = "主菜",
    time = "15",
    image_url = "",
    video_url = "",
    source_url = "",
    ingredientsRaw = "",
    stepsRaw = "",
    tips = "",
    emoji = "🍳",
    tagsRaw = "",
  ] = row;

  const ingredients = String(ingredientsRaw)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const idx = l.indexOf(":");
      if (idx === -1) return { name: l, amount: "" };
      return { name: l.slice(0, idx).trim(), amount: l.slice(idx + 1).trim() };
    });

  const steps = String(stepsRaw)
    .split(/\r?\n/)
    .map((l) => l.replace(/^(\d+[.)．]|[①-⑳])\s*/, "").trim())
    .filter(Boolean);

  const tags = String(tagsRaw)
    .split(/[,、]/)
    .map((t) => t.trim())
    .filter(Boolean);

  const timeNum = Number(time);

  return {
    id: String(id).trim(),
    date: String(date).trim().replace(/\//g, "-").slice(0, 10),
    source: String(source).trim() || "AI生成",
    title: String(title).trim(),
    desc: String(desc).trim(),
    category: String(category).trim() || "主菜",
    time: Number.isFinite(timeNum) && timeNum > 0 ? Math.round(timeNum) : 15,
    image_url: String(image_url).trim(),
    video_url: String(video_url).trim(),
    source_url: String(source_url).trim(),
    ingredients,
    steps,
    tips: String(tips).trim(),
    emoji: String(emoji).trim() || "🍳",
    tags,
  };
}

function recipeToRow(recipe) {
  const ingredientsStr = (recipe.ingredients || [])
    .map((i) => `${i.name}:${i.amount}`.replace(/:$/, ""))
    .join("\n");
  const stepsStr = (recipe.steps || []).join("\n");
  const tagsStr = (recipe.tags || []).join(",");

  return [
    recipe.id,
    recipe.date,
    recipe.source,
    recipe.title,
    recipe.desc,
    recipe.category,
    recipe.time,
    recipe.image_url || "",
    recipe.video_url || "",
    recipe.source_url || "",
    ingredientsStr,
    stepsStr,
    recipe.tips || "",
    recipe.emoji || "🍳",
    tagsStr,
  ];
}

export async function readLedgerRecipes() {
  const spreadsheetId = getSpreadsheetId();
  const token = await getAccessToken(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const range = encodeURIComponent("シート1!A2:O");
  const url = `${SHEETS_BASE}/${spreadsheetId}/values/${range}`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`Sheets read HTTP ${res.status}`);
  }
  const data = await res.json();
  const rows = Array.isArray(data.values) ? data.values : [];
  return {
    token,
    recipes: rows.map(rowToRecipe).filter((r) => r.id && r.title),
  };
}

export async function appendLedgerRecipes(recipes, token) {
  if (!recipes.length) return;
  const spreadsheetId = getSpreadsheetId();
  const accessToken = token || (await getAccessToken(process.env.GOOGLE_SERVICE_ACCOUNT_JSON));
  const range = encodeURIComponent("シート1!A:O");
  const url = `${SHEETS_BASE}/${spreadsheetId}/values/${range}:append?valueInputOption=USER_ENTERED`;

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      values: recipes.map(recipeToRow),
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Sheets append recipes HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
}

export async function appendExecutionLogs(logEntries, token) {
  if (!logEntries.length) return;
  const spreadsheetId = getSpreadsheetId();
  const accessToken = token || (await getAccessToken(process.env.GOOGLE_SERVICE_ACCOUNT_JSON));
  const range = encodeURIComponent("実行ログ!A:E");
  const url = `${SHEETS_BASE}/${spreadsheetId}/values/${range}:append?valueInputOption=USER_ENTERED`;

  const values = logEntries.map((l) => [
    l.date,
    l.source,
    l.status,
    l.added_count,
    l.message,
  ]);

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ values }),
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Sheets append log HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
}
