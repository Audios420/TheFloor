import { Instrument_Serif, Inter, JetBrains_Mono } from "next/font/google";

// Fonts are downloaded at build time and served from this app, so no request goes to Google from a visitor.
const serif = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"], variable: "--f-serif", display: "swap" });
const sans = Inter({ subsets: ["latin"], variable: "--f-sans", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["500"], variable: "--f-mono", display: "swap" });

/** The three font variables v2.css uses, for the element with the v2 class. */
export const fontVars = `${serif.variable} ${sans.variable} ${mono.variable}`;
