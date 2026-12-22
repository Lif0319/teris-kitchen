/**
 * YouTube Data API v3 取得モジュール
 * - 除外キーワード（クエリ＋タイトル/概要欄の二重フィルタ）で非レシピ動画を防止
 * - 検索上位20件から台帳未登録の最上位（viewCount順）を1本採用
 * - 曜日ローテーションで publishedAfter（直近90日 / 直近1年 / 全期間）を切り替え、頭打ちを防止
 */

import fs from "node:fs";
import path from "node:path";

const YT_SEARCH_URL = "https://www.googleapis.com/youtube/v3/search";
const YT_VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";
const NG_LIST_PATH = path.resolve("./scripts/ng_list.json");

function loadNgList() {
  try {
    const raw = JSON.parse(fs.readFileSync(NG_LIST_PATH, "utf-8"));
    return {
      videoIds: new Set(Array.isArray(raw?.videoIds) ? raw.videoIds : []),
      channelIds: new Set(Array.isArray(raw?.channelIds) ? raw.channelIds : []),
    };
  } catch {
    return { videoIds: new Set(), channelIds: new Set() };
  }
}

const EXCLUDE_TERMS = "-大食い -ASMR -モッパン -検証 -開封 -爆食 -ドッキリ -切り抜き -Vlog -ルーティン -#shorts";
const EXCLUDE_REGEX = /(大食い|ASMR|モッパン|検証|開封|爆食|ドッキリ|食べてみた|大盛りチャレンジ|#shorts|切り抜き|Vlog|モーニングルーティン|ルーティン|購入品|雑談|Q&A|質問コーナー|\d+選|まとめ作り)/i;
const COOKING_SIGNAL_REGEX = /(レシピ|作り方|料理|おかず|おつまみ|副菜|主菜|汁物|スープ|弁当|炒め|煮|焼|揚|蒸|茹|ゆで|和え|混ぜ|漬け|大さじ|小さじ|分で作|時短|簡単)/;
const JAPANESE_REGEX = /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/;

const DEFAULT_YT_QUERIES = [
  "クラシル 簡単 主菜 豚肉 鶏肉 レシピ",
  "DELISH KITCHEN 簡単 副菜 野菜 レシピ",
  "簡単 スープ 汁物 レシピ 作り方",
  "簡単 丼 麺 パスタ ご飯 レシピ",
  "フライパンだけ 時短 おかず レシピ",
  "レンジだけ 簡単 おかず レシピ",
  "簡単 スイーツ お菓子 作り方",
];

// 曜日ローテーションで公開期間を切り替え（長期運用での頭打ち対策）
function getRotatedPublishedAfter() {
  const day = new Date().getUTCDay(); // 0=日..6=土
  const now = Date.now();
  if (day === 1 || day === 3 || day === 5) {
    // 月・水・金：直近90日（最新トレンド）
    return new Date(now - 90 * 86400 * 1000).toISOString();
  }
  if (day === 2 || day === 4) {
    // 火・木：直近1年（定番＋比較的新しい動画）
    return new Date(now - 365 * 86400 * 1000).toISOString();
  }
  // 土・日：全期間（殿堂入り人気レシピ）
  return "";
}

function classifySkipReason(snippet, ngList = null, videoId = "") {
  if (ngList) {
    if (videoId && (ngList.videoIds.has(videoId) || ngList.videoIds.has(`yt_${videoId}`))) {
      return "ngList";
    }
    if (snippet?.channelId && ngList.channelIds.has(snippet.channelId)) {
      return "ngList";
    }
  }
  const title = String(snippet?.title || "");
  if (!JAPANESE_REGEX.test(title)) return "nonJapanese";
  const text = `${title} ${snippet?.description || ""}`;
  if (EXCLUDE_REGEX.test(text)) return "excludedKeyword";
  if (!COOKING_SIGNAL_REGEX.test(text)) return "noCookingSignal";
  return null;
}

async function searchTopVideosForQuery({
  apiKey,
  query,
  channelId,
  excludeIds,
  ngList,
  publishedAfter,
  skipStats,
  take = 1,
}) {
  const searchUrl = new URL(YT_SEARCH_URL);
  searchUrl.searchParams.set("key", apiKey);
  searchUrl.searchParams.set("part", "snippet");
  searchUrl.searchParams.set("type", "video");
  searchUrl.searchParams.set("order", "relevance");
  searchUrl.searchParams.set("videoDuration", "medium");
  searchUrl.searchParams.set("maxResults", "20");
  searchUrl.searchParams.set("regionCode", "JP");
  searchUrl.searchParams.set("relevanceLanguage", "ja");
  if (publishedAfter) {
    searchUrl.searchParams.set("publishedAfter", publishedAfter);
  }
  if (channelId) {
    searchUrl.searchParams.set("channelId", channelId);
  } else {
    searchUrl.searchParams.set("q", `${query} ${EXCLUDE_TERMS}`);
  }

  const searchRes = await fetch(searchUrl, { signal: AbortSignal.timeout(15000) });
  if (!searchRes.ok) {
    throw new Error(`YouTube search HTTP ${searchRes.status}`);
  }
  const searchData = await searchRes.json();
  const videoIds = [];
  for (const i of searchData?.items || []) {
    const vid = i?.id?.videoId;
    if (!vid) continue;
    const reason = classifySkipReason(i?.snippet, ngList, vid);
    if (reason) {
      skipStats[reason]++;
      continue;
    }
    if (excludeIds.has(`yt_${vid}`)) {
      skipStats.alreadyInLedger++;
      continue;
    }
    videoIds.push(vid);
  }

  if (videoIds.length === 0) return [];

  const videosUrl = new URL(YT_VIDEOS_URL);
  videosUrl.searchParams.set("key", apiKey);
  videosUrl.searchParams.set("part", "snippet,statistics");
  videosUrl.searchParams.set("id", videoIds.join(","));

  const videosRes = await fetch(videosUrl, { signal: AbortSignal.timeout(15000) });
  if (!videosRes.ok) {
    throw new Error(`YouTube videos HTTP ${videosRes.status}`);
  }
  const videosData = await videosRes.json();
  const candidates = (videosData?.items || [])
    .filter((v) => {
      const reason = classifySkipReason(v?.snippet, ngList, v?.id);
      if (reason) {
        skipStats[reason]++;
        return false;
      }
      return true;
    })
    .sort((a, b) => Number(b.statistics?.viewCount || 0) - Number(a.statistics?.viewCount || 0));

  const results = [];
  for (const top of candidates.slice(0, take)) {
    const sn = top.snippet || {};
    const thumb =
      sn.thumbnails?.high?.url ||
      sn.thumbnails?.medium?.url ||
      sn.thumbnails?.default?.url ||
      "";

    results.push({
      raw_id: `yt_${top.id}`,
      source: "YouTube",
      channel: String(sn.channelTitle ?? "").trim(),
      viewCount: Number(top.statistics?.viewCount || 0),
      title: String(sn.title ?? "").trim(),
      desc: String(sn.description ?? "").slice(0, 800),
      time_hint: "",
      image_url: thumb,
      video_url: `https://www.youtube.com/watch?v=${top.id}`,
      source_url: `https://www.youtube.com/watch?v=${top.id}`,
      ingredients_raw: [],
      steps_raw: [],
    });
  }
  return results;
}

export async function fetchYouTubeRecipes({
  apiKey = process.env.YOUTUBE_API_KEY,
  query = process.env.YOUTUBE_QUERY || "",
  channelId = process.env.YOUTUBE_CHANNEL_ID || "",
  limit = 4,
  perQueryLimit = 1,
  excludeIds = new Set(),
} = {}) {
  if (!apiKey) {
    return { source: "YouTube", status: "SKIPPED", items: [], message: "YOUTUBE_API_KEY 未設定" };
  }

  try {
    const queries = query
      ? [query]
      : [...DEFAULT_YT_QUERIES].sort(() => Math.random() - 0.5).slice(0, limit);
    const publishedAfter = getRotatedPublishedAfter();

    const ngList = loadNgList();
    const items = [];
    const localSeen = new Set([...excludeIds, ...ngList.videoIds]);
    const skipStats = {
      nonJapanese: 0,
      excludedKeyword: 0,
      noCookingSignal: 0,
      ngList: 0,
      alreadyInLedger: 0,
    };

    for (const q of queries) {
      let picked = await searchTopVideosForQuery({
        apiKey,
        query: q,
        channelId,
        excludeIds: localSeen,
        ngList,
        publishedAfter,
        skipStats,
        take: perQueryLimit,
      });
      // 期間絞り込みで0件だった場合は全期間へフォールバック
      if (picked.length === 0 && publishedAfter) {
        picked = await searchTopVideosForQuery({
          apiKey,
          query: q,
          channelId,
          excludeIds: localSeen,
          ngList,
          publishedAfter: "",
          skipStats,
          take: perQueryLimit,
        });
      }
      for (const item of picked) {
        localSeen.add(item.raw_id);
        items.push(item);
      }
    }

    const skipSummary = `非日本語:${skipStats.nonJapanese}/除外ワード:${skipStats.excludedKeyword}/料理シグナル無:${skipStats.noCookingSignal}/NG:${skipStats.ngList}/登録済:${skipStats.alreadyInLedger}`;
    return {
      source: "YouTube",
      status: "SUCCESS",
      items,
      skipStats,
      message: `異ジャンル上位20件から人気 ${items.length}件取得 (スキップ ${skipSummary})`,
    };
  } catch (err) {
    return {
      source: "YouTube",
      status: "FAILED",
      items: [],
      message: err?.message || "YouTube取得エラー",
    };
  }
}
