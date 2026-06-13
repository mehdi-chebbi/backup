import { queryOne, parseJsonField } from '../db';
import { Settings } from '../types';

// ─── OAuth2 + Microsoft Graph API for Outlook ──────────────────────

// Cooldown map: prevents sending the same notification type more than once per hour
const lastSent: Map<string, number> = new Map();
const COOLDOWN_MS = 60 * 60 * 1000; // 1 hour

function isOnCooldown(key: string): boolean {
  const last = lastSent.get(key);
  if (!last) return false;
  return Date.now() - last < COOLDOWN_MS;
}

function markSent(key: string): void {
  lastSent.set(key, Date.now());
}

interface EmailConfig {
  clientId: string;
  clientSecret: string;
  tenantId: string;
  senderEmail: string;
}

interface EmailTriggers {
  nas_offline: boolean;
  storage_80: boolean;
  storage_90: boolean;
  storage_95: boolean;
  agent_offline: boolean;
  backup_failed: boolean;
  new_device: boolean;
}

// In-memory token cache
let cachedToken: { token: string; expiresAt: number } | null = null;

/**
 * Get email config from environment variables.
 */
function getEmailConfig(): EmailConfig | null {
  const clientId = process.env.EMAIL_CLIENT_ID;
  const clientSecret = process.env.EMAIL_CLIENT_SECRET;
  const tenantId = process.env.EMAIL_TENANT_ID;
  const senderEmail = process.env.EMAIL_SENDER;

  if (!clientId || !clientSecret || !tenantId || !senderEmail) {
    return null;
  }

  return { clientId, clientSecret, tenantId, senderEmail };
}

/**
 * Acquire an OAuth2 access token using MSAL client credentials flow.
 */
async function getAccessToken(): Promise<string | null> {
  const config = getEmailConfig();
  if (!config) return null;

  // Return cached token if still valid (with 5 min buffer)
  if (cachedToken && cachedToken.expiresAt > Date.now() + 5 * 60 * 1000) {
    return cachedToken.token;
  }

  try {
    const tokenUrl = `https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/token`;

    const body = new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    });

    const response = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[Email] Token acquisition failed:', response.status, errorText);
      return null;
    }

    const data = (await response.json()) as { access_token: string; expires_in: number };

    cachedToken = {
      token: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    };

    console.log('[Email] Access token acquired, expires in', data.expires_in, 'seconds');
    return data.access_token;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Email] Token acquisition error:', msg);
    return null;
  }
}

/**
 * Send an email via Microsoft Graph API.
 */
async function sendViaGraphAPI(to: string[], subject: string, htmlBody: string): Promise<boolean> {
  const config = getEmailConfig();
  if (!config) return false;

  const token = await getAccessToken();
  if (!token) return false;

  try {
    const response = await fetch(
      `https://graph.microsoft.com/v1.0/users/${config.senderEmail}/sendMail`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            subject: `[NAS Backup] ${subject}`,
            body: {
              contentType: 'HTML',
              content: htmlBody,
            },
            toRecipients: to.map(email => ({
              emailAddress: { address: email },
            })),
          },
        }),
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[Email] Send failed:', response.status, errorText);
      return false;
    }

    console.log(`[Email] Sent "${subject}" to ${to.join(', ')}`);
    return true;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Email] Send error:', msg);
    return false;
  }
}

// ─── Public API ────────────────────────────────────────────────────

/**
 * Check if email is configured (env vars present).
 */
export function isEmailConfigured(): boolean {
  return getEmailConfig() !== null;
}

/**
 * Get the current email triggers from DB settings.
 */
async function getEmailTriggersAndRecipients(): Promise<{
  triggers: EmailTriggers;
  recipients: string[];
} | null> {
  const settings = await queryOne<Settings>(
    "SELECT email_recipients, email_triggers FROM settings WHERE id = 'main'"
  );

  if (!settings) return null;

  const recipients = parseJsonField<string[]>(settings.email_recipients) || [];
  const triggers = parseJsonField<EmailTriggers>(settings.email_triggers) || {
    nas_offline: true,
    storage_80: true,
    storage_90: true,
    storage_95: true,
    agent_offline: true,
    backup_failed: true,
    new_device: true,
  };

  if (recipients.length === 0) return null;

  return { triggers, recipients };
}

