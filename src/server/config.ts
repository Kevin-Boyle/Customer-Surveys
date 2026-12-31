export type Config = ReturnType<typeof readConfig>;
export function readConfig(env = process.env) {
  const mode = env.MODE === 'live' ? 'live' : 'demo';
  const need = (k: string) => { const v = env[k]; if (!v) throw new Error(`Set ${k}.`); return v; };
  const masterKey = Buffer.from(need('MASTER_KEY'), 'base64');
  if (masterKey.length < 32) throw new Error('MASTER_KEY must be at least 32 random bytes in base64.');
  // A cloud installation gives the database as separate values, because each password is its own secret.
  const databaseUrl = (user: string, password?: string) => (env.DB_HOST && password ? `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${env.DB_HOST}:${env.DB_PORT || 5432}/${env.DB_NAME || 'surveys'}` : null);
  const publicUrl = (env.PUBLIC_URL || 'http://localhost:8080').replace(/\/$/, '');
  if (mode === 'live' && !publicUrl.startsWith('https://') && env.ALLOW_HTTP !== 'yes') throw new Error('PUBLIC_URL must start with https:// in live mode.');
  return {
    mode: mode as 'demo' | 'live', masterKey, publicUrl,
    databaseUrl: databaseUrl('cs_app', env.DB_APP_PASSWORD) ?? need('DATABASE_URL'),
    ownerDatabaseUrl: databaseUrl(env.DB_OWNER_USER || 'cs_owner', env.DB_OWNER_PASSWORD) ?? (env.OWNER_DATABASE_URL || null),
    databaseCa: env.DATABASE_CA_FILE || null,
    port: Number(env.PORT || 8080),
    process: (env.PROCESS || 'all') as 'all' | 'web' | 'worker',
    setupToken: env.SETUP_TOKEN || null,
    trustProxy: Number(env.TRUST_PROXY_HOPS || 0),
    awsRegion: env.AWS_REGION || null,
    demoResetHours: Number(env.DEMO_RESET_HOURS || 0),
    tickSeconds: Number(env.TICK_SECONDS || 5),
    version: env.APP_VERSION || 'dev',
  };
}
export const config = readConfig();
export const isDemo = config.mode === 'demo';
