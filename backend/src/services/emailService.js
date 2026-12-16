const nodemailer = require('nodemailer');

let cachedTransporter = null;

const resetTransporterForTesting = () => {
  cachedTransporter = null;
};

const getTransporter = () => {
  if (cachedTransporter) return cachedTransporter;

  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    const port = Number(process.env.SMTP_PORT) || 587;
    const secure = process.env.SMTP_SECURE
      ? process.env.SMTP_SECURE === 'true'
      : port === 465;
    cachedTransporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure,
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });
  } else {
    // Safe fallback for local dev / test environments without SMTP credentials
    if (process.env.NODE_ENV !== 'test') {
      console.warn('[EmailService] SMTP_HOST/USER/PASS not configured; using jsonTransport (no real email sent).');
    }
    cachedTransporter = nodemailer.createTransport({ jsonTransport: true });
  }

  return cachedTransporter;
};

/**
 * Send an emergency SOS email alert to a trusted contact.
 */
const sendSosEmailAlert = async ({
  to,
  contactName,
  victimName,
  category,
  description,
  location,
  locationAvailable,
  incidentId,
  magicLinkUrl,
}) => {
  if (!to) return { skipped: true, reason: 'NO_EMAIL' };

  const from =
    process.env.SMTP_FROM ||
    (process.env.SMTP_USER
      ? `GuardianGrid Alerts <${process.env.SMTP_USER}>`
      : 'GuardianGrid Alerts <alerts@guardiangrid.local>');
  const shortId = incidentId ? incidentId.toString().slice(-6).toUpperCase() : 'SOS';

  let locationText = 'Location unavailable (browser permission denied or not captured).';
  if (locationAvailable && Array.isArray(location?.coordinates) && location.coordinates.length === 2) {
    const [lng, lat] = location.coordinates;
    locationText = `Coordinates: ${lat.toFixed(5)}, ${lng.toFixed(5)}\nMap: https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=16/${lat}/${lng}`;
  }

  const subject = `[GuardianGrid SOS #${shortId}] ${victimName || 'Your contact'} triggered a ${category || 'Emergency'} alert`;
  const text = [
    `Hello ${contactName || 'Trusted Contact'},`,
    '',
    `${victimName || 'A GuardianGrid user'} has triggered an emergency SOS alert.`,
    `Category: ${category || 'Personal Danger'}`,
    description ? `Details: ${description}` : null,
    locationText,
    magicLinkUrl ? `\nRespond to this incident (no account required): ${magicLinkUrl}` : null,
    '',
    'Please attempt to reach them or contact local emergency services if they are unreachable.',
  ]
    .filter(Boolean)
    .join('\n');

  const transporter = getTransporter();
  const info = await transporter.sendMail({
    from,
    to,
    subject,
    text,
  });

  const mode = process.env.SMTP_HOST ? 'smtp' : 'json_transport';
  const rejected = Array.isArray(info.rejected) ? info.rejected : [];
  const accepted = Array.isArray(info.accepted) ? info.accepted : [];

  if (rejected.length > 0 || (process.env.SMTP_HOST && accepted.length === 0)) {
    return {
      sent: false,
      bounced: true,
      rejected: rejected.length > 0 ? rejected : [to],
      error: `Recipient rejected by SMTP server: ${(rejected.length > 0 ? rejected : [to]).join(', ')}`,
      messageId: info.messageId,
      mode,
    };
  }

  return {
    sent: true,
    bounced: false,
    messageId: info.messageId,
    mode,
  };
};

module.exports = {
  sendSosEmailAlert,
  resetTransporterForTesting,
};