/**
 * Send a notification email if the trigger is enabled and recipients exist.
 */
async function sendNotification(
  triggerKey: keyof EmailTriggers,
  subject: string,
  htmlBody: string
): Promise<boolean> {
  if (!isEmailConfigured()) return false;

  const data = await getEmailTriggersAndRecipients();
  if (!data) return false;

  if (!data.triggers[triggerKey]) return false;

  // Check cooldown to prevent spamming (1 hour between same notification type)
  if (isOnCooldown(triggerKey)) return false;

  const success = await sendViaGraphAPI(data.recipients, subject, htmlBody);
  if (success) {
    markSent(triggerKey);
  }
  return success;
}

// ─── Event-specific email functions ────────────────────────────────

/**
 * Notify: NAS went offline.
 */
export async function notifyNasOffline(): Promise<boolean> {
  return sendNotification(
    'nas_offline',
    'NAS Offline',
    `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #dc2626;">⚠️ NAS is Offline</h2>
      <p>The QNAP NAS is no longer reachable. All backup operations are suspended until connectivity is restored.</p>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;" />
      <p style="color: #6b7280; font-size: 12px;">This is an automated alert from the NAS Backup Dashboard.</p>
    </div>
    `
  );
}

/**
 * Notify: NAS storage crossed a threshold.
 */
export async function notifyStorageThreshold(usedPercent: number, usedGb: number, totalGb: number): Promise<boolean> {
  let triggerKey: keyof EmailTriggers;
  let level: string;
  let color: string;

  if (usedPercent >= 95) {
    triggerKey = 'storage_95';
    level = 'CRITICAL';
    color = '#dc2626';
  } else if (usedPercent >= 90) {
    triggerKey = 'storage_90';
    level = 'HIGH';
    color = '#ea580c';
  } else if (usedPercent >= 80) {
    triggerKey = 'storage_80';
    level = 'WARNING';
    color = '#d97706';
  } else {
    return false;
  }

  return sendNotification(
    triggerKey,
    `NAS Storage ${level}: ${usedPercent}% Used`,
    `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: ${color};">💾 NAS Storage Alert — ${level}</h2>
      <p>NAS storage usage has reached <strong>${usedPercent}%</strong>.</p>
      <table style="border-collapse: collapse; width: 100%; margin: 16px 0;">
        <tr><td style="padding: 8px; border: 1px solid #e5e7eb;">Used</td><td style="padding: 8px; border: 1px solid #e5e7eb; text-align: right;">${usedGb.toFixed(1)} GB</td></tr>
        <tr><td style="padding: 8px; border: 1px solid #e5e7eb;">Total</td><td style="padding: 8px; border: 1px solid #e5e7eb; text-align: right;">${totalGb.toFixed(1)} GB</td></tr>
        <tr><td style="padding: 8px; border: 1px solid #e5e7eb;">Free</td><td style="padding: 8px; border: 1px solid #e5e7eb; text-align: right;">${(totalGb - usedGb).toFixed(1)} GB</td></tr>
      </table>
      <p>Please consider freeing up space or expanding storage capacity.</p>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;" />
      <p style="color: #6b7280; font-size: 12px;">This is an automated alert from the NAS Backup Dashboard.</p>
    </div>
    `
  );
}

/**
 * Notify: Agent went offline (no heartbeat for too long).
 */
