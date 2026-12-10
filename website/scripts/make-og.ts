// Renders Ennodia's OpenGraph card (1200x630), optional GitHub social preview
// (1280x640), and README symmetrical layered chat visuals (light and dark)
// with headless Chrome.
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

const readSvg = async (rel: string): Promise<string> =>
  (await readFile(path.join(repoRoot, rel), "utf8")).trim();

const codexRaw = await readSvg("docs/assets/agents/codex-transparent.svg");
const assets = {
  logo: (await readSvg("docs/assets/logo.svg")).replaceAll('fill="#000"', 'fill="currentColor"'),
  claude: await readSvg("docs/assets/agents/claudecode-color.svg"),
  codexLeft: codexRaw.replaceAll("lobe-icons-codex-_R_0_", "lobe-icons-codex-left"),
  codexInline: codexRaw.replaceAll("lobe-icons-codex-_R_0_", "lobe-icons-codex-inline"),
  antigravity: await readSvg("docs/assets/agents/antigravity-color.svg"),
  opencodeLight: await readSvg("docs/assets/agents/opencode-light.svg"),
  opencodeDark: await readSvg("docs/assets/agents/opencode-dark.svg"),
};

await renderPng({
  html: buildTriptychHtml({ width: 1200, height: 630, theme: "light", scale: 1.0 }),
  width: 1200,
  height: 630,
  outWidth: 1200,
  outHeight: 630,
  outPath: path.join(websiteRoot, "public", "og.png"),
});

if (githubOut) {
  await renderPng({
    html: buildTriptychHtml({ width: 1280, height: 640, theme: "light", scale: 1.04 }),
    width: 1280,
    height: 640,
    outWidth: 1280,
    outHeight: 640,
    outPath: githubOut,
  });
}

await renderPng({
  html: buildTriptychHtml({ width: 1080, height: 490, theme: "light", scale: 0.9 }),
  width: 1080,
  height: 490,
  outWidth: 2160,
  outHeight: 980,
  outPath: path.join(repoRoot, "docs", "assets", "handoff-light.png"),
});

