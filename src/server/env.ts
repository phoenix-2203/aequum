// Load .env before any module reads process.env.
try { process.loadEnvFile(); } catch { /* no .env: use the environment as is */ }
