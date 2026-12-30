(() => {
  "use strict";

  const PAGE_SIZE = 30;
  const STORAGE_KEYS = {
    FAVORITES: "teris_kitchen_favorites_v1",
    SHOPPING: "teris_kitchen_shopping_v1",
    FRIDGE: "teris_kitchen_fridge_v1",
    RECENT: "teris_kitchen_recent_v1",
    WEEK_PLAN: "teris_kitchen_week_plan_v1",
    COOK_STATS: "teris_kitchen_cook_stats_v1",
    RECIPE_NOTES: "teris_kitchen_recipe_notes_v1",
    REPEAT_RECIPES: "teris_kitchen_repeat_v1",
    SHOPPING_LARGE: "teris_kitchen_shopping_large_v1",
    RECIPE_COOK_COUNTS: "teris_kitchen_recipe_cook_counts_v1",
  };

  // メモリフォールバック付き localStorage ラッパー
  const memoryFallback = new Map();
  const safeStorage = {
    get(key, defaultValue) {
      try {
        const raw = window.localStorage.getItem(key);
        if (raw === null) return defaultValue;
        return JSON.parse(raw);
      } catch {
        return memoryFallback.has(key) ? memoryFallback.get(key) : defaultValue;
      }
    },
    set(key, value) {
      memoryFallback.set(key, value);
      try {
        window.localStorage.setItem(key, JSON.stringify(value));
      } catch {
        // プライベートブラウズや容量超過時はメモリ上で動作継続
      }
    },
  };

  // HTMLエスケープ（XSS対策）
  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // https:// スキーム検証
  function isSafeHttpsUrl(value) {
    if (!value || typeof value !== "string") return false;
    try {
      const url = new URL(value.trim());
      return url.protocol === "https:";
    } catch {
      return false;
    }
  }

  // 表記ゆれ吸収（全角→半角、カタカナ→ひらがな、代表漢字→ひらがな）
  const SYNONYM_MAP = [
    [/玉ねぎ|玉葱/g, "たまねぎ"],
    [/長ねぎ|長葱|白ねぎ|白葱|葱/g, "ねぎ"],
    [/人参/g, "にんじん"],
    [/大根/g, "だいこん"],
    [/白菜/g, "はくさい"],
    [/じゃが芋|馬鈴薯/g, "じゃがいも"],
    [/さつまいも|薩摩芋/g, "さつまいも"],
    [/豚ばら|豚バラ/g, "ぶたばら"],
    [/豚ひき肉|豚挽き肉|豚挽肉/g, "ぶたひきにく"],
    [/鶏もも|鳥もも|鶏モモ/g, "とりもも"],
    [/鶏むね|鳥むね|鶏胸/g, "とりむね"],
    [/醤油/g, "しょうゆ"],
    [/砂糖/g, "さとう"],
    [/生姜/g, "しょうが"],
    [/大蒜|にんにく/g, "にんにく"],
    [/玉子|卵/g, "たまご"],
    [/豆腐/g, "とうふ"],
    [/胡麻/g, "ごま"],
    [/味噌/g, "みそ"],
    [/胡椒/g, "こしょう"],
    [/茄子/g, "なす"],
    [/南瓜/g, "かぼちゃ"],
    [/蕪/g, "かぶ"],
  ];

  function stripGroupPrefix(value) {
    return String(value ?? "")
      .replace(/^[\s]*(?:[\[【\(（][A-Za-zＡ-Ｚａ-ｚ0-9０-９][\]】\)）]|[☆★●◎〇○◆◇■□▽▼※])[\s　]*/g, "")
      .trim();
  }

  function formatIngredientNameHtml(name) {
    const raw = String(name ?? "").trim();
    const m = raw.match(/^[\[【]([A-Za-zＡ-Ｚ0-9０-９])[\]】][\s　]*(.+)$/);
    if (m) {
      const badge = m[1].normalize("NFKC").toUpperCase();
      return `<span class="ing-group-badge">${escapeHtml(badge)}</span>${escapeHtml(m[2])}`;
    }
    return escapeHtml(raw);
  }

  function normalizeBase(value) {
    let text = stripGroupPrefix(value).normalize("NFKC").toLowerCase();
    // カタカナ -> ひらがな
    text = text.replace(/[\u30a1-\u30f6]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0x60)
    );
    return text.trim();
  }

  function normalizeText(value) {
    let text = normalizeBase(value);
    for (const [pattern, replacement] of SYNONYM_MAP) {
      text = text.replace(pattern, replacement);
    }
    return text.trim();
  }

  function isIngredientInFridge(ingNorm, fridgeList = state.fridgeItems) {
    if (!ingNorm || !Array.isArray(fridgeList) || fridgeList.length === 0) return false;
    return fridgeList.some(
      (f) => f && f.normKey && (ingNorm.includes(f.normKey) || f.normKey.includes(ingNorm))
    );
  }

  function recipeMatchesFridgeItem(recipe, fridgeItem) {
    if (!fridgeItem?.normKey) return false;
    return recipe.ingredients.some((ing) => {
      const ingNorm = ing._norm ?? normalizeText(ing.name);
      return ingNorm && (ingNorm.includes(fridgeItem.normKey) || fridgeItem.normKey.includes(ingNorm));
    });
  }

  function normalizeWeekPlanEntry(d) {
    if (!d || typeof d !== "object" || typeof d.day !== "string") return null;
    const extractId = (val, explicitId) => {
      if (typeof explicitId === "string" && explicitId.trim()) return explicitId.trim();
      if (typeof val === "string" && val.trim()) return val.trim();
      if (val && typeof val === "object" && typeof val.id === "string" && val.id.trim()) {
        return val.id.trim();
      }
      return "";
    };
    const mainId = extractId(d.main, d.mainId);
    const sideId = extractId(d.side, d.sideId);
    if (!mainId && !sideId) return null;
    return {
      day: d.day,
      skipped: Boolean(d.skipped),
      mainId,
      sideId,
      mainCooked: Boolean(d.mainCooked),
      sideCooked: Boolean(d.sideCooked),
      mainConsumedCount: Math.max(0, Math.floor(Number(d.mainConsumedCount) || 0)),
      sideConsumedCount: Math.max(0, Math.floor(Number(d.sideConsumedCount) || 0)),
    };
  }

  function resolveWeekRecipe(recipeId) {
    if (!recipeId) return null;
    return state.allRecipes.find((r) => r.id === recipeId) || null;
  }

  // 今日の日付 (JST YYYY-MM-DD)
  function getTodayJst() {
    const now = new Date();
    const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
    return jst.toISOString().slice(0, 10);
  }

  // 材料・手順・タグのパース正規化
  function parseIngredients(raw) {
    if (Array.isArray(raw)) {
      return raw
        .map((item) => ({
          name: String(item?.name ?? "").trim(),
          amount: String(item?.amount ?? "").trim(),
        }))
        .filter((item) => item.name);
    }
    if (typeof raw === "string") {
      return raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const idx = line.indexOf(":");
          if (idx === -1) return { name: line, amount: "" };
          return {
            name: line.slice(0, idx).trim(),
            amount: line.slice(idx + 1).trim(),
          };
        })
        .filter((item) => item.name);
    }
    return [];
  }

  function parseSteps(raw) {
    if (Array.isArray(raw)) {
      return raw.map((s) => String(s ?? "").trim()).filter(Boolean);
    }
    if (typeof raw === "string") {
      return raw
        .split(/\r?\n/)
        .map((line) => line.replace(/^(\d+[.)．]|[①-⑳])\s*/, "").trim())
        .filter(Boolean);
    }
    return [];
  }

  function parseTags(raw) {
    if (Array.isArray(raw)) {
      return raw.map((t) => String(t ?? "").trim()).filter(Boolean);
    }
    if (typeof raw === "string") {
      return raw
        .split(/[,、]/)
        .map((t) => t.trim())
        .filter(Boolean);
    }
    return [];
  }

  // 分量スケーリング（1/2, 2〜3枚, 適量 などのエッジケース対応）
  function formatScaledNumber(num) {
    if (!Number.isFinite(num) || num <= 0) return "";
    const rounded = Math.round(num * 100) / 100;
    return Number.isInteger(rounded) ? String(rounded) : String(parseFloat(rounded.toFixed(2)));
  }

  function scaleAmount(amountStr, factor) {
    const raw = String(amountStr ?? "").trim();
    if (!raw || factor === 1) return raw;
    if (/(適量|少々|お好み|ひとつまみ|適宜|好きなだけ)/.test(raw)) {
      return raw;
    }

    const normalized = raw.normalize("NFKC");
    // 分数 (例: 1/2) または 小数・整数 (例: 1.5, 180) にマッチ
    const replaced = normalized.replace(/(\d+)\s*\/\s*(\d+)|(\d+(?:\.\d+)?)/g, (match, num, den, dec) => {
      if (num !== undefined && den !== undefined) {
        const denom = Number(den);
        if (!denom) return match;
        const val = (Number(num) / denom) * factor;
        return formatScaledNumber(val) || match;
      }
      const val = Number(dec) * factor;
      return Number.isFinite(val) ? formatScaledNumber(val) || match : match;
    });

    return replaced;
  }

  // 買い物リストの売り場カテゴリ自動仕分け（誤爆防止のため調味料・明示除外を先に判定）
  const AISLE_RULES = [
    {
      aisle: "調味料",
      keywords: [
        "鶏ガラスープ", "鶏がらスープ", "鶏ガラ", "コンソメ", "だしの素", "ほんだし",
        "しょうゆ", "醤油", "みそ", "味噌", "さとう", "砂糖", "塩", "こしょう", "胡椒",
        "酢", "みりん", "酒", "料理酒", "油", "ごま油", "オリーブオイル", "サラダ油",
        "バター", "マヨネーズ", "ケチャップ", "ソース", "オイスターソース", "ポン酢",
        "めんつゆ", "白だし", "片栗粉", "小麦粉", "薄力粉", "パン粉", "わさび", "からし",
        "豆板醤", "コチュジャン", "おろしにんにく", "おろし生姜", "塩昆布", "ごま",
        "いりごま", "すりごま", "はちみつ", "カレールウ", "シチュー",
      ],
    },
    {
      aisle: "その他",
      keywords: [
        "牛乳", "豆乳", "生クリーム", "ヨーグルト", "チーズ", "卵", "玉子", "豆腐",
        "油揚げ", "厚揚げ", "納豆", "こんにゃく", "しらたき", "うどん", "そば", "パスタ",
        "スパゲッティ", "ラーメン", "中華麺", "米", "ごはん", "パン", "餅",
      ],
    },
    {
      aisle: "肉・魚",
      keywords: [
        "豚バラ", "豚ばら", "豚ロース", "豚こま", "豚肉", "豚ひき肉", "豚挽",
        "鶏もも", "鶏むね", "鶏肉", "鶏ひき肉", "ささみ", "手羽", "レバー",
        "牛肉", "牛バラ", "牛こま", "牛ひき肉", "合挽", "合い挽き", "ひき肉", "挽肉",
        "ベーコン", "ハム", "ソーセージ", "ウインナー", "鮭", "さけ", "サケ", "鯖",
        "さば", "サバ", "ツナ", "ぶり", "ブリ", "たら", "タラ", "えび", "エビ", "いか",
        "イカ", "たこ", "タコ", "あさり", "しらす", "ちくわ", "かまぼこ", "魚", "肉",
      ],
    },
    {
      aisle: "野菜",
      keywords: [
        "大根", "白菜", "玉ねぎ", "ねぎ", "にんじん", "人参", "キャベツ", "レタス",
        "きゅうり", "トマト", "ミニトマト", "なす", "ピーマン", "パプリカ", "じゃがいも",
        "さつまいも", "かぼちゃ", "かぶ", "ごぼう", "れんこん", "もやし", "ほうれん草",
        "小松菜", "ブロッコリー", "アスパラ", "にら", "ニラ", "しめじ", "えのき", "しいたけ",
        "エリンギ", "まいたけ", "きのこ", "生姜", "しょうが", "にんにく", "大葉", "オクラ",
        "アボカド", "ズッキーニ", "枝豆", "コーン", "とうもろこし",
      ],
    },
  ];

  function categorizeIngredient(name) {
    const norm = normalizeText(name);
    for (const rule of AISLE_RULES) {
      for (const kw of rule.keywords) {
        if (norm.includes(normalizeText(kw))) {
          return rule.aisle;
        }
      }
    }
    return "その他";
  }

  // 分量合算ヘルパー（同じ単位なら数値合算、違えば + 連結）
  function mergeAmounts(existingAmount, addedAmount) {
    const a = String(existingAmount ?? "").trim();
    const b = String(addedAmount ?? "").trim();
    if (!a) return b;
    if (!b) return a;

    const matchA = a.normalize("NFKC").match(/^(\d+(?:\.\d+)?)([^\d\s].*)$/);
    const matchB = b.normalize("NFKC").match(/^(\d+(?:\.\d+)?)([^\d\s].*)$/);
    if (matchA && matchB && matchA[2] === matchB[2]) {
      const sum = Number(matchA[1]) + Number(matchB[1]);
      if (Number.isFinite(sum)) {
        return `${formatScaledNumber(sum)}${matchA[2]}`;
      }
    }
    if (a === b) return a;
    return `${a} + ${b}`;
  }

  // アプリケーション状態
  const state = {
    allRecipes: [],
    loading: true,
    loadError: null,
    activeView: "recipes", // recipes | favorites | shopping | fridge | gacha
    searchQuery: "",
    category: "すべて",
    selectedTags: new Set(),
    fridgeFilterMode: false,
    exactFridgeMode: false,
    oneMoreFridgeMode: false,
    memoOnlyMode: false,
    repeatOnlyMode: false,
    fridgeUrgentOnly: false,
    maxTime: 0,
    sortBy: "newest",
    randomOrderMap: new Map(),
    visibleCount: PAGE_SIZE,
    favorites: new Set(safeStorage.get(STORAGE_KEYS.FAVORITES, [])),
    recentIds: Array.isArray(safeStorage.get(STORAGE_KEYS.RECENT, []))
      ? safeStorage.get(STORAGE_KEYS.RECENT, [])
      : [],
    shoppingList: Array.isArray(safeStorage.get(STORAGE_KEYS.SHOPPING, []))
      ? safeStorage.get(STORAGE_KEYS.SHOPPING, [])
      : [],
    fridgeItems: Array.isArray(safeStorage.get(STORAGE_KEYS.FRIDGE, []))
      ? safeStorage.get(STORAGE_KEYS.FRIDGE, [])
      : [],
    currentModalRecipeId: null,
    currentServings: 2,
    weekPlan: (() => {
      const raw = safeStorage.get(STORAGE_KEYS.WEEK_PLAN, []);
      return Array.isArray(raw) ? raw.map(normalizeWeekPlanEntry).filter(Boolean) : [];
    })(),
    collapsedAisles: new Set(),
    hideCheckedShopping: false,
    shoppingLargeMode: Boolean(safeStorage.get(STORAGE_KEYS.SHOPPING_LARGE, false)),
    repeatRecipes: new Set(
      (() => {
        const raw = safeStorage.get(STORAGE_KEYS.REPEAT_RECIPES, []);
        return Array.isArray(raw) ? raw.map((id) => String(id)) : [];
      })()
    ),
    cookStats: (() => {
      const raw = safeStorage.get(STORAGE_KEYS.COOK_STATS, null);
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        return {
          totalCooked: Math.max(0, Number(raw.totalCooked) || 0),
          totalConsumed: Math.max(0, Number(raw.totalConsumed) || 0),
          weekKey: typeof raw.weekKey === "string" ? raw.weekKey : "",
          weekCooked: Math.max(0, Number(raw.weekCooked) || 0),
        };
      }
      return {
        totalCooked: 0,
        totalConsumed: 0,
        weekKey: "",
        weekCooked: 0,
      };
    })(),
    recipeCookCounts: (() => {
      const raw = safeStorage.get(STORAGE_KEYS.RECIPE_COOK_COUNTS, null);
      return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    })(),
    recipeNotes: (() => {
      const raw = safeStorage.get(STORAGE_KEYS.RECIPE_NOTES, null);
      return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    })(),
    wakeLockEnabled: false,
    wakeLockSentinel: null,
    lastFocusedElement: null,
  };

  // DOM 参照
  const els = {
    desktopNavBtns: document.querySelectorAll(".desktop-nav .nav-btn"),
    bottomNavBtns: document.querySelectorAll(".bottom-nav .bottom-nav-btn"),
    desktopFavCount: document.getElementById("desktop-fav-count"),
    desktopShopCount: document.getElementById("desktop-shop-count"),
    desktopFridgeCount: document.getElementById("desktop-fridge-count"),
    mobileFavCount: document.getElementById("mobile-fav-count"),
    mobileShopCount: document.getElementById("mobile-shop-count"),
    mobileFridgeCount: document.getElementById("mobile-fridge-count"),

    viewRecipes: document.getElementById("view-recipes"),
    viewShopping: document.getElementById("view-shopping"),
    viewFridge: document.getElementById("view-fridge"),
    viewGacha: document.getElementById("view-gacha"),

    searchPanel: document.querySelector(".search-panel"),
    searchInput: document.getElementById("search-input"),
    clearFiltersBtn: document.getElementById("clear-filters-btn"),
    categoryChips: document.querySelectorAll(".category-scroll .chip"),
    utensilChips: document.querySelectorAll(".search-panel .chip-utensil"),
    timeChips: document.querySelectorAll(".search-panel .chip-time"),
    toggleDetailFiltersBtn: document.getElementById("toggle-detail-filters-btn"),
    detailFiltersPanel: document.getElementById("detail-filters-panel"),
    exactFridgeChip: document.getElementById("exact-fridge-chip"),
    oneMoreFridgeChip: document.getElementById("one-more-fridge-chip"),
    memoOnlyChip: document.getElementById("memo-only-chip"),
    repeatOnlyChip: document.getElementById("repeat-only-chip"),
    recentSection: document.getElementById("recent-section"),
    recentChips: document.getElementById("recent-chips"),
    sortSelect: document.getElementById("sort-select"),
    favoritesMiniBar: document.getElementById("favorites-mini-bar"),
    favSortBtns: document.querySelectorAll(".chip-fav-sort"),
    favCategorySelect: document.getElementById("fav-category-select"),
    resultSummary: document.getElementById("result-summary"),
    featuredSection: document.getElementById("featured-section"),
    featuredDate: document.getElementById("featured-date"),
    featuredGrid: document.getElementById("featured-grid"),
    stateContainer: document.getElementById("state-container"),
    recipeGrid: document.getElementById("recipe-grid"),
    loadMoreWrap: document.getElementById("load-more-wrap"),
    loadMoreBtn: document.getElementById("load-more-btn"),

    shoppingContainer: document.getElementById("shopping-list-container"),
    copyShoppingBtn: document.getElementById("copy-shopping-btn"),
    moveToFridgeBtn: document.getElementById("move-to-fridge-btn"),
    clearCheckedBtn: document.getElementById("clear-checked-btn"),
    clearAllShoppingBtn: document.getElementById("clear-all-shopping-btn"),
    shoppingLargeModeCheck: document.getElementById("shopping-large-mode-check"),
    hideCheckedShoppingCheck: document.getElementById("hide-checked-shopping-check"),
    manualShoppingForm: document.getElementById("manual-shopping-form"),
    manualItemName: document.getElementById("manual-item-name"),
    manualItemAmount: document.getElementById("manual-item-amount"),

    fridgeContainer: document.getElementById("fridge-list-container"),
    fridgeCookStats: document.getElementById("fridge-cook-stats"),
    fridgeQuickChips: document.querySelectorAll(".fridge-quick-chip"),
    fridgeUrgentOnlyBtn: document.getElementById("fridge-urgent-only-btn"),
    fridgeExactRecipesBtn: document.getElementById("fridge-exact-recipes-btn"),
    fridgeSearchRecipesBtn: document.getElementById("fridge-search-recipes-btn"),
    clearAllFridgeBtn: document.getElementById("clear-all-fridge-btn"),
    manualFridgeForm: document.getElementById("manual-fridge-form"),
    fridgeItemName: document.getElementById("fridge-item-name"),
    fridgeItemAmount: document.getElementById("fridge-item-amount"),
    fridgeItemPurchased: document.getElementById("fridge-item-purchased"),
    fridgeItemExpiry: document.getElementById("fridge-item-expiry"),

    gachaCategory: document.getElementById("gacha-category"),
    gachaTime: document.getElementById("gacha-time"),
    gachaTag: document.getElementById("gacha-tag"),
    gachaCount: document.getElementById("gacha-count"),
    gachaUrgentFridge: document.getElementById("gacha-urgent-fridge"),
    runGachaBtn: document.getElementById("run-gacha-btn"),
    weekDaysMode: document.getElementById("week-days-mode"),
    runWeekGachaBtn: document.getElementById("run-week-gacha-btn"),
    gachaResults: document.getElementById("gacha-results"),

    backupCopyBtn: document.getElementById("backup-copy-btn"),
    backupPanel: document.getElementById("backup-panel"),
    backupStatsSummary: document.getElementById("backup-stats-summary"),
    backupDownloadBtn: document.getElementById("backup-download-btn"),
    backupFileInput: document.getElementById("backup-file-input"),
    backupPasteInput: document.getElementById("backup-paste-input"),
    backupPasteBtn: document.getElementById("backup-paste-btn"),

    modal: document.getElementById("recipe-modal"),
    modalWakeLockBtn: document.getElementById("modal-wakelock-btn"),
    modalWakeLockLabel: document.getElementById("modal-wakelock-label"),
    modalFavBtn: document.getElementById("modal-fav-btn"),
    modalCloseBtn: document.getElementById("modal-close-btn"),
    modalBody: document.getElementById("modal-body"),

    scrollTopBtn: document.getElementById("scroll-top-btn"),
    toast: document.getElementById("toast"),
  };

  let toastTimer = null;
  let searchDebounceTimer = null;
  function showToast(message, undoOpts = null) {
    if (!els.toast) return;
    els.toast.innerHTML = "";
    const msgSpan = document.createElement("span");
    msgSpan.textContent = message;
    els.toast.appendChild(msgSpan);

    if (undoOpts && typeof undoOpts.onUndo === "function") {
      let undone = false;
      const undoBtn = document.createElement("button");
      undoBtn.type = "button";
      undoBtn.className = "toast-undo-btn";
      undoBtn.textContent = undoOpts.label || "元に戻す";
      undoBtn.addEventListener("click", () => {
        if (undone) return;
        undone = true;
        clearTimeout(toastTimer);
        els.toast.hidden = true;
        undoOpts.onUndo();
      });
      els.toast.appendChild(undoBtn);
    }

    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, undoOpts ? 5200 : 2400);
  }

  function updateBadges() {
    const favCount = state.favorites.size;
    const uncheckedCount = state.shoppingList.filter((item) => !item.checked).length;
    const fridgeCount = state.fridgeItems.length;

    els.desktopFavCount.textContent = String(favCount);
    els.desktopShopCount.textContent = String(uncheckedCount);
    els.desktopFridgeCount.textContent = String(fridgeCount);

    els.mobileFavCount.textContent = String(favCount);
    els.mobileFavCount.hidden = favCount === 0;

    els.mobileShopCount.textContent = String(uncheckedCount);
    els.mobileShopCount.hidden = uncheckedCount === 0;

    els.mobileFridgeCount.textContent = String(fridgeCount);
    els.mobileFridgeCount.hidden = fridgeCount === 0;
  }

  function saveFavorites() {
    safeStorage.set(STORAGE_KEYS.FAVORITES, Array.from(state.favorites));
    updateBadges();
  }

  function saveFridgeItems() {
    safeStorage.set(STORAGE_KEYS.FRIDGE, state.fridgeItems);
    updateBadges();
  }

  function saveWeekPlan() {
    safeStorage.set(STORAGE_KEYS.WEEK_PLAN, state.weekPlan);
  }

  function saveShoppingList() {
    safeStorage.set(STORAGE_KEYS.SHOPPING, state.shoppingList);
    updateBadges();
  }

  // Wake Lock 制御
  const isWakeLockSupported = "wakeLock" in navigator;

  function updateWakeLockUI() {
    if (!isWakeLockSupported) {
      els.modalWakeLockBtn.disabled = true;
      els.modalWakeLockBtn.classList.remove("is-on");
      els.modalWakeLockBtn.setAttribute("aria-pressed", "false");
      els.modalWakeLockLabel.textContent = "スリープ防止 非対応";
      return;
    }
    els.modalWakeLockBtn.disabled = false;
    els.modalWakeLockBtn.classList.toggle("is-on", state.wakeLockEnabled);
    els.modalWakeLockBtn.setAttribute("aria-pressed", String(state.wakeLockEnabled));
    els.modalWakeLockLabel.textContent = state.wakeLockEnabled
      ? "スリープ防止 ON"
      : "スリープ防止 OFF";
  }

  async function acquireWakeLock() {
    if (!isWakeLockSupported || !state.wakeLockEnabled) return;
    try {
      if (state.wakeLockSentinel) return;
      state.wakeLockSentinel = await navigator.wakeLock.request("screen");
      state.wakeLockSentinel.addEventListener("release", () => {
        state.wakeLockSentinel = null;
      });
    } catch {
      state.wakeLockEnabled = false;
      state.wakeLockSentinel = null;
      updateWakeLockUI();
      showToast("画面スリープ防止を開始できませんでした");
    }
  }

  async function releaseWakeLock() {
    if (state.wakeLockSentinel) {
      try {
        await state.wakeLockSentinel.release();
      } catch {
        // ignore
      }
      state.wakeLockSentinel = null;
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.currentModalRecipeId && state.wakeLockEnabled) {
      acquireWakeLock();
    }
  });

  // データ読み込み
  async function loadRecipes() {
    state.loading = true;
    state.loadError = null;
    renderRecipesView();

    try {
      const response = await fetch(`./recipes.json?t=${Date.now()}`, { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!Array.isArray(data)) {
        throw new Error("recipes.json の形式が配列ではありません");
      }

      const seenIds = new Set();
      const seenUrls = new Set();
      const normalized = [];

      for (const raw of data) {
        if (!raw || typeof raw !== "object") continue;
        const id = String(raw.id ?? "").trim();
        if (!id || seenIds.has(id)) continue;

        const imageUrl = isSafeHttpsUrl(raw.image_url) ? raw.image_url.trim() : "";
        // 写真があるレシピのみ表示・リンク切れフラグ(broken:true)は非表示
        if (!imageUrl || raw.broken === true) continue;

        const sourceUrl = isSafeHttpsUrl(raw.source_url) ? raw.source_url.trim() : "";
        if (sourceUrl && seenUrls.has(sourceUrl)) continue;

        seenIds.add(id);
        if (sourceUrl) seenUrls.add(sourceUrl);

        const ingredients = parseIngredients(raw.ingredients).map((ing) => ({
          ...ing,
          _norm: normalizeText(ing.name),
          _aisle: categorizeIngredient(ing.name),
        }));
        const steps = parseSteps(raw.steps);
        const tags = parseTags(raw.tags);
        const timeNum = Number(raw.time);
        const time = Number.isFinite(timeNum) && timeNum >= 0 ? Math.round(timeNum) : 0;

        const recipe = {
          id,
          date: String(raw.date ?? "").trim(),
          source: String(raw.source ?? "AI生成").trim() || "AI生成",
          title: String(raw.title ?? "無題のレシピ").trim(),
          desc: String(raw.desc ?? "").trim(),
          category: String(raw.category ?? "主菜").trim(),
          time,
          image_url: imageUrl,
          video_url: isSafeHttpsUrl(raw.video_url) ? raw.video_url.trim() : "",
          source_url: sourceUrl,
          ingredients,
          steps,
          tips: String(raw.tips ?? "").trim(),
          emoji: String(raw.emoji ?? "🍳").trim() || "🍳",
          tags,
        };

        const rawSearchSource = [
          recipe.title,
          recipe.desc,
          recipe.category,
          recipe.tags.join(" "),
          recipe.ingredients.map((i) => i.name).join(" "),
        ].join(" ");

        // 変換前（漢字含む）と変換後（ひらがな統一）の両方を保持し、「豚」1文字でもヒットさせる
        recipe._searchIndex = `${normalizeBase(rawSearchSource)} ${normalizeText(rawSearchSource)}`;

        normalized.push(recipe);
      }

      state.allRecipes = normalized;
      // 削除されたレシピIDがお気に入りに残らないよう整理
      const validIds = new Set(normalized.map((r) => r.id));
      let pruned = false;
      for (const favId of [...state.favorites]) {
        if (!validIds.has(favId)) {
          state.favorites.delete(favId);
          pruned = true;
        }
      }
      if (pruned) saveFavorites();

      const validRecent = state.recentIds.filter((id) => validIds.has(id)).slice(0, 8);
      if (validRecent.length !== state.recentIds.length) {
        state.recentIds = validRecent;
        safeStorage.set(STORAGE_KEYS.RECENT, state.recentIds);
      }

      state.loading = false;
      renderRecipesView();
      if (state.activeView === "gacha" && state.weekPlan.length > 0) {
        renderWeekPlan();
      }
    } catch (err) {
      state.loading = false;
      state.loadError = err?.message || "レシピデータの読み込みに失敗しました";
      renderRecipesView();
    }
  }

  function getMissingNonSeasonings(recipe) {
    const nonSeasonings = recipe.ingredients.filter(
      (ing) => (ing._aisle ?? categorizeIngredient(ing.name)) !== "調味料"
    );
    if (nonSeasonings.length === 0) return null;
    if (state.fridgeItems.length === 0) return nonSeasonings;
    return nonSeasonings.filter(
      (ing) => !isIngredientInFridge(ing._norm ?? normalizeText(ing.name))
    );
  }

  function canMakeNowWithFridge(recipe) {
    const missing = getMissingNonSeasonings(recipe);
    return Array.isArray(missing) && missing.length === 0;
  }

  // 絞り込み & 並び替え
  function getFilteredRecipes() {
    const isFavView = state.activeView === "favorites";
    const tokens = normalizeText(state.searchQuery)
      .split(/[\s\u3000]+/)
      .filter(Boolean);

    const list = state.allRecipes.filter((recipe) => {
      if (isFavView && !state.favorites.has(recipe.id)) {
        return false;
      }
      if (state.category !== "すべて" && recipe.category !== state.category) {
        return false;
      }
      if (!isFavView) {
        for (const tag of state.selectedTags) {
          if (!recipe.tags.includes(tag)) return false;
        }
        if (state.maxTime > 0 && (recipe.time <= 0 || recipe.time > state.maxTime)) {
          return false;
        }
      }
      if (tokens.length > 0) {
        const noteNorm = normalizeText(state.recipeNotes[recipe.id] || "");
        for (const token of tokens) {
          if (!recipe._searchIndex.includes(token) && !noteNorm.includes(token)) return false;
        }
      }
      if (!isFavView) {
        if (state.memoOnlyMode && !(state.recipeNotes[recipe.id] || "").trim()) {
          return false;
        }
        if (state.repeatOnlyMode && !state.repeatRecipes.has(recipe.id)) {
          return false;
        }
        if (state.exactFridgeMode) {
          if (!canMakeNowWithFridge(recipe)) return false;
        } else if (state.oneMoreFridgeMode) {
          const missing = getMissingNonSeasonings(recipe);
          if (!Array.isArray(missing) || missing.length !== 1) return false;
        } else if (state.fridgeFilterMode) {
          const hasMatch = state.fridgeItems.some((f) => recipeMatchesFridgeItem(recipe, f));
          if (!hasMatch) return false;
        }
      }
      return true;
    });

    const sorted = [...list];
    if (!isFavView && state.oneMoreFridgeMode && state.fridgeItems.length > 0) {
      const scoreUrgentFridge = (rec) => {
        let score = 0;
        for (const f of state.fridgeItems) {
          if (!recipeMatchesFridgeItem(rec, f)) continue;
          const d = getExpiryDiffDays(f.expiry);
          score += d !== null && d <= 2 ? 10 : 1;
        }
        return score;
      };
      sorted.sort((a, b) => scoreUrgentFridge(b) - scoreUrgentFridge(a) || b.date.localeCompare(a.date));
    } else if (!isFavView && state.fridgeFilterMode) {
      sorted.sort((a, b) => {
        const countMatches = (rec) =>
          state.fridgeItems.filter((f) => recipeMatchesFridgeItem(rec, f)).length;
        return countMatches(b) - countMatches(a);
      });
    } else if (state.sortBy === "time_asc") {
      sorted.sort((a, b) => (a.time || 999) - (b.time || 999));
    } else if (state.sortBy === "repeat_first") {
      sorted.sort((a, b) => {
        const ra = state.repeatRecipes.has(a.id) ? 1 : 0;
        const rb = state.repeatRecipes.has(b.id) ? 1 : 0;
        if (rb !== ra) return rb - ra;
        return b.date.localeCompare(a.date);
      });
    } else if (state.sortBy === "fav_newest") {
      const favOrder = [...state.favorites];
      const rankMap = new Map(favOrder.map((id, i) => [id, i]));
      sorted.sort(
        (a, b) =>
          (rankMap.get(b.id) ?? -1) - (rankMap.get(a.id) ?? -1) ||
          b.date.localeCompare(a.date)
      );
    } else if (state.sortBy === "fav_first") {
      sorted.sort((a, b) => {
        const fa = state.favorites.has(a.id) ? 1 : 0;
        const fb = state.favorites.has(b.id) ? 1 : 0;
        if (fb !== fa) return fb - fa;
        return b.date.localeCompare(a.date);
      });
    } else if (state.sortBy === "random") {
      sorted.sort(
        (a, b) =>
          (state.randomOrderMap.get(a.id) ?? 0) - (state.randomOrderMap.get(b.id) ?? 0)
      );
    } else {
      sorted.sort((a, b) => b.date.localeCompare(a.date));
    }
    return sorted;
  }

  function hasActiveFilters() {
    if (state.activeView === "favorites") {
      return state.searchQuery.trim() !== "" || state.category !== "すべて";
    }
    return (
      state.searchQuery.trim() !== "" ||
      state.category !== "すべて" ||
      state.selectedTags.size > 0 ||
      state.maxTime > 0 ||
      state.fridgeFilterMode ||
      state.exactFridgeMode ||
      state.oneMoreFridgeMode ||
      state.memoOnlyMode ||
      state.repeatOnlyMode
    );
  }

  function createRecipeCard(recipe) {
    const card = document.createElement("article");
    card.className = "recipe-card";
    card.tabIndex = 0;
    card.dataset.recipeId = recipe.id;

    const isFav = state.favorites.has(recipe.id);
    const isNew = recipe.date === getTodayJst();

    const mediaDiv = document.createElement("div");
    mediaDiv.className = "card-media";

    if (recipe.image_url) {
      const img = document.createElement("img");
      img.className = "card-img";
      img.src = recipe.image_url;
      img.alt = recipe.title;
      img.loading = "lazy";
      img.decoding = "async";
      img.addEventListener("error", () => {
        img.remove();
        const fallback = document.createElement("span");
        fallback.className = "card-emoji-fallback";
        fallback.textContent = recipe.emoji;
        mediaDiv.prepend(fallback);
      });
      mediaDiv.appendChild(img);
    } else {
      const fallback = document.createElement("span");
      fallback.className = "card-emoji-fallback";
      fallback.textContent = recipe.emoji;
      mediaDiv.appendChild(fallback);
    }

    const isRepeat = state.repeatRecipes.has(recipe.id);
    const cookCount = Number(state.recipeCookCounts[recipe.id]) || 0;
    const overlay = document.createElement("div");
    overlay.className = "card-overlay";
    overlay.innerHTML = `
      <h3 class="card-overlay-title">${escapeHtml(recipe.title)}</h3>
      <div class="card-overlay-sub">
        <span>${escapeHtml(recipe.category)}</span>
        ${recipe.time > 0 ? `<span>⏱ ${escapeHtml(recipe.time)}分</span>` : ""}
        ${isRepeat ? `<span class="card-repeat-tag">⭐リピ</span>` : ""}
        ${cookCount > 0 ? `<span class="card-cook-tag">🍳×${cookCount}</span>` : ""}
      </div>
    `;
    mediaDiv.appendChild(overlay);

    const missingOne =
      state.activeView !== "favorites" && state.oneMoreFridgeMode
        ? getMissingNonSeasonings(recipe)?.[0] || null
        : null;

    if (missingOne) {
      const missingBtn = document.createElement("button");
      missingBtn.type = "button";
      missingBtn.className = "card-missing-btn";
      missingBtn.textContent = `+ ${missingOne.name}を買い物へ`;
      missingBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        addToShoppingList(missingOne.name, missingOne.amount, recipe.title);
        missingBtn.textContent = `✓ ${missingOne.name}追加済`;
        showToast(`足りない「${missingOne.name}」を買い物リストに追加しました 🛒`);
      });
      mediaDiv.appendChild(missingBtn);
    } else if (isNew) {
      const newBadge = document.createElement("span");
      newBadge.className = "card-badge-new";
      newBadge.textContent = "今日の新着";
      mediaDiv.appendChild(newBadge);
    }

    const favBtn = document.createElement("button");
    favBtn.type = "button";
    favBtn.className = "card-fav-btn";
    favBtn.setAttribute("aria-label", isFav ? "お気に入り解除" : "お気に入り登録");
    favBtn.setAttribute("aria-pressed", String(isFav));
    favBtn.textContent = isFav ? "❤️" : "🤍";
    favBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleFavorite(recipe.id);
    });
    mediaDiv.appendChild(favBtn);

    card.appendChild(mediaDiv);

    card.addEventListener("click", () => openRecipeModal(recipe.id));
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openRecipeModal(recipe.id);
      }
    });

    return card;
  }

  function renderRecipesView() {
    els.clearFiltersBtn.hidden = !hasActiveFilters();

    if (state.loading) {
      els.resultSummary.textContent = "レシピを読み込んでいます...";
      els.recipeGrid.innerHTML = "";
      els.loadMoreWrap.hidden = true;
      els.stateContainer.hidden = false;
      els.stateContainer.innerHTML = `
        <div class="state-emoji">🍳</div>
        <p class="state-title">レシピを読み込み中...</p>
        <p class="state-message">少々お待ちください</p>
      `;
      return;
    }

    if (state.loadError) {
      els.resultSummary.textContent = "読み込みエラー";
      els.recipeGrid.innerHTML = "";
      els.loadMoreWrap.hidden = true;
      els.stateContainer.hidden = false;
      els.stateContainer.innerHTML = `
        <div class="state-emoji">⚠️</div>
        <p class="state-title">レシピを読み込めませんでした</p>
        <p class="state-message">${escapeHtml(state.loadError)}</p>
        <button type="button" id="retry-load-btn" class="btn btn-primary">再試行する</button>
      `;
      document.getElementById("retry-load-btn")?.addEventListener("click", loadRecipes);
      return;
    }

    const filtered = getFilteredRecipes();
    const viewLabel = state.activeView === "favorites" ? "お気に入り" : "レシピ";
    const modeSuffix =
      state.activeView === "favorites"
        ? ""
        : state.exactFridgeMode
        ? "（✨ 冷蔵庫だけで作れる）"
        : state.oneMoreFridgeMode
        ? "（🛒 あと1品で作れる）"
        : state.fridgeFilterMode
        ? "（🧊 冷蔵庫の食材を含む）"
        : "";
    els.resultSummary.textContent = `${viewLabel}：${filtered.length}件${modeSuffix}`;
    if (els.exactFridgeChip) {
      els.exactFridgeChip.classList.toggle("is-active", state.exactFridgeMode);
    }
    if (els.oneMoreFridgeChip) {
      els.oneMoreFridgeChip.classList.toggle("is-active", state.oneMoreFridgeMode);
    }
    if (els.memoOnlyChip) {
      els.memoOnlyChip.classList.toggle("is-active", state.memoOnlyMode);
    }
    if (els.repeatOnlyChip) {
      els.repeatOnlyChip.classList.toggle("is-active", state.repeatOnlyMode);
    }
    if (els.toggleDetailFiltersBtn) {
      const detailCount =
        state.selectedTags.size +
        (state.maxTime === 10 ? 1 : 0) +
        (state.memoOnlyMode ? 1 : 0) +
        (state.repeatOnlyMode ? 1 : 0);
      const isOpen = Boolean(els.detailFiltersPanel && !els.detailFiltersPanel.hidden);
      els.toggleDetailFiltersBtn.textContent =
        detailCount > 0
          ? `⚙️ 詳細絞り込み (${detailCount})`
          : isOpen
          ? "⚙️ 詳細を閉じる"
          : "⚙️ 詳細絞り込み";
      els.toggleDetailFiltersBtn.classList.toggle("has-active", detailCount > 0);
    }
    if (els.favoritesMiniBar) {
      const isFavView = state.activeView === "favorites";
      els.favoritesMiniBar.hidden = !isFavView;
      els.searchPanel?.classList.toggle("is-favorites-mode", isFavView);
      if (isFavView) {
        els.favSortBtns.forEach((btn) => {
          btn.classList.toggle("is-active", btn.dataset.favSort === state.sortBy);
        });
        if (els.favCategorySelect) {
          els.favCategorySelect.value = state.category;
        }
      }
    }

    renderRecentSection();

    // 今日のおすすめ（検索・絞り込みなし＆レシピ一覧タブのときだけ最大3件表示）
    const showFeatured =
      state.activeView === "recipes" && !hasActiveFilters() && filtered.length >= 3;
    if (els.featuredSection) {
      els.featuredSection.hidden = !showFeatured;
      if (showFeatured) {
        els.featuredDate.textContent = getTodayJst().slice(5).replace("-", "/") + " 更新";
        els.featuredGrid.innerHTML = "";
        const featFrag = document.createDocumentFragment();
        for (const r of filtered.slice(0, 3)) {
          featFrag.appendChild(createRecipeCard(r));
        }
        els.featuredGrid.appendChild(featFrag);
      }
    }

    els.recipeGrid.innerHTML = "";

    if (filtered.length === 0) {
      els.loadMoreWrap.hidden = true;
      els.stateContainer.hidden = false;
      const isEmptyFavList = state.activeView === "favorites" && !hasActiveFilters();
      const emptyMsg = isEmptyFavList
        ? "まだお気に入りがありません。気になるレシピの ❤️ を押して保存しましょう。"
        : "条件に一致するレシピが見つかりませんでした。";
      els.stateContainer.innerHTML = `
        <div class="state-emoji">${isEmptyFavList ? "❤️" : "🔍"}</div>
        <p class="state-title">${isEmptyFavList ? "お気に入りが空です" : "該当レシピなし"}</p>
        <p class="state-message">${escapeHtml(emptyMsg)}</p>
        <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:center;">
          ${
            state.activeView !== "favorites" && state.exactFridgeMode
              ? `<button type="button" id="empty-onemore-btn" class="btn btn-primary">🛒 あと1品で作れるレシピを見る</button>`
              : ""
          }
          ${
            hasActiveFilters()
              ? `<button type="button" id="empty-clear-btn" class="btn btn-secondary">条件をクリア</button>`
              : ""
          }
        </div>
      `;
      document.getElementById("empty-onemore-btn")?.addEventListener("click", () => {
        state.exactFridgeMode = false;
        state.oneMoreFridgeMode = true;
        renderRecipesView();
      });
      document.getElementById("empty-clear-btn")?.addEventListener("click", clearFilters);
      return;
    }

    els.stateContainer.hidden = true;
    const startIdx = showFeatured ? 3 : 0;
    const slice = filtered.slice(startIdx, state.visibleCount);
    const fragment = document.createDocumentFragment();
    for (const recipe of slice) {
      fragment.appendChild(createRecipeCard(recipe));
    }
    els.recipeGrid.appendChild(fragment);

    const remaining = filtered.length - (startIdx + slice.length);
    if (remaining > 0) {
      els.loadMoreWrap.hidden = false;
      els.loadMoreBtn.textContent = `もっと見る（残り ${remaining}件）`;
    } else {
      els.loadMoreWrap.hidden = true;
    }
  }

  function toggleFavorite(recipeId) {
    if (state.favorites.has(recipeId)) {
      state.favorites.delete(recipeId);
      showToast("お気に入りから外しました");
    } else {
      state.favorites.add(recipeId);
      showToast("お気に入りに保存しました ❤️");
    }
    saveFavorites();

    const isFav = state.favorites.has(recipeId);
    document
      .querySelectorAll(`.recipe-card[data-recipe-id="${CSS.escape(recipeId)}"] .card-fav-btn`)
      .forEach((btn) => {
        btn.textContent = isFav ? "❤️" : "🤍";
        btn.setAttribute("aria-pressed", String(isFav));
        btn.setAttribute("aria-label", isFav ? "お気に入り解除" : "お気に入り登録");
      });

    if (state.activeView === "recipes" || state.activeView === "favorites") {
      renderRecipesView();
    }
    if (state.currentModalRecipeId === recipeId) {
      els.modalFavBtn.textContent = isFav ? "❤️" : "🤍";
      els.modalFavBtn.setAttribute("aria-pressed", String(isFav));
    }
  }

  // 買い物リスト追加（重複まとめ）
  function addToShoppingList(name, amount, recipeTitle = "") {
    const cleanName = stripGroupPrefix(name) || String(name ?? "").trim();
    if (!cleanName) return;
    const normKey = normalizeText(cleanName);
    const cleanAmount = String(amount ?? "").trim();
    const aisle = categorizeIngredient(cleanName);

    const existing = state.shoppingList.find((item) => item.normKey === normKey);
    if (existing) {
      existing.amount = mergeAmounts(existing.amount, cleanAmount);
      existing.checked = false;
      if (recipeTitle && !existing.recipes.includes(recipeTitle)) {
        existing.recipes.push(recipeTitle);
      }
    } else {
      state.shoppingList.push({
        id: `shop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        normKey,
        name: cleanName,
        amount: cleanAmount,
        aisle,
        checked: false,
        recipes: recipeTitle ? [recipeTitle] : [],
      });
    }
    saveShoppingList();
  }

  function renderShoppingList() {
    if (els.shoppingContainer) {
      els.shoppingContainer.classList.toggle("is-large-mode", state.shoppingLargeMode);
    }
    if (els.shoppingLargeModeCheck) {
      els.shoppingLargeModeCheck.checked = state.shoppingLargeMode;
    }
    const checkedCount = state.shoppingList.filter((i) => i.checked).length;
    if (els.clearCheckedBtn) {
      els.clearCheckedBtn.textContent =
        checkedCount > 0 ? `購入済みを削除 (${checkedCount})` : "購入済みを削除";
      els.clearCheckedBtn.disabled = checkedCount === 0;
    }

    if (state.shoppingList.length === 0) {
      els.shoppingContainer.innerHTML = `
        <div class="state-container">
          <div class="state-emoji">🛒</div>
          <p class="state-title">買い物リストは空です</p>
          <p class="state-message">レシピ詳細画面から材料を追加するか、上のフォームから追加できます。</p>
        </div>
      `;
      return;
    }

    const aisleOrder = ["肉・魚", "野菜", "調味料", "その他"];
    const groups = new Map(aisleOrder.map((a) => [a, []]));
    for (const item of state.shoppingList) {
      const aisle = aisleOrder.includes(item.aisle) ? item.aisle : "その他";
      groups.get(aisle).push(item);
    }

    els.shoppingContainer.innerHTML = "";
    for (const [aisle, items] of groups.entries()) {
      if (items.length === 0) continue;
      const doneCount = items.filter((i) => i.checked).length;
      const allDone = doneCount === items.length;
      const isCollapsed = state.collapsedAisles.has(aisle);

      const groupEl = document.createElement("div");
      groupEl.className = `shopping-group${allDone ? " is-all-done" : ""}${isCollapsed ? " is-collapsed" : ""}`;

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "shopping-group-toggle";
      toggleBtn.setAttribute("aria-expanded", String(!isCollapsed));
      toggleBtn.innerHTML = `
        <span>${isCollapsed ? "▶" : "▼"} ${escapeHtml(aisle)}（${items.length}）</span>
        <span class="shopping-group-meta">${allDone ? "✓ 完了" : `済 ${doneCount}/${items.length}`}</span>
      `;
      toggleBtn.addEventListener("click", () => {
        if (state.collapsedAisles.has(aisle)) {
          state.collapsedAisles.delete(aisle);
        } else {
          state.collapsedAisles.add(aisle);
        }
        renderShoppingList();
      });
      groupEl.appendChild(toggleBtn);

      if (!isCollapsed) {
        const sortedItems = [...items].sort((a, b) => Number(Boolean(a.checked)) - Number(Boolean(b.checked)));
        const visibleItems = state.hideCheckedShopping
          ? sortedItems.filter((i) => !i.checked)
          : sortedItems;
        for (const item of visibleItems) {
          const row = document.createElement("div");
          row.className = `shopping-item${item.checked ? " is-checked" : ""}`;

          const checkbox = document.createElement("input");
          checkbox.type = "checkbox";
          checkbox.className = "shopping-check";
          checkbox.checked = Boolean(item.checked);
          checkbox.setAttribute("aria-label", `${item.name} を購入済みにする`);
          checkbox.addEventListener("change", () => {
            item.checked = checkbox.checked;
            saveShoppingList();
            renderShoppingList();
          });

          const main = document.createElement("div");
          main.className = "shopping-item-main";
          main.innerHTML = `
            <div class="shopping-item-top">
              <span class="shopping-item-name">${escapeHtml(item.name)}</span>
              ${
                item.amount
                  ? `<span class="shopping-item-amount">${escapeHtml(item.amount)}</span>`
                  : ""
              }
            </div>
            ${
              item.recipes?.length
                ? `<div class="shopping-item-recipes">レシピ: ${escapeHtml(item.recipes.join(" / "))}</div>`
                : ""
            }
          `;

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "shopping-del-btn";
          delBtn.setAttribute("aria-label", `${item.name} を削除`);
          delBtn.textContent = "✕";
          delBtn.addEventListener("click", () => {
            state.shoppingList = state.shoppingList.filter((x) => x.id !== item.id);
            saveShoppingList();
            renderShoppingList();
          });

          row.appendChild(checkbox);
          row.appendChild(main);
          row.appendChild(delBtn);
          groupEl.appendChild(row);
        }
      }

      els.shoppingContainer.appendChild(groupEl);
    }
  }

  async function copyShoppingList() {
    const unchecked = state.shoppingList.filter((item) => !item.checked);
    if (unchecked.length === 0) {
      showToast("コピーする未購入の食材がありません");
      return;
    }

    const aisleOrder = ["肉・魚", "野菜", "調味料", "その他"];
    const lines = ["【てりずキッチン 買い物リスト】"];
    for (const aisle of aisleOrder) {
      const items = unchecked.filter((i) => i.aisle === aisle);
      if (items.length === 0) continue;
      lines.push(`\n■ ${aisle}`);
      for (const item of items) {
        lines.push(`・${item.name}${item.amount ? `（${item.amount}）` : ""}`);
      }
    }
    const text = lines.join("\n");

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        showToast("買い物リストをコピーしました 📋");
        return;
      }
    } catch {
      // フォールバックへ
    }

    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      showToast("買い物リストをコピーしました 📋");
    } catch {
      showToast("コピーに失敗しました");
    } finally {
      ta.remove();
    }
  }

  // YouTube動画ID抽出（埋め込みプレイヤー用）
  function extractYouTubeVideoId(url) {
    if (!isSafeHttpsUrl(url)) return "";
    try {
      const u = new URL(url.trim());
      if (u.hostname.includes("youtu.be")) {
        const id = u.pathname.replace(/^\//, "").split("/")[0];
        return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : "";
      }
      if (u.hostname.includes("youtube.com")) {
        const v = u.searchParams.get("v");
        if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
        const parts = u.pathname.split("/").filter(Boolean);
        if ((parts[0] === "shorts" || parts[0] === "embed") && /^[A-Za-z0-9_-]{11}$/.test(parts[1] || "")) {
          return parts[1];
        }
      }
    } catch {
      return "";
    }
    return "";
  }

  // レシピ詳細モーダル
  function renderModalContent(recipe) {
    const factor = state.currentServings / 2;
    const isFav = state.favorites.has(recipe.id);
    const isRepeat = state.repeatRecipes.has(recipe.id);
    const cookCount = Number(state.recipeCookCounts[recipe.id]) || 0;
    const ytId = extractYouTubeVideoId(recipe.video_url);

    els.modalFavBtn.textContent = isFav ? "❤️" : "🤍";
    els.modalFavBtn.setAttribute("aria-pressed", String(isFav));

    const linksHtml = [
      recipe.source_url && recipe.source_url !== recipe.video_url
        ? `<a href="${escapeHtml(recipe.source_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary btn-sm">🔗 元レシピを見る</a>`
        : "",
      `<button type="button" id="modal-repeat-btn" class="btn btn-outline btn-sm${isRepeat ? " btn-repeat-active" : ""}" aria-pressed="${String(isRepeat)}">${isRepeat ? "⭐ リピ確定済" : "☆ リピ確定"}</button>`,
      ytId
        ? `<button type="button" id="toggle-video-player-btn" class="btn btn-secondary btn-sm">▶️ アプリ内で動画を見る</button>`
        : "",
      recipe.video_url
        ? `<a href="${escapeHtml(recipe.video_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline btn-sm">↗️ YouTubeで開く</a>`
        : "",
    ]
      .filter(Boolean)
      .join("");

    els.modalBody.innerHTML = `
      <div class="modal-media" id="modal-media-box">
        ${
          recipe.image_url
            ? `<img src="${escapeHtml(recipe.image_url)}" alt="${escapeHtml(recipe.title)}" id="modal-recipe-img" />`
            : `<span class="modal-emoji">${escapeHtml(recipe.emoji)}</span>`
        }
      </div>

      <div class="modal-content-pad">
        <div>
          <h2 id="modal-title" class="modal-title">${escapeHtml(recipe.title)}</h2>
          <div class="modal-meta-bar">
            <span class="pill pill-cat">${escapeHtml(recipe.category)}</span>
            <span class="pill pill-source">${escapeHtml(recipe.source)}</span>
            ${recipe.time > 0 ? `<span>⏱ 約${escapeHtml(recipe.time)}分</span>` : ""}
            ${cookCount > 0 ? `<span>🍳 ${cookCount}回作った</span>` : ""}
            ${recipe.tags.map((t) => `<span class="pill pill-tag">${escapeHtml(t)}</span>`).join("")}
          </div>
          ${recipe.desc ? `<div class="modal-desc-box">${escapeHtml(recipe.desc)}</div>` : ""}
        </div>

        ${linksHtml ? `<div class="modal-links">${linksHtml}</div><div id="modal-video-container"></div>` : ""}

        <div class="section-block">
        <div class="section-head">
          <h3>🧂 材料</h3>
          <div class="servings-bar" role="group" aria-label="人数変更">
            ${[1, 2, 3, 4]
              .map(
                (n) =>
                  `<button type="button" class="serving-btn${
                    state.currentServings === n ? " is-active" : ""
                  }" data-servings="${n}">${n}人分</button>`
              )
              .join("")}
          </div>
        </div>

        <ul class="ingredient-list" id="modal-ingredient-list">
          ${recipe.ingredients
            .map((ing, idx) => {
              const scaled = scaleAmount(ing.amount, factor);
              const normKey = ing._norm ?? normalizeText(ing.name);
              const alreadyAdded = state.shoppingList.some(
                (item) => !item.checked && item.normKey === normKey
              );
              const inFridge = isIngredientInFridge(normKey);
              return `
                <li class="ingredient-row">
                  <div class="ingredient-left">
                    <button type="button" class="ingredient-add-btn${alreadyAdded ? " is-added" : ""}" data-ing-index="${idx}">${alreadyAdded ? "✓ 追加済" : "+ 買い物"}</button>
                    <span>${formatIngredientNameHtml(ing.name)}</span>
                    ${inFridge ? `<span class="in-fridge-pill">🧊 冷蔵庫にあり</span>` : ""}
                  </div>
                  <span class="ingredient-amount">${escapeHtml(scaled)}</span>
                </li>
              `;
            })
            .join("")}
        </ul>

        <div style="margin-top: 10px;">
          <button type="button" id="add-all-ingredients-btn" class="btn btn-secondary btn-sm">
            🛒 材料をすべて買い物リストに追加
          </button>
        </div>
      </div>

      <div class="section-block">
        <div class="section-head">
          <h3>👩‍🍳 作り方</h3>
        </div>
        <ol class="steps-list">
          ${recipe.steps
            .map(
              (step, idx) => `
              <li class="step-item">
                <span class="step-num">${idx + 1}</span>
                <span>${escapeHtml(step)}</span>
              </li>
            `
            )
            .join("")}
        </ol>
      </div>

      ${
        recipe.tips
          ? `
        <div class="section-block">
          <div class="tips-box">
            <strong>💡 コツ・ポイント：</strong>${escapeHtml(recipe.tips)}
          </div>
        </div>
      `
          : ""
      }

      <div class="section-block">
        <div class="section-head">
          <h3>📝 自分メモ（ひとことノート）</h3>
        </div>
        <div class="modal-note-box">
          <textarea
            id="modal-recipe-note-input"
            class="modal-note-input"
            rows="2"
            maxlength="300"
            placeholder="例：少し甘めにする、子ども向けに小さく切る（検索にもヒットします）"
            aria-label="このレシピの自分メモ"
          >${escapeHtml(state.recipeNotes[recipe.id] || "")}</textarea>
          <div class="modal-note-actions">
            <button type="button" id="save-recipe-note-btn" class="btn btn-secondary btn-sm">
              💾 メモを保存
            </button>
          </div>
        </div>
      </div>

        <div class="section-block">
          <button type="button" id="cook-consume-trigger-btn" class="btn btn-primary" style="width: 100%;">
            🍳 作った！冷蔵庫から使った食材を消す
          </button>
          <div id="cook-consume-area"></div>
        </div>
      </div>
    `;

    // アプリ内YouTube埋め込みプレイヤー切替・リピ確定・自分メモ保存
    document.getElementById("modal-repeat-btn")?.addEventListener("click", (e) => {
      if (state.repeatRecipes.has(recipe.id)) {
        state.repeatRecipes.delete(recipe.id);
        showToast("リピ確定を外しました");
      } else {
        state.repeatRecipes.add(recipe.id);
        showToast("リピ確定に登録しました ⭐");
      }
      safeStorage.set(STORAGE_KEYS.REPEAT_RECIPES, Array.from(state.repeatRecipes));
      const nowRep = state.repeatRecipes.has(recipe.id);
      e.currentTarget.textContent = nowRep ? "⭐ リピ確定済" : "☆ リピ確定";
      e.currentTarget.classList.toggle("btn-repeat-active", nowRep);
      e.currentTarget.setAttribute("aria-pressed", String(nowRep));
      if (state.activeView === "recipes" || state.activeView === "favorites") {
        renderRecipesView();
      }
    });

    document.getElementById("save-recipe-note-btn")?.addEventListener("click", () => {
      const input = document.getElementById("modal-recipe-note-input");
      if (!input) return;
      const val = input.value.trim();
      if (val) {
        state.recipeNotes[recipe.id] = val;
      } else {
        delete state.recipeNotes[recipe.id];
      }
      safeStorage.set(STORAGE_KEYS.RECIPE_NOTES, state.recipeNotes);
      if (state.activeView === "recipes" || state.activeView === "favorites") {
        renderRecipesView();
      }
      showToast(val ? "自分メモを保存しました 📝" : "自分メモをクリアしました");
    });

    document.getElementById("toggle-video-player-btn")?.addEventListener("click", (e) => {
      const container = document.getElementById("modal-video-container");
      if (!container || !ytId) return;
      const existing = document.getElementById("modal-video-iframe");
      if (existing) {
        existing.src = "";
        container.innerHTML = "";
        e.currentTarget.textContent = "▶️ アプリ内で動画を見る";
        return;
      }
      container.innerHTML = `
        <div class="modal-video-wrap">
          <iframe
            id="modal-video-iframe"
            src="https://www.youtube-nocookie.com/embed/${escapeHtml(ytId)}?rel=0"
            title="${escapeHtml(recipe.title)}"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowfullscreen
            loading="lazy"
          ></iframe>
          <div class="modal-video-fallback">
            再生できない場合は <a href="${escapeHtml(recipe.video_url)}" target="_blank" rel="noopener noreferrer">YouTubeで開く ↗</a>
          </div>
        </div>
      `;
      e.currentTarget.textContent = "⏹ 動画を閉じる";
    });

    // モーダル画像エラー時の絵文字フォールバック
    const modalImg = document.getElementById("modal-recipe-img");
    if (modalImg) {
      modalImg.addEventListener("error", () => {
        const box = document.getElementById("modal-media-box");
        if (box) {
          box.innerHTML = `<span class="modal-emoji">${escapeHtml(recipe.emoji)}</span>`;
        }
      });
    }

    // 人数切替イベント
    els.modalBody.querySelectorAll(".serving-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.currentServings = Number(btn.dataset.servings) || 2;
        renderModalContent(recipe);
      });
    });

    // 個別買い物追加
    els.modalBody.querySelectorAll(".ingredient-add-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.ingIndex);
        const ing = recipe.ingredients[idx];
        if (!ing) return;
        const scaled = scaleAmount(ing.amount, factor);
        addToShoppingList(ing.name, scaled, recipe.title);
        btn.classList.add("is-added");
        btn.textContent = "✓ 追加済";
        showToast(`「${ing.name}」を買い物リストに追加しました`);
      });
    });

    // すべて追加
    document.getElementById("add-all-ingredients-btn")?.addEventListener("click", () => {
      for (const ing of recipe.ingredients) {
        addToShoppingList(ing.name, scaleAmount(ing.amount, factor), recipe.title);
      }
      els.modalBody.querySelectorAll(".ingredient-add-btn").forEach((btn) => {
        btn.classList.add("is-added");
        btn.textContent = "✓ 追加済";
      });
      showToast(`${recipe.ingredients.length}品の材料を買い物リストに追加しました 🛒`);
    });

    // 作った！冷蔵庫から食材を消す
    document.getElementById("cook-consume-trigger-btn")?.addEventListener("click", () => {
      const area = document.getElementById("cook-consume-area");
      if (!area) return;
      if (state.fridgeItems.length === 0) {
        area.innerHTML = `<div class="cook-consume-box"><p class="cook-consume-title">冷蔵庫に食材が登録されていません</p></div>`;
        return;
      }

      const matched = state.fridgeItems.filter((f) => recipeMatchesFridgeItem(recipe, f));

      if (matched.length === 0) {
        area.innerHTML = `<div class="cook-consume-box"><p class="cook-consume-title">このレシピと一致する冷蔵庫の食材はありませんでした</p></div>`;
        return;
      }

      area.innerHTML = `
        <div class="cook-consume-box">
          <p class="cook-consume-title">冷蔵庫から消す食材を選んでください（調味料は初期OFF）</p>
          <div class="cook-consume-list">
            ${matched
              .map((item) => {
                const isSeasoning = categorizeIngredient(item.name) === "調味料";
                return `
                  <label class="cook-consume-row">
                    <input type="checkbox" class="cook-consume-check" value="${escapeHtml(item.id)}" ${isSeasoning ? "" : "checked"} />
                    <span>${escapeHtml(item.name)}${item.amount ? `（${escapeHtml(item.amount)}）` : ""}</span>
                  </label>
                `;
              })
              .join("")}
          </div>
          <button type="button" id="confirm-consume-btn" class="btn btn-secondary btn-sm">
            チェックした食材を冷蔵庫から消す
          </button>
        </div>
      `;

      document.getElementById("confirm-consume-btn")?.addEventListener("click", () => {
        const checkedIds = new Set(
          [...area.querySelectorAll(".cook-consume-check:checked")].map((el) => el.value)
        );
        if (checkedIds.size === 0) {
          showToast("消す食材が選択されていません");
          return;
        }
        const removedItems = state.fridgeItems.filter((i) => checkedIds.has(i.id));
        state.fridgeItems = state.fridgeItems.filter((i) => !checkedIds.has(i.id));
        saveFridgeItems();
        updateCookStats(1, removedItems.length, recipe.id);
        if (state.activeView === "fridge") renderFridgeView();
        if (state.activeView === "recipes" || state.activeView === "favorites") renderRecipesView();
        if (state.currentModalRecipeId === recipe.id) renderModalContent(recipe);
        showToast(`冷蔵庫から ${removedItems.length}品 を消費しました 🍳`, {
          label: "元に戻す",
          onUndo: () => {
            const existingIds = new Set(state.fridgeItems.map((i) => i.id));
            const toRestore = removedItems.filter((i) => !existingIds.has(i.id));
            state.fridgeItems = [...state.fridgeItems, ...toRestore];
            saveFridgeItems();
            updateCookStats(-1, -removedItems.length, recipe.id);
            if (state.activeView === "fridge") renderFridgeView();
            if (state.activeView === "recipes" || state.activeView === "favorites") renderRecipesView();
            if (state.currentModalRecipeId === recipe.id) renderModalContent(recipe);
            showToast("消費を取り消して元に戻しました ↩️");
          },
        });
      });
    });
  }

  function recordRecentRecipe(recipeId) {
    state.recentIds = [recipeId, ...state.recentIds.filter((id) => id !== recipeId)].slice(0, 8);
    safeStorage.set(STORAGE_KEYS.RECENT, state.recentIds);
  }

  function renderRecentSection() {
    if (!els.recentSection || !els.recentChips) return;
    const showRecent =
      state.activeView === "recipes" &&
      !hasActiveFilters() &&
      state.recentIds.length > 0 &&
      !state.loading;
    els.recentSection.hidden = !showRecent;
    if (!showRecent) return;

    els.recentChips.innerHTML = "";
    for (const id of state.recentIds) {
      const rec = state.allRecipes.find((r) => r.id === id);
      if (!rec) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "recent-chip";
      btn.textContent = rec.title;
      btn.addEventListener("click", () => openRecipeModal(rec.id));
      els.recentChips.appendChild(btn);
    }
  }

  function openRecipeModal(recipeId) {
    const recipe = state.allRecipes.find((r) => r.id === recipeId);
    if (!recipe) return;

    recordRecentRecipe(recipeId);
    if (state.activeView === "recipes") renderRecentSection();

    state.lastFocusedElement = document.activeElement;
    state.currentModalRecipeId = recipeId;
    state.currentServings = 2;

    updateWakeLockUI();
    renderModalContent(recipe);

    els.modal.hidden = false;
    document.body.classList.add("modal-open");
    els.modalBody.scrollTop = 0;
    els.modalCloseBtn.focus();
  }

  function closeRecipeModal() {
    if (els.modal.hidden) return;
    // 再生中の埋め込み動画・音声を確実に停止
    const iframe = document.getElementById("modal-video-iframe");
    if (iframe) iframe.src = "";
    const videoContainer = document.getElementById("modal-video-container");
    if (videoContainer) videoContainer.innerHTML = "";

    els.modal.hidden = true;
    const dialog =
      typeof els.modal.querySelector === "function"
        ? els.modal.querySelector(".modal-dialog")
        : null;
    if (dialog) {
      dialog.style.transform = "";
      dialog.style.transition = "";
    }
    document.body.classList.remove("modal-open");
    state.currentModalRecipeId = null;

    if (state.wakeLockEnabled) {
      state.wakeLockEnabled = false;
      updateWakeLockUI();
      releaseWakeLock();
    }

    if (state.lastFocusedElement && typeof state.lastFocusedElement.focus === "function") {
      state.lastFocusedElement.focus();
    }
  }

  // 今日のガチャ
  function runGacha() {
    const cat = els.gachaCategory.value;
    const maxTime = Number(els.gachaTime.value) || 0;
    const tag = els.gachaTag.value;
    const count = Number(els.gachaCount.value) || 1;
    const urgentOnly = Boolean(els.gachaUrgentFridge?.checked);

    let pool = state.allRecipes.filter((r) => {
      if (cat !== "すべて" && r.category !== cat) return false;
      if (maxTime > 0 && (r.time <= 0 || r.time > maxTime)) return false;
      if (tag && !r.tags.includes(tag)) return false;
      return true;
    });

    if (urgentOnly) {
      if (state.fridgeItems.length === 0) {
        showToast("冷蔵庫に食材が登録されていないため通常ガチャを実行します");
      } else {
        const urgentList = state.fridgeItems.filter((item) => {
          const d = getExpiryDiffDays(item.expiry);
          return d !== null && d <= 2;
        });
        const targetFridge = urgentList.length > 0 ? urgentList : state.fridgeItems;
        const scored = pool
          .map((r) => {
            const hits = targetFridge.filter((f) => recipeMatchesFridgeItem(r, f)).length;
            return { recipe: r, hits };
          })
          .filter((x) => x.hits > 0)
          .sort((a, b) => b.hits - a.hits || Math.random() - 0.5);

        if (scored.length === 0) {
          els.gachaResults.innerHTML = `
            <div class="state-container" style="grid-column: 1 / -1;">
              <div class="state-emoji">🧊</div>
              <p class="state-title">期限が近い食材に合うレシピが見つかりませんでした</p>
              <p class="state-message">チェックを外すか、条件をゆるめてお試しください。</p>
            </div>
          `;
          return;
        }
        pool = scored.map((x) => x.recipe);
      }
    }

    els.gachaResults.innerHTML = "";
    if (pool.length === 0) {
      els.gachaResults.innerHTML = `
        <div class="state-container" style="grid-column: 1 / -1;">
          <div class="state-emoji">😅</div>
          <p class="state-title">条件に合うレシピがありませんでした</p>
          <p class="state-message">条件をゆるめてもう一度お試しください。</p>
        </div>
      `;
      return;
    }

    const picked = urgentOnly && state.fridgeItems.length > 0
      ? pool.slice(0, Math.min(count, pool.length))
      : [...pool].sort(() => Math.random() - 0.5).slice(0, Math.min(count, pool.length));
    const fragment = document.createDocumentFragment();
    for (const recipe of picked) {
      fragment.appendChild(createRecipeCard(recipe));
    }
    els.gachaResults.appendChild(fragment);
  }

  // 平日5日分（主菜＋副菜）一括献立ガチャ
  function getWeekSlotPool(roleCategory) {
    const maxTime = Number(els.gachaTime.value) || 0;
    const tag = els.gachaTag.value;
    const urgentOnly = Boolean(els.gachaUrgentFridge?.checked);

    let pool = state.allRecipes.filter((r) => {
      if (roleCategory === "主菜") {
        if (r.category !== "主菜" && r.category !== "ご飯・麺") return false;
      } else {
        if (r.category !== "副菜" && r.category !== "汁物" && r.category !== "時短") return false;
      }
      if (maxTime > 0 && (r.time <= 0 || r.time > maxTime)) return false;
      if (tag && !r.tags.includes(tag)) return false;
      return true;
    });

    if (pool.length === 0) {
      pool = state.allRecipes;
    }

    if (urgentOnly && state.fridgeItems.length > 0) {
      const urgentList = state.fridgeItems.filter((item) => {
        const d = getExpiryDiffDays(item.expiry);
        return d !== null && d <= 2;
      });
      const target = urgentList.length > 0 ? urgentList : state.fridgeItems;
      return [...pool].sort((a, b) => {
        const score = (rec) =>
          target.filter((f) => recipeMatchesFridgeItem(rec, f)).length;
        return score(b) - score(a) || Math.random() - 0.5;
      });
    }
    return [...pool].sort(() => Math.random() - 0.5);
  }

  function runWeekGacha() {
    const isSeven = els.weekDaysMode?.value === "7";
    const days = isSeven
      ? ["月曜日", "火曜日", "水曜日", "木曜日", "金曜日", "土曜日", "日曜日"]
      : ["月曜日", "火曜日", "水曜日", "木曜日", "金曜日"];
    const mainPool = getWeekSlotPool("主菜");
    const sidePool = getWeekSlotPool("副菜");
    if (mainPool.length === 0 || sidePool.length === 0) {
      showToast("献立を作成できるレシピがありません");
      return;
    }

    const usedIds = new Set();
    const pickUnique = (pool) => {
      const found = pool.find((r) => !usedIds.has(r.id)) || pool[Math.floor(Math.random() * pool.length)];
      if (found) usedIds.add(found.id);
      return found;
    };

    state.weekPlan = days.map((day) => ({
      day,
      skipped: false,
      mainId: pickUnique(mainPool)?.id || "",
      sideId: pickUnique(sidePool)?.id || "",
      mainCooked: false,
      sideCooked: false,
      mainConsumedCount: 0,
      sideConsumedCount: 0,
    }));
    saveWeekPlan();
    renderWeekPlan();
  }

  function rerollWeekSlot(dayIndex, role) {
    const entry = state.weekPlan[dayIndex];
    if (!entry) return;
    const idKey = `${role}Id`;
    const pool = getWeekSlotPool(role === "main" ? "主菜" : "副菜");
    const currentId = entry[idKey];
    const usedIds = new Set(
      state.weekPlan.flatMap((d) => [d.mainId, d.sideId]).filter(Boolean)
    );
    const candidates = pool.filter((r) => r.id !== currentId && !usedIds.has(r.id));
    const fallback = pool.filter((r) => r.id !== currentId);
    const pickFrom = candidates.length > 0 ? candidates : fallback.length > 0 ? fallback : pool;
    const next = pickFrom[Math.floor(Math.random() * pickFrom.length)];
    if (next) {
      entry[idKey] = next.id;
      entry[`${role}Cooked`] = false;
      entry[`${role}ConsumedCount`] = 0;
      saveWeekPlan();
      renderWeekPlan();
      showToast(`${entry.day}の${role === "main" ? "主菜" : "副菜"}を入れ替えました 🔄`);
    }
  }

  function getWeekKeyJst() {
    const jst = new Date(Date.now() + 9 * 60 * 60 * 1000);
    const day = jst.getUTCDay();
    const diffToMon = (day + 6) % 7;
    const monday = new Date(jst.getTime() - diffToMon * 86400000);
    return monday.toISOString().slice(0, 10);
  }

  function saveCookStats() {
    safeStorage.set(STORAGE_KEYS.COOK_STATS, state.cookStats);
  }

  function saveRecipeCookCounts() {
    safeStorage.set(STORAGE_KEYS.RECIPE_COOK_COUNTS, state.recipeCookCounts);
  }

  function updateCookStats(recipeDelta, consumedDelta, recipeId = null) {
    const currentWeek = getWeekKeyJst();
    if (state.cookStats.weekKey !== currentWeek) {
      state.cookStats.weekKey = currentWeek;
      state.cookStats.weekCooked = 0;
    }
    state.cookStats.totalCooked = Math.max(0, (Number(state.cookStats.totalCooked) || 0) + recipeDelta);
    state.cookStats.weekCooked = Math.max(0, (Number(state.cookStats.weekCooked) || 0) + recipeDelta);
    state.cookStats.totalConsumed = Math.max(0, (Number(state.cookStats.totalConsumed) || 0) + consumedDelta);
    saveCookStats();

    if (recipeId) {
      const nextCount = Math.max(0, (Number(state.recipeCookCounts[recipeId]) || 0) + recipeDelta);
      if (nextCount > 0) {
        state.recipeCookCounts[recipeId] = nextCount;
      } else {
        delete state.recipeCookCounts[recipeId];
      }
      saveRecipeCookCounts();
    }

    renderCookStats();
  }

  function renderCookStats() {
    if (!els.fridgeCookStats) return;
    const currentWeek = getWeekKeyJst();
    const weekCooked =
      state.cookStats.weekKey === currentWeek ? Number(state.cookStats.weekCooked) || 0 : 0;
    const totalCooked = Number(state.cookStats.totalCooked) || 0;
    const totalConsumed = Number(state.cookStats.totalConsumed) || 0;
    if (totalCooked <= 0 && totalConsumed <= 0) {
      els.fridgeCookStats.hidden = true;
      return;
    }
    els.fridgeCookStats.hidden = false;
    els.fridgeCookStats.textContent = `🏆 累計 ${totalCooked}品調理・食材 ${totalConsumed}品使い切り（今週 ${weekCooked}品）`;
  }

  function cookWeekSlot(dayIndex, role) {
    const entry = state.weekPlan[dayIndex];
    if (!entry) return;
    const rec = resolveWeekRecipe(entry[`${role}Id`]);
    if (!rec) return;

    const cookedKey = `${role}Cooked`;
    const consumedKey = `${role}ConsumedCount`;
    const prevCooked = Boolean(entry[cookedKey]);
    if (prevCooked) {
      const prevConsumed = Number(entry[consumedKey]) || 0;
      entry[cookedKey] = false;
      entry[consumedKey] = 0;
      saveWeekPlan();
      updateCookStats(-1, -prevConsumed, rec.id);
      renderWeekPlan();
      showToast(`${entry.day}の「${rec.title}」を未作成に戻しました`);
      return;
    }

    const matchedItems = state.fridgeItems.filter(
      (f) =>
        categorizeIngredient(f.name) !== "調味料" &&
        recipeMatchesFridgeItem(rec, f)
    );
    const removedIds = new Set(matchedItems.map((i) => i.id));
    if (removedIds.size > 0) {
      state.fridgeItems = state.fridgeItems.filter((i) => !removedIds.has(i.id));
      saveFridgeItems();
    }
    entry[cookedKey] = true;
    entry[consumedKey] = removedIds.size;
    saveWeekPlan();
    updateCookStats(1, removedIds.size, rec.id);
    renderWeekPlan();

    const msg =
      removedIds.size > 0
        ? `「${rec.title}」完了！冷蔵庫から${removedIds.size}品を消費 🍳`
        : `「${rec.title}」を作成済みにしました 🍳`;

    showToast(msg, {
      label: "元に戻す",
      onUndo: () => {
        if (matchedItems.length > 0) {
          const existingIds = new Set(state.fridgeItems.map((i) => i.id));
          const toRestore = matchedItems.filter((i) => !existingIds.has(i.id));
          state.fridgeItems = [...state.fridgeItems, ...toRestore];
          saveFridgeItems();
        }
        entry[cookedKey] = prevCooked;
        entry[consumedKey] = 0;
        saveWeekPlan();
        updateCookStats(-1, -removedIds.size, rec.id);
        renderWeekPlan();
        if (state.activeView === "fridge") renderFridgeView();
        showToast("取り消して元に戻しました ↩️");
      },
    });
  }

  function rerollRemainingSlotsUrgent() {
    if (!state.weekPlan.length) return;
    if (els.gachaUrgentFridge) els.gachaUrgentFridge.checked = true;
    let changed = 0;
    const usedIds = new Set(
      state.weekPlan
        .flatMap((d) => [
          d.mainCooked ? d.mainId : null,
          d.sideCooked ? d.sideId : null,
        ])
        .filter(Boolean)
    );
    for (const d of state.weekPlan) {
      if (d.skipped) continue;
      for (const [role, cat] of [
        ["main", "主菜"],
        ["side", "副菜"],
      ]) {
        if (d[`${role}Cooked`]) continue;
        const pool = getWeekSlotPool(cat);
        const candidates = pool.filter((r) => !usedIds.has(r.id));
        const pickFrom = candidates.length > 0 ? candidates : pool;
        if (pickFrom.length > 0) {
          const picked = pickFrom[0];
          d[`${role}Id`] = picked.id;
          usedIds.add(picked.id);
          changed++;
        }
      }
    }
    if (changed > 0) {
      saveWeekPlan();
      renderWeekPlan();
      showToast(`未作成の${changed}品を冷蔵庫の期限優先に入れ替えました 🧊`);
    }
  }

  function renderWeekPlan() {
    els.gachaResults.innerHTML = "";
    if (!state.weekPlan.length) return;

    const wrap = document.createElement("div");
    wrap.className = "week-plan-wrap";

    const header = document.createElement("div");
    header.className = "week-plan-header";
    header.innerHTML = `<h3 class="week-plan-title">📅 今週の献立（${state.weekPlan.length}日分・保存済み）</h3>`;

    const actions = document.createElement("div");
    actions.className = "week-plan-actions";

    const excludeLabel = document.createElement("label");
    excludeLabel.className = "week-exclude-fridge";
    excludeLabel.innerHTML = `<input type="checkbox" id="week-exclude-fridge-check" checked /> <span>冷蔵庫にある食材を除く</span>`;

    const addAllBtn = document.createElement("button");
    addAllBtn.type = "button";
    addAllBtn.id = "week-add-shopping-btn";
    addAllBtn.className = "btn btn-primary btn-sm";
    addAllBtn.textContent = "🛒 献立の材料を買い物リストへ";
    addAllBtn.addEventListener("click", () => {
      const excludeFridge = Boolean(document.getElementById("week-exclude-fridge-check")?.checked);
      let addedCount = 0;
      let skippedCount = 0;
      let activeDays = 0;
      for (const d of state.weekPlan) {
        if (d.skipped) continue;
        activeDays++;
        for (const rec of [resolveWeekRecipe(d.mainId), resolveWeekRecipe(d.sideId)]) {
          if (!rec) continue;
          for (const ing of rec.ingredients) {
            if (
              excludeFridge &&
              state.fridgeItems.length > 0 &&
              (ing._aisle ?? categorizeIngredient(ing.name)) !== "調味料" &&
              isIngredientInFridge(ing._norm ?? normalizeText(ing.name))
            ) {
              skippedCount++;
              continue;
            }
            addToShoppingList(ing.name, ing.amount, rec.title);
            addedCount++;
          }
        }
      }
      const skipNote = skippedCount > 0 ? `（冷蔵庫の${skippedCount}品は除外）` : "";
      showToast(`${activeDays}日分（延べ${addedCount}品）を追加しました${skipNote} 🛒`);
    });

    const copyWeekBtn = document.createElement("button");
    copyWeekBtn.type = "button";
    copyWeekBtn.id = "week-copy-btn";
    copyWeekBtn.className = "btn btn-secondary btn-sm";
    copyWeekBtn.textContent = "📋 献立をコピー";
    copyWeekBtn.addEventListener("click", async () => {
      const lines = ["📅 今週の献立（てりずキッチン）", ""];
      for (const d of state.weekPlan) {
        if (d.skipped) {
          lines.push(`・${d.day}：お休み（外食など）`);
          continue;
        }
        const mRec = resolveWeekRecipe(d.mainId);
        const sRec = resolveWeekRecipe(d.sideId);
        const m = mRec ? `${d.mainCooked ? "✓" : ""}主菜「${mRec.title}」` : "";
        const s = sRec ? `${d.sideCooked ? "✓" : ""}副菜「${sRec.title}」` : "";
        lines.push(`・${d.day}：${[m, s].filter(Boolean).join(" ／ ")}`);
      }
      const text = lines.join("\n");
      try {
        await navigator.clipboard.writeText(text);
        showToast("今週の献立をコピーしました 📋");
      } catch {
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        showToast("今週の献立をコピーしました 📋");
      }
    });

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.id = "week-clear-btn";
    clearBtn.className = "btn btn-outline btn-sm";
    clearBtn.textContent = "クリア";
    clearBtn.addEventListener("click", () => {
      state.weekPlan = [];
      saveWeekPlan();
      renderWeekPlan();
      showToast("保存していた献立をクリアしました");
    });

    actions.appendChild(excludeLabel);
    actions.appendChild(addAllBtn);
    actions.appendChild(copyWeekBtn);
    actions.appendChild(clearBtn);
    header.appendChild(actions);
    wrap.appendChild(header);

    const remainingSlots = state.weekPlan.reduce(
      (acc, d) =>
        d.skipped
          ? acc
          : acc +
            (resolveWeekRecipe(d.mainId) && !d.mainCooked ? 1 : 0) +
            (resolveWeekRecipe(d.sideId) && !d.sideCooked ? 1 : 0),
      0
    );
    if (remainingSlots > 0 && state.fridgeItems.length > 0) {
      const remBar = document.createElement("div");
      remBar.className = "week-remaining-bar";
      remBar.innerHTML = `<span class="week-remaining-text">💡 未作成 ${remainingSlots}品・冷蔵庫 ${state.fridgeItems.length}品</span>`;
      const remBtns = document.createElement("div");
      remBtns.className = "week-remaining-btns";

      const urgentRerollBtn = document.createElement("button");
      urgentRerollBtn.type = "button";
      urgentRerollBtn.id = "week-urgent-reroll-btn";
      urgentRerollBtn.className = "btn btn-outline btn-sm";
      urgentRerollBtn.textContent = "🧊 未作成を期限優先に入れ替え";
      urgentRerollBtn.addEventListener("click", rerollRemainingSlotsUrgent);

      const searchFridgeBtn = document.createElement("button");
      searchFridgeBtn.type = "button";
      searchFridgeBtn.id = "week-remaining-search-btn";
      searchFridgeBtn.className = "btn btn-outline btn-sm";
      searchFridgeBtn.textContent = "🔍 残り食材で探す";
      searchFridgeBtn.addEventListener("click", () => {
        state.fridgeFilterMode = true;
        state.exactFridgeMode = false;
        state.oneMoreFridgeMode = false;
        state.visibleCount = PAGE_SIZE;
        switchView("recipes");
        showToast("冷蔵庫の残り食材を使うレシピを表示中 🔍");
      });

      remBtns.appendChild(urgentRerollBtn);
      remBtns.appendChild(searchFridgeBtn);
      remBar.appendChild(remBtns);
      wrap.appendChild(remBar);
    }

    state.weekPlan.forEach((d, idx) => {
      const card = document.createElement("div");
      card.className = `week-day-card${d.skipped ? " is-skipped" : ""}`;

      const dayHead = document.createElement("div");
      dayHead.className = "week-day-head";
      dayHead.innerHTML = `<p class="week-day-label">${escapeHtml(d.day)}</p>`;

      const skipBtn = document.createElement("button");
      skipBtn.type = "button";
      skipBtn.className = "week-skip-btn";
      skipBtn.textContent = d.skipped ? "↩️ 献立を戻す" : "🍽️ 外食・休み";
      skipBtn.addEventListener("click", () => {
        d.skipped = !d.skipped;
        saveWeekPlan();
        renderWeekPlan();
        showToast(d.skipped ? `${d.day}をスキップ（お休み）にしました` : `${d.day}の献立を戻しました`);
      });
      dayHead.appendChild(skipBtn);
      card.appendChild(dayHead);

      if (d.skipped) {
        const msg = document.createElement("p");
        msg.className = "week-skipped-msg";
        msg.textContent = "お休み（材料は買い物リストに入りません）";
        card.appendChild(msg);
        wrap.appendChild(card);
        return;
      }

      const slots = document.createElement("div");
      slots.className = "week-day-slots";

      for (const [role, roleLabel] of [
        ["main", "主菜"],
        ["side", "副菜"],
      ]) {
        const rec = resolveWeekRecipe(d[`${role}Id`]);
        if (!rec) continue;
        const isCooked = Boolean(d[`${role}Cooked`]);
        const slotEl = document.createElement("div");
        slotEl.className = `week-slot-item${isCooked ? " is-cooked" : ""}`;

        const img = document.createElement("img");
        img.className = "week-slot-thumb";
        img.src = rec.image_url;
        img.alt = rec.title;
        img.loading = "lazy";

        const info = document.createElement("div");
        info.className = "week-slot-info";
        info.innerHTML = `
          <span class="week-slot-role">${roleLabel}${rec.time ? ` · ⏱${escapeHtml(rec.time)}分` : ""}</span>
          <p class="week-slot-name">${escapeHtml(rec.title)}</p>
        `;
        info.addEventListener("click", () => openRecipeModal(rec.id));

        const slotActions = document.createElement("div");
        slotActions.className = "week-slot-actions";

        const cookBtn = document.createElement("button");
        cookBtn.type = "button";
        cookBtn.className = "week-cook-btn";
        cookBtn.textContent = isCooked ? "✓ 作成済" : "🍳 作った";
        cookBtn.setAttribute("aria-label", `${d.day}の${roleLabel}を作ったとして記録`);
        cookBtn.addEventListener("click", () => cookWeekSlot(idx, role));

        const rerollBtn = document.createElement("button");
        rerollBtn.type = "button";
        rerollBtn.className = "week-reroll-btn";
        rerollBtn.textContent = "🔄 変更";
        rerollBtn.setAttribute("aria-label", `${d.day}の${roleLabel}を入れ替え`);
        rerollBtn.addEventListener("click", () => rerollWeekSlot(idx, role));

        slotActions.appendChild(cookBtn);
        slotActions.appendChild(rerollBtn);

        slotEl.appendChild(img);
        slotEl.appendChild(info);
        slotEl.appendChild(slotActions);
        slots.appendChild(slotEl);
      }

      card.appendChild(slots);
      wrap.appendChild(card);
    });

    els.gachaResults.appendChild(wrap);
  }

  // 冷蔵庫の食材ごとの賞味期限目安（日数）
  const SHELF_LIFE_RULES = [
    { days: 2, keywords: ["ひき肉", "挽肉", "刺身", "さしみ", "魚", "鮭", "さば", "ぶり", "たら", "あさり", "しらす", "もやし"] },
    { days: 3, keywords: ["豚", "鶏", "牛", "肉", "豆腐", "とうふ", "油揚げ", "厚揚げ"] },
    { days: 4, keywords: ["レタス", "ほうれん草", "小松菜", "にら", "ニラ", "大葉", "アボカド", "きゅうり", "トマト", "きのこ", "しめじ", "えのき", "しいたけ"] },
    { days: 7, keywords: ["ハム", "ベーコン", "ソーセージ", "ウインナー", "ちくわ", "かまぼこ", "牛乳", "ヨーグルト", "白菜", "キャベツ", "大根", "ブロッコリー", "なす", "ピーマン"] },
    { days: 14, keywords: ["卵", "玉子", "玉ねぎ", "じゃがいも", "にんじん", "人参", "さつまいも", "かぼちゃ", "ごぼう", "れんこん", "納豆"] },
    { days: 21, keywords: ["チーズ", "バター"] },
    { days: 180, keywords: ["しょうゆ", "醤油", "みそ", "味噌", "さとう", "砂糖", "塩", "こしょう", "酢", "みりん", "酒", "油", "ソース", "ケチャップ", "マヨネーズ", "片栗粉", "小麦粉"] },
  ];

  function estimateShelfLifeDays(name) {
    const base = normalizeBase(name);
    const norm = normalizeText(name);
    for (const rule of SHELF_LIFE_RULES) {
      if (
        rule.keywords.some((kw) => {
          const kwBase = normalizeBase(kw);
          const kwNorm = normalizeText(kw);
          return base.includes(kwBase) || norm.includes(kwNorm);
        })
      ) {
        return rule.days;
      }
    }
    return 5;
  }

  function addDaysToDate(dateStr, days) {
    const base = dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : getTodayJst();
    const d = new Date(`${base}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return "";
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  // 冷蔵庫管理
  function addToFridge(name, amount = "", expiry = "", purchasedDate = "") {
    const cleanName = String(name ?? "").trim();
    if (!cleanName) return;
    const normKey = normalizeText(cleanName);
    const cleanAmount = String(amount ?? "").trim();
    const purchaseBase = purchasedDate || getTodayJst();
    const cleanExpiry =
      String(expiry ?? "").trim() || addDaysToDate(purchaseBase, estimateShelfLifeDays(cleanName));
    const aisle = categorizeIngredient(cleanName);

    const existing = state.fridgeItems.find((i) => i.normKey === normKey);
    if (existing) {
      existing.amount = mergeAmounts(existing.amount, cleanAmount);
      if (cleanExpiry) existing.expiry = cleanExpiry;
    } else {
      state.fridgeItems.push({
        id: `fridge_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        normKey,
        name: cleanName,
        amount: cleanAmount,
        expiry: cleanExpiry,
        aisle,
      });
    }
    saveFridgeItems();
  }

  function searchRecipesByIngredient(ingredientName) {
    const clean = String(ingredientName ?? "").trim();
    if (!clean) return;
    clearTimeout(searchDebounceTimer);
    state.fridgeFilterMode = false;
    state.exactFridgeMode = false;
    state.oneMoreFridgeMode = false;
    state.memoOnlyMode = false;
    state.repeatOnlyMode = false;
    state.maxTime = 0;
    state.category = "すべて";
    state.selectedTags.clear();
    state.searchQuery = clean;
    els.searchInput.value = clean;
    els.categoryChips.forEach((c) => {
      const active = c.dataset.category === "すべて";
      c.classList.toggle("is-active", active);
      c.setAttribute("aria-selected", String(active));
    });
    els.utensilChips.forEach((c) => c.classList.remove("is-active"));
    els.timeChips.forEach((c) => c.classList.remove("is-active"));
    els.memoOnlyChip?.classList.remove("is-active");
    els.repeatOnlyChip?.classList.remove("is-active");
    switchView("recipes");
    showToast(`「${clean}」を使うレシピを表示中 🔍`);
  }

  function getExpiryDiffDays(expiry) {
    if (!expiry) return null;
    const today = getTodayJst();
    return Math.round((new Date(expiry) - new Date(today)) / 86400000);
  }

  function getExpiryBadgeHtml(expiry) {
    const diffDays = getExpiryDiffDays(expiry);
    if (diffDays === null) return "";
    if (diffDays < 0) return `<span class="expiry-badge is-expired">期限切れ</span>`;
    if (diffDays <= 2) return `<span class="expiry-badge is-soon">あと${diffDays}日</span>`;
    return `<span class="expiry-badge">${escapeHtml(expiry.slice(5).replace("-", "/"))}まで</span>`;
  }

  function renderBackupSummary() {
    if (!els.backupStatsSummary) return;
    const noteCount = Object.keys(state.recipeNotes).length;
    els.backupStatsSummary.textContent =
      `現在の保存データ：お気に入り ${state.favorites.size}件 / リピ確定 ${state.repeatRecipes.size}件 / 自分メモ ${noteCount}件 / 冷蔵庫 ${state.fridgeItems.length}品 / 買い物 ${state.shoppingList.length}件 / 献立 ${state.weekPlan.length}日分`;
  }

  function renderFridgeView() {
    renderCookStats();
    renderBackupSummary();
    if (state.fridgeItems.length === 0) {
      els.fridgeContainer.innerHTML = `
        <div class="state-container">
          <div class="state-emoji">🧊</div>
          <p class="state-title">冷蔵庫は空です</p>
          <p class="state-message">上のフォームから食材を追加するか、買い物リストの「購入済みを冷蔵庫へ」で登録できます。</p>
        </div>
      `;
      return;
    }

    els.fridgeContainer.innerHTML = "";

    // 期限が近い食材（2日以内・期限切れ）の逆引きショートカット
    const urgentItems = state.fridgeItems
      .map((item) => ({ item, diff: getExpiryDiffDays(item.expiry) }))
      .filter((x) => x.diff !== null && x.diff <= 2)
      .sort((a, b) => a.diff - b.diff);

    if (urgentItems.length > 0) {
      const urgentBox = document.createElement("div");
      urgentBox.className = "fridge-urgent-box";
      urgentBox.innerHTML = `<p class="fridge-urgent-title">⏰ 期限が近い食材（タップでレシピ検索）</p>`;
      const chipsWrap = document.createElement("div");
      chipsWrap.className = "fridge-urgent-chips";
      for (const { item, diff } of urgentItems) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "fridge-urgent-chip";
        const label = diff < 0 ? "期限切れ" : diff === 0 ? "今日まで" : `あと${diff}日`;
        chip.textContent = `🔍 ${item.name}（${label}）`;
        chip.addEventListener("click", () => searchRecipesByIngredient(item.name));
        chipsWrap.appendChild(chip);
      }
      urgentBox.appendChild(chipsWrap);
      els.fridgeContainer.appendChild(urgentBox);
    }

    if (els.fridgeUrgentOnlyBtn) {
      els.fridgeUrgentOnlyBtn.classList.toggle("is-active", state.fridgeUrgentOnly);
    }

    const displayItems = state.fridgeUrgentOnly
      ? state.fridgeItems.filter((item) => {
          const diff = getExpiryDiffDays(item.expiry);
          return diff !== null && diff <= 2;
        })
      : state.fridgeItems;

    if (state.fridgeUrgentOnly && displayItems.length === 0) {
      const emptyMsg = document.createElement("div");
      emptyMsg.className = "state-container";
      emptyMsg.innerHTML = `
        <div class="state-emoji">🎉</div>
        <p class="state-title">期限間近の食材はありません</p>
        <p class="state-message">今日・明日まで／期限切れの食材はありません。</p>
      `;
      els.fridgeContainer.appendChild(emptyMsg);
      return;
    }

    const aisleOrder = ["肉・魚", "野菜", "調味料", "その他"];
    const groups = new Map(aisleOrder.map((a) => [a, []]));
    for (const item of displayItems) {
      const aisle = aisleOrder.includes(item.aisle) ? item.aisle : "その他";
      groups.get(aisle).push(item);
    }

    for (const [aisle, items] of groups.entries()) {
      if (items.length === 0) continue;
      const groupEl = document.createElement("div");
      groupEl.className = "shopping-group";

      const titleEl = document.createElement("h3");
      titleEl.className = "shopping-group-title";
      titleEl.textContent = `${aisle}（${items.length}）`;
      groupEl.appendChild(titleEl);

      for (const item of items) {
        const row = document.createElement("div");
        row.className = "shopping-item";

        const main = document.createElement("div");
        main.className = "shopping-item-main";
        main.innerHTML = `
          <div class="shopping-item-top">
            <span class="shopping-item-name">${escapeHtml(item.name)}</span>
            <div style="display:flex;align-items:center;gap:6px;">
              ${item.amount ? `<span class="shopping-item-amount">${escapeHtml(item.amount)}</span>` : ""}
              ${getExpiryBadgeHtml(item.expiry)}
            </div>
          </div>
        `;

        const searchBtn = document.createElement("button");
        searchBtn.type = "button";
        searchBtn.className = "fridge-search-btn";
        searchBtn.setAttribute("aria-label", `${item.name} を使うレシピを検索`);
        searchBtn.textContent = "🔍 レシピ";
        searchBtn.addEventListener("click", () => searchRecipesByIngredient(item.name));

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "shopping-del-btn";
        delBtn.setAttribute("aria-label", `${item.name} を削除`);
        delBtn.textContent = "✕";
        delBtn.addEventListener("click", () => {
          state.fridgeItems = state.fridgeItems.filter((x) => x.id !== item.id);
          saveFridgeItems();
          renderFridgeView();
        });

        row.appendChild(main);
        row.appendChild(searchBtn);
        row.appendChild(delBtn);
        groupEl.appendChild(row);
      }
      els.fridgeContainer.appendChild(groupEl);
    }
  }

  // バックアップ・復元
  function buildBackupJson() {
    return JSON.stringify(
      {
        app: "teris-kitchen",
        version: 1,
        exportedAt: new Date().toISOString(),
        favorites: Array.from(state.favorites),
        shoppingList: state.shoppingList,
        fridgeItems: state.fridgeItems,
        weekPlan: state.weekPlan,
        cookStats: state.cookStats,
        recipeCookCounts: state.recipeCookCounts,
        recipeNotes: state.recipeNotes,
        repeatRecipes: Array.from(state.repeatRecipes),
      },
      null,
      2
    );
  }

  function restoreFromBackupJson(rawText) {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      showToast("JSONの形式が正しくありません");
      return;
    }
    if (!parsed || typeof parsed !== "object") {
      showToast("復元データの形式が正しくありません");
      return;
    }

    if (Array.isArray(parsed.favorites)) {
      state.favorites = new Set(parsed.favorites.map((id) => String(id)));
      saveFavorites();
    }
    if (Array.isArray(parsed.shoppingList)) {
      state.shoppingList = parsed.shoppingList
        .filter((i) => i && typeof i.name === "string" && i.name.trim())
        .map((i) => {
          const cleanName = i.name.trim();
          return {
            id: String(i.id || `shop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
            normKey: String(i.normKey || normalizeText(cleanName)),
            name: cleanName,
            amount: String(i.amount ?? "").trim(),
            aisle: String(i.aisle || categorizeIngredient(cleanName)),
            checked: Boolean(i.checked),
            recipes: Array.isArray(i.recipes) ? i.recipes.map((r) => String(r)) : [],
          };
        });
      saveShoppingList();
    }
    if (Array.isArray(parsed.fridgeItems)) {
      state.fridgeItems = parsed.fridgeItems
        .filter((i) => i && typeof i.name === "string" && i.name.trim())
        .map((i) => {
          const cleanName = i.name.trim();
          return {
            id: String(i.id || `fridge_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
            normKey: String(i.normKey || normalizeText(cleanName)),
            name: cleanName,
            amount: String(i.amount ?? "").trim(),
            expiry: String(i.expiry ?? "").trim(),
            aisle: String(i.aisle || categorizeIngredient(cleanName)),
          };
        });
      saveFridgeItems();
    }
    if (Array.isArray(parsed.weekPlan)) {
      state.weekPlan = parsed.weekPlan.map(normalizeWeekPlanEntry).filter(Boolean);
      saveWeekPlan();
    }
    if (parsed.cookStats && typeof parsed.cookStats === "object" && !Array.isArray(parsed.cookStats)) {
      state.cookStats = {
        totalCooked: Math.max(0, Number(parsed.cookStats.totalCooked) || 0),
        totalConsumed: Math.max(0, Number(parsed.cookStats.totalConsumed) || 0),
        weekKey: String(parsed.cookStats.weekKey || getWeekKeyJst()),
        weekCooked: Math.max(0, Number(parsed.cookStats.weekCooked) || 0),
      };
      saveCookStats();
    }
    if (parsed.recipeNotes && typeof parsed.recipeNotes === "object" && !Array.isArray(parsed.recipeNotes)) {
      const cleanNotes = {};
      for (const [k, v] of Object.entries(parsed.recipeNotes)) {
        if (typeof v === "string" && v.trim()) {
          cleanNotes[String(k)] = v.trim().slice(0, 300);
        }
      }
      state.recipeNotes = cleanNotes;
      safeStorage.set(STORAGE_KEYS.RECIPE_NOTES, state.recipeNotes);
    }
    if (Array.isArray(parsed.repeatRecipes)) {
      state.repeatRecipes = new Set(parsed.repeatRecipes.map((id) => String(id)));
      safeStorage.set(STORAGE_KEYS.REPEAT_RECIPES, Array.from(state.repeatRecipes));
    }
    if (parsed.recipeCookCounts && typeof parsed.recipeCookCounts === "object" && !Array.isArray(parsed.recipeCookCounts)) {
      const cleanCounts = {};
      for (const [k, v] of Object.entries(parsed.recipeCookCounts)) {
        const n = Math.floor(Number(v) || 0);
        if (n > 0) cleanCounts[String(k)] = n;
      }
      state.recipeCookCounts = cleanCounts;
      saveRecipeCookCounts();
    }

    updateBadges();
    renderBackupSummary();
    renderFridgeView();
    if (state.activeView === "shopping") renderShoppingList();
    if (state.activeView === "gacha") renderWeekPlan();
    if (state.activeView === "recipes" || state.activeView === "favorites") renderRecipesView();
    showToast("データを復元しました ✨");
  }

  // ビュー切替
  function switchView(viewName) {
    state.activeView = viewName;

    [...els.desktopNavBtns, ...els.bottomNavBtns].forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.view === viewName);
    });

    const isRecipeList = viewName === "recipes" || viewName === "favorites";
    els.viewRecipes.hidden = !isRecipeList;
    els.viewShopping.hidden = viewName !== "shopping";
    els.viewFridge.hidden = viewName !== "fridge";
    els.viewGacha.hidden = viewName !== "gacha";

    if (isRecipeList) {
      state.visibleCount = PAGE_SIZE;
      renderRecipesView();
    } else if (viewName === "shopping") {
      renderShoppingList();
    } else if (viewName === "fridge") {
      renderFridgeView();
    } else if (viewName === "gacha") {
      if (state.weekPlan.length > 0 && els.gachaResults.children.length === 0) {
        renderWeekPlan();
      }
    }
  }

  function clearFilters() {
    clearTimeout(searchDebounceTimer);
    state.searchQuery = "";
    state.category = "すべて";
    state.selectedTags.clear();
    state.maxTime = 0;
    state.fridgeFilterMode = false;
    state.exactFridgeMode = false;
    state.oneMoreFridgeMode = false;
    state.memoOnlyMode = false;
    state.repeatOnlyMode = false;
    state.visibleCount = PAGE_SIZE;

    els.searchInput.value = "";
    els.categoryChips.forEach((c) => {
      const active = c.dataset.category === "すべて";
      c.classList.toggle("is-active", active);
      c.setAttribute("aria-selected", String(active));
    });
    els.utensilChips.forEach((c) => c.classList.remove("is-active"));
    els.timeChips.forEach((c) => c.classList.remove("is-active"));
    els.exactFridgeChip?.classList.remove("is-active");
    els.oneMoreFridgeChip?.classList.remove("is-active");
    els.memoOnlyChip?.classList.remove("is-active");
    els.repeatOnlyChip?.classList.remove("is-active");
    renderRecipesView();
  }

  // イベント登録
  function bindEvents() {
    [...els.desktopNavBtns, ...els.bottomNavBtns].forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    els.searchInput.addEventListener("input", (e) => {
      const val = e.target.value;
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        state.searchQuery = val;
        state.visibleCount = PAGE_SIZE;
        renderRecipesView();
      }, 150);
    });

    els.clearFiltersBtn.addEventListener("click", clearFilters);

    els.categoryChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        state.category = chip.dataset.category;
        state.visibleCount = PAGE_SIZE;
        els.categoryChips.forEach((c) => {
          const active = c === chip;
          c.classList.toggle("is-active", active);
          c.setAttribute("aria-selected", String(active));
        });
        renderRecipesView();
      });
    });

    els.utensilChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        const tag = chip.dataset.tag;
        if (state.selectedTags.has(tag)) {
          state.selectedTags.delete(tag);
          chip.classList.remove("is-active");
        } else {
          state.selectedTags.add(tag);
          chip.classList.add("is-active");
        }
        state.visibleCount = PAGE_SIZE;
        renderRecipesView();
      });
    });

    els.exactFridgeChip?.addEventListener("click", () => {
      if (!state.exactFridgeMode && state.fridgeItems.length === 0) {
        showToast("まず「冷蔵庫」タブに食材を登録してください 🧊");
        return;
      }
      state.exactFridgeMode = !state.exactFridgeMode;
      if (state.exactFridgeMode) {
        state.oneMoreFridgeMode = false;
        state.fridgeFilterMode = false;
      }
      state.visibleCount = PAGE_SIZE;
      renderRecipesView();
    });

    els.oneMoreFridgeChip?.addEventListener("click", () => {
      if (!state.oneMoreFridgeMode && state.fridgeItems.length === 0) {
        showToast("まず「冷蔵庫」タブに食材を登録してください 🧊");
        return;
      }
      state.oneMoreFridgeMode = !state.oneMoreFridgeMode;
      if (state.oneMoreFridgeMode) {
        state.exactFridgeMode = false;
        state.fridgeFilterMode = false;
      }
      state.visibleCount = PAGE_SIZE;
      renderRecipesView();
    });

    els.memoOnlyChip?.addEventListener("click", () => {
      state.memoOnlyMode = !state.memoOnlyMode;
      state.visibleCount = PAGE_SIZE;
      renderRecipesView();
    });

    els.repeatOnlyChip?.addEventListener("click", () => {
      state.repeatOnlyMode = !state.repeatOnlyMode;
      state.visibleCount = PAGE_SIZE;
      renderRecipesView();
    });

    els.toggleDetailFiltersBtn?.addEventListener("click", () => {
      if (!els.detailFiltersPanel) return;
      const nextHidden = !els.detailFiltersPanel.hidden;
      els.detailFiltersPanel.hidden = nextHidden;
      els.toggleDetailFiltersBtn.setAttribute("aria-expanded", String(!nextHidden));
      renderRecipesView();
    });

    els.timeChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        const val = Number(chip.dataset.maxTime) || 0;
        state.maxTime = state.maxTime === val ? 0 : val;
        els.timeChips.forEach((c) =>
          c.classList.toggle("is-active", Number(c.dataset.maxTime) === state.maxTime)
        );
        state.visibleCount = PAGE_SIZE;
        renderRecipesView();
      });
    });

    els.sortSelect.addEventListener("change", (e) => {
      state.sortBy = e.target.value;
      if (state.sortBy === "random") {
        state.randomOrderMap = new Map(
          state.allRecipes.map((r) => [r.id, Math.random()])
        );
      }
      renderRecipesView();
    });

    els.favSortBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        state.sortBy = btn.dataset.favSort || "fav_newest";
        if (els.sortSelect) els.sortSelect.value = state.sortBy;
        state.visibleCount = PAGE_SIZE;
        renderRecipesView();
      });
    });

    els.favCategorySelect?.addEventListener("change", (e) => {
      state.category = e.target.value;
      els.categoryChips.forEach((c) => {
        const active = c.dataset.category === state.category;
        c.classList.toggle("is-active", active);
        c.setAttribute("aria-selected", String(active));
      });
      state.visibleCount = PAGE_SIZE;
      renderRecipesView();
    });

    els.loadMoreBtn.addEventListener("click", () => {
      state.visibleCount += PAGE_SIZE;
      renderRecipesView();
    });

    // 買い物リスト
    els.copyShoppingBtn.addEventListener("click", copyShoppingList);
    els.moveToFridgeBtn.addEventListener("click", () => {
      const checked = state.shoppingList.filter((i) => i.checked);
      if (checked.length === 0) {
        showToast("購入済み（✓）の食材がありません");
        return;
      }
      for (const item of checked) {
        addToFridge(item.name, item.amount);
      }
      state.shoppingList = state.shoppingList.filter((i) => !i.checked);
      saveShoppingList();
      renderShoppingList();
      showToast(`${checked.length}品を冷蔵庫へ移動しました 🧊`);
    });
    els.clearCheckedBtn.addEventListener("click", () => {
      state.shoppingList = state.shoppingList.filter((i) => !i.checked);
      saveShoppingList();
      renderShoppingList();
      showToast("購入済みの項目を削除しました");
    });
    els.hideCheckedShoppingCheck?.addEventListener("change", (e) => {
      state.hideCheckedShopping = Boolean(e.target.checked);
      renderShoppingList();
    });
    els.shoppingLargeModeCheck?.addEventListener("change", (e) => {
      state.shoppingLargeMode = Boolean(e.target.checked);
      safeStorage.set(STORAGE_KEYS.SHOPPING_LARGE, state.shoppingLargeMode);
      renderShoppingList();
    });
    els.clearAllShoppingBtn.addEventListener("click", () => {
      if (state.shoppingList.length === 0) return;
      state.shoppingList = [];
      saveShoppingList();
      renderShoppingList();
      showToast("買い物リストをすべて削除しました");
    });

    els.manualShoppingForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = els.manualItemName.value.trim();
      const amount = els.manualItemAmount.value.trim();
      if (!name) return;
      addToShoppingList(name, amount);
      els.manualItemName.value = "";
      els.manualItemAmount.value = "";
      renderShoppingList();
      showToast(`「${name}」を追加しました`);
    });

    // 冷蔵庫管理（購入日＋食材名から賞味期限目安を自動計算）
    let manualExpiryEdited = false;
    function syncEstimatedExpiry() {
      if (manualExpiryEdited) return;
      const name = els.fridgeItemName.value.trim();
      if (!name) return;
      const purchased = els.fridgeItemPurchased.value || getTodayJst();
      els.fridgeItemExpiry.value = addDaysToDate(purchased, estimateShelfLifeDays(name));
    }

    els.fridgeItemPurchased.value = getTodayJst();
    els.fridgeItemName.addEventListener("input", syncEstimatedExpiry);
    els.fridgeItemPurchased.addEventListener("change", syncEstimatedExpiry);
    els.fridgeItemExpiry.addEventListener("input", () => {
      manualExpiryEdited = els.fridgeItemExpiry.value !== "";
    });

    els.manualFridgeForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = els.fridgeItemName.value.trim();
      const amount = els.fridgeItemAmount.value.trim();
      const purchased = els.fridgeItemPurchased.value || getTodayJst();
      const expiry = els.fridgeItemExpiry.value;
      if (!name) return;
      addToFridge(name, amount, expiry, purchased);
      els.fridgeItemName.value = "";
      els.fridgeItemAmount.value = "";
      els.fridgeItemPurchased.value = getTodayJst();
      els.fridgeItemExpiry.value = "";
      manualExpiryEdited = false;
      renderFridgeView();
      showToast(`「${name}」を冷蔵庫に入れました 🧊`);
    });

    els.fridgeQuickChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        const name = chip.dataset.name?.trim();
        const amount = chip.dataset.amount?.trim() || "";
        if (!name) return;
        addToFridge(name, amount, "", getTodayJst());
        renderFridgeView();
        showToast(`「${name}」を冷蔵庫に入れました 🧊`);
      });
    });

    els.fridgeUrgentOnlyBtn?.addEventListener("click", () => {
      state.fridgeUrgentOnly = !state.fridgeUrgentOnly;
      renderFridgeView();
    });

    els.clearAllFridgeBtn.addEventListener("click", () => {
      if (state.fridgeItems.length === 0) return;
      state.fridgeItems = [];
      saveFridgeItems();
      renderFridgeView();
      showToast("冷蔵庫の食材をすべて削除しました");
    });

    els.fridgeExactRecipesBtn?.addEventListener("click", () => {
      if (state.fridgeItems.length === 0) {
        showToast("まず冷蔵庫に食材を追加してください");
        return;
      }
      clearFilters();
      state.exactFridgeMode = true;
      switchView("recipes");
      showToast("冷蔵庫の食材だけで作れるレシピを表示中 ✨");
    });

    els.fridgeSearchRecipesBtn.addEventListener("click", () => {
      if (state.fridgeItems.length === 0) {
        showToast("まず冷蔵庫に食材を追加してください");
        return;
      }
      clearFilters();
      state.fridgeFilterMode = true;
      switchView("recipes");
      showToast("冷蔵庫の食材で作れるレシピを表示中 🍳");
    });

    // バックアップ・復元
    els.backupCopyBtn?.addEventListener("click", async () => {
      const json = buildBackupJson();
      try {
        await navigator.clipboard.writeText(json);
        showToast("バックアップデータをコピーしました 📋");
      } catch {
        showToast("コピーに失敗しました（ファイル保存をお試しください）");
      }
    });

    els.backupDownloadBtn?.addEventListener("click", () => {
      const json = buildBackupJson();
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `teris-kitchen-backup-${getTodayJst()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast("バックアップファイルを保存しました 💾");
    });

    els.backupFileInput?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        restoreFromBackupJson(text);
      } catch {
        showToast("ファイルの読み込みに失敗しました");
      } finally {
        e.target.value = "";
      }
    });

    els.backupPanel?.addEventListener("toggle", () => {
      if (els.backupPanel.open) renderBackupSummary();
    });

    els.backupPasteBtn?.addEventListener("click", () => {
      const text = els.backupPasteInput?.value?.trim() || "";
      if (!text) {
        showToast("JSONテキストを貼り付けてください");
        return;
      }
      restoreFromBackupJson(text);
    });

    els.scrollTopBtn?.addEventListener("click", () => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    window.addEventListener(
      "scroll",
      () => {
        if (!els.scrollTopBtn) return;
        els.scrollTopBtn.hidden = window.scrollY < 400;
      },
      { passive: true }
    );

    // ガチャ
    els.runGachaBtn.addEventListener("click", runGacha);
    els.runWeekGachaBtn?.addEventListener("click", runWeekGacha);

    // モーダル
    els.modalCloseBtn.addEventListener("click", closeRecipeModal);
    els.modal.addEventListener("click", (e) => {
      if (e.target === els.modal) closeRecipeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !els.modal.hidden) {
        closeRecipeModal();
      }
    });

    // スマホ向け：右スワイプでモーダルを閉じる（戻る）
    const modalDialog =
      typeof els.modal.querySelector === "function"
        ? els.modal.querySelector(".modal-dialog")
        : null;
    if (modalDialog) {
      let swipeStartX = 0;
      let swipeStartY = 0;
      let swipeActive = false;
      let swipeDragging = false;

      modalDialog.addEventListener(
        "touchstart",
        (e) => {
          if (els.modal.hidden || e.touches.length !== 1) return;
          if (e.target.closest?.(".modal-video-wrap, input, textarea, select")) return;
          swipeStartX = e.touches[0].clientX;
          swipeStartY = e.touches[0].clientY;
          swipeActive = true;
          swipeDragging = false;
          modalDialog.style.transition = "none";
        },
        { passive: true }
      );

      modalDialog.addEventListener(
        "touchmove",
        (e) => {
          if (!swipeActive || e.touches.length !== 1) return;
          const dx = e.touches[0].clientX - swipeStartX;
          const dy = e.touches[0].clientY - swipeStartY;
          if (!swipeDragging) {
            if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) {
              swipeActive = false;
              return;
            }
            if (dx > 18 && dx > Math.abs(dy) * 1.4) {
              swipeDragging = true;
            } else {
              return;
            }
          }
          if (dx > 0) {
            modalDialog.style.transform = `translateX(${Math.min(dx, 160)}px)`;
          }
        },
        { passive: true }
      );

      const finishSwipe = (e) => {
        if (!swipeActive) return;
        const touch = e.changedTouches?.[0];
        const dx = touch ? touch.clientX - swipeStartX : 0;
        const wasDragging = swipeDragging;
        swipeActive = false;
        swipeDragging = false;
        modalDialog.style.transition = "transform 0.18s ease-out";
        modalDialog.style.transform = "";
        if (wasDragging && dx >= 75) {
          closeRecipeModal();
        }
      };

      modalDialog.addEventListener("touchend", finishSwipe, { passive: true });
      modalDialog.addEventListener("touchcancel", finishSwipe, { passive: true });
    }
    els.modalFavBtn.addEventListener("click", () => {
      if (state.currentModalRecipeId) {
        toggleFavorite(state.currentModalRecipeId);
      }
    });
    els.modalWakeLockBtn.addEventListener("click", async () => {
      if (!isWakeLockSupported) return;
      state.wakeLockEnabled = !state.wakeLockEnabled;
      updateWakeLockUI();
      if (state.wakeLockEnabled) {
        await acquireWakeLock();
        if (state.wakeLockEnabled) showToast("画面スリープ防止をONにしました 💡");
      } else {
        await releaseWakeLock();
        showToast("画面スリープ防止をOFFにしました");
      }
    });
  }

  // 初期化
  updateBadges();
  updateWakeLockUI();
  bindEvents();
  loadRecipes();

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
})();
