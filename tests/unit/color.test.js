"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const {
  parseCssColor,
  relativeLuminance,
  rgbToHsl,
  contrastRatio,
  isNativeDarkSample,
  classifyBackground,
  classifyTextColor,
  classifyBorderColor,
  decideElementAttributes,
} = require("../../src/shared/color.js");

const ALL_NULL = { surface: null, text: null, border: null, svg: null };

function elementSnapshot(overrides = {}) {
  return {
    tagName: "DIV",
    bgColor: "rgb(255, 255, 255)",
    textColor: "rgb(17, 24, 39)",
    borderColor: "rgb(229, 231, 235)",
    borderWidthPx: 1,
    hasBackgroundImage: false,
    isLink: false,
    isSmallSvg: false,
    svgFillOrColor: null,
    ...overrides,
  };
}

// parseCssColor

test("parseCssColor parses comma rgb()", () => {
  assert.deepEqual(parseCssColor("rgb(10, 20, 30)"), { r: 10, g: 20, b: 30, a: 1 });
  assert.deepEqual(parseCssColor("rgb(255, 255, 255)"), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseCssColor("rgb(0, 0, 0)"), { r: 0, g: 0, b: 0, a: 1 });
});

test("parseCssColor parses comma rgba() with alpha", () => {
  assert.deepEqual(parseCssColor("rgba(10, 20, 30, 0.5)"), { r: 10, g: 20, b: 30, a: 0.5 });
  assert.deepEqual(parseCssColor("rgba(0, 0, 0, 0)"), { r: 0, g: 0, b: 0, a: 0 });
});

test("parseCssColor parses space-separated rgb() with slash alpha", () => {
  assert.deepEqual(parseCssColor("rgb(10 20 30 / 0.5)"), { r: 10, g: 20, b: 30, a: 0.5 });
});

test("parseCssColor parses rgb(255 255 255 / 0.5)", () => {
  assert.deepEqual(parseCssColor("rgb(255 255 255 / 0.5)"), { r: 255, g: 255, b: 255, a: 0.5 });
});

test("parseCssColor parses transparent keyword", () => {
  assert.deepEqual(parseCssColor("transparent"), { r: 0, g: 0, b: 0, a: 0 });
});

test("parseCssColor returns null for invalid input", () => {
  for (const value of ["", "banana", "rgb(1, 2)", "rgb(a, b, c)", null, undefined]) {
    assert.strictEqual(parseCssColor(value), null, `expected null for ${String(value)}`);
  }
});

test("parseCssColor keeps alpha at exact 0 and 1 edges", () => {
  assert.deepEqual(parseCssColor("rgba(255, 255, 255, 1)"), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseCssColor("rgba(255, 255, 255, 0)"), { r: 255, g: 255, b: 255, a: 0 });
});

// relativeLuminance

test("relativeLuminance is 0 for pure black", () => {
  assert.strictEqual(relativeLuminance(0, 0, 0), 0);
});

test("relativeLuminance is 1 for pure white", () => {
  assert.ok(Math.abs(relativeLuminance(255, 255, 255) - 1) < 1e-9);
});

test("relativeLuminance approximates mid-gray", () => {
  assert.ok(Math.abs(relativeLuminance(128, 128, 128) - 0.2159) < 0.01);
});

test("relativeLuminance matches WCAG channel weights for pure colors", () => {
  assert.ok(Math.abs(relativeLuminance(255, 0, 0) - 0.2126) < 1e-9);
  assert.ok(Math.abs(relativeLuminance(0, 255, 0) - 0.7152) < 1e-9);
  assert.ok(Math.abs(relativeLuminance(0, 0, 255) - 0.0722) < 1e-9);
});

// rgbToHsl

