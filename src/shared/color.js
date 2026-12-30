(function (root) {
  "use strict";

  const MEDIA_TAGS = new Set([
    "IMG",
    "VIDEO",
    "PICTURE",
    "CANVAS",
    "IFRAME",
    "AUDIO",
    "SOURCE",
    "TRACK",
    "OBJECT",
    "EMBED",
  ]);

  const STRUCTURAL_TAGS = new Set([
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
  ]);

  function clampChannel(value) {
    return Math.min(255, Math.max(0, Math.round(value)));
  }

  function parseCssColor(cssValue) {
    if (typeof cssValue !== "string") return null;
    const input = cssValue.trim().toLowerCase();
    if (!input) return null;
    if (input === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

    const match = input.match(/^(rgb|rgba)\((.*)\)$/);
    if (!match) return null;
    const body = match[2].trim();
    if (!body) return null;

    let parts;
    let alpha = 1;
    if (body.includes("/")) {
      const [channels, alphaPart] = body.split("/");
      if (!alphaPart || alphaPart.includes("/")) return null;
      parts = channels.trim().split(/\s+/).filter(Boolean);
      const a = alphaPart.trim();
      alpha = a.endsWith("%") ? parseFloat(a) / 100 : parseFloat(a);
      if (Number.isNaN(alpha)) return null;
    } else if (body.includes(",")) {
      parts = body.split(",").map((p) => p.trim());
      if (parts.length === 4) {
        const a = parts.pop();
        alpha = a.endsWith("%") ? parseFloat(a) / 100 : parseFloat(a);
        if (Number.isNaN(alpha)) return null;
      }
    } else {
      parts = body.split(/\s+/).filter(Boolean);
    }

    if (parts.length !== 3) return null;
    const channels = parts.map((p) => {
      if (p.endsWith("%")) {
        const n = parseFloat(p);
        return Number.isNaN(n) ? NaN : (n * 255) / 100;
      }
      const n = parseFloat(p);
      return Number.isNaN(n) || /[a-z%]/.test(p) ? NaN : n;
    });
    if (channels.some((n) => Number.isNaN(n))) return null;

    return {
      r: clampChannel(channels[0]),
      g: clampChannel(channels[1]),
      b: clampChannel(channels[2]),
      a: Math.min(1, Math.max(0, alpha)),
    };
  }

  function relativeLuminance(r, g, b) {
    const linear = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  }

  function rgbToHsl(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l };

    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === rn) {
      h = (gn - bn) / d + (gn < bn ? 6 : 0);
    } else if (max === gn) {
      h = (bn - rn) / d + 2;
    } else {
      h = (rn - gn) / d + 4;
    }
    return { h: h * 60, s, l };
  }

  function contrastRatio(lum1, lum2) {
    return (
      (Math.max(lum1, lum2) + 0.05) / (Math.min(lum1, lum2) + 0.05)
    );
  }

  function luminanceOf(parsed) {
    return relativeLuminance(parsed.r, parsed.g, parsed.b);
  }

  function isNativeDarkSample(sample) {
    const { htmlBg, bodyBg, bodyColor, metaColorScheme } = sample || {};
    const bodyBgParsed = parseCssColor(bodyBg);
    const htmlBgParsed = parseCssColor(htmlBg);
    const bodyColorParsed = parseCssColor(bodyColor);

    let effectiveBg = null;
    if (bodyBgParsed && bodyBgParsed.a >= 0.5) effectiveBg = bodyBgParsed;
    else if (htmlBgParsed && htmlBgParsed.a >= 0.5) effectiveBg = htmlBgParsed;

    if (effectiveBg) {
      if (luminanceOf(effectiveBg) <= 0.12) {
        if (!bodyColorParsed || luminanceOf(bodyColorParsed) >= 0.25) {
          return true;
        }
      }
      return false;
    }

    const meta = typeof metaColorScheme === "string"
      ? metaColorScheme.toLowerCase()
      : "";
    if (
      meta.includes("dark") &&
      bodyColorParsed &&
      luminanceOf(bodyColorParsed) >= 0.35
    ) {
      return true;
    }
    return false;
  }

  function classifyBackground(cssColor, tagName) {
    const parsed = parseCssColor(cssColor);
    if (!parsed || parsed.a < 0.25) return null;

    const lum = luminanceOf(parsed);
    const hsl = rgbToHsl(parsed.r, parsed.g, parsed.b);

    if (hsl.s >= 0.28 && lum <= 0.78) return null;

    const tag = typeof tagName === "string" ? tagName.toUpperCase() : "";
    // PLAN's 0.85 base threshold contradicts its own explicit cases
    // (#f3f4f6 lum 0.904 and #eef6ff lum 0.913 must be "surface");
    // 0.94 keeps #f8f9fa (0.946) as "base" while honoring those cases.
    if (lum >= 0.94) {
      return STRUCTURAL_TAGS.has(tag) ? "surface" : "base";
    }
    if (lum >= 0.4 && hsl.s < 0.28) return "surface";
    if (lum > 0.78) return "surface";
    return null;
  }

  function classifyTextColor(cssColor, isLink) {
    const parsed = parseCssColor(cssColor);
    if (!parsed || parsed.a < 0.25) return null;

    const lum = luminanceOf(parsed);
    const hsl = rgbToHsl(parsed.r, parsed.g, parsed.b);

    if (isLink) {
      return lum < 0.25 ? "link" : null;
    }
    if (lum < 0.3 && hsl.s < 0.35) return "primary";
    if (lum < 0.18) return "primary";
    return null;
  }

  function classifyBorderColor(cssColor, borderWidthPx) {
    if (!(borderWidthPx > 0)) return null;
    const parsed = parseCssColor(cssColor);
    if (!parsed || parsed.a < 0.25) return null;

    const lum = luminanceOf(parsed);
    const hsl = rgbToHsl(parsed.r, parsed.g, parsed.b);
    if (hsl.s < 0.25 && (lum > 0.55 || lum < 0.04)) return "subtle";
    return null;
  }

  function decideElementAttributes(snapshot) {
    const none = { surface: null, text: null, border: null, svg: null };
    if (!snapshot || typeof snapshot !== "object") return { ...none };

    const tagName =
      typeof snapshot.tagName === "string"
        ? snapshot.tagName.toUpperCase()
        : "";

    if (MEDIA_TAGS.has(tagName)) return { ...none };

    if (tagName === "SVG") {
      if (snapshot.isSmallSvg && snapshot.svgFillOrColor) {
        const parsed = parseCssColor(snapshot.svgFillOrColor);
        if (
          parsed &&
          parsed.a >= 0.3 &&
          luminanceOf(parsed) < 0.15 &&
          rgbToHsl(parsed.r, parsed.g, parsed.b).s < 0.3
        ) {
          return { surface: null, text: null, border: null, svg: "light" };
        }
      }
      return { ...none };
    }

    if (snapshot.hasBackgroundImage === true) return { ...none };

    return {
      surface: classifyBackground(snapshot.bgColor, tagName),
      text: classifyTextColor(snapshot.textColor, snapshot.isLink),
      border: classifyBorderColor(
        snapshot.borderColor,
        snapshot.borderWidthPx,
      ),
      svg: null,
    };
  }

  const api = {
    parseCssColor,
    relativeLuminance,
    rgbToHsl,
    contrastRatio,
    isNativeDarkSample,
    classifyBackground,
    classifyTextColor,
    classifyBorderColor,
    decideElementAttributes,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.TrulyDark = Object.assign(root.TrulyDark || {}, api);
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
