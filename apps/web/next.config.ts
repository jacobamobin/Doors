import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@rooms/core'],
  serverExternalPackages: ['postgres'],
};

export default nextConfig;
