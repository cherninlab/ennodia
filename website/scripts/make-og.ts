// Renders Ennodia's OpenGraph card (1200x630), optional GitHub social preview
// (1280x640), and README handoff visuals (light and dark) with headless Chrome.
//
//   bun run --cwd website make:og
//   bun run --cwd website make:og --github /path/to/github-social-preview.png
//
// Set CHROME to another Chrome binary when it is not in the macOS default place.

import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const websiteRoot = path.resolve(import.meta.dir, "..");
const repoRoot = path.resolve(websiteRoot, "..");
const chrome =
  process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const args = process.argv.slice(2);
const githubFlagIndex = args.indexOf("--github");
const githubOut =
  githubFlagIndex >= 0 && args[githubFlagIndex + 1]
    ? path.resolve(args[githubFlagIndex + 1]!)
    : null;

const logoSvg = (await readFile(path.join(repoRoot, "docs/assets/logo.svg"), "utf8")).trim();

const marks = {
  handoffLight: await readDataUri("docs/assets/marks/handoff.png"),
  handoffDark: await readDataUri("docs/assets/marks/handoff-dark.png"),
  peekingLight: await readDataUri("docs/assets/marks/peeking-orb.png"),
  peekingDark: await readDataUri("docs/assets/marks/peeking-orb-dark.png"),
  trioLight: await readDataUri("docs/assets/marks/compare-trio.png"),
  trioDark: await readDataUri("docs/assets/marks/compare-trio-dark.png"),
  lensLight: await readDataUri("docs/assets/marks/lens-eye.png"),
  lensDark: await readDataUri("docs/assets/marks/lens-eye-dark.png"),
};

await renderPng({
  html: buildOgHtml({ width: 1200, height: 630 }),
  width: 1200,
  height: 630,
  outWidth: 1200,
  outHeight: 630,
  outPath: path.join(websiteRoot, "public", "og.png"),
});

if (githubOut) {
  await renderPng({
    html: buildOgHtml({ width: 1280, height: 640 }),
    width: 1280,
    height: 640,
    outWidth: 1280,
    outHeight: 640,
    outPath: githubOut,
  });
}

await renderPng({
  html: buildHandoffHtml({ theme: "light" }),
  width: 1040,
  height: 392,
  outWidth: 2080,
  outHeight: 784,
  outPath: path.join(repoRoot, "docs", "assets", "handoff-light.png"),
});

await renderPng({
  html: buildHandoffHtml({ theme: "dark" }),
  width: 1040,
  height: 392,
  outWidth: 2080,
  outHeight: 784,
  outPath: path.join(repoRoot, "docs", "assets", "handoff-dark.png"),
});

async function readDataUri(relPath: string): Promise<string> {
  const bytes = await readFile(path.join(repoRoot, relPath));
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

async function renderPng(options: {
  html: string;
  width: number;
  height: number;
  outWidth: number;
  outHeight: number;
  outPath: string;
}): Promise<void> {
  const stem = `.render-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const htmlPath = path.join(websiteRoot, "scripts", `${stem}.html`);
  const rawPngPath = path.join(websiteRoot, "scripts", `${stem}.png`);

  await writeFile(htmlPath, options.html);
  try {
    const proc = Bun.spawn(
      [
        chrome,
        "--headless=new",
        "--disable-gpu",
        "--hide-scrollbars",
        "--force-device-scale-factor=2",
        `--window-size=${options.width},${options.height}`,
        `--screenshot=${rawPngPath}`,
        `file://${htmlPath}`,
      ],
      { stdout: "ignore", stderr: "pipe" },
    );
    const [stderr, exitCode] = await Promise.all([
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(`Chrome exited with ${exitCode}: ${stderr}`);
    }

    let pipeline = sharp(rawPngPath);
    if (options.outWidth !== options.width * 2 || options.outHeight !== options.height * 2) {
      pipeline = pipeline.resize(options.outWidth, options.outHeight, {
        kernel: sharp.kernel.lanczos3,
      });
    }
    await pipeline
      .png({ compressionLevel: 9, adaptiveFiltering: true })
      .toFile(options.outPath);

    console.log(
      `${path.relative(repoRoot, options.outPath)} (${options.outWidth}x${options.outHeight})`,
    );
  } finally {
    await rm(htmlPath, { force: true });
    await rm(rawPngPath, { force: true });
  }
}

