<p align="center"><img src="logo.svg" width="112" alt="G-Race logo"></p>

# G-Race

A top-down, single-screen Formula racing game that runs in the browser. No install, no build step: the whole game is one HTML file.

**Play:** https://antodippo.com/g-race/

<p align="center"><a href="https://antodippo.com/g-race/"><img src="screenshot.png" alt="G-Race gameplay showing ten Formula cars racing top-down around a Grand Prix circuit"></a></p>

## Features

- Eight circuits traced from real Grand Prix track outlines: Bahrain, Sepang, Monaco, Silverstone, Hungaroring, Spa, Monza and Interlagos
- Ten drivers in five teams, each strong on some circuits and weak on others
- Five difficulty levels, from Easy to Legend
- Weather drawn per race (dry, wet or changeable), four tyre compounds (Soft, Medium, Hard and Wet), and wind at Bahrain
- Fuel, tyre wear, car damage, starting and pause-on-pit tyre selection (including keeping current tyres) and slipstreaming
- Championship mode with qualifying, F1-style points, a fastest-lap point, team standings and a season summary
- Per-circuit fastest lap leaderboards (top 10 personal laps with car, tyres, conditions and session info)
- Shareable PNG summary cards for Grand Prix results, championship standings and fastest lap leaderboards (download, copy image or share directly)
- Team editor (livery and setup) and track editor, saved in the browser, with shareable links and codes

## Controls

| Key | Action |
|---|---|
| ↑ / W | Throttle |
| ↓ / S | Brake / reverse |
| ← → / A D | Steer |
| Space | Pause |
| F | Full screen |
| R | Restart |
| Esc | Back to the garage |

On a phone, an inverted-T **Arrows** cluster (`↑` over `← ↓ →`, plus `↖`/`↗` gas+steer corners for one-thumb play and full multi-touch for two fingers) appears during the race with instant 1:1 keyboard steering and Left/Center/Right alignment. Switch **Steer** in the garage or pause menu between **Arrows**, **Split** (slideable left/right & gas/brake pads), **Slide** (analog thumb bar), and **Tilt** (wheel-style tilt steering with sensitivity presets, Level zero calibration, and optional **Auto-gas**).

## Running locally

Open `index.html` in a browser. The `Saira` and `Saira Condensed` fonts are self-hosted in `fonts/`, so running locally makes zero external network requests (serve the directory over HTTP to enable offline PWA installation).

## License

MIT, see [LICENSE](LICENSE).

## Credits

Typography uses [Saira and Saira Condensed](https://github.com/Omnibus-Type/Saira) by Omnibus-Type, licensed under the [SIL Open Font License 1.1](fonts/OFL.txt).

Circuit outlines are derived from [f1-circuits](https://github.com/bacinger/f1-circuits) by Tomislav Bacinger, used under the MIT License:

> Copyright (c) 2019-2025 Tomislav Bacinger
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

Circuit names are used only to identify the real-world tracks the layouts are based on. This project is not affiliated with Formula 1 or any circuit.
