/**
 * index.html の style.css?v=... / app.js?v=... を現在時刻のバージョンへ自動更新するスクリプト
 */

import fs from "node:fs";
import path from "node:path";

const indexPath = path.resolve("./index.html");
const now = new Date();
const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
const version = jst.toISOString().replace(/[-:T]/g, "").slice(0, 12); // YYYYMMDDHHmm

const original = fs.readFileSync(indexPath, "utf-8");
const updated = original
  .replace(/\.\/style\.css(?:\?v=[A-Za-z0-9_-]+)?/g, `./style.css?v=${version}`)
  .replace(/\.\/app\.js(?:\?v=[A-Za-z0-9_-]+)?/g, `./app.js?v=${version}`);

if (updated !== original) {
  fs.writeFileSync(indexPath, updated, "utf-8");
  console.log(`index.html のキャッシュバスターを更新しました: v=${version}`);
} else {
  console.log("index.html の更新はありません");
}