test("rgbToHsl converts pure red, green, and blue", () => {
  const red = rgbToHsl(255, 0, 0);
  assert.ok(Math.abs(red.h - 0) < 1e-9);
  assert.ok(Math.abs(red.s - 1) < 1e-9);
  assert.ok(Math.abs(red.l - 0.5) < 1e-9);

  const green = rgbToHsl(0, 255, 0);
  assert.ok(Math.abs(green.h - 120) < 1e-9);
  assert.ok(Math.abs(green.s - 1) < 1e-9);
  assert.ok(Math.abs(green.l - 0.5) < 1e-9);

  const blue = rgbToHsl(0, 0, 255);
  assert.ok(Math.abs(blue.h - 240) < 1e-9);
  assert.ok(Math.abs(blue.s - 1) < 1e-9);
  assert.ok(Math.abs(blue.l - 0.5) < 1e-9);
});

test("rgbToHsl sanity for black, white, and gray", () => {
  const black = rgbToHsl(0, 0, 0);
  assert.ok(black.h >= 0 && black.h < 360);
  assert.strictEqual(black.s, 0);
  assert.strictEqual(black.l, 0);

  const white = rgbToHsl(255, 255, 255);
  assert.ok(white.h >= 0 && white.h < 360);
  assert.strictEqual(white.s, 0);
  assert.strictEqual(white.l, 1);

  const gray = rgbToHsl(128, 128, 128);
  assert.ok(gray.h >= 0 && gray.h < 360);
  assert.strictEqual(gray.s, 0);
  assert.ok(Math.abs(gray.l - 0.502) < 0.01);
});

// contrastRatio

test("contrastRatio of black vs white luminance is 21", () => {
  assert.ok(Math.abs(contrastRatio(0, 1) - 21) < 1e-9);
  assert.ok(
    Math.abs(
      contrastRatio(relativeLuminance(0, 0, 0), relativeLuminance(255, 255, 255)) - 21,
    ) < 1e-9,
  );
});

test("contrastRatio of identical luminances is 1 and order-independent", () => {
  assert.strictEqual(contrastRatio(0.4, 0.4), 1);
  assert.ok(Math.abs(contrastRatio(0, 1) - contrastRatio(1, 0)) < 1e-9);
});

// isNativeDarkSample

test("isNativeDarkSample detects GitHub-style dark background with light text", () => {
  assert.strictEqual(
    isNativeDarkSample({
      htmlBg: "rgb(13, 17, 23)",
      bodyBg: "rgb(13, 17, 23)",
      bodyColor: "rgb(201, 209, 217)",
      metaColorScheme: "",
    }),
    true,
  );
});

test("isNativeDarkSample rejects white background with black text", () => {
  assert.strictEqual(
    isNativeDarkSample({
      htmlBg: "rgb(255, 255, 255)",
      bodyBg: "rgb(255, 255, 255)",
      bodyColor: "rgb(0, 0, 0)",
      metaColorScheme: "",
    }),
    false,
  );
});

test("isNativeDarkSample detects transparent page with dark meta and light text", () => {
  for (const transparent of ["rgba(0, 0, 0, 0)", "transparent"]) {
    assert.strictEqual(
      isNativeDarkSample({
        htmlBg: transparent,
        bodyBg: transparent,
        bodyColor: "rgb(230, 230, 230)",
        metaColorScheme: "dark",
      }),
      true,
      `expected true for transparent value ${transparent}`,
    );
  }
});

test("isNativeDarkSample rejects transparent page with black text even when meta says dark", () => {
  assert.strictEqual(
    isNativeDarkSample({
      htmlBg: "rgba(0, 0, 0, 0)",
      bodyBg: "rgba(0, 0, 0, 0)",
      bodyColor: "rgb(0, 0, 0)",
      metaColorScheme: "dark",
    }),
    false,
  );
});

test("isNativeDarkSample treats meta light dark as containing dark", () => {
  assert.strictEqual(
    isNativeDarkSample({
      htmlBg: "transparent",
      bodyBg: "transparent",
      bodyColor: "rgb(230, 230, 230)",
      metaColorScheme: "light dark",
    }),
    true,
  );
});

