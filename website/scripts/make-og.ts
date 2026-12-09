// Renders Ennodia's OpenGraph card (1200x630), optional GitHub social preview
// (1280x640), and README handoff diagrams (light and dark) with headless Chrome.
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

const logoSvg = await readSvg("docs/assets/logo.svg");
const claudeSvg = await readSvg("docs/assets/agents/claudecode-color.svg");
const codexSvg = await readSvg("docs/assets/agents/codex-transparent.svg");
const opencodeLightSvg = await readSvg("docs/assets/agents/opencode-light.svg");
const opencodeDarkSvg = await readSvg("docs/assets/agents/opencode-dark.svg");
const antigravitySvg = await readSvg("docs/assets/agents/antigravity-color.svg");
const kiloSvg = await readSvg("docs/assets/agents/kilocode.svg");
const kiroSvg = await readSvg("docs/assets/agents/kiro-color.svg");
const clineSvg = await readSvg("docs/assets/agents/cline.svg");
const hermesSvg = await readSvg("docs/assets/agents/hermesagent.svg");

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
  height: 326,
  outWidth: 2000,
  outHeight: 652,
  outPath: path.join(repoRoot, "docs", "assets", "handoff-light.png"),
});

await renderPng({
  html: buildHandoffHtml({ theme: "dark" }),
  width: 1000,
  height: 326,
  outWidth: 2000,
  outHeight: 652,
  outPath: path.join(repoRoot, "docs", "assets", "handoff-dark.png"),
});

