/** @type {import('next').NextConfig} */
const nextConfig = {
  // Send each page's title in its head, not streamed into the body later, so usePageTitle (components/v2/data.ts) can keep it.
  htmlLimitedBots: /.*/,
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["pg"],
  // Security headers on every response. No script CSP (Next inlines its bootstrap scripts); framing is blocked instead.
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self' https:; object-src 'none'" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "Strict-Transport-Security", value: "max-age=31536000" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
      ],
    }];
  },
};
export default nextConfig;
