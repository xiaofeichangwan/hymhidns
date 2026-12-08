/**
 * eslint.config.js — 1.3.17（P0-1）
 *
 * 只启用自定义的 no-hardcoded-paths 规则（够用、也不去翻旧代码的风格债）；
 * 跑法：npm run lint（= eslint .），CI 的 ci/test.sh 会先 lint 再 npm test。
 */
"use strict";

const noHardcodedPaths = require("./eslint-rules/no-hardcoded-paths");

module.exports = [
  {
    ignores: [
      "node_modules/**",
      "out/**",
      "dist/**",
      "android-app/www/**",
      "android-app/android/app/src/main/assets/public/**",
      "android-app/android/app/build/**",
      "android-app/android/build/**",
      "android-app/android/gradle/**",
      "eslint-rules/**",
    ],
  },
  {
    files: ["**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
    },
    plugins: {
      youxuan: {
        rules: {
          "no-hardcoded-paths": noHardcodedPaths,
        },
      },
    },
    rules: {
      "youxuan/no-hardcoded-paths": "error",
    },
  },
];
