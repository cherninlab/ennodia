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
  html: buildTriptychHtml({ width: 1080, height: 500, theme: "light", scale: 0.9 }),
  width: 1080,
  height: 500,
  outWidth: 2160,
  outHeight: 1000,
  outPath: path.join(repoRoot, "docs", "assets", "handoff-light.png"),
});

await renderPng({
  html: buildTriptychHtml({ width: 1080, height: 500, theme: "dark", scale: 0.9 }),
  width: 1080,
  height: 500,
  outWidth: 2160,
  outHeight: 1000,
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
        canvasBg: "radial-gradient(ellipse at 50% 0%, #141b26 0%, #0b0f17 75%)",
        trayBg: "linear-gradient(180deg, #1b2433 0%, #131a26 100%)",
        trayBorder: "#2d3a4f",
        trayShadow:
          "0 28px 64px -16px rgba(0, 0, 0, 0.65), 0 8px 20px -4px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.08)",
        sideTrayBg: "linear-gradient(180deg, #151c27 0%, #101620 100%)",
        sideTrayBorder: "#232e40",
        sideTrayShadow: "0 18px 40px -14px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.04)",
        windowBg: "linear-gradient(180deg, #171f2c 0%, #121823 100%)",
        windowBorder: "#273245",
        sideWindowBg: "linear-gradient(180deg, #131a24 0%, #0f151e 100%)",
        sideWindowBorder: "#1f2938",
        divider: "#232e40",
        ink: "#f1f5f9",
        subtleInk: "#cbd5e1",
        bubbleBg: "linear-gradient(180deg, #242f42 0%, #1d2636 100%)",
        bubbleBorder: "#303e56",
        toolBg: "linear-gradient(180deg, #1f293a 0%, #18202e 100%)",
        toolBorder: "#35455e",
        toolShadow:
          "0 10px 26px -6px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.07)",
        sep: "#324056",
        quoteBar: "linear-gradient(180deg, #4b91ff 0%, #1e6bff 100%)",
        composerBg: "linear-gradient(180deg, #111722 0%, #151c28 100%)",
        composerBorder: "#283447",
        sendIcon: "#64748b",
        skelA: "#222d3e",
        skelB: "#1b2433",
        opencode: assets.opencodeDark,
      }
    : {
        canvasBg: "radial-gradient(ellipse at 50% 0%, #ffffff 0%, #f3f5f8 68%, #edf1f6 100%)",
        trayBg: "linear-gradient(180deg, #f3f6fa 0%, #e6ebf2 100%)",
        trayBorder: "#cfd7e3",
        trayShadow:
          "0 28px 64px -18px rgba(15, 23, 42, 0.14), 0 8px 22px -6px rgba(15, 23, 42, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.92)",
        sideTrayBg: "linear-gradient(180deg, #f7f9fb 0%, #edf1f6 100%)",
        sideTrayBorder: "#dce2eb",
        sideTrayShadow:
          "0 16px 36px -14px rgba(15, 23, 42, 0.07), inset 0 1px 0 rgba(255, 255, 255, 0.88)",
        windowBg: "linear-gradient(180deg, #ffffff 0%, #f7f9fc 100%)",
        windowBorder: "#e2e7f0",
        sideWindowBg: "linear-gradient(180deg, #ffffff 0%, #f8fafc 100%)",
        sideWindowBorder: "#e6ebf2",
        divider: "#e9edf4",
        ink: "#0f172a",
        subtleInk: "#334155",
        bubbleBg: "linear-gradient(180deg, #eef1f6 0%, #e4e9f1 100%)",
        bubbleBorder: "#dce2ec",
        toolBg: "linear-gradient(180deg, #ffffff 0%, #f8fafd 100%)",
        toolBorder: "#d7dfe9",
        toolShadow:
          "0 10px 26px -6px rgba(15, 23, 42, 0.10), 0 2px 6px -1px rgba(15, 23, 42, 0.05), inset 0 1px 0 rgba(255, 255, 255, 1)",
        sep: "#dbe2ec",
        quoteBar: "linear-gradient(180deg, #2575fc 0%, #0052d4 100%)",
        composerBg: "linear-gradient(180deg, #ffffff 0%, #f8fafc 100%)",
        composerBorder: "#dce3ed",
        sendIcon: "#94a3b8",
        skelA: "#e4e9f0",
        skelB: "#edf1f6",
        opencode: assets.opencodeLight,
      };

  // Symmetrical 1200x456 logical stage:
  // Center hero tray (640px) flanked symmetrically by left & right peeking trays (250px visible each)
  // separated by 30px crisp gutters.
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
    height: 456px;
    transform: scale(${scale});
    transform-origin: center center;
  }

  /* Symmetrical side peeking trays */
  .side-tray {
    position: absolute;
    top: 8px;
    width: 320px;
    height: 440px;
    padding: 18px;
    border-radius: 26px;
    background: ${c.sideTrayBg};
    border: 1px solid ${c.sideTrayBorder};
    box-shadow: ${c.sideTrayShadow};
  }
  .side-tray-left { left: -78px; }
  .side-tray-right { right: -78px; }

  .side-window {
    width: 100%;
    height: 100%;
    border-radius: 18px;
    background: ${c.sideWindowBg};
    border: 1px solid ${c.sideWindowBorder};
    overflow: hidden;
  }
  .side-head {
    height: 70px;
    padding: 0 26px;
    border-bottom: 1px solid ${c.divider};
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .side-head-left { justify-content: flex-end; }
  .side-head-right { justify-content: flex-start; }

  .side-icon {
    width: 38px;
    height: 38px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .side-icon svg {
    width: 36px;
    height: 36px;
    display: block;
  }
  .side-icon-opencode svg {
    width: 28px;
    height: 34px;
  }

  .side-body {
    padding: 28px 26px;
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

  /* Center Hero Tray & Chat Window */
  .hero-tray {
    position: absolute;
    left: 284px;
    top: 0;
    width: 632px;
    height: 456px;
    padding: 20px;
    border-radius: 28px;
    background: ${c.trayBg};
    border: 1.25px solid ${c.trayBorder};
    box-shadow: ${c.trayShadow};
  }
  .hero-window {
    width: 100%;
    height: 100%;
    border-radius: 20px;
    background: ${c.windowBg};
    border: 1px solid ${c.windowBorder};
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .chat-head {
    height: 70px;
    padding: 0 26px;
    border-bottom: 1px solid ${c.divider};
    display: flex;
    align-items: center;
    gap: 14px;
    flex-shrink: 0;
  }
  .claude-icon {
    width: 34px;
    height: 34px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .claude-icon svg {
    width: 34px;
    height: 34px;
    display: block;
  }
  .chat-title {
    font-size: 20px;
    font-weight: 590;
    letter-spacing: -0.025em;
    color: ${c.ink};
  }

  .chat-body {
    flex: 1;
    padding: 24px 26px 22px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }

  .user-bubble {
    align-self: flex-end;
    padding: 13px 20px;
    border-radius: 18px 18px 5px 18px;
    background: ${c.bubbleBg};
    border: 1px solid ${c.bubbleBorder};
    font-size: 17.5px;
    font-weight: 440;
    line-height: 1.3;
    letter-spacing: -0.015em;
    color: ${c.ink};
  }

  /* Lifted tactile inline Ennodia tool card */
  .tool-card {
    height: 64px;
    padding: 0 14px 0 20px;
    border-radius: 16px;
    background: ${c.toolBg};
    border: 1.25px solid ${c.toolBorder};
    box-shadow: ${c.toolShadow};
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
  }
  .tool-left {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .ennodia-mark {
    width: 96px;
    height: 20px;
    color: ${c.ink};
    display: flex;
    align-items: center;
  }
  .ennodia-mark svg {
    width: 100%;
    height: 100%;
    display: block;
  }
  .tool-sep {
    width: 1px;
    height: 26px;
    background: ${c.sep};
  }
  .tool-agent {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 17.5px;
    font-weight: 540;
    letter-spacing: -0.015em;
    color: ${c.subtleInk};
  }
  .tool-agent-icon {
    width: 32px;
    height: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .tool-agent-icon svg {
    width: 32px;
    height: 32px;
    display: block;
  }

  .status-pill {
    height: 36px;
    padding: 0 15px 0 12px;
    border-radius: 999px;
    background: linear-gradient(180deg, #ffe24a 0%, #ffc41f 100%);
    border: 1px solid #e2ab12;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.5), 0 2px 8px rgba(217, 155, 0, 0.22);
    color: #111827;
    display: inline-flex;
    align-items: center;
    gap: 7px;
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

  /* Authentic quiet bottom chat composer */
  .composer {
    height: 46px;
    padding: 0 16px;
    border-radius: 14px;
    background: ${c.composerBg};
    border: 1px solid ${c.composerBorder};
    display: flex;
    align-items: center;
    justify-content: flex-end;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="stage">
      <!-- Left peeking agent window: Codex -->
      <div class="side-tray side-tray-left">
        <div class="side-window">
          <div class="side-head side-head-left">
            <span class="side-icon">${assets.codexLeft}</span>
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
      </div>

      <!-- Center active chat window: Claude Code + inline Ennodia -->
      <div class="hero-tray">
        <div class="hero-window">
          <div class="chat-head">
            <span class="claude-icon">${assets.claude}</span>
            <span class="chat-title">Claude Code</span>
          </div>

          <div class="chat-body">
            <div class="user-bubble">Get Codex’s opinion on this patch</div>

            <div class="tool-card">
              <div class="tool-left">
                <span class="ennodia-mark">${assets.logo}</span>
                <span class="tool-sep" aria-hidden="true"></span>
                <span class="tool-agent">
                  <span class="tool-agent-icon">${assets.codexInline}</span>
                  <span>Codex</span>
                </span>
              </div>
              <span class="status-pill">
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <circle cx="8" cy="8" r="6.75" stroke="#111827" stroke-width="1.5"/>
                  <path d="M5.2 8.2 L7.1 10.1 L10.9 6.1" stroke="#111827" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
                Returned
              </span>
            </div>

            <div class="reply-row">
              <span class="quote-bar" aria-hidden="true"></span>
              <p class="reply-text">A long patch can lose its beginning without warning.</p>
            </div>

            <div class="composer" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
                <path d="M3.2 4.2 L16.8 10 L3.2 15.8 L5.6 10 Z" fill="${c.sendIcon}"/>
              </svg>
            </div>
          </div>
        </div>
      </div>

      <!-- Right peeking agent window: Antigravity + OpenCode -->
      <div class="side-tray side-tray-right">
        <div class="side-window">
          <div class="side-head side-head-right">
            <span class="side-icon">${assets.antigravity}</span>
            <span class="side-icon side-icon-opencode">${c.opencode}</span>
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
              <div class="skel-line" style="width: 52%;"></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}
