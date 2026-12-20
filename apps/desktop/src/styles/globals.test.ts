import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const globalsCss = readFileSync(resolve(__dirname, "./globals.css"), "utf8");

function readCssBlock(selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const block = globalsCss.match(
    new RegExp(`${escapedSelector} \\{(?<body>[\\s\\S]*?)\\n\\}`),
  )?.groups?.body;

  expect(block).toBeDefined();

  return block ?? "";
}

function readToken(blockSelector: ":root" | ".dark", tokenName: string) {
  const block = readCssBlock(blockSelector);

  return block?.match(new RegExp(`${tokenName}: (?<value>[^;]+);`))?.groups
    ?.value;
}

describe("globals.css", () => {
  it("locks document scrolling to app-owned scroll regions", () => {
    expect(globalsCss).toContain("html,");
    expect(globalsCss).toContain("body,");
    expect(globalsCss).toContain("#root {");
    expect(globalsCss).toContain("height: 100%;");
    expect(globalsCss).toContain("min-height: 0;");
    expect(globalsCss).toContain("overflow: hidden;");
  });

  it("uses a clean white desktop palette with a branded content surface", () => {
    expect(globalsCss).toContain("--background: #FFFFFF;");
    expect(globalsCss).toContain("--card: #FFFFFF;");
    expect(globalsCss).toContain("--muted: oklch(0.945 0.005 250);");
    expect(globalsCss).toContain("--border: #E4E6EB;");
    expect(globalsCss).toContain("--sidebar: #F6F7F9;");
    expect(readCssBlock(".vaak-content-surface")).toContain(
      "background: var(--background);",
    );
  });

  it("uses coral accents with contrasting foregrounds for each theme", () => {
    expect(readToken(":root", "--primary")).toBe("#B94328");
    expect(readToken(":root", "--primary-foreground")).toBe("#FFFFFF");
    expect(readToken(".dark", "--primary")).toBe("#FF977D");
    expect(readToken(".dark", "--primary-foreground")).toBe("#29120C");
  });

  it("defines a dark neutral shell that follows the dark background token", () => {
    const darkSurface = readCssBlock(".dark .vaak-content-surface");

    expect(globalsCss).toContain("--background: #14171C;");
    expect(globalsCss).toContain("--card: #191D23;");
    expect(globalsCss).toContain("--sidebar: #101318;");
    expect(darkSurface).toContain("background: var(--background);");
    expect(darkSurface).not.toContain("#ffffff");
    expect(darkSurface).not.toContain("#f8fafc");
    expect(darkSurface).not.toContain("#f1f6f8");
  });

  it("defines the shared branded scrollbar rules with stable idle visibility", () => {
    expect(globalsCss).toContain("--scrollbar-size: 0.7rem;");
    expect(globalsCss).toContain("--scrollbar-thumb: color-mix(in oklch, var(--foreground) 24%, transparent);");
    expect(globalsCss).toContain(".vaak-scroll-area {");
    expect(globalsCss).toContain("scrollbar-width: thin;");
    expect(globalsCss).toContain("scrollbar-color: transparent transparent;");
    expect(globalsCss).toContain(".vaak-scroll-area[data-scrollbar-visibility=\"visible\"],");
    expect(globalsCss).toContain(".vaak-scroll-area:focus-visible,");
    expect(globalsCss).toContain(".vaak-scroll-area::-webkit-scrollbar {");
    expect(globalsCss).toContain("width: var(--scrollbar-size);");
    expect(globalsCss).toContain("height: var(--scrollbar-size);");
    expect(readCssBlock(".vaak-scroll-area::-webkit-scrollbar")).not.toContain(
      "width: 0;",
    );
    expect(readCssBlock(".vaak-scroll-area::-webkit-scrollbar")).not.toContain(
      "height: 0;",
    );
  });
});