test("isNativeDarkSample rejects dark background with dark text", () => {
  assert.strictEqual(
    isNativeDarkSample({
      htmlBg: "rgb(13, 17, 23)",
      bodyBg: "rgb(13, 17, 23)",
      bodyColor: "rgb(0, 0, 0)",
      metaColorScheme: "",
    }),
    false,
  );
});

test("isNativeDarkSample accepts opaque dark background with missing bodyColor", () => {
  assert.strictEqual(
    isNativeDarkSample({
      htmlBg: "rgb(13, 17, 23)",
      bodyBg: "rgb(13, 17, 23)",
      metaColorScheme: "",
    }),
    true,
  );
  assert.strictEqual(
    isNativeDarkSample({
      htmlBg: "rgb(13, 17, 23)",
      bodyBg: "rgb(13, 17, 23)",
      bodyColor: "",
      metaColorScheme: "",
    }),
    true,
  );
});

test("isNativeDarkSample falls back to htmlBg when bodyBg is transparent", () => {
  assert.strictEqual(
    isNativeDarkSample({
      htmlBg: "rgb(13, 17, 23)",
      bodyBg: "rgba(0, 0, 0, 0)",
      bodyColor: "rgb(230, 230, 230)",
      metaColorScheme: "",
    }),
    true,
  );
});

// classifyBackground

test("classifyBackground returns base for white DIV", () => {
  assert.strictEqual(classifyBackground("rgb(255, 255, 255)", "DIV"), "base");
});

test("classifyBackground returns surface for white structural tags", () => {
  const structural = [
    "HEADER",
    "NAV",
    "ASIDE",
    "FOOTER",
    "DIALOG",
    "TABLE",
    "THEAD",
    "TH",
    "PRE",
    "CODE",
    "BUTTON",
  ];
  for (const tagName of structural) {
    assert.strictEqual(
      classifyBackground("rgb(255, 255, 255)", tagName),
      "surface",
      `expected surface for ${tagName}`,
    );
  }
});

test("classifyBackground returns surface for light gray DIV", () => {
  assert.strictEqual(classifyBackground("rgb(243, 244, 246)", "DIV"), "surface");
});

test("classifyBackground preserves brand blue", () => {
  assert.strictEqual(classifyBackground("rgb(37, 99, 235)", "DIV"), null);
  assert.strictEqual(classifyBackground("rgb(37, 99, 235)", "BUTTON"), null);
});

test("classifyBackground preserves alert red", () => {
  assert.strictEqual(classifyBackground("rgb(220, 38, 38)", "DIV"), null);
});

test("classifyBackground returns null for already dark background", () => {
  assert.strictEqual(classifyBackground("rgb(18, 18, 18)", "DIV"), null);
});

test("classifyBackground returns null for transparent or invalid background", () => {
  assert.strictEqual(classifyBackground("rgba(0, 0, 0, 0)", "DIV"), null);
  assert.strictEqual(classifyBackground("rgba(255, 255, 255, 0.1)", "DIV"), null);
  assert.strictEqual(classifyBackground("banana", "DIV"), null);
});

test("classifyBackground returns surface for very bright pastel", () => {
  assert.strictEqual(classifyBackground("rgb(238, 246, 255)", "DIV"), "surface");
});

// classifyTextColor

test("classifyTextColor returns primary for black text", () => {
  assert.strictEqual(classifyTextColor("rgb(0, 0, 0)", false), "primary");
});

test("classifyTextColor returns primary for dark neutral gray text", () => {
  assert.strictEqual(classifyTextColor("rgb(51, 51, 51)", false), "primary");
  assert.strictEqual(classifyTextColor("rgb(17, 24, 39)", false), "primary");
});

test("classifyTextColor returns link for dark blue link", () => {
  assert.strictEqual(classifyTextColor("rgb(0, 0, 238)", true), "link");
});

test("classifyTextColor returns null for already light text", () => {
  assert.strictEqual(classifyTextColor("rgb(230, 230, 230)", false), null);
});

