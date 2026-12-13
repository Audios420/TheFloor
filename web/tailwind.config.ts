import type { Config } from "tailwindcss";

// Preflight is off: the app's base styles come from the approved mockup's CSS (app/mockup.css).
const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  corePlugins: { preflight: false },
  theme: {
    extend: {
      colors: {
        up: "#30D158", down: "#FF453A", dem: "#0A84FF", rep: "#FF453A", ind: "#8E8E93",
        s1: "#1C1C1E", s2: "#2C2C2E",
      },
    },
  },
  plugins: [],
};
export default config;
