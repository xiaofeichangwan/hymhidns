/**
 * test/version-helper.js — 版本断言的唯一来源（1.3.17）
 *
 * 旧测试反复把 1.3.16 / v37 / 1.3.4 / versionCode 8 这些「当前值」写进断言，
 * 每次发版都要改二十多处（brief 里点名的“版本断言写死已犯四次”）。这里统一从
 * 交付文件推导：以后发版只改 package.json / 徽标 / build.gradle，测试自动跟随。
 */
"use strict";

const fs = require("node:fs");
const C = require("../config");
const p = C.paths;

const pkg = JSON.parse(fs.readFileSync(p.packageJson, "utf8"));
const lock = JSON.parse(fs.readFileSync(p.packageLock, "utf8"));
const rendererHtml = fs.readFileSync(p.rendererHtml, "utf8");
const rootHtml = fs.readFileSync(p.desktopHtml, "utf8");
const webHtml = fs.readFileSync(p.webHtml, "utf8");
const gradle = fs.readFileSync(p.androidGradle, "utf8");
const androidPkg = JSON.parse(fs.readFileSync(p.androidPackageJson, "utf8"));

const pkgVersion = pkg.version;
const badgeMatch = rendererHtml.match(/桌面版 v(\d+\.\d+\.\d+) · 基于网页版 v(\d+)/);
const badge = badgeMatch ? badgeMatch[0] : "";
const badgeDesktop = badgeMatch ? badgeMatch[1] : "";
const webVersion = (webHtml.match(/<title>在线优选静态版 v(\d+)<\/title>/) || [])[1] || "";
const androidVersion = (gradle.match(/versionName "([\d.]+)"/) || [])[1] || androidPkg.version;
const androidVersionCode = (gradle.match(/versionCode (\d+)/) || [])[1] || "";
const webTitle = "<title>在线优选静态版 v" + webVersion + "</title>";
const webBadgeSpan = ">v" + webVersion + "</span>";

module.exports = {
  pkg, lock, rendererHtml, rootHtml, webHtml, gradle, androidPkg,
  pkgVersion, badge, badgeDesktop, webVersion, webTitle, webBadgeSpan,
  androidVersion, androidVersionCode,
};
