import type { Config } from "tailwindcss";
import animate from "tailwindcss-animate";

/**
 * Institutional audit terminal tokens.
 *
 * One warm off-white canvas (stone-50), white panels on 1px stone borders, and a
 * single restrained accent (indigo-600). Charts may only appear on `/billing`
 * and `/simulator`; Tremor is pinned to the same stone/indigo palette here so
 * no chart can introduce a blue or green that the rest of the product lacks.
 */
export default {
  /**
   * Dark mode is a class on <html>, set by lib/preferences.ts from the profile
   * menu's theme row. `media` would repaint the terminal whenever the operating
   * system changed, which is not a choice the clerk made here; the class means
   * the palette follows the switch in the menu, and nothing else.
   */
  darkMode: "class",
  content: [
    "./index.html",
    "./src/**/*.{ts,tsx}",
    "./node_modules/@tremor/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        tremor: {
          brand: {
            faint: "#eef2ff",
            muted: "#c7d2fe",
            subtle: "#818cf8",
            DEFAULT: "#4f46e5",
            emphasis: "#4338ca",
            inverted: "#ffffff",
          },
          background: {
            muted: "#fafaf9",
            subtle: "#f5f5f4",
            DEFAULT: "#ffffff",
            emphasis: "#44403c",
          },
          border: { DEFAULT: "#e7e5e4" },
          ring: { DEFAULT: "#e7e5e4" },
          input: { DEFAULT: "#e7e5e4" },
          card: { DEFAULT: "#ffffff" },
          dropdown: { DEFAULT: "#ffffff" },
          subtle: { DEFAULT: "#fafaf9" },
          content: {
            subtle: "#a8a29e",
            DEFAULT: "#78716c",
            emphasis: "#44403c",
            strong: "#1c1917",
            inverted: "#ffffff",
          },
        },
        "dark-tremor": {
          brand: {
            faint: "#eef2ff",
            muted: "#c7d2fe",
            subtle: "#818cf8",
            DEFAULT: "#4f46e5",
            emphasis: "#4338ca",
            inverted: "#ffffff",
          },
          background: {
            muted: "#fafaf9",
            subtle: "#f5f5f4",
            DEFAULT: "#ffffff",
            emphasis: "#44403c",
          },
          border: { DEFAULT: "#e7e5e4" },
          ring: { DEFAULT: "#e7e5e4" },
          input: { DEFAULT: "#e7e5e4" },
          card: { DEFAULT: "#ffffff" },
          dropdown: { DEFAULT: "#ffffff" },
          subtle: { DEFAULT: "#fafaf9" },
          content: {
            subtle: "#a8a29e",
            DEFAULT: "#78716c",
            emphasis: "#44403c",
            strong: "#1c1917",
            inverted: "#ffffff",
          },
        },
        sidebar: {
          DEFAULT: "#ffffff",
          border: "#e7e5e4",
        },
      },
      fontFamily: {
        sans: ["Inter", "ui-sans-serif", "Segoe UI", "Helvetica", "Arial", "sans-serif"],
        mono: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      fontSize: {
        body: ["13px", { lineHeight: "1.4" }],
        "tremor-label": ["0.75rem", { lineHeight: "1rem" }],
        "tremor-default": ["0.8125rem", { lineHeight: "1.15rem" }],
        "tremor-title": ["1rem", { lineHeight: "1.5rem" }],
        "tremor-metric": ["1.5rem", { lineHeight: "1.9rem" }],
      },
      boxShadow: {
        card: "0 1px 2px rgba(28,25,23,0.04)",
        xs: "0 1px 2px rgba(28,25,23,0.04)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        shimmer: {
          "0%": { transform: "translateX(-100%)" },
          "100%": { transform: "translateX(100%)" },
        },
        beam: {
          "0%": { offsetDistance: "0%" },
          "100%": { offsetDistance: "100%" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 160ms ease-out",
        "accordion-up": "accordion-up 160ms ease-out",
        shimmer: "shimmer 900ms ease-in-out",
        beam: "beam 4s linear infinite",
      },
    },
  },
  plugins: [animate],
} satisfies Config;