async function readSvg(relPath: string): Promise<string> {
  return (await readFile(path.join(repoRoot, relPath), "utf8")).trim();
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

function buildOgHtml({ width, height }: { width: number; height: number }): string {
  const padX = width >= 1280 ? 84 : 68;
  const padY = 64;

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
    background: #f6f4ee;
    color: #000000;
    font-family: "Geist", -apple-system, BlinkMacSystemFont, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .canvas {
    width: 100%;
    height: 100%;
    padding: ${padY}px ${padX}px;
    display: grid;
    grid-template-columns: 1fr 440px;
    gap: 52px;
    align-items: stretch;
  }
  .copy {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .wordmark {
    display: block;
    width: 150px;
    height: 32px;
    margin-top: 14px;
  }
  .wordmark svg {
    width: 100%;
    height: 100%;
    display: block;
  }
  .hero {
    display: flex;
    flex-direction: column;
    gap: 22px;
  }
  h1 {
    font-size: 53px;
    font-weight: 450;
    line-height: 1.06;
    letter-spacing: -0.04em;
    color: #000000;
  }
  .sub {
    font-size: 20px;
    font-weight: 400;
    line-height: 1.44;
    color: #525252;
    max-width: 500px;
  }
  .footer-bar {
    display: flex;
    align-items: center;
    gap: 20px;
  }
  .cmd {
    display: inline-flex;
    align-items: center;
    background: #fffefa;
    border: 1px solid #d8dad0;
    padding: 12px 18px;
    font-family: "Martian Mono", monospace;
    font-size: 15px;
    color: #000000;
    letter-spacing: -0.01em;
  }
  .meta {
    font-family: "Martian Mono", monospace;
    font-size: 12.5px;
    color: #4b5842;
    letter-spacing: 0.01em;
  }

  .diagram {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    align-items: center;
  }
  .graph {
    position: relative;
    width: 440px;
    height: 446px;
  }
  .paths {
    position: absolute;
    inset: 0;
    width: 440px;
    height: 446px;
    overflow: visible;
  }
  .node {
    position: absolute;
    background: #fffefa;
    border: 1px solid #d8dad0;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .node-host {
    top: 0;
    left: 112px;
    width: 216px;
    height: 62px;
    gap: 12px;
    padding: 0 20px;
  }
  .node-host .icon {
    width: 24px;
    height: 24px;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .node-host .icon svg {
    width: 100%;
    height: 100%;
    display: block;
  }
  .node-host .name {
    font-size: 17px;
    font-weight: 500;
    letter-spacing: -0.02em;
    color: #000;
  }
  .mcp-pill {
    position: absolute;
    top: 94px;
    left: 147px;
    width: 146px;
    height: 30px;
    background: #f6f4ee;
    border: 1px solid #4b5842;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: "Martian Mono", monospace;
    font-size: 11.5px;
    color: #2c3625;
    letter-spacing: 0.02em;
  }
  .worker {
    top: 174px;
    width: 136px;
    height: 116px;
    flex-direction: column;
    gap: 8px;
    padding: 15px 10px;
    text-align: center;
  }
  .worker-1 { left: 0; }
  .worker-2 { left: 152px; }
  .worker-3 { left: 304px; }
  .worker .icon {
    width: 28px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .worker .icon svg {
    width: 100%;
    height: 100%;
    display: block;
  }
  .worker-2 .icon svg {
    width: 22px;
    height: 27px;
  }
  .worker .name {
    font-size: 15px;
    font-weight: 500;
    letter-spacing: -0.015em;
    color: #000;
    line-height: 1.1;
  }
  .worker .cli {
    font-family: "Martian Mono", monospace;
    font-size: 10.5px;
    color: #666;
    line-height: 1;
  }
  .node-return {
    top: 382px;
    left: 96px;
    width: 248px;
    height: 60px;
    border: 1.5px solid #4b5842;
    flex-direction: column;
    gap: 3px;
  }
  .node-return .title {
    font-size: 15.5px;
    font-weight: 500;
    color: #2c3625;
    letter-spacing: -0.015em;
  }
  .node-return .detail {
    font-family: "Martian Mono", monospace;
    font-size: 10.5px;
    color: #55614c;
  }
  .more-agents {
    display: flex;
    align-items: center;
    gap: 10px;
    font-family: "Martian Mono", monospace;
    font-size: 11.5px;
    color: #666;
    height: 44px;
  }
  .more-icons {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: #262626;
  }
  .more-icons .mini {
    width: 15px;
    height: 15px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .more-icons .mini svg {
    width: 100%;
    height: 100%;
    display: block;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="copy">
      <div class="wordmark">${logoSvg}</div>
      <div class="hero">
        <h1>Keep your favorite agent.<br>Bring in the others</h1>
        <p class="sub">Local MCP server connecting Claude Code, Codex, OpenCode, Antigravity, and other CLI agents.</p>
      </div>
      <div class="footer-bar">
        <span class="cmd">npx -y ennodia</span>
        <span class="meta">MIT license</span>
      </div>
    </div>

    <div class="diagram">
      <div class="graph">
        <svg class="paths" viewBox="0 0 440 446" fill="none" aria-hidden="true">
          <!-- Host down to Ennodia MCP -->
          <path d="M220 62 L220 94" stroke="#4b5842" stroke-width="2"/>
          <!-- Fan out to 3 workers -->
          <path d="M220 124 C220 150 68 142 68 172" stroke="#4b5842" stroke-width="2"/>
          <path d="M220 124 L220 172" stroke="#4b5842" stroke-width="2"/>
          <path d="M220 124 C220 150 372 142 372 172" stroke="#4b5842" stroke-width="2"/>
          <!-- Down arrows into workers -->
          <path d="M64 166 L68 172 L72 166" stroke="#4b5842" stroke-width="2" stroke-linecap="square"/>
          <path d="M216 166 L220 172 L224 166" stroke="#4b5842" stroke-width="2" stroke-linecap="square"/>
          <path d="M368 166 L372 172 L376 166" stroke="#4b5842" stroke-width="2" stroke-linecap="square"/>
          <!-- Converge to Compare & return -->
          <path d="M68 290 C68 338 220 330 220 380" stroke="#4b5842" stroke-width="2"/>
          <path d="M220 290 L220 380" stroke="#4b5842" stroke-width="2"/>
          <path d="M372 290 C372 338 220 330 220 380" stroke="#4b5842" stroke-width="2"/>
          <path d="M216 374 L220 380 L224 374" stroke="#4b5842" stroke-width="2" stroke-linecap="square"/>
        </svg>

        <div class="node node-host">
          <span class="icon">${claudeSvg}</span>
          <span class="name">Claude Code</span>
        </div>

        <div class="mcp-pill">Ennodia MCP</div>

        <div class="node worker worker-1">
          <span class="icon">${codexSvg}</span>
          <span class="name">Codex</span>
          <span class="cli">codex exec</span>
        </div>

        <div class="node worker worker-2">
          <span class="icon">${opencodeLightSvg}</span>
          <span class="name">OpenCode</span>
          <span class="cli">opencode run</span>
        </div>

        <div class="node worker worker-3">
          <span class="icon">${antigravitySvg}</span>
          <span class="name">Antigravity</span>
          <span class="cli">agy</span>
        </div>

        <div class="node node-return">
          <span class="title">Compare &amp; return</span>
          <span class="detail">Judge and Result Advisor</span>
        </div>
      </div>

      <div class="more-agents">
        <span class="more-icons">
          <span class="mini">${kiloSvg}</span>
          <span class="mini">${kiroSvg}</span>
          <span class="mini">${clineSvg}</span>
          <span class="mini">${hermesSvg}</span>
        </span>
        <span>+ Kilo, Kiro, Cline, Hermes</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildHandoffHtml({ theme }: { theme: "light" | "dark" }): string {
  const isDark = theme === "dark";
  const palette = isDark
    ? {
        bg: "#0d1117",
        panel: "#141920",
        card: "#161c24",
        border: "#2d3540",
        ink: "#f0f4f8",
        subtle: "#96a2b0",
        muted: "#84909e",
        olive: "#93b07f",
        oliveSoft: "#a9c297",
        opencode: opencodeDarkSvg,
        miniColor: "#c8d1dc",
      }
    : {
        bg: "#f6f4ee",
        panel: "#f6f4ee",
        card: "#fffefa",
        border: "#d8dad0",
        ink: "#000000",
        subtle: "#555555",
        muted: "#666666",
        olive: "#4b5842",
        oliveSoft: "#4b5842",
        opencode: opencodeLightSvg,
        miniColor: "#262626",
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
    height: 326px;
    overflow: hidden;
    background: ${palette.bg};
    color: ${palette.ink};
    font-family: "Geist", -apple-system, BlinkMacSystemFont, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .frame {
    width: 1000px;
    height: 326px;
    padding: 30px 40px 26px;
    border: 1px solid ${palette.border};
    background: ${palette.panel};
    display: grid;
    grid-template-columns: 284px 232px 324px;
    column-gap: 40px;
    align-items: start;
  }
  .col-label {
    font-family: "Martian Mono", monospace;
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: ${palette.muted};
    margin-bottom: 14px;
  }
  .host-card {
    background: ${palette.card};
    border: 1px solid ${palette.border};
    padding: 20px;
    height: 206px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .host-head {
    display: flex;
    align-items: center;
    gap: 11px;
  }
  .host-head .icon {
    width: 24px;
    height: 24px;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .host-head .icon svg {
    width: 100%;
    height: 100%;
    display: block;
  }
  .host-head .name {
    font-size: 16px;
    font-weight: 500;
    letter-spacing: -0.015em;
  }
  .prompt {
    font-size: 16.5px;
    line-height: 1.44;
    letter-spacing: -0.015em;
    color: ${palette.ink};
  }
  .host-foot {
    font-family: "Martian Mono", monospace;
    font-size: 11px;
    color: ${palette.muted};
  }

  .bridge {
    height: 234px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 40px;
    padding-top: 26px;
  }
  .flow {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .flow-title {
    font-size: 14.5px;
    font-weight: 500;
    color: ${palette.oliveSoft};
    letter-spacing: -0.01em;
    text-align: center;
  }
  .flow-sub {
    font-family: "Martian Mono", monospace;
    font-size: 10.5px;
    color: ${palette.muted};
    text-align: center;
  }
  .arrow-svg {
    width: 232px;
    height: 14px;
    display: block;
  }

  .workers {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .worker-row {
    background: ${palette.card};
    border: 1px solid ${palette.border};
    height: 62px;
    padding: 0 16px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .worker-left {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .worker-left .icon {
    width: 24px;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex: none;
  }
  .worker-left .icon svg {
    width: 100%;
    height: 100%;
    display: block;
  }
  .worker-left .icon-opencode svg {
    width: 19px;
    height: 24px;
  }
  .worker-left .name {
    font-size: 15.5px;
    font-weight: 500;
    letter-spacing: -0.015em;
  }
  .worker-cli {
    font-family: "Martian Mono", monospace;
    font-size: 11.5px;
    color: ${palette.muted};
  }
  .col-foot {
    margin-top: 14px;
    height: 18px;
    display: flex;
    align-items: center;
    gap: 9px;
    font-family: "Martian Mono", monospace;
    font-size: 11px;
    color: ${palette.muted};
    white-space: nowrap;
  }
  .mini-row {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    color: ${palette.miniColor};
  }
  .mini {
    width: 14px;
    height: 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .mini svg {
    width: 100%;
    height: 100%;
    display: block;
  }
</style>
</head>
<body>
  <div class="frame">
    <div>
      <div class="col-label">Your conversation</div>
      <div class="host-card">
        <div class="host-head">
          <span class="icon">${claudeSvg}</span>
          <span class="name">Claude Code</span>
        </div>
        <p class="prompt">“Review this plan through Ennodia.”</p>
        <div class="host-foot">findings return in place</div>
      </div>
      <div class="col-foot">Works in any direction via MCP</div>
    </div>

    <div class="bridge">
      <div class="flow">
        <div class="flow-title">Ennodia MCP</div>
        <svg class="arrow-svg" viewBox="0 0 232 14" fill="none" aria-hidden="true">
          <path d="M2 7 L224 7" stroke="${palette.olive}" stroke-width="2"/>
          <path d="M218 2 L227 7 L218 12" stroke="${palette.olive}" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"/>
        </svg>
        <div class="flow-sub">local stdio, route and budget</div>
      </div>

      <div class="flow">
        <div class="flow-title">Compare &amp; return</div>
        <svg class="arrow-svg" viewBox="0 0 232 14" fill="none" aria-hidden="true">
          <path d="M230 7 L8 7" stroke="${palette.olive}" stroke-width="2"/>
          <path d="M14 2 L5 7 L14 12" stroke="${palette.olive}" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter"/>
        </svg>
        <div class="flow-sub">Judge, Result Advisor, trace</div>
      </div>
    </div>

    <div>
      <div class="col-label">Installed CLI agents</div>
      <div class="workers">
        <div class="worker-row">
          <div class="worker-left">
            <span class="icon">${codexSvg}</span>
            <span class="name">Codex CLI</span>
          </div>
          <span class="worker-cli">codex exec</span>
        </div>
        <div class="worker-row">
          <div class="worker-left">
            <span class="icon icon-opencode">${palette.opencode}</span>
            <span class="name">OpenCode</span>
          </div>
          <span class="worker-cli">opencode run</span>
        </div>
        <div class="worker-row">
          <div class="worker-left">
            <span class="icon">${antigravitySvg}</span>
            <span class="name">Antigravity</span>
          </div>
          <span class="worker-cli">agy</span>
        </div>
      </div>
      <div class="col-foot">
        <span class="mini-row">
          <span class="mini">${kiloSvg}</span>
          <span class="mini">${kiroSvg}</span>
          <span class="mini">${clineSvg}</span>
          <span class="mini">${hermesSvg}</span>
        </span>
        <span>+ Kilo, Kiro, Cline, Hermes</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}
