/**
 * YouTube Data API v3 取得モジュール
 */

const YT_SEARCH_URL = "https://www.googleapis.com/youtube/v3/search";
const YT_VIDEOS_URL = "https://www.googleapis.com/youtube/v3/videos";

const DEFAULT_YT_QUERIES = [
  "クラシル 簡単 定番 レシピ",
  "DELISH KITCHEN 簡単 おかず レシピ",
  "リュウジ 簡単 レシピ",
  "コウケンテツ 定番 レシピ",
  "簡単 主菜 豚肉 鶏肉 作り方",
  "簡単 副菜 野菜 おかず 作り方",
  "簡単 味噌汁 スープ 作り方",
  "フライパンだけ 時短 レシピ 作り方",
  "レンジだけ 簡単 レシピ 作り方",
];

export async function fetchYouTubeRecipes({
  apiKey = process.env.YOUTUBE_API_KEY,
  query = process.env.YOUTUBE_QUERY || "",
  channelId = process.env.YOUTUBE_CHANNEL_ID || "",
  limit = 3,
} = {}) {
  const effectiveQuery =
    query || DEFAULT_YT_QUERIES[Math.floor(Math.random() * DEFAULT_YT_QUERIES.length)];
  if (!apiKey) {
    return { source: "YouTube", status: "SKIPPED", items: [], message: "YOUTUBE_API_KEY 未設定" };
  }

  try {
    const searchUrl = new URL(YT_SEARCH_URL);
    searchUrl.searchParams.set("key", apiKey);
    searchUrl.searchParams.set("part", "snippet");
    searchUrl.searchParams.set("type", "video");
    searchUrl.searchParams.set("order", "relevance");
    searchUrl.searchParams.set("videoDuration", "medium");
    searchUrl.searchParams.set("maxResults", String(limit));
    searchUrl.searchParams.set("regionCode", "JP");
    searchUrl.searchParams.set("relevanceLanguage", "ja");
    if (channelId) {
      searchUrl.searchParams.set("channelId", channelId);
    } else {
      searchUrl.searchParams.set("q", effectiveQuery);
    }

    const searchRes = await fetch(searchUrl, { signal: AbortSignal.timeout(15000) });
    if (!searchRes.ok) {
      throw new Error(`YouTube search HTTP ${searchRes.status}`);
    }
    const searchData = await searchRes.json();
    const videoIds = (searchData?.items || [])
      .map((i) => i?.id?.videoId)
      .filter(Boolean);

    if (videoIds.length === 0) {
      return { source: "YouTube", status: "SUCCESS", items: [], message: "該当動画0件" };
    }

    const videosUrl = new URL(YT_VIDEOS_URL);
    videosUrl.searchParams.set("key", apiKey);
    videosUrl.searchParams.set("part", "snippet");
    videosUrl.searchParams.set("id", videoIds.join(","));

    const videosRes = await fetch(videosUrl, { signal: AbortSignal.timeout(15000) });
    if (!videosRes.ok) {
      throw new Error(`YouTube videos HTTP ${videosRes.status}`);
    }
    const videosData = await videosRes.json();

    const items = (videosData?.items || []).map((v) => {
      const sn = v.snippet || {};
      const thumb =
        sn.thumbnails?.high?.url ||
        sn.thumbnails?.medium?.url ||
        sn.thumbnails?.default?.url ||
        "";
      return {
        raw_id: `yt_${v.id}`,
        source: "YouTube",
        channel: String(sn.channelTitle ?? "").trim(),
        title: String(sn.title ?? "").trim(),
        desc: String(sn.description ?? "").slice(0, 800),
        time_hint: "",
        image_url: thumb,
        video_url: `https://www.youtube.com/watch?v=${v.id}`,
        source_url: `https://www.youtube.com/watch?v=${v.id}`,
        ingredients_raw: [],
        steps_raw: [],
      };
    });

    return {
      source: "YouTube",
      status: "SUCCESS",
      items,
      message: `${items.length}件取得`,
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