export async function notifyAgentOffline(agentName: string, lastHeartbeat: Date | null): Promise<boolean> {
  const lastHb = lastHeartbeat
    ? new Date(lastHeartbeat).toLocaleString()
    : 'Never';

  return sendNotification(
    'agent_offline',
    `Agent Offline: ${agentName}`,
    `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #ea580c;">🖥️ Agent Offline</h2>
      <p>Agent <strong>${agentName}</strong> has not sent a heartbeat and is now considered offline.</p>
      <table style="border-collapse: collapse; width: 100%; margin: 16px 0;">
        <tr><td style="padding: 8px; border: 1px solid #e5e7eb;">Agent</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${agentName}</td></tr>
        <tr><td style="padding: 8px; border: 1px solid #e5e7eb;">Last Heartbeat</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${lastHb}</td></tr>
      </table>
      <p>The agent's backups are not running. Please check the device.</p>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;" />
      <p style="color: #6b7280; font-size: 12px;">This is an automated alert from the NAS Backup Dashboard.</p>
    </div>
    `
  );
}

/**
 * Notify: A backup session failed.
 */
export async function notifyBackupFailed(agentName: string, filesAttempted: number, errorCount: number): Promise<boolean> {
  return sendNotification(
    'backup_failed',
    `Backup Failed: ${agentName}`,
    `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #dc2626;">❌ Backup Failed</h2>
      <p>A backup session for agent <strong>${agentName}</strong> has failed.</p>
      <table style="border-collapse: collapse; width: 100%; margin: 16px 0;">
        <tr><td style="padding: 8px; border: 1px solid #e5e7eb;">Agent</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${agentName}</td></tr>
        <tr><td style="padding: 8px; border: 1px solid #e5e7eb;">Files Attempted</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${filesAttempted}</td></tr>
        <tr><td style="padding: 8px; border: 1px solid #e5e7eb;">Errors</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${errorCount}</td></tr>
      </table>
      <p>Please check the dashboard for details.</p>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;" />
      <p style="color: #6b7280; font-size: 12px;">This is an automated alert from the NAS Backup Dashboard.</p>
    </div>
    `
  );
}

/**
 * Notify: A new device registered and is pending approval.
 */
export async function notifyNewDevice(hostname: string, username: string, os: string): Promise<boolean> {
  return sendNotification(
    'new_device',
    `New Device Pending Approval: ${hostname}`,
    `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">🖥️ New Device Registered</h2>
      <p>A new device is waiting for admin approval.</p>
      <table style="border-collapse: collapse; width: 100%; margin: 16px 0;">
        <tr><td style="padding: 8px; border: 1px solid #e5e7eb;">Hostname</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${hostname}</td></tr>
        <tr><td style="padding: 8px; border: 1px solid #e5e7eb;">Username</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${username}</td></tr>
        <tr><td style="padding: 8px; border: 1px solid #e5e7eb;">OS</td><td style="padding: 8px; border: 1px solid #e5e7eb;">${os}</td></tr>
      </table>
      <p>Please visit the dashboard to approve or reject this device.</p>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;" />
      <p style="color: #6b7280; font-size: 12px;">This is an automated alert from the NAS Backup Dashboard.</p>
    </div>
    `
  );
}

/**
 * Test email configuration by sending a test email.
 */
export async function sendTestEmail(): Promise<{ success: boolean; message: string }> {
  if (!isEmailConfigured()) {
    return { success: false, message: 'Email not configured. Set EMAIL_CLIENT_ID, EMAIL_CLIENT_SECRET, EMAIL_TENANT_ID, and EMAIL_SENDER environment variables.' };
  }

  const data = await getEmailTriggersAndRecipients();
  if (!data || data.recipients.length === 0) {
    return { success: false, message: 'No email recipients configured. Add recipients in Settings → Email Notifications.' };
  }

  const success = await sendViaGraphAPI(
    data.recipients,
    'Test Email',
    `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #16a34a;">✅ Email Configuration Test</h2>
      <p>This is a test email from the NAS Backup Dashboard.</p>
      <p>If you received this email, your Outlook OAuth2 configuration is working correctly.</p>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;" />
      <p style="color: #6b7280; font-size: 12px;">This is an automated message from the NAS Backup Dashboard.</p>
    </div>
    `
  );

  if (success) {
    return { success: true, message: `Test email sent to ${data.recipients.join(', ')}` };
  } else {
    return { success: false, message: 'Failed to send test email. Check server logs for details.' };
  }
}