await renderPng({
  html: buildTriptychHtml({ width: 1080, height: 490, theme: "dark", scale: 0.9 }),
  width: 1080,
  height: 490,
  outWidth: 2160,
  outHeight: 980,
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

function buildTriptychHtml({
  width,
  height,
  theme,
  scale,
}: {
  width: number;
  height: number;
  theme: "light" | "dark";
  scale: number;
}): string {
  const isDark = theme === "dark";
  const c = isDark
    ? {
        canvasBg: "radial-gradient(ellipse at 50% 0%, #151c28 0%, #0b0f17 78%)",
        heroBg: "linear-gradient(180deg, #192231 0%, #131a26 100%)",
        heroShadow:
          "0 30px 68px -18px rgba(0, 0, 0, 0.72), 0 8px 22px -6px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(255, 255, 255, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.08)",
        sideBg: "linear-gradient(180deg, #131a25 0%, #0f151f 100%)",
        sideShadow:
          "0 18px 40px -16px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(255, 255, 255, 0.05)",
        divider: "rgba(255, 255, 255, 0.07)",
        ink: "#f1f5f9",
        subtleInk: "#cbd5e1",
        bubbleBg: "linear-gradient(180deg, #253145 0%, #1e2839 100%)",
        toolBg: "linear-gradient(180deg, #212c3f 0%, #1b2435 100%)",
        toolShadow:
          "0 12px 28px -8px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(255, 255, 255, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.08)",
        arrow: "#5b9dff",
        quoteBar: "linear-gradient(180deg, #4b91ff 0%, #1e6bff 100%)",
        composerBg: "#101621",
        sendBg: "#253145",
        sendStroke: "#cbd5e1",
        skelA: "#222d3f",
        skelB: "#1a2333",
        opencode: assets.opencodeDark,
      }
    : {
        canvasBg: "radial-gradient(ellipse at 50% 0%, #ffffff 0%, #f2f5f9 72%, #ebeff5 100%)",
        heroBg: "linear-gradient(180deg, #ffffff 0%, #f8fafd 100%)",
        heroShadow:
          "0 30px 68px -20px rgba(15, 23, 42, 0.14), 0 8px 24px -8px rgba(15, 23, 42, 0.08), 0 0 0 1px rgba(15, 23, 42, 0.05), inset 0 1px 0 #ffffff",
        sideBg: "linear-gradient(180deg, #fafbfd 0%, #f3f6fa 100%)",
        sideShadow:
          "0 18px 40px -16px rgba(15, 23, 42, 0.07), 0 0 0 1px rgba(15, 23, 42, 0.04)",
        divider: "rgba(15, 23, 42, 0.06)",
        ink: "#0f172a",
        subtleInk: "#334155",
        bubbleBg: "linear-gradient(180deg, #eef2f7 0%, #e6ebf2 100%)",
        toolBg: "linear-gradient(180deg, #ffffff 0%, #f8fafd 100%)",
        toolShadow:
          "0 12px 28px -8px rgba(15, 23, 42, 0.11), 0 2px 6px -1px rgba(15, 23, 42, 0.05), 0 0 0 1px rgba(15, 23, 42, 0.05), inset 0 1px 0 #ffffff",
        arrow: "#0052d4",
        quoteBar: "linear-gradient(180deg, #2575fc 0%, #0052d4 100%)",
        composerBg: "#f1f4f9",
        sendBg: "#e2e8f0",
        sendStroke: "#475569",
        skelA: "#e3e8f0",
        skelB: "#edf1f6",
        opencode: assets.opencodeLight,
      };

  // Single surface per window (no redundant outer tray box wrapping a bordered inner window).
  // Optically balanced official logos:
  // - claude (24x15 ink): 34px width
  // - codex (18x18 circular ink): 38px in side window, 34px inline
  // - antigravity (22x22 triangular ink): 32px
  // - opencode (full-bleed heavy dark rect): 24x29px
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
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: ${c.canvasBg};
    color: ${c.ink};
    font-family: "Geist", -apple-system, BlinkMacSystemFont, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .canvas {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }
  .stage {
    position: relative;
    flex-shrink: 0;
    width: 1200px;
    height: 432px;
    transform: scale(${scale});
    transform-origin: center center;
  }

  /* Left & right peeking agent windows: single clean surface, zero redundant outer trays or borders */
  .side-window {
    position: absolute;
    top: 12px;
    width: 312px;
    height: 408px;
    border-radius: 24px;
    background: ${c.sideBg};
    box-shadow: ${c.sideShadow};
    overflow: hidden;
  }
  .side-left { left: -74px; }
  .side-right { right: -74px; }

  .side-head {
    height: 70px;
    padding: 0 28px;
    border-bottom: 1px solid ${c.divider};
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .side-head-left { justify-content: flex-end; }
  .side-head-right { justify-content: flex-start; }

  .logo-slot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .logo-codex-lg svg { width: 38px; height: 38px; display: block; }
  .logo-antigravity-lg svg { width: 31px; height: 31px; display: block; }
  .logo-opencode-lg svg { width: 23px; height: 28px; display: block; }

  .side-body {
    padding: 28px;
    display: flex;
    flex-direction: column;
    gap: 26px;
  }
  .skel-group {
    display: flex;
    flex-direction: column;
    gap: 11px;
  }
  .skel-line {
    height: 9px;
    border-radius: 99px;
    background: ${c.skelA};
  }
  .skel-line.soft { background: ${c.skelB}; }

  /* Center hero Claude Code chat window: one clean elevated surface */
  .hero-window {
    position: absolute;
    left: 284px;
    top: 0;
    width: 632px;
    height: 432px;
    border-radius: 26px;
    background: ${c.heroBg};
    box-shadow: ${c.heroShadow};
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .chat-head {
    height: 72px;
    padding: 0 28px;
    border-bottom: 1px solid ${c.divider};
    display: flex;
    align-items: center;
    gap: 14px;
    flex-shrink: 0;
  }
  .logo-claude svg { width: 34px; height: 34px; display: block; }
  .chat-title {
    font-size: 20px;
    font-weight: 590;
    letter-spacing: -0.025em;
    color: ${c.ink};
  }

  .chat-body {
    flex: 1;
    padding: 26px 28px 24px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }

  /* Tinted user chat bubble: fill only, zero border */
  .user-bubble {
    align-self: flex-end;
    padding: 13px 20px;
    border-radius: 18px 18px 5px 18px;
    background: ${c.bubbleBg};
    font-size: 17.5px;
    font-weight: 440;
    line-height: 1.3;
    letter-spacing: -0.015em;
    color: ${c.ink};
  }

  /* Lifted inline Ennodia tool card: elevation only, crisp cobalt arrow showing delegation */
  .tool-card {
    height: 66px;
    padding: 0 14px 0 22px;
    border-radius: 17px;
    background: ${c.toolBg};
    box-shadow: ${c.toolShadow};
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
  }
  .tool-left {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .ennodia-mark {
    width: 98px;
    height: 21px;
    color: ${c.ink};
    display: flex;
    align-items: center;
  }
  .ennodia-mark svg {
    width: 100%;
    height: 100%;
    display: block;
  }
  .tool-arrow {
    color: ${c.arrow};
    display: inline-flex;
    align-items: center;
  }
  .tool-agent {
    display: flex;
    align-items: center;
    gap: 9px;
    font-size: 18px;
    font-weight: 550;
    letter-spacing: -0.015em;
    color: ${c.subtleInk};
  }
  .logo-codex-inline svg { width: 34px; height: 34px; display: block; }

  /* Golden returned badge: vibrant gradient + warm glow only, zero outline border */
  .status-pill {
    height: 36px;
    padding: 0 15px 0 13px;
    border-radius: 999px;
    background: linear-gradient(180deg, #ffe24a 0%, #ffc41f 100%);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55), 0 4px 12px -2px rgba(217, 155, 0, 0.34);
    color: #111827;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 14.5px;
    font-weight: 560;
    letter-spacing: -0.01em;
    white-space: nowrap;
  }

  .reply-row {
    display: flex;
    align-items: stretch;
    gap: 16px;
    padding: 2px 4px;
  }
  .quote-bar {
    width: 3.5px;
    border-radius: 99px;
    background: ${c.quoteBar};
    flex-shrink: 0;
  }
  .reply-text {
    font-size: 18px;
    font-weight: 430;
    line-height: 1.42;
    letter-spacing: -0.015em;
    color: ${c.ink};
  }

  /* Quiet tinted chat composer well: fill only, modern circular ArrowUp send icon */
  .composer {
    height: 48px;
    padding: 0 8px 0 18px;
    border-radius: 15px;
    background: ${c.composerBg};
    display: flex;
    align-items: center;
    justify-content: flex-end;
  }
  .send-circle {
    width: 32px;
    height: 32px;
    border-radius: 999px;
    background: ${c.sendBg};
    display: flex;
    align-items: center;
    justify-content: center;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="stage">
      <!-- Left peeking agent window: Codex -->
      <div class="side-window side-left">
        <div class="side-head side-head-left">
          <span class="logo-slot logo-codex-lg">${assets.codexLeft}</span>
        </div>
        <div class="side-body">
          <div class="skel-group">
            <div class="skel-line" style="width: 78%;"></div>
            <div class="skel-line soft" style="width: 92%;"></div>
            <div class="skel-line" style="width: 68%;"></div>
            <div class="skel-line soft" style="width: 84%;"></div>
          </div>
          <div class="skel-group">
            <div class="skel-line soft" style="width: 72%;"></div>
            <div class="skel-line" style="width: 88%;"></div>
            <div class="skel-line soft" style="width: 58%;"></div>
          </div>
        </div>
      </div>

      <!-- Center active chat window: Claude Code + inline Ennodia -->
      <div class="hero-window">
        <div class="chat-head">
          <span class="logo-slot logo-claude">${assets.claude}</span>
          <span class="chat-title">Claude Code</span>
        </div>

        <div class="chat-body">
          <div class="user-bubble">Get Codex’s opinion on this patch</div>

          <div class="tool-card">
            <div class="tool-left">
              <span class="ennodia-mark">${assets.logo}</span>
              <span class="tool-arrow" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>
                </svg>
              </span>
              <span class="tool-agent">
                <span class="logo-slot logo-codex-inline">${assets.codexInline}</span>
                <span>Codex</span>
              </span>
            </div>
            <span class="status-pill">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#111827" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M20 6 9 17l-5-5"/>
              </svg>
              Returned
            </span>
          </div>

          <div class="reply-row">
            <span class="quote-bar" aria-hidden="true"></span>
            <p class="reply-text">A long patch can lose its beginning without warning.</p>
          </div>

          <div class="composer" aria-hidden="true">
            <span class="send-circle">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${c.sendStroke}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                <path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>
              </svg>
            </span>
          </div>
        </div>
      </div>

      <!-- Right peeking agent window: Antigravity + OpenCode -->
      <div class="side-window side-right">
        <div class="side-head side-head-right">
          <span class="logo-slot logo-antigravity-lg">${assets.antigravity}</span>
          <span class="logo-slot logo-opencode-lg">${c.opencode}</span>
        </div>
        <div class="side-body">
          <div class="skel-group">
            <div class="skel-line" style="width: 64%;"></div>
            <div class="skel-line soft" style="width: 86%;"></div>
            <div class="skel-line" style="width: 74%;"></div>
          </div>
          <div class="skel-group">
            <div class="skel-line soft" style="width: 82%;"></div>
            <div class="skel-line" style="width: 66%;"></div>
            <div class="skel-line soft" style="width: 76%;"></div>
            <div class="skel-line soft" style="width: 52%;"></div>
          </div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}