test("classifyTextColor returns null for bright green accent text", () => {
  assert.strictEqual(classifyTextColor("rgb(34, 197, 94)", false), null);
});

test("classifyTextColor returns null for bright link color", () => {
  assert.strictEqual(classifyTextColor("rgb(96, 165, 250)", true), null);
});

test("classifyTextColor returns null for transparent text", () => {
  assert.strictEqual(classifyTextColor("rgba(0, 0, 0, 0)", false), null);
});

// classifyBorderColor

test("classifyBorderColor returns subtle for light border at width 1", () => {
  assert.strictEqual(classifyBorderColor("rgb(229, 231, 235)", 1), "subtle");
});

test("classifyBorderColor returns null for zero or negative width", () => {
  assert.strictEqual(classifyBorderColor("rgb(229, 231, 235)", 0), null);
  assert.strictEqual(classifyBorderColor("rgb(229, 231, 235)", -1), null);
});

test("classifyBorderColor returns null for saturated border", () => {
  assert.strictEqual(classifyBorderColor("rgb(37, 99, 235)", 1), null);
  assert.strictEqual(classifyBorderColor("rgb(220, 38, 38)", 1), null);
});

test("classifyBorderColor returns subtle for pure black border", () => {
  assert.strictEqual(classifyBorderColor("rgb(0, 0, 0)", 1), "subtle");
});

test("classifyBorderColor returns null for transparent border", () => {
  assert.strictEqual(classifyBorderColor("rgba(229, 231, 235, 0)", 1), null);
});

// decideElementAttributes

test("decideElementAttributes returns all null for media tags", () => {
  const media = ["IMG", "VIDEO", "CANVAS", "PICTURE", "IFRAME", "AUDIO", "SOURCE", "TRACK", "OBJECT", "EMBED"];
  for (const tagName of media) {
    assert.deepEqual(
      decideElementAttributes(elementSnapshot({ tagName })),
      ALL_NULL,
      `expected all null for ${tagName}`,
    );
  }
});

test("decideElementAttributes returns all null when element has background image", () => {
  assert.deepEqual(
    decideElementAttributes(elementSnapshot({ hasBackgroundImage: true })),
    ALL_NULL,
  );
});

test("decideElementAttributes returns light svg for small black svg", () => {
  assert.deepEqual(
    decideElementAttributes(
      elementSnapshot({
        tagName: "SVG",
        isSmallSvg: true,
        svgFillOrColor: "rgb(0, 0, 0)",
      }),
    ),
    { surface: null, text: null, border: null, svg: "light" },
  );
});

test("decideElementAttributes returns all null for large svg", () => {
  assert.deepEqual(
    decideElementAttributes(
      elementSnapshot({
        tagName: "SVG",
        isSmallSvg: false,
        svgFillOrColor: "rgb(0, 0, 0)",
      }),
    ),
    ALL_NULL,
  );
});

test("decideElementAttributes returns all null for colored small svg", () => {
  assert.deepEqual(
    decideElementAttributes(
      elementSnapshot({
        tagName: "SVG",
        isSmallSvg: true,
        svgFillOrColor: "rgb(220, 38, 38)",
      }),
    ),
    ALL_NULL,
  );
});

test("decideElementAttributes returns all null for small svg without opaque dark fill", () => {
  assert.deepEqual(
    decideElementAttributes(
      elementSnapshot({
        tagName: "SVG",
        isSmallSvg: true,
        svgFillOrColor: "rgba(0, 0, 0, 0)",
      }),
    ),
    ALL_NULL,
  );
  assert.deepEqual(
    decideElementAttributes(
      elementSnapshot({
        tagName: "SVG",
        isSmallSvg: true,
        svgFillOrColor: null,
      }),
    ),
    ALL_NULL,
  );
});

test("decideElementAttributes classifies normal DIV white bg, dark text, light border", () => {
  assert.deepEqual(decideElementAttributes(elementSnapshot()), {
    surface: "base",
    text: "primary",
    border: "subtle",
    svg: null,
  });
});
