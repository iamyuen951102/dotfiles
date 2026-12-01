# Catppuccin Mocha for Windows 10 (accent-only)

把 Windows 系统强调色改成终端同款 **Catppuccin Mocha · Blue `#89B4FA`**（不修改任何系统文件，可一键还原）。

## 改了什么

| 位置 | 键值 | 值 |
| --- | --- | --- |
| `HKCU\Software\Microsoft\Windows\DWM` | `AccentColor` | `0xFFFAB489`（ABGR = `#89B4FA`）|
| | `AccentColorInactive` | `0xFFB79784`（去饱和版）|
| | `ColorizationColor` / `ColorizationAfterglow` | `0xC489B4FA` |
| | `ColorPrevalence` | `0`（标题栏/任务栏保持深色，不涂成亮蓝）|
| `HKCU\...\Explorer\Accent` | `AccentColorMenu` / `AccentColor` | `0xFFFAB489` |
| | `StartColorMenu` | `0xFF8A634B`（深一档的蓝）|
| | `AccentPalette` | 8 阶蓝色渐变 `#CADDFD → #161D28` |
| `HKCU\...\Themes\Personalize` | `AppsUseLightTheme` / `SystemUsesLightTheme` | `0`（深色模式）|
| `%LOCALAPPDATA%\Microsoft\Windows\Themes\Custom.theme` | `ColorizationColor` | `0XC489B4FA`（重套用主题时不回退）|

生效方式：`explorer.exe` 已重启。检查 `设置 → 个性化 → 颜色`，开关/链接/选中态应为 `#89B4FA`。

## 还原

```powershell
powershell -ExecutionPolicy Bypass -File .\revert.ps1
```

会导入 `revert-catppuccin.reg`（恢复 Windows 默认蓝 `#0078D7`）、还原 `Custom.theme`、重启 explorer。

原始注册表键另存为 `backup-Accent-*.reg` / `backup-Personalize-*.reg`，主题文件备份为 `backup-Custom.theme`。

## 换别的 Mocha accent

```bash
python make_theme.py "#CBA6F7"   # Mauve
reg import apply-catppuccin.reg
powershell -c "Stop-Process explorer -Force"
```

常用：Mauve `#CBA6F7`、Pink `#F5C2E7`、Peach `#FAB387`、Teal `#94E2D5`、Green `#A6E3A1`、Red `#F38BA8`。

## 现状与限制（Win10 22H2）

- Windows Terminal：默认配置已是 `Catppuccin Mocha`（opacity 95 + acrylic），无需改动。
- 资源管理器：本身已是深色；强调色会体现在选中高亮、链接、开关等。
- Chrome / Edge：自带深色主题，强调色不跟随系统。
- 传统 Win32 程序（记事本、控制面板等）：客户区仍是白底、标题栏仍是浅色。Win10 没有官方全局深色方案，要做到"整机 Mocha"必须走第三方 msstyles（SecureUxTheme/UltraUXThemePatcher），需改动系统文件且 Windows 更新后可能失效 —— 本次按"零风险"方案没有做。
- 试过的 `ColorPrevalence=1 + ColorizationColor=深色` 方案在 22H2 上只会得到发白的蓝灰标题栏，且会把任务栏一起染色，已放弃并复原。
