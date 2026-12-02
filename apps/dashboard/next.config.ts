import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Sortie autonome : l'image Docker n'embarque que ce qui sert à l'exécution.
  output: 'standalone',
};

export default nextConfig;
