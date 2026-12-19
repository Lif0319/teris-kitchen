/**
 * YouTube Data API v3 取得モジュール
 * - 毎回異なるジャンルから1品ずつ（同じジャンルが連続しないように分散）
 * - 再生数（statistics.viewCount）順に並べて最も人気が高い動画を選択
 */

const YT_SEARCH_URL = "https://www.googleapis.com/youtube/v3/search";
const YT_VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";

const DEFAULT_YT_QUERIES = [
  "クラシル 簡単 主菜 豚肉 鶏肉 レシピ",
  "DELISH KITCHEN 簡単 副菜 野菜 レシピ",
  "簡単 スープ 汁物 レシピ 作り方",
  "簡単 丼 麺 パスタ ご飯 レシピ",
  "フライパンだけ 時短 おかず レシピ",
  "レンジだけ 簡単 おかず レシピ",
  "簡単 スイーツ お菓子 作り方",
];

async function searchTopVideoForQuery({ apiKey, query, channelId, excludeIds }) {
  const searchUrl = new URL(YT_SEARCH_URL);
  searchUrl.searchParams.set("key", apiKey);
  searchUrl.searchParams.set("part", "snippet");
  searchUrl.searchParams.set("type", "video");
  searchUrl.searchParams.set("order", "relevance");
  searchUrl.searchParams.set("videoDuration", "medium");
  searchUrl.searchParams.set("maxResults", "6");
  searchUrl.searchParams.set("regionCode", "JP");
  searchUrl.searchParams.set("relevanceLanguage", "ja");
  if (channelId) {
    searchUrl.searchParams.set("channelId", channelId);
  } else {
    searchUrl.searchParams.set("q", query);
  }

  const searchRes = await fetch(searchUrl, { signal: AbortSignal.timeout(15000) });
  if (!searchRes.ok) {
    throw new Error(`YouTube search HTTP ${searchRes.status}`);
  }
  const searchData = await searchRes.json();
  const videoIds = (searchData?.items || [])
    .map((i) => i?.id?.videoId)
    .filter((id) => id && !excludeIds.has(`yt_${id}`));

  if (videoIds.length === 0) return null;

  const videosUrl = new URL(YT_VIDEOS_URL);
  videosUrl.searchParams.set("key", apiKey);
  videosUrl.searchParams.set("part", "snippet,statistics");
  videosUrl.searchParams.set("id", videoIds.join(","));

  const videosRes = await fetch(videosUrl, { signal: AbortSignal.timeout(15000) });
  if (!videosRes.ok) {
    throw new Error(`YouTube videos HTTP ${videosRes.status}`);
  }
  const videosData = await videosRes.json();
  const candidates = (videosData?.items || []).sort(
    (a, b) => Number(b.statistics?.viewCount || 0) - Number(a.statistics?.viewCount || 0)
  );

  const top = candidates[0];
  if (!top) return null;

  const sn = top.snippet || {};
  const thumb =
    sn.thumbnails?.high?.url ||
    sn.thumbnails?.medium?.url ||
    sn.thumbnails?.default?.url ||
    "";

  return {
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
  };
}

export async function fetchYouTubeRecipes({
  apiKey = process.env.YOUTUBE_API_KEY,
  query = process.env.YOUTUBE_QUERY || "",
  channelId = process.env.YOUTUBE_CHANNEL_ID || "",
  limit = 4,
  excludeIds = new Set(),
} = {}) {
  if (!apiKey) {
    return { source: "YouTube", status: "SKIPPED", items: [], message: "YOUTUBE_API_KEY 未設定" };
  }

  try {
    const queries = query
      ? [query]
      : [...DEFAULT_YT_QUERIES].sort(() => Math.random() - 0.5).slice(0, limit);

    const items = [];
    const localSeen = new Set(excludeIds);

    for (const q of queries) {
      const item = await searchTopVideoForQuery({
        apiKey,
        query: q,
        channelId,
        excludeIds: localSeen,
      });
      if (item) {
        localSeen.add(item.raw_id);
        items.push(item);
      }
    }

    return {
      source: "YouTube",
      status: "SUCCESS",
      items,
      message: `異ジャンルから人気上位 ${items.length}件取得`,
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
