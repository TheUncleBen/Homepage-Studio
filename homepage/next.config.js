const { i18n } = require("./next-i18next.config");

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: "standalone",
  outputFileTracingIncludes: {
    "/**": ["./next-i18next.config.js"],
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "cdn.jsdelivr.net",
      },
    ],
    unoptimized: true,
  },
  i18n,
  env: {
    NEXT_PUBLIC_HOMEPAGE_VERSION: require("./package.json").version,
  },
};

module.exports = nextConfig;
