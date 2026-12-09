// Renders Ennodia's OpenGraph card (1200x630), optional GitHub social preview
// (1280x640), and README conversation-loop visuals (light and dark) with headless Chrome.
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
  width: 1000,
  height: 360,
  outWidth: 2000,
  outHeight: 720,
  outPath: path.join(repoRoot, "docs", "assets", "handoff-light.png"),
});

await renderPng({
  html: buildHandoffHtml({ theme: "dark" }),
  width: 1000,
  height: 360,
  outWidth: 2000,
  outHeight: 720,
  outPath: path.join(repoRoot, "docs", "assets", "handoff-dark.png"),
});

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

function handInkedNoteSvg(fill: string, stroke: string): string {
  // Matches the hand-inked cobalt folded note inside docs/assets/marks/relay-loop.png.
  return `<svg width="44" height="42" viewBox="0 0 44 42" fill="none" aria-hidden="true">
    <path d="M9.5 11.5 C7.6 17.5 7.4 24.5 8.1 31.2 C9.6 31.6 11.2 31.4 12.2 29.8" stroke="${stroke}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M11.2 8.2 C18.5 7.2 26.8 6.8 33.4 7.5 C34.8 7.7 35.6 8.8 35.7 10.6 C36.1 17.4 36.8 24.6 37.8 30.8 C38.1 32.5 37.1 33.8 35.2 34.1 C28.2 35.1 20.6 35.6 14.2 35.3 C12.4 35.2 11.4 34.1 11.1 32.1 C10.3 25.1 9.8 17.4 9.7 10.4 C9.7 9.1 10.2 8.4 11.2 8.2 Z" fill="${fill}" stroke="${stroke}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
}

function buildOgHtml({ width, height }: { width: number; height: number }): string {
  const padX = width >= 1280 ? 116 : 96;
  const padY = width >= 1280 ? 74 : 70;
  const cardW = width - padX * 2;
  const cardH = height - padY * 2;
  const loopW = 736;
  const loopH = 224;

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
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .card {
    width: ${cardW}px;
    height: ${cardH}px;
    background: #ffffff;
    border: 1.5px solid #e2e2de;
    border-radius: 30px;
    padding: 36px 52px 42px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-bottom: 24px;
    border-bottom: 1px solid #ecece8;
  }
  .wordmark {
    width: 122px;
    height: 26px;
  }
  .wordmark svg {
    width: 100%;
    height: 100%;
    display: block;
  }
  .cmd {
    font-family: "Martian Mono", monospace;
    font-size: 16px;
    color: #363633;
    letter-spacing: -0.01em;
  }
  .headline {
    font-size: 46px;
    font-weight: 500;
    line-height: 1.08;
    letter-spacing: -0.038em;
    color: #111111;
    text-align: center;
    margin-top: 8px;
  }

  .loop-wrap {
    position: relative;
    width: ${loopW}px;
    height: ${loopH}px;
    margin: 0 auto;
  }
  .loop-svg {
    position: absolute;
    inset: 0;
    width: ${loopW}px;
    height: ${loopH}px;
    overflow: visible;
  }
  .host-pill {
    position: absolute;
    left: 0;
    top: 83px;
    width: 172px;
    height: 54px;
    border-radius: 999px;
    background: #ffffff;
    border: 2px solid #111111;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 19px;
    font-weight: 500;
    letter-spacing: -0.02em;
    color: #111111;
  }
  .note-mark {
    position: absolute;
    left: 348px;
    top: 2px;
    width: 44px;
    height: 42px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .return-pill {
    position: absolute;
    left: 255px;
    top: 174px;
    width: 230px;
    height: 38px;
    border-radius: 999px;
    background: #ffe047;
    border: 1.5px solid #e4c11a;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 15px;
    font-weight: 500;
    letter-spacing: -0.015em;
    color: #111111;
    white-space: nowrap;
  }
  .targets {
    position: absolute;
    right: 0;
    top: 22px;
    width: 168px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .target-pill {
    width: 168px;
    height: 50px;
    border-radius: 999px;
    background: #f1f1ee;
    border: 1px solid #e4e4e0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 18px;
    font-weight: 450;
    letter-spacing: -0.015em;
    color: #111111;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="card">
      <div class="card-head">
        <div class="wordmark">${logoSvg}</div>
        <div class="cmd">npx -y ennodia</div>
      </div>

      <h1 class="headline">Stop copying answers between AI agents</h1>

      <div class="loop-wrap">
        <svg class="loop-svg" viewBox="0 0 ${loopW} ${loopH}" fill="none" aria-hidden="true">
          <!-- Top outgoing arc left of hand-inked note (centered at x=370) -->
          <path d="M138 76 C192 34 260 24 334 23" stroke="#111111" stroke-width="2.2" stroke-linecap="round"/>
          <!-- Top outgoing arc right of note to targets -->
          <path d="M406 23 C468 24 514 34 552 50" stroke="#111111" stroke-width="2.2" stroke-linecap="round"/>
          <path d="M542 41 L554 50 L541 55" stroke="#111111" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
          <!-- Bottom return arc right of yellow pill -->
          <path d="M552 168 C534 181 514 190 496 193" stroke="#111111" stroke-width="2.2" stroke-linecap="round"/>
          <!-- Bottom return arc left of yellow pill back into Claude Code -->
          <path d="M244 193 C202 187 164 169 138 146" stroke="#111111" stroke-width="2.2" stroke-linecap="round"/>
          <path d="M138 159 L136 145 L150 147" stroke="#111111" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>

        <div class="host-pill">Claude Code</div>
        <div class="note-mark">${handInkedNoteSvg("#0052d4", "#111111")}</div>
        <div class="return-pill">answer back in your chat</div>

        <div class="targets">
          <div class="target-pill">Codex</div>
          <div class="target-pill">OpenCode</div>
          <div class="target-pill">Antigravity</div>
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
        card: "#141920",
        cardOutline: "#e6edf3",
        ink: "#f0f4f8",
        subtle: "#9aa6b4",
        pillBg: "#1b212a",
        pillBorder: "#2c3440",
        arc: "#d6dee8",
        compareBg: "#161c24",
        compareBorder: "#323b48",
        compareText: "#c5cfd9",
        noteColor: "#3b82f6",
        noteStroke: "#e6edf3",
        badgeBorder: "#f5cf2e",
      }
    : {
        bg: "#f3f3f1",
        card: "#ffffff",
        cardOutline: "#111111",
        ink: "#111111",
        subtle: "#666661",
        pillBg: "#ecece9",
        pillBorder: "#e1e1dd",
        arc: "#111111",
        compareBg: "#ffffff",
        compareBorder: "#dcdcd7",
        compareText: "#454541",
        noteColor: "#0052d4",
        noteStroke: "#111111",
        badgeBorder: "#e4c11a",
      };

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
    width: 1000px;
    height: 360px;
    overflow: hidden;
    background: ${c.bg};
    color: ${c.ink};
    font-family: "Geist", -apple-system, BlinkMacSystemFont, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .scene {
    position: relative;
    width: 1000px;
    height: 360px;
    background: ${c.bg};
  }
  .arcs {
    position: absolute;
    inset: 0;
    width: 1000px;
    height: 360px;
    overflow: visible;
  }

  /* Left: Your single conversation card */
  .host-card {
    position: absolute;
    left: 52px;
    top: 84px;
    width: 318px;
    height: 192px;
    border-radius: 24px;
    background: ${c.card};
    border: 2px solid ${c.cardOutline};
    padding: 24px 26px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .host-label {
    font-family: "Martian Mono", monospace;
    font-size: 13px;
    color: ${c.subtle};
    letter-spacing: -0.01em;
  }
  .host-prompt {
    font-size: 19px;
    font-weight: 450;
    line-height: 1.32;
    letter-spacing: -0.02em;
    color: ${c.ink};
  }
  .return-badge {
    align-self: flex-start;
    height: 34px;
    padding: 0 16px;
    border-radius: 999px;
    background: #ffe047;
    border: 1.5px solid ${c.badgeBorder};
    color: #111111;
    display: inline-flex;
    align-items: center;
    font-size: 14px;
    font-weight: 500;
    letter-spacing: -0.015em;
  }

  /* Center outgoing folded-note accent & return Compare pill (centered at x=515) */
  .note-mark {
    position: absolute;
    left: 493px;
    top: 44px;
    width: 44px;
    height: 42px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .compare-tag {
    position: absolute;
    left: 465px;
    top: 280px;
    width: 100px;
    height: 32px;
    border-radius: 999px;
    background: ${c.compareBg};
    border: 1.5px solid ${c.compareBorder};
    font-family: "Martian Mono", monospace;
    font-size: 12px;
    color: ${c.compareText};
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  /* Right: Three quiet local CLI pills */
  .targets {
    position: absolute;
    right: 52px;
    top: 62px;
    width: 288px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .agent-pill {
    height: 70px;
    border-radius: 999px;
    background: ${c.pillBg};
    border: 1.25px solid ${c.pillBorder};
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
  }
  .agent-name {
    font-size: 18px;
    font-weight: 550;
    letter-spacing: -0.015em;
    color: ${c.ink};
    line-height: 1.15;
  }
  .agent-cli {
    font-family: "Martian Mono", monospace;
    font-size: 11.5px;
    color: ${c.subtle};
    line-height: 1.2;
  }
</style>
</head>
<body>
  <div class="scene">
    <svg class="arcs" viewBox="0 0 1000 360" fill="none" aria-hidden="true">
      <!-- Outgoing arc: cleanly from right edge of Claude Code (x=370) to centered note (x=515) -->
      <path d="M380 168 C410 104 442 70 480 65" stroke="${c.arc}" stroke-width="2.1" stroke-linecap="round"/>
      <!-- Outgoing arc: centered note to right targets (x=660) -->
      <path d="M550 65 C588 68 618 78 648 94" stroke="${c.arc}" stroke-width="2.1" stroke-linecap="round"/>
      <path d="M640 82 L650 95 L635 97" stroke="${c.arc}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>

      <!-- Return arc: from lower-left of right targets through centered Compare pill -->
      <path d="M648 242 C626 270 602 288 577 296" stroke="${c.arc}" stroke-width="2.1" stroke-linecap="round"/>
      <!-- Return arc: Compare pill back to right edge of Claude Code -->
      <path d="M453 296 C424 288 400 270 380 242" stroke="${c.arc}" stroke-width="2.1" stroke-linecap="round"/>
      <path d="M377 254 L379 240 L392 246" stroke="${c.arc}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>

    <div class="host-card">
      <div class="host-label">Claude Code</div>
      <div class="host-prompt">Review this plan through Ennodia.</div>
      <div class="return-badge">Findings returned in place</div>
    </div>

    <div class="note-mark">${handInkedNoteSvg(c.noteColor, c.noteStroke)}</div>
    <div class="compare-tag">Compare</div>

    <div class="targets">
      <div class="agent-pill">
        <span class="agent-name">Codex</span>
        <span class="agent-cli">codex exec</span>
      </div>
      <div class="agent-pill">
        <span class="agent-name">OpenCode</span>
        <span class="agent-cli">opencode run</span>
      </div>
      <div class="agent-pill">
        <span class="agent-name">Antigravity</span>
        <span class="agent-cli">agy</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}
