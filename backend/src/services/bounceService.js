const tls = require('tls');
const Notification = require('../models/Notification');

const IMAP_TIMEOUT_MS = 10000;
const MAX_BOUNCE_MESSAGES = 20;

const getImapConfig = () => {
  if (process.env.IMAP_BOUNCE_ENABLED === 'false') return null;

  const host =
    process.env.IMAP_HOST ||
    (process.env.SMTP_HOST === 'smtp.gmail.com' ? 'imap.gmail.com' : '');
  const port = Number(process.env.IMAP_PORT) || 993;
  const user = process.env.IMAP_USER || process.env.SMTP_USER || '';
  const pass = process.env.IMAP_PASS || process.env.SMTP_PASS || '';

  if (!host || !user || !pass) return null;
  return { host, port, user, pass };
};

const quoteImapString = (value) =>
  `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const extractBouncedEmail = (rawMessage) => {
  const patterns = [
    /X-Failed-Recipients:\s*([^\r\n]+)/i,
    /Final-Recipient:\s*rfc822;\s*([^\r\n\s;<>]+)/i,
    /Original-Recipient:\s*rfc822;\s*([^\r\n\s;<>]+)/i,
  ];

  for (const pattern of patterns) {
    const match = rawMessage.match(pattern);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return null;
};

const matchBounceToIncidents = (rawMessage, incidents, notificationsByIncident = new Map()) => {
  if (!rawMessage || !Array.isArray(incidents) || incidents.length === 0) {
    return null;
  }

  const normalized = rawMessage.replace(/\r?\n[ \t]+/g, ' ');
  const bouncedEmail = extractBouncedEmail(normalized);

  // 1. Match by [GuardianGrid SOS #<6-char-id>] in subject/body
  const shortIdMatch = normalized.match(/\[GuardianGrid SOS #([A-F0-9]{6})\]/i);
  if (shortIdMatch?.[1]) {
    const targetShortId = shortIdMatch[1].toUpperCase();
    const matched = incidents.find(
      (inc) => inc._id.toString().slice(-6).toUpperCase() === targetShortId
    );
    if (matched) {
      return { incident: matched, bouncedEmail };
    }
  }

  // 2. Match by original Message-ID stored on the contact Notification
  for (const inc of incidents) {
    const incId = inc._id.toString();
    const messageIds = notificationsByIncident.get(incId) || [];
    for (const msgId of messageIds) {
      if (msgId && normalized.includes(msgId)) {
        return { incident: inc, bouncedEmail };
      }
    }
  }

  return null;
};

class ImapClient {
  constructor({ host, port }) {
    this.host = host;
    this.port = port;
    this.socket = null;
    this.buffer = '';
    this.tagCounter = 0;
    this.pending = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const socket = tls.connect(
        { host: this.host, port: this.port, servername: this.host },
        () => {}
      );
      this.socket = socket;
      socket.setTimeout(IMAP_TIMEOUT_MS);

      const onError = (err) => {
        if (this.pending) {
          const { reject: rej } = this.pending;
          this.pending = null;
          rej(err);
        } else {
          reject(err);
        }
      };

      socket.on('error', onError);
      socket.on('timeout', () => onError(new Error('IMAP socket timeout')));

      let greeted = false;
      socket.on('data', (chunk) => {
        this.buffer += chunk.toString('utf8');

        if (!greeted) {
          const newlineIdx = this.buffer.indexOf('\r\n');
          if (newlineIdx !== -1) {
            const greeting = this.buffer.slice(0, newlineIdx);
            this.buffer = this.buffer.slice(newlineIdx + 2);
            greeted = true;
            if (greeting.startsWith('* OK') || greeting.startsWith('* PREAUTH')) {
              resolve();
            } else {
              reject(new Error(`Unexpected IMAP greeting: ${greeting}`));
            }
          }
          return;
        }

        this.tryResolvePending();
      });
    });
  }

  tryResolvePending() {
    if (!this.pending) return;
    const { tag, resolve, reject } = this.pending;
    const marker = `${tag} `;
    const lines = this.buffer.split('\r\n');

    for (let i = 0; i < lines.length - 1; i++) {
      if (lines[i].startsWith(marker)) {
        const statusLine = lines[i];
        const responseBody = lines.slice(0, i).join('\r\n');
        this.buffer = lines.slice(i + 1).join('\r\n');
        this.pending = null;

        if (statusLine.startsWith(`${tag} OK`)) {
          resolve(responseBody);
        } else {
          reject(new Error(`IMAP command failed: ${statusLine}`));
        }
        return;
      }
    }
  }

  command(cmd) {
    return new Promise((resolve, reject) => {
      this.tagCounter += 1;
      const tag = `A${String(this.tagCounter).padStart(4, '0')}`;
      this.pending = { tag, resolve, reject };
      this.socket.write(`${tag} ${cmd}\r\n`);
    });
  }

  close() {
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
  }
}

const checkForBouncedIncidents = async (tier1Incidents) => {
  if (!Array.isArray(tier1Incidents) || tier1Incidents.length === 0) {
    return [];
  }

  const cfg = getImapConfig();
  if (!cfg) return [];

  const incidentIds = tier1Incidents.map((i) => i._id);
  const contactNotifications = await Notification.find({
    incidentId: { $in: incidentIds },
    recipientType: 'trustedContact',
  }).select('incidentId metadata');

  const notificationsByIncident = new Map();
  for (const n of contactNotifications) {
    const incId = n.incidentId.toString();
    const msgId = n.metadata?.emailResult?.messageId;
    if (msgId) {
      if (!notificationsByIncident.has(incId)) notificationsByIncident.set(incId, []);
      notificationsByIncident.get(incId).push(msgId);
    }
  }

  const client = new ImapClient(cfg);
  const matches = [];
  const matchedIncidentIds = new Set();

  try {
    await client.connect();
    await client.command(`LOGIN ${quoteImapString(cfg.user)} ${quoteImapString(cfg.pass)}`);
    await client.command('SELECT INBOX');

    const searchResp = await client.command(
      'SEARCH UNSEEN OR FROM "mailer-daemon" OR SUBJECT "Delivery Status Notification" SUBJECT "Undelivered"'
    );

    const searchLine = searchResp
      .split('\r\n')
      .find((line) => line.startsWith('* SEARCH'));
    const seqIds = searchLine
      ? searchLine
          .replace('* SEARCH', '')
          .trim()
          .split(/\s+/)
          .filter((id) => /^\d+$/.test(id))
          .slice(-MAX_BOUNCE_MESSAGES)
      : [];

    for (const seqId of seqIds) {
      const rawMessage = await client.command(`FETCH ${seqId} (BODY.PEEK[])`);
      const match = matchBounceToIncidents(rawMessage, tier1Incidents, notificationsByIncident);
      if (match) {
        const incId = match.incident._id.toString();
        if (!matchedIncidentIds.has(incId)) {
          matchedIncidentIds.add(incId);
          matches.push({
            incidentId: incId,
            bouncedEmail: match.bouncedEmail,
          });
        }
        await client.command(`STORE ${seqId} +FLAGS (\\Seen)`);
      }
    }

    await client.command('LOGOUT').catch(() => {});
  } catch (err) {
    console.error('[BounceService] IMAP bounce check failed:', err.message);
  } finally {
    client.close();
  }

  return matches;
};

module.exports = {
  getImapConfig,
  extractBouncedEmail,
  matchBounceToIncidents,
  checkForBouncedIncidents,
};
