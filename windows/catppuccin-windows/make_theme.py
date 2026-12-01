#!/usr/bin/env python3
# Generate Catppuccin accent .reg files for Windows 10/11 (HKCU only, reversible).
import os, sys

HEX = (sys.argv[1] if len(sys.argv) > 1 else "#89B4FA").lstrip("#")
OUT = os.path.dirname(os.path.abspath(__file__))

r, g, b = (int(HEX[i:i + 2], 16) for i in (0, 2, 4))


def mix(c, target, t):
    return tuple(round(v + (tgt - v) * t) for v, tgt in zip(c, target))


def abgr(c, a=0xFF):
    r, g, b = c
    return (a << 24) | (b << 16) | (g << 8) | r


def argb(c, a=0xC4):
    r, g, b = c
    return (a << 24) | (r << 16) | (g << 8) | b


accent = (r, g, b)
WHITE, BLACK = (255, 255, 255), (0, 0, 0)

# 8-step ramp, index 3 = the accent itself (same layout Windows uses)
palette = [
    mix(accent, WHITE, 0.55),
    mix(accent, WHITE, 0.42),
    mix(accent, WHITE, 0.28),
    accent,
    mix(accent, BLACK, 0.28),
    mix(accent, BLACK, 0.50),
    mix(accent, BLACK, 0.70),
    mix(accent, BLACK, 0.84),
]
start_color = mix(accent, BLACK, 0.45)          # Start / taskbar base tone
inactive = mix(accent, (128, 128, 128), 0.55)   # desaturated for inactive windows
title = (30, 30, 46)                            # Catppuccin Mocha base (only w/ -DarkTitleBars)


def dword(v):
    return "dword:{:08x}".format(v & 0xFFFFFFFF)


def binary(cs):
    return "hex:" + ",".join("{:02x}".format(x) for c in cs for x in (*c, 0))


def reg_header():
    return "Windows Registry Editor Version 5.00\r\n\r\n"


def main(dark_title_bars=False):
    accent_c = accent
    colorization = argb(accent_c)
    if dark_title_bars:
        colorization = argb(title, 0xC4)
        # Windows uses this to decide whether to paint title bars / taskbar
        personalize_prev = 1
        dwm_prev = 1
    else:
        personalize_prev = None
        dwm_prev = None

    lines = [reg_header()]
    lines.append("[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\DWM]\r\n")
    lines.append('"AccentColor"={}\r\n'.format(dword(abgr(accent_c))))
    lines.append('"AccentColorInactive"={}\r\n'.format(dword(abgr(inactive))))
    lines.append('"ColorizationColor"={}\r\n'.format(dword(colorization)))
    lines.append('"ColorizationAfterglow"={}\r\n'.format(dword(colorization)))
    if dwm_prev is not None:
        lines.append('"ColorPrevalence"={}\r\n'.format(dword(dwm_prev)))
    lines.append("\r\n")

    lines.append("[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Accent]\r\n")
    lines.append('"AccentColorMenu"={}\r\n'.format(dword(abgr(accent_c))))
    lines.append('"StartColorMenu"={}\r\n'.format(dword(abgr(start_color))))
    lines.append('"AccentColor"={}\r\n'.format(dword(abgr(accent_c))))
    lines.append('"AccentPalette"={}\r\n'.format(binary(palette)))
    lines.append("\r\n")

    if personalize_prev is not None:
        lines.append("[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize]\r\n")
        lines.append('"ColorPrevalence"={}\r\n'.format(dword(personalize_prev)))
        lines.append('"AppsUseLightTheme"={}\r\n'.format(dword(0)))
        lines.append('"SystemUsesLightTheme"={}\r\n'.format(dword(0)))
        lines.append("\r\n")

    name = "apply-catppuccin-dark-titlebars.reg" if dark_title_bars else "apply-catppuccin.reg"
    path = os.path.join(OUT, name)
    with open(path, "w", encoding="ascii", newline="") as f:
        f.write("".join(lines))
    print("wrote", path)
    print("  accent       #%02X%02X%02X  (ABGR 0x%08X)" % (*accent_c, abgr(accent_c)))
    print("  colorization 0x%08X" % colorization)
    print("  palette      " + " ".join("#%02X%02X%02X" % c for c in palette))


if __name__ == "__main__":
    main(dark_title_bars="--dark-titlebars" in sys.argv)
