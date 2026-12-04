import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // The native SQLite addon and the sqlite-vec extension are loaded by Node at run time, never bundled.
  serverExternalPackages: ['better-sqlite3', 'sqlite-vec'],
}

export default nextConfig
