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
        sans: ["Segoe UI", "Arial", "sans-serif"],
      },
    },
  },
  plugins: [],
} satisfies Config;
