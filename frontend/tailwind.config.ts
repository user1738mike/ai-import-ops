import type { Config } from "tailwindcss";

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: "#1e2e68",
        paper: "#f4f6fa",
        line: "#dbe2ee",
        signal: "#2563eb",
      },
      fontFamily: {
        sans: ["Inter", "Segoe UI", "Arial", "sans-serif"],
        mono: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      fontSize: {
        body: ["13px", { lineHeight: "20px" }],
      },
    },
  },
  plugins: [],
} satisfies Config;
