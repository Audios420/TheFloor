/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  poweredByHeader: false,
  experimental: { serverComponentsExternalPackages: ["pg"] },
};
export default nextConfig;