function dotMatrixSvg(options: {
  columns: number[];
  splitIndex: number;
  dotR: number;
  gapX: number;
  gapY: number;
  mutedColor: string;
  activeColor: string;
}): string {
  const maxRows = Math.max(...options.columns);
  const width = (options.columns.length - 1) * options.gapX + options.dotR * 2 + 2;
  const height = (maxRows - 1) * options.gapY + options.dotR * 2 + 2;
  const circles: string[] = [];

  options.columns.forEach((count, colIndex) => {
    const cx = options.dotR + 1 + colIndex * options.gapX;
    const isActive = colIndex >= options.splitIndex;
    const baseColor = isActive ? options.activeColor : options.mutedColor;
    // Fade the last two columns gently for tactile rhythm
    const opacity =
      colIndex >= options.columns.length - 2
        ? colIndex === options.columns.length - 1
          ? 0.28
          : 0.55
        : 1;

    for (let row = 0; row < count; row += 1) {
      const cy = height - options.dotR - 1 - row * options.gapY;
      circles.push(
        `<circle cx="${cx}" cy="${cy}" r="${options.dotR}" fill="${baseColor}" opacity="${opacity}"/>`,
      );
    }
  });

  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" aria-hidden="true">${circles.join("")}</svg>`;
}

function buildOgHtml({ width, height }: { width: number; height: number }): string {
  const padX = width >= 1280 ? 80 : 68;
  const padY = 58;
  const cardWidth = width >= 1280 ? 548 : 526;

  // Quiet background dot-matrix rhythm behind the horizon (Ref 1 sensibility)
  const ogDots = dotMatrixSvg({
    columns: [2, 3, 2, 5, 3, 2, 1, 2, 4, 2, 1, 1, 2, 3, 2, 4, 6, 4, 3, 2, 4, 3, 2, 1, 2, 3, 2],
    splitIndex: 14,
    dotR: 2.3,
    gapX: 15,
    gapY: 11,
    mutedColor: "#e1e1dd",
    activeColor: "#c8c8c3",
  });

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  @font-face {
    font-family: "Geist";
    src: url("../public/fonts/geist-latin-variable.woff2") format("woff2");
    font-weight: 100 900;
    font-style: normal;
  }
  @font-face {
    font-family: "Martian Mono";
    src: url("../public/fonts/martian-mono-regular.ttf") format("truetype");
    font-weight: 400;
    font-style: normal;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: #f3f3f1;
    color: #111111;
    font-family: "Geist", -apple-system, BlinkMacSystemFont, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .canvas {
    width: 100%;
    height: 100%;
    padding: ${padY}px ${padX}px;
    display: grid;
    grid-template-columns: 1fr ${cardWidth}px;
    gap: 54px;
    align-items: stretch;
  }

  .left {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    padding: 8px 0;
  }
  .wordmark {
    width: 156px;
    height: 33px;
  }
  .wordmark svg {
    width: 100%;
    height: 100%;
    display: block;
  }
  .headline {
    font-size: 60px;
    font-weight: 500;
    line-height: 1.03;
    letter-spacing: -0.042em;
    color: #111111;
  }
  .left-foot {
    display: flex;
    align-items: center;
    gap: 18px;
  }
  .cmd-pill {
    display: inline-flex;
    align-items: center;
    height: 46px;
    padding: 0 22px;
    border-radius: 999px;
    background: #ffffff;
    border: 1.5px solid #ddddda;
    font-family: "Martian Mono", monospace;
    font-size: 15.5px;
    color: #111111;
    letter-spacing: -0.01em;
  }
  .stamp {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    font-family: "Martian Mono", monospace;
    font-size: 11.5px;
    letter-spacing: 0.04em;
    color: #848480;
    text-transform: uppercase;
  }
  .stamp-sep {
    width: 1px;
    height: 14px;
    background: #d5d5d0;
  }

  /* Tactile rounded hardware instrument card (Refs 1 & 2) */
  .card {
    position: relative;
    background: #ffffff;
    border: 1.5px solid #e0e0dc;
    border-radius: 30px;
    padding: 26px 30px 26px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .card-top {
    display: flex;
    align-items: center;
    justify-content: flex-end;
  }
  .mcp-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 30px;
    padding: 0 15px;
    border-radius: 999px;
    background: #111111;
    color: #ffffff;
    font-family: "Martian Mono", monospace;
    font-size: 12px;
    letter-spacing: 0.04em;
  }

  .stage {
    position: relative;
    height: 178px;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    padding-bottom: 0;
  }
  .stage-dots {
    position: absolute;
    bottom: 10px;
    left: 50%;
    transform: translateX(-50%);
    pointer-events: none;
  }
  .stage-horizon {
    position: absolute;
    bottom: 4.5px;
    left: 0;
    right: 0;
    height: 4.5px;
    background: #111111;
    border-radius: 3px;
  }
  .stage-art {
    position: relative;
    z-index: 2;
    height: 162px;
    width: auto;
    display: block;
    margin-bottom: -1px;
  }

  .card-body {
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }
  .flow-block {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    margin-top: -6px;
  }
  .stem-top {
    width: 2.25px;
    height: 36px;
    background: #111111;
  }
  .stem {
    width: 2.25px;
    height: 26px;
    background: #111111;
  }
  .capsules {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
  }
  .capsule {
    height: 56px;
    border-radius: 999px;
    background: #f4f4f2;
    border: 1.5px solid #e3e3df;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: "Martian Mono", monospace;
    font-size: 13.5px;
    color: #4a4a47;
    letter-spacing: -0.01em;
  }
  .capsule.active {
    background: #ffffff;
    border: 2px solid #111111;
    color: #111111;
  }
  .compare-pill {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    height: 46px;
    padding: 0 22px 0 15px;
    border-radius: 999px;
    background: #ffe047;
    border: 1.5px solid #ecc924;
    font-family: "Martian Mono", monospace;
    font-size: 13.5px;
    color: #111111;
    letter-spacing: -0.01em;
  }
  .compare-pill img {
    width: 24px;
    height: 24px;
    display: block;
  }
  .card-foot {
    text-align: center;
    font-family: "Martian Mono", monospace;
    font-size: 10.5px;
    color: #8b8b86;
    letter-spacing: 0.01em;
    margin-top: 12px;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="left">
      <div class="wordmark">${logoSvg}</div>
      <h1 class="headline">Keep your<br>favorite agent.<br>Bring in<br>the others</h1>
      <div class="left-foot">
        <span class="cmd-pill">npx -y ennodia</span>
        <span class="stamp"><span>Local MCP</span><span class="stamp-sep"></span><span>MIT</span></span>
      </div>
    </div>

    <div class="card">
      <div class="card-top">
        <span class="mcp-badge">MCP</span>
      </div>

      <div class="card-body">
        <div class="stage">
          <div class="stage-dots">${ogDots}</div>
          <div class="stage-horizon"></div>
          <img class="stage-art" src="${marks.handoffLight}" alt="">
        </div>

        <div class="flow-block">
          <div class="stem-top"></div>
          <div class="capsules">
            <div class="capsule">Codex</div>
            <div class="capsule active">OpenCode</div>
            <div class="capsule">Antigravity</div>
          </div>
          <div class="stem"></div>
          <div class="compare-pill">
            <img src="${marks.lensLight}" alt="">
            <span>Compare &amp; return</span>
          </div>
          <div class="card-foot">+ Claude Code, Kilo, Kiro, Cline, Hermes</div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildHandoffHtml({ theme }: { theme: "light" | "dark" }): string {
  const isDark = theme === "dark";
  const c = isDark
    ? {
        bg: "#0d1117",
        track: "#1b2129",
        trackBorder: "#29313d",
        well: "#131820",
        wellBorder: "#262e3a",
        activeTrack: "#1e242d",
        activeOutline: "#f0f0ec",
        ink: "#f2f2ee",
        subtle: "#9aa5b2",
        muted: "#7d8896",
        pillBg: "#f2f2ee",
        pillFg: "#111111",
        rowBg: "#1b2129",
        rowBorder: "#29313d",
        rowDot: "#9aa5b2",
        dotMuted: "#36404d",
        dotActive: "#cfd6df",
        arrow: "#cfd6df",
        peeking: marks.peekingDark,
        trio: marks.trioDark,
        lens: marks.lensLight, // Sits on bright yellow #ffe047 pill
      }
    : {
        bg: "#f4f4f2",
        track: "#e8e8e5",
        trackBorder: "#e2e2de",
        well: "#ffffff",
        wellBorder: "#efefec",
        activeTrack: "#ecece9",
        activeOutline: "#111111",
        ink: "#111111",
        subtle: "#666662",
        muted: "#82827d",
        pillBg: "#111111",
        pillFg: "#ffffff",
        rowBg: "#f4f4f2",
        rowBorder: "#e7e7e3",
        rowDot: "#444440",
        dotMuted: "#d0d0cb",
        dotActive: "#30302d",
        arrow: "#111111",
        peeking: marks.peekingLight,
        trio: marks.trioLight,
        lens: marks.lensLight,
      };

  const pulseDots = dotMatrixSvg({
    columns: [2, 3, 5, 2, 3, 2, 1, 2, 1, 4, 7, 5, 4, 3, 4, 2, 3, 2, 1],
    splitIndex: 9,
    dotR: 2.35,
    gapX: 10.5,
    gapY: 9.5,
    mutedColor: c.dotMuted,
    activeColor: c.dotActive,
  });

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  @font-face {
    font-family: "Geist";
    src: url("../public/fonts/geist-latin-variable.woff2") format("woff2");
    font-weight: 100 900;
    font-style: normal;
  }
  @font-face {
    font-family: "Martian Mono";
    src: url("../public/fonts/martian-mono-regular.ttf") format("truetype");
    font-weight: 400;
    font-style: normal;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1040px;
    height: 392px;
    overflow: hidden;
    background: ${c.bg};
    color: ${c.ink};
    font-family: "Geist", -apple-system, BlinkMacSystemFont, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .canvas {
    position: relative;
    width: 1040px;
    height: 392px;
    padding: 34px 36px 24px;
    border-radius: 24px;
    background: ${c.bg};
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }

  .strip {
    position: relative;
    height: 296px;
    display: grid;
    grid-template-columns: 278px 60px 270px 60px 300px;
    align-items: center;
  }

  /* Nested tactile rounded capsules (Ref 2) */
  .track {
    position: relative;
    height: 178px;
    border-radius: 28px;
    background: ${c.track};
    border: 1.5px solid ${c.trackBorder};
    padding: 13px;
    display: flex;
  }
  .track.active {
    background: ${c.activeTrack};
    border: 2.25px solid ${c.activeOutline};
  }
  .well {
    position: relative;
    width: 100%;
    height: 100%;
    border-radius: 17px;
    background: ${c.well};
    border: 1px solid ${c.wellBorder};
    padding: 17px 19px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    overflow: hidden;
  }

  /* Left capsule */
  .host-title {
    font-family: "Martian Mono", monospace;
    font-size: 13.5px;
    letter-spacing: 0.04em;
    color: ${c.ink};
  }
  .host-sub {
    font-size: 13px;
    color: ${c.subtle};
    margin-top: 3px;
  }
  .host-art {
    position: absolute;
    right: 10px;
    bottom: 12px;
    height: 52px;
    width: auto;
    display: block;
  }
  .host-prompt {
    font-size: 12.5px;
    line-height: 1.38;
    color: ${c.subtle};
    max-width: 110px;
    padding-bottom: 2px;
  }

  /* Center capsule with top black badge + playhead + bottom yellow Compare pill */
  .center-wrap {
    position: relative;
    height: 296px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .center-wrap .track {
    width: 270px;
  }
  .center-well {
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  .playhead-top {
    position: absolute;
    top: 4px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    z-index: 4;
  }
  .mcp-pill {
    height: 36px;
    padding: 0 20px;
    border-radius: 999px;
    background: ${c.pillBg};
    color: ${c.pillFg};
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-family: "Martian Mono", monospace;
    font-size: 13px;
    letter-spacing: 0.05em;
    white-space: nowrap;
  }
  .stem-down {
    width: 2px;
    height: 54px;
    background: ${c.activeOutline};
  }
  .playhead-bottom {
    position: absolute;
    bottom: 4px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    z-index: 4;
  }
  .stem-up {
    width: 2px;
    height: 44px;
    background: ${c.activeOutline};
  }
  .compare-pill {
    height: 40px;
    padding: 0 20px 0 13px;
    border-radius: 999px;
    background: #ffe047;
    border: 1.5px solid #e5c320;
    color: #111111;
    display: inline-flex;
    align-items: center;
    gap: 9px;
    font-family: "Martian Mono", monospace;
    font-size: 13px;
    letter-spacing: 0.04em;
    white-space: nowrap;
  }
  .compare-pill img {
    width: 22px;
    height: 22px;
    display: block;
  }

  /* Right capsule with peeking trio on top */
  .right-wrap {
    position: relative;
    height: 296px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .right-wrap .track {
    width: 300px;
  }
  .trio-perch {
    position: absolute;
    top: 15px;
    right: 34px;
    height: 48px;
    width: auto;
    display: block;
    z-index: 3;
  }
  .agents-well {
    padding: 13px 14px;
    justify-content: center;
    gap: 8px;
  }
  .agent-row {
    height: 36px;
    border-radius: 999px;
    background: ${c.rowBg};
    border: 1px solid ${c.rowBorder};
    padding: 0 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .agent-left {
    display: flex;
    align-items: center;
    gap: 9px;
    font-family: "Martian Mono", monospace;
    font-size: 12.5px;
    color: ${c.ink};
  }
  .agent-dot {
    width: 6.5px;
    height: 6.5px;
    border-radius: 999px;
    background: ${c.rowDot};
    flex: none;
  }
  .agent-cli {
    font-family: "Martian Mono", monospace;
    font-size: 10px;
    color: ${c.muted};
  }

  /* Bidirectional connectors */
  .connector {
    width: 60px;
    height: 58px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  /* Bottom metadata stamp */
  .foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 8px;
    font-family: "Martian Mono", monospace;
    font-size: 11px;
    color: ${c.muted};
    letter-spacing: 0.01em;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="strip">
      <!-- Left: Your conversation -->
      <div class="track">
        <div class="well">
          <div>
            <div class="host-title">CLAUDE CODE</div>
            <div class="host-sub">your conversation</div>
          </div>
          <div class="host-prompt">“Review this plan through Ennodia.”</div>
          <img class="host-art" src="${c.peeking}" alt="">
        </div>
      </div>

      <!-- Connector 1 -->
      <div class="connector">
        <svg width="60" height="54" viewBox="0 0 60 54" fill="none" aria-hidden="true">
          <path d="M2 14 H58" stroke="${c.arrow}" stroke-width="1.75"/>
          <path d="M26 8 L33 14 L26 20" stroke="${c.arrow}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M58 40 H2" stroke="${c.arrow}" stroke-width="1.75"/>
          <path d="M34 34 L27 40 L34 46" stroke="${c.arrow}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </div>

      <!-- Center: Ennodia MCP + Compare -->
      <div class="center-wrap">
        <div class="playhead-top">
          <div class="mcp-pill">ENNODIA MCP</div>
          <div class="stem-down"></div>
        </div>

        <div class="track active">
          <div class="well center-well">
            ${pulseDots}
          </div>
        </div>

        <div class="playhead-bottom">
          <div class="stem-up"></div>
          <div class="compare-pill">
            <img src="${c.lens}" alt="">
            <span>COMPARE</span>
          </div>
        </div>
      </div>

      <!-- Connector 2 -->
      <div class="connector">
        <svg width="60" height="54" viewBox="0 0 60 54" fill="none" aria-hidden="true">
          <path d="M2 14 H58" stroke="${c.arrow}" stroke-width="1.75"/>
          <path d="M26 8 L33 14 L26 20" stroke="${c.arrow}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M58 40 H2" stroke="${c.arrow}" stroke-width="1.75"/>
          <path d="M34 34 L27 40 L34 46" stroke="${c.arrow}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </div>

      <!-- Right: Installed CLI agents -->
      <div class="right-wrap">
        <img class="trio-perch" src="${c.trio}" alt="">
        <div class="track">
          <div class="well agents-well">
            <div class="agent-row">
              <span class="agent-left"><span class="agent-dot"></span><span>Codex</span></span>
              <span class="agent-cli">codex exec</span>
            </div>
            <div class="agent-row">
              <span class="agent-left"><span class="agent-dot"></span><span>OpenCode</span></span>
              <span class="agent-cli">opencode run</span>
            </div>
            <div class="agent-row">
              <span class="agent-left"><span class="agent-dot"></span><span>Antigravity</span></span>
              <span class="agent-cli">agy</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="foot">
      <span>Works in any direction via local stdio</span>
      <span>+ Kilo, Kiro, Cline, Hermes</span>
    </div>
  </div>
</body>
</html>`;
}
