# Third-party notices

Recolo's own code is under the [MIT License](LICENSE). This file lists the third-party work that Recolo includes or follows closely, with the licence each one uses. Full licence texts are in [licenses/](licenses) or beside the files they cover. In the Mac app, the KaTeX licences are in the `katex` folder next to this file.

Being listed here does not mean that a project endorses Recolo or is affiliated with it. Names and trademarks belong to their owners.

## Included in Recolo

| Project | Version | Licence and copyright | Where Recolo uses it | Full text |
| --- | --- | --- | --- | --- |
| [Blood](https://github.com/anomalyco/blood) | 0.0.26 | MIT, © 2026 Anomaly | Standard library and packages compiled into the desktop app and the local Web core | [Licence](licenses/blood/LICENSE), [notices for code inside Blood](licenses/blood/THIRD-PARTY-NOTICES.md), [Unicode licence](licenses/blood/UNICODE-LICENSE.txt) |
| [FSRS for Rust](https://github.com/open-spaced-repetition/fsrs-rs) | FSRS-7 | BSD-3-Clause, © 2023 Open Spaced Repetition | `pkg/sched/fsrs7.blood` is a Blood port of its FSRS-7 scheduler, with the same default parameters. `apps/cloud/src/fsrs.mjs` is the JavaScript version. Test vectors are generated from its formulas | [Below](#fsrs-for-rust-licence) |
| [Unicode Character Database](https://www.unicode.org/ucd/) | 15.1.0 | Unicode License V3, © Unicode, Inc. | Text normalization tables in `pkg/domain/nfc.blood` | [Licence](licenses/blood/UNICODE-LICENSE.txt) |
| [KaTeX](https://github.com/KaTeX/KaTeX) | 0.19.4 | MIT, © 2013–2020 Khan Academy and other contributors | Offline math in the Mac app and Web editions | [Licence](https://github.com/veritaswiki/recolo/blob/main/assets/katex/LICENSE) |
| KaTeX fonts | 0.19.4 | SIL OFL 1.1, as stated in each font file. © 2009–2010 Design Science, Inc., © 2014–2018 Khan Academy, with a Reserved Font Name for each family (KaTeX_Main and so on) | Math symbols | [Licence](https://github.com/veritaswiki/recolo/blob/main/assets/katex/fonts/LICENSE) |
| [Sparkle](https://github.com/sparkle-project/Sparkle) | 2.11.1 | MIT, © Andy Matuschak and others, plus licences for its bundled code | Updates in the Mac app. Downloaded when the app is packaged | `Sparkle-LICENSE.txt` inside the app, [upstream](https://github.com/sparkle-project/Sparkle/blob/2.11.1/LICENSE) |
| [Hanken Grotesk](https://github.com/marcologous/hanken-grotesk) | 3.013 | SIL OFL 1.1, © 2021 The Hanken Grotesk Project Authors | Web editions and website | [Licence](https://github.com/veritaswiki/recolo/blob/main/apps/web/public/fonts/LICENSE) |
| [Source Serif 4](https://github.com/adobe-fonts/source-serif) | 4.004 | SIL OFL 1.1, © 2014–2021 Adobe, with Reserved Font Name "Source" | Web editions and website | [Licence](https://github.com/veritaswiki/recolo/blob/main/apps/web/public/fonts/LICENSE) |
| [Feather](https://github.com/feathericons/feather) | | MIT, © 2013–2023 Cole Bemis | Some Web icons are adapted from it | [Licence](https://github.com/veritaswiki/recolo/blob/main/apps/web/public/js/LICENSE) |
| [Lucide](https://github.com/lucide-icons/lucide) | | ISC, © 2026 Lucide Icons and Contributors | Some Web icons are adapted from it | [Licence](https://github.com/veritaswiki/recolo/blob/main/apps/web/public/js/LICENSE) |

## Private cloud Worker

The Worker in `apps/cloud` also bundles fflate, fzstd, markdown-it, linkify-it, mdurl, uc.micro, entities, punycode.js and sql.js, which contains SQLite. Versions, copyright lines and licence texts are in [apps/cloud/THIRD-PARTY-NOTICES.txt](https://github.com/veritaswiki/recolo/blob/main/apps/cloud/THIRD-PARTY-NOTICES.txt). The Worker serves that file at `/THIRD-PARTY-NOTICES.txt`.

## Used from the system, not included

Linux desktop builds link to libraries installed on the computer, including GTK, Pango, Cairo, GStreamer, libxml2, Fontconfig, HarfBuzz, FreeType, OpenBLAS and [wgpu-native](https://github.com/gfx-rs/wgpu-native). Math can use a system copy of MathJax through Node.js. The local Web gateway also runs on the system's Node.js. Recolo does not publish Linux packages. Anyone who does should include the notices for every library they add.

## Build and test tools, not included

esbuild, Miniflare, Playwright and the Python `cryptography` package are used to build, sign or test Recolo.

## Model design behind Hybrid

The optional Hybrid scheduler follows the RWKV model in [SRS Benchmark](https://github.com/open-spaced-repetition/srs-benchmark/tree/main/rwkv) by Open Spaced Repetition: its layers, input features and normalization constants. The engine in `pkg/sched/rwkv_engine.blood` and the features in `pkg/domain/rwkv_features.blood` are written in Blood. The benchmark repository had no licence file for this code when checked on 2 January 2027. The underlying architecture is [RWKV-7](https://github.com/BlinkDL/RWKV-LM) by Bo Peng and contributors, whose repository uses Apache-2.0. Recolo does not distribute model weights.

Anki is credited as inspiration in the [README](https://github.com/veritaswiki/recolo/blob/main/README.md#thanks).

## FSRS for Rust licence

```text
BSD 3-Clause License

Copyright (c) 2023, Open Spaced Repetition

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
