export const config = {
  port: parseInt(process.env.PORT || '3001', 10),
  session: {
    cookieName: 'nas_dashboard_sid',
    maxAgeMs: 24 * 60 * 60 * 1000, // 24 hours
  },
  pg: {
    host: process.env.PGHOST || 'localhost',
    port: parseInt(process.env.PGPORT || '5432', 10),
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || 'postgres',
    database: process.env.PGDATABASE || 'nas_backup_dashboard',
  },
  nas: {
    defaultUrl: 'http://10.1.60.200:8080',
    defaultUser: 'mehdi',
    defaultPassword: 'azeqsdwxc123',
    syncIntervalMin: 30,
    availabilityCheckMin: 5,
    offlineThresholdMin: 15,
  },
  heartbeat: {
    warningDays: 1,
    inactiveDays: 7,
  },
  email: {
    clientId: process.env.EMAIL_CLIENT_ID || '',
    clientSecret: process.env.EMAIL_CLIENT_SECRET || '',
    tenantId: process.env.EMAIL_TENANT_ID || '',
    senderEmail: process.env.EMAIL_SENDER || '',
  },
};
