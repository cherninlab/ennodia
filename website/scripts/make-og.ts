// Renders Ennodia's OpenGraph card (1200x630), optional GitHub social preview
// (1280x640), and README chat-to-agent visual explanations (light and dark)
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

const assets = {
  logo: (await readSvg("docs/assets/logo.svg")).replaceAll('fill="#000"', 'fill="currentColor"'),
  claude: await readSvg("docs/assets/agents/claudecode-color.svg"),
  codex: await readSvg("docs/assets/agents/codex-transparent.svg"),
  antigravity: await readSvg("docs/assets/agents/antigravity-color.svg"),
  opencodeLight: await readSvg("docs/assets/agents/opencode-light.svg"),
  opencodeDark: await readSvg("docs/assets/agents/opencode-dark.svg"),
};

await renderPng({
  html: buildSceneHtml({ width: 1200, height: 630, theme: "light", scale: 1.08 }),
  width: 1200,
  height: 630,
  outWidth: 1200,
  outHeight: 630,
  outPath: path.join(websiteRoot, "public", "og.png"),
});

if (githubOut) {
  await renderPng({
    html: buildSceneHtml({ width: 1280, height: 640, theme: "light", scale: 1.12 }),
    width: 1280,
    height: 640,
    outWidth: 1280,
    outHeight: 640,
    outPath: githubOut,
  });
}

await renderPng({
  html: buildSceneHtml({ width: 1000, height: 430, theme: "light", scale: 0.96 }),
  width: 1000,
  height: 430,
  outWidth: 2000,
  outHeight: 860,
  outPath: path.join(repoRoot, "docs", "assets", "handoff-light.png"),
});

