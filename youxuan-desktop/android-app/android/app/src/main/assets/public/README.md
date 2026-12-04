# www/ — 渲染器（与桌面版共用）

这里的文件是从 `../../renderer/` 同步过来的，不要直接在这里改：

- `index.html` — 优选页面（桌面版适配过的版本）
- `desktop.js` — 桌面版/Android 版桥接与原生功能
- `youxuan-native-android.js` — Android Capacitor 桥接（Electron 下不生效）
- `assets/` — 地球背景图与国旗

同步命令（在 `youxuan-desktop/` 目录下）：

```bash
cp renderer/index.html renderer/desktop.js renderer/youxuan-native-android.js android-app/www/
rm -rf android-app/www/assets && cp -r renderer/assets android-app/www/assets
npx --prefix android-app cap sync android
```

改渲染器只改 `renderer/` 里的源文件，再按上面同步过来。