await renderPng({
  html: buildSceneHtml({ width: 1000, height: 430, theme: "dark", scale: 0.96 }),
  width: 1000,
  height: 430,
  outWidth: 2000,
  outHeight: 860,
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

function buildSceneHtml({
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
        bg: "#0d1117",
        card: "#141a22",
        cardBorder: "#2b3442",
        divider: "#232b36",
        ink: "#f0f4f8",
        mutedInk: "#8b97a8",
        bubbleBg: "#1f2733",
        activeOutline: "#e6edf3",
        activeBg: "#171e28",
        mutedBg: "#161c24",
        mutedBorder: "#242c38",
        arrow: "#589bff",
        badgeBorder: "#f0cb2a",
        opencode: assets.opencodeDark,
      }
    : {
        bg: "#f3f3f1",
        card: "#ffffff",
        cardBorder: "#e2e2de",
        divider: "#ecece8",
        ink: "#111111",
        mutedInk: "#6f6f6a",
        bubbleBg: "#f0f0ed",
        activeOutline: "#111111",
        activeBg: "#ffffff",
        mutedBg: "#e9e9e6",
        mutedBorder: "#e2e2de",
        arrow: "#0052d4",
        badgeBorder: "#e4c11a",
        opencode: assets.opencodeLight,
      };

  // Fixed logical stage (944 x 362) scaled proportionally for crisp alignment across all outputs.
  // Exact horizontal centerline: Ennodia tool row (y=164..226, cy=195) === Codex card (y=164..226, cy=195).
  // Exact bottom edge: Chat card (362) === OpenCode card (164 + 62 + 13 + 55 + 13 + 55 = 362).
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
    background: ${c.bg};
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
  }
  .stage {
    position: relative;
    width: 944px;
    height: 362px;
    transform: scale(${scale});
    transform-origin: center center;
  }

  /* Left: real Claude Code chat window */
  .chat-card {
    position: absolute;
    left: 0;
    top: 0;
    width: 556px;
    height: 362px;
    border-radius: 24px;
    background: ${c.card};
    border: 1.5px solid ${c.cardBorder};
    overflow: hidden;
  }
  .chat-head {
    height: 66px;
    padding: 0 26px;
    border-bottom: 1px solid ${c.divider};
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .chat-head .logo {
    width: 26px;
    height: 26px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .chat-head .logo svg {
    width: 26px;
    height: 26px;
    display: block;
  }
  .chat-title {
    font-size: 18px;
    font-weight: 560;
    letter-spacing: -0.02em;
    color: ${c.ink};
  }

  /* User prompt bubble (realistic right-aligned chat bubble) */
  .user-bubble {
    position: absolute;
    right: 26px;
    top: 90px;
    height: 50px;
    padding: 0 20px;
    border-radius: 18px 18px 5px 18px;
    background: ${c.bubbleBg};
    display: inline-flex;
    align-items: center;
    font-size: 18px;
    font-weight: 430;
    letter-spacing: -0.015em;
    color: ${c.ink};
  }

  /* Focal inline Ennodia handoff row inside the chat (y=164..226, cy=195) */
  .handoff-row {
    position: absolute;
    left: 26px;
    right: 26px;
    top: 164px;
    height: 62px;
    padding: 0 18px 0 22px;
    border-radius: 16px;
    background: ${c.activeBg};
    border: 2px solid ${c.activeOutline};
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .ennodia-mark {
    width: 100px;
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
  .returned-pill {
    height: 34px;
    padding: 0 14px 0 12px;
    border-radius: 999px;
    background: #ffe047;
    border: 1.5px solid ${c.badgeBorder};
    color: #111111;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 14.5px;
    font-weight: 550;
    letter-spacing: -0.01em;
  }

  /* Returned reply right inside the same conversation */
  .reply-row {
    position: absolute;
    left: 26px;
    right: 32px;
    top: 254px;
    display: flex;
    align-items: flex-start;
    gap: 14px;
  }
  .reply-logo {
    width: 26px;
    height: 26px;
    margin-top: 2px;
    flex-shrink: 0;
  }
  .reply-logo svg {
    width: 26px;
    height: 26px;
    display: block;
  }
  .reply-text {
    font-size: 19px;
    font-weight: 430;
    line-height: 1.42;
    letter-spacing: -0.015em;
    color: ${c.ink};
  }

  /* Center: one horizontal cobalt bidirectional connector cleanly between cards at y=195 */
  .connector {
    position: absolute;
    left: 556px;
    top: 175px;
    width: 132px;
    height: 40px;
    pointer-events: none;
    overflow: visible;
  }

  /* Right: local agents stack (top aligned at y=164, bottom aligned at y=362) */
  .agents {
    position: absolute;
    right: 0;
    top: 164px;
    width: 256px;
    display: flex;
    flex-direction: column;
    gap: 13px;
  }
  .agent {
    border-radius: 16px;
    padding: 0 20px;
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .agent-active {
    height: 62px;
    background: ${c.activeBg};
    border: 2px solid ${c.activeOutline};
    color: ${c.ink};
    font-size: 18.5px;
    font-weight: 560;
    letter-spacing: -0.02em;
  }
  .agent-muted {
    height: 55px;
    background: ${c.mutedBg};
    border: 1px solid ${c.mutedBorder};
    color: ${c.mutedInk};
    font-size: 17.5px;
    font-weight: 460;
    letter-spacing: -0.015em;
  }
  .agent-icon {
    width: 26px;
    height: 26px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .agent-icon svg {
    width: 26px;
    height: 26px;
    display: block;
  }
  .agent-muted .agent-icon {
    opacity: 0.82;
  }
  .agent-icon-opencode svg {
    width: 20px;
    height: 24px;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="stage">
      <div class="chat-card">
        <div class="chat-head">
          <span class="logo">${assets.claude}</span>
          <span class="chat-title">Claude Code</span>
        </div>

        <div class="user-bubble">Have Codex review this patch</div>

        <div class="handoff-row">
          <span class="ennodia-mark">${assets.logo}</span>
          <span class="returned-pill">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2.5 7.4 L5.5 10.4 L11.5 3.8" stroke="#111111" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            Returned
          </span>
        </div>

        <div class="reply-row">
          <span class="reply-logo">${assets.claude}</span>
          <p class="reply-text">Codex found that a long patch can lose its beginning without warning.</p>
        </div>
      </div>

      <!-- Crisp horizontal cobalt bidirectional arrow sitting cleanly between cards -->
      <svg class="connector" viewBox="0 0 132 40" fill="none" aria-hidden="true">
        <line x1="16" y1="20" x2="116" y2="20" stroke="${c.arrow}" stroke-width="2.4" stroke-linecap="round"/>
        <path d="M24 12.5 L15.5 20 L24 27.5" stroke="${c.arrow}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M108 12.5 L116.5 20 L108 27.5" stroke="${c.arrow}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>

      <div class="agents">
        <div class="agent agent-active">
          <span class="agent-icon">${assets.codex}</span>
          <span>Codex</span>
        </div>
        <div class="agent agent-muted">
          <span class="agent-icon">${assets.antigravity}</span>
          <span>Antigravity</span>
        </div>
        <div class="agent agent-muted">
          <span class="agent-icon agent-icon-opencode">${c.opencode}</span>
          <span>OpenCode</span>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}
